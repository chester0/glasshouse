/*
 * A visit's video, full screen: hacamera-clip.js draws it, or the page's
 * <video> plays it on a TV without WebCodecs (hacamera-frigate.js starts it,
 * the live stream stopped). REPLAY and the time it shows in place of LIVE, a
 * thin line for how far it is, and a box around who is there with the way they
 * came, drawn over it in step. A visit of several events plays their videos
 * one after another. Strict ES5: the TV's own browser runs it.
 */
(function () {
  var SKIP_S = 5;
  var START_MS = 15000;      // no picture by then: it will not play
  var FAILED_MS = 3000;
  var OFFER_MS = 8000;
  var FRAME_MS = 66;
  var TRAIL_S = 8;
  var MIN_POINTS = 3;
  // The box and the way they came show who it is at the start, then leave the picture clear.
  var MARKS_S = 4;
  // The box stays at most this long after the last place known: by then they are gone.
  var BOX_AFTER_S = 3;
  var MAX_WHOLE_BYTES = 48 * 1024 * 1024;
  // Frigate cuts a video without encoding it anew, so it starts at the last
  // whole picture before the event: some moments early, and as many more as
  // an older Frigate was set to keep before one (pre_capture, 5 s unless
  // changed). LEAD_S is taken until the video's length is known.
  var LEAD_S = 1.5, LEAD_MAX_S = 5;
  // Its end is cut to the whole second before, half a second on average.
  var END_CUT_S = 0.5;
  // Half the screen's size: the path is drawn 15 times a second.
  var PATH_W = 960, PATH_H = 540;
  var TAG_W = 320, TAG_H = 44;

  // How long the video runs before its event starts.
  function leadOf(clip, length) {
    if (!isFinite(length) || !(length > 0)) return LEAD_S;
    // Its exact end, once known; part of it missing puts that before its start.
    var exact = clip.cut ? length - (clip.cut - clip.start) : -1;
    if (exact >= 0) return exact;
    return Math.max(0, Math.min(LEAD_MAX_S, length - (clip.end - clip.start) + END_CUT_S));
  }
  // Where on the path somebody is at that time, between the two points around it.
  function placeAt(path, time) {
    if (!path.length || time < path[0][2]) return null;
    for (var i = 1; i < path.length; i++) {
      if (path[i][2] <= time) continue;
      var a = path[i - 1], b = path[i], part = (time - a[2]) / (b[2] - a[2]);
      return a.map(function (v, j) { return j === 2 ? time : v + (b[j] - v) * part; });
    }
    var last = path[path.length - 1].slice();
    last[2] = time;
    return last;
  }
  // The box around them at that time as left, top, width, height, or null.
  function boxAt(path, time) {
    var here = path.length && time <= path[path.length - 1][2] + BOX_AFTER_S ? placeAt(path, time) : null;
    return here && here[3] > 0 ? [here[0] - here[3] / 2, here[1] - here[4], here[3], here[4]] : null;
  }
  // The way there over the last TRAIL_S, the oldest first, ending where they are.
  function trailAt(path, time) {
    var here = placeAt(path, time);
    if (!here) return [];
    var from = placeAt(path, time - TRAIL_S);
    return (from ? [from] : []).concat(path.filter(function (p) { return p[2] > time - TRAIL_S && p[2] < time; }), [here]);
  }

  // told: back(next) when it is over or left, with the visit to go on with where one was chosen.
  function create(parent, video, ui, told) {
    var KEY = ui.KEY, el = ui.el, t = ui.t;
    var canvas = el('canvas', 'fg-path', parent);
    var tag = el('div', 'fg-tag', parent);
    var caption = el('div', 'fg-caption', parent);
    var progress = el('div', 'fg-progress', parent);
    var done = el('div', 'fg-done', progress);
    var message = el('div', 'fg-message', parent);
    var offer = el('div', 'fg-offer', parent);
    var visit = null, next = null, clip = 0, offered = false, failed = false, paused = false;
    var frames = null, timer = null, loading = null, blobUrl = '', tooLarge = false;

    function current() { return visit.clips[clip]; }
    // Its length: the player's, or the event's own while it still streams in.
    function lengthOf(i) {
      if (i === clip && isFinite(video.duration) && video.duration > 0) return video.duration;
      return visit.clips[i].end - visit.clips[i].start + LEAD_S;
    }
    function timeShown() {
      return current().start - leadOf(current(), video.duration) + (video.currentTime || 0);
    }

    /* ---- Drawing ---- */

    function drawPath(time) {
      var path = current().path || [];
      var g = canvas.getContext('2d');
      g.clearRect(0, 0, PATH_W, PATH_H);
      var at = ui.pictureOnScreen(video.videoWidth, video.videoHeight), scale = PATH_W / 1920;
      function x(share) { return (at.left + share * at.width) * scale; }
      function y(share) { return (at.top + share * at.height) * scale; }
      var over = !path.length || time > path[0][2] + MARKS_S;
      var trail = over || path.length < MIN_POINTS ? [] : trailAt(path, time);
      g.lineWidth = 3;
      g.lineCap = 'round';
      for (var i = 1; i < trail.length; i++) {
        g.strokeStyle = 'rgba(255,255,255,' + (0.6 * (1 - (time - trail[i][2]) / TRAIL_S)).toFixed(2) + ')';
        g.beginPath();
        g.moveTo(x(trail[i - 1][0]), y(trail[i - 1][1]));
        g.lineTo(x(trail[i][0]), y(trail[i][1]));
        g.stroke();
      }
      var box = over ? null : boxAt(path, time);
      tag.style.display = box ? 'block' : 'none';
      if (!box) return;
      var left = x(Math.max(0, box[0])), top = y(Math.max(0, box[1]));
      var width = x(Math.min(1, box[0] + box[2])) - left, height = y(Math.min(1, box[1] + box[3])) - top;
      // White on a dark edge: seen on snow and at night.
      g.strokeStyle = 'rgba(0,0,0,.6)';
      g.lineWidth = 4;
      g.strokeRect(left, top, width, height);
      g.strokeStyle = '#fff';
      g.lineWidth = 2;
      g.strokeRect(left, top, width, height);
      // The name over the box, or in it at the top of the screen.
      tag.style.left = Math.round(Math.max(0, Math.min(1920 - TAG_W, left / scale))) + 'px';
      tag.style.top = Math.round(top / scale < TAG_H ? top / scale + 4 : top / scale - TAG_H) + 'px';
    }
    function drawProgress() {
      var all = 0, before = 0;
      visit.clips.forEach(function (c, i) {
        if (i < clip) before += lengthOf(i);
        all += lengthOf(i);
      });
      done.style.width = Math.min(100, (before + (video.currentTime || 0)) / all * 100).toFixed(2) + '%';
    }
    // What the video is of: who, and what Frigate wrote about it.
    function drawCaption() {
      caption.textContent = '';
      el('div', 'fg-caption-who', caption).textContent = ui.who(visit.name) + ' \u00b7 ' + ui.clock(visit.start);
      if (visit.text) el('div', 'fg-caption-text', caption).textContent = visit.text;
      caption.className = 'fg-caption on';
      tag.textContent = ui.who(visit.name);
      tag.style.display = 'none';
    }
    function draw() {
      var time = timeShown();
      ui.setBadge(paused ? 'paused' : 'replay', (paused ? t('frigate.paused', 'PAUSED') : t('frigate.replay', 'REPLAY')) +
        '   ' + ui.dayName(time) + ' ' + ui.clock(time, true));
      drawProgress();
      // Frigate's times run a little behind its recordings'.
      drawPath(time + (visit.delay || 0));
    }
    function keepDrawing(on) {
      clearInterval(frames);
      frames = on ? setInterval(draw, FRAME_MS) : null;
    }

    /* ---- The video ---- */

    function dropBlob() {
      if (loading) loading.abort();
      loading = null;
      if (blobUrl) window.URL.revokeObjectURL(blobUrl);
      blobUrl = '';
    }
    function empty() {
      clearTimeout(timer);
      keepDrawing(false);
      dropBlob();
      video.onloadeddata = video.onended = video.onerror = null;
      try { video.pause(); } catch (e) {}
      if (video.getAttribute('src')) { video.removeAttribute('src'); try { video.load(); } catch (e) {} }
      video.style.display = 'none';
    }
    function run() {
      var started = video.play();
      // Refused or cut short: onerror and the wait below see to it.
      if (started && started.then) started.then(null, function () {});
    }
    function load(url, at) {
      clearTimeout(timer);
      timer = setTimeout(fail, START_MS);
      video.onloadeddata = function () {
        clearTimeout(timer);
        video.style.display = 'block';
        if (at) video.currentTime = Math.min(at, lengthOf(clip));
        message.className = 'fg-message';
        draw();
        keepDrawing(!paused);
      };
      video.onended = ended;
      video.onerror = fail;
      video.src = url;
      if (!paused) run();
    }
    function startClip(i, at) {
      empty();
      tooLarge = false;
      clip = i;
      say(t('frigate.loading', 'Loading\u2026'));
      progress.className = 'fg-progress on';
      canvas.className = 'fg-path on';
      draw();
      load(ui.videoUrl(current().id), at || 0);
      var playing = current();
      if (!playing.cut) ui.ask('cut', { id: playing.id, end: playing.end }, function (j) { if (j && j.ok) playing.cut = j.cut; });
    }
    function ended() {
      if (clip + 1 < visit.clips.length) return startClip(clip + 1);
      keepDrawing(false);
      if (!next) return leave();
      try { video.pause(); } catch (e) {}
      offered = true;
      drawOffer();
      timer = setTimeout(leave, OFFER_MS);
    }
    function fail() {
      empty();
      failed = true;
      canvas.className = 'fg-path';
      tag.style.display = 'none';
      say(t('frigate.playFailed', 'This video could not be played.'));
      timer = setTimeout(leave, FAILED_MS);
    }
    function say(text) {
      message.textContent = text;
      message.className = 'fg-message on';
    }
    function drawOffer() {
      offer.textContent = '';
      var picture = el('img', 'fg-offer-picture', offer);
      picture.onerror = function () { picture.style.display = 'none'; };
      picture.src = ui.pictureUrl(next.picture);
      var words = el('div', 'fg-offer-words', offer);
      el('div', 'fg-offer-name', words).textContent = t('frigate.next', 'Next: {who}, {time}', { who: ui.who(next.name), time: ui.clock(next.start) });
      el('div', 'fg-offer-keys', words).textContent = t('frigate.nextKeys', 'OK  Play        Back  Visits');
      offer.className = 'fg-offer on';
    }

    /* ---- Keys ---- */

    function pause() {
      paused = !paused;
      if (paused) { video.pause(); keepDrawing(false); }
      else { run(); keepDrawing(true); }
      draw();
    }
    function canSeek(to) {
      var s = video.seekable;
      for (var i = 0; s && i < s.length; i++) if (to >= s.start(i) && to <= s.end(i) && s.end(i) > 0) return true;
      return false;
    }
    /*
     * Frigate sends a video as it cuts it, with no length and no way to ask
     * for a part, and a browser does not move about in that. It is taken whole
     * then, a few seconds of video from the house's own network, the first
     * time somebody skips. One too large for the TV's memory plays on as it is.
     */
    function takeWhole(to) {
      if (loading || blobUrl || tooLarge) return;
      var x = loading = new XMLHttpRequest();
      x.open('GET', ui.videoUrl(current().id), true);
      x.responseType = 'blob';
      x.onprogress = function (e) {
        if (loading !== x || e.loaded <= MAX_WHOLE_BYTES) return;
        tooLarge = true;
        loading = null;
        x.abort();
      };
      x.onload = function () {
        if (loading !== x) return;
        loading = null;
        if (x.status !== 200 || !x.response) return;
        blobUrl = window.URL.createObjectURL(x.response);
        load(blobUrl, to);
      };
      x.onerror = function () { if (loading === x) loading = null; };
      x.send();
    }
    function skip(by) {
      var to = (video.currentTime || 0) + by;
      if (to < 0 && clip > 0) return startClip(clip - 1, Math.max(0, lengthOf(clip - 1) + to));
      if (to >= lengthOf(clip)) return ended();
      to = Math.max(0, to);
      if (!canSeek(to)) return takeWhole(to);
      video.currentTime = to;
      draw();
    }

    // Everything of it gone from the page, told to nobody.
    function stop() {
      if (!visit) return;
      empty();
      visit = next = null;
      offered = failed = paused = false;
      canvas.width = canvas.height = 0;
      canvas.className = 'fg-path';
      progress.className = 'fg-progress';
      caption.className = 'fg-caption';
      tag.style.display = 'none';
      message.className = 'fg-message';
      offer.className = 'fg-offer';
      offer.textContent = '';
    }
    function leave(goOn) {
      var to = goOn === true ? next : null;
      stop();
      told.back(to);
    }

    return {
      // after: the visit offered at its end, or null.
      play: function (v, after) {
        stop();
        visit = v;
        next = after;
        canvas.width = PATH_W;
        canvas.height = PATH_H;
        drawCaption();
        startClip(0);
      },
      stop: stop,
      key: function (k) {
        if (k === KEY.back || k === KEY.backspace) leave();
        else if (failed) return true;
        else if (k === KEY.ok) { if (offered) leave(true); else pause(); }
        else if ((k === KEY.left || k === KEY.right) && !offered) skip(k === KEY.left ? -SKIP_S : SKIP_S);
        return true;
      }
    };
  }

  window.CameraReplay = { create: create, leadOf: leadOf, placeAt: placeAt, boxAt: boxAt, trailAt: trailAt };
})();
