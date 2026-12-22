/*
 * What Frigate knows, over a camera watched full screen (hacamera.html, from
 * lib/hafrigate.js): who is there now beside LIVE, the next camera with Up
 * and Down, a new visit on another camera, and boxes where the owner asked
 * for them. The visits (hacamera-visits.js) and their videos
 * (hacamera-replay.js) are brought up from here, one of the three at a time.
 *
 * Where the server says there is no Frigate, nothing here shows and every key
 * does what it did. Strict ES5: the TV's own browser runs it.
 */
(function () {
  var KEY = { left: 37, up: 38, right: 39, down: 40, ok: 13, back: 461, backspace: 8 };
  var AGAIN_MS = 5000;      // to ask again while Home Assistant is away
  var NOW_WAIT_MS = 15000;  // the server answers unchanged after 10 s
  var HINT_MS = 7000;
  var NOTE_MS = 10000;
  // Frigate tells of somebody who stands still every 5 s, and of the end at once.
  var BOX_OLD_S = 6;
  var MOST_HERE = 3;
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // The page's texts, in English until it is translated: a key, the text, {values}.
  function t(key, english, values) {
    return english.replace(/\{(\w+)\}/g, function (all, name) { return values && values[name] != null ? values[name] : all; });
  }
  function el(tag, className, parent) {
    var e = document.createElement(tag);
    e.className = className || '';
    if (parent) parent.appendChild(e);
    return e;
  }
  function two(n) { return (n < 10 ? '0' : '') + n; }
  function who(name) { return name || t('frigate.unknown', 'Not recognised'); }

  function clock(seconds, hour12, withSeconds) {
    var d = new Date(seconds * 1000), h = d.getHours();
    var text = (hour12 ? (h % 12 || 12) : two(h)) + ':' + two(d.getMinutes()) + (withSeconds ? ':' + two(d.getSeconds()) : '');
    return hour12 ? text + (h < 12 ? ' AM' : ' PM') : text;
  }
  // The day so many days ago, midnight to midnight here, which is 23 or 25 hours twice a year.
  function dayAgo(n) {
    var d = new Date(Date.now());
    return {
      from: new Date(d.getFullYear(), d.getMonth(), d.getDate() - n).getTime() / 1000,
      to: new Date(d.getFullYear(), d.getMonth(), d.getDate() - n + 1).getTime() / 1000
    };
  }
  function dayName(seconds) {
    if (seconds >= dayAgo(0).from) return t('frigate.today', 'Today');
    if (seconds >= dayAgo(1).from) return t('frigate.yesterday', 'Yesterday');
    var d = new Date(seconds * 1000);
    return DAYS[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()];
  }
  function forHowLong(seconds) {
    var s = Math.max(0, Math.floor(seconds));
    if (s < 60) return t('frigate.seconds', '{n} s', { n: s });
    if (s < 3600) return t('frigate.minutes', '{n} min', { n: Math.floor(s / 60) });
    return t('frigate.hours', '{n} h', { n: Math.floor(s / 3600) });
  }
  // Where a picture of this shape lies on the screen, whole and in its middle.
  function pictureOnScreen(w, h) {
    if (!(w > 0 && h > 0)) return { left: 0, top: 0, width: 1920, height: 1080 };
    var scale = Math.min(1920 / w, 1080 / h);
    return { left: (1920 - w * scale) / 2, top: (1080 - h * scale) / 2, width: w * scale, height: h * scale };
  }

  /*
   * host, the page: root (the card's element), video, token(), request(), stopLive(),
   * startLive(), pictureSize(), title(name) ('' for the camera's own), keepOpen()
   * and take(token, card), which goes on with another card.
   */
  function create(host) {
    var on = false, about = null, run = 0, mode = 'live', liveNow = false, switching = false;
    var version = 0, here = [], note = null, toldNote = '';
    var nowTimer = null, tick = null, hintTimer = null, noteTimer = null, boxTimer = null;
    var root = el('div', 'frigate', host.root);
    var boxLayer = el('div', 'fg-boxes', root);
    var line = el('div', 'fg-line', root);
    var badge = el('div', 'fg-badge', line);
    var hereText = el('div', 'fg-here', line);
    var hint = el('div', 'fg-hint', root);
    var noteBox = el('div', 'fg-note', root);

    // A question of this card's; an answer that comes after it is dropped.
    function ask(what, values, cb, timeoutMs) {
      var mine = run;
      var query = '?token=' + encodeURIComponent(host.token()) + '&t=' + Date.now();
      Object.keys(values || {}).forEach(function (k) { query += '&' + k + '=' + encodeURIComponent(values[k]); });
      host.request('GET', '/api/hacamera/frigate/' + what + query, null, function (j) { if (mine === run) cb(j); }, timeoutMs);
    }
    function fileUrl(what, id) {
      return '/api/hacamera/frigate/' + what + '?token=' + encodeURIComponent(host.token()) + '&id=' + encodeURIComponent(id);
    }
    var ui = {
      KEY: KEY, el: el, t: t, who: who, ask: ask, dayAgo: dayAgo, dayName: dayName, pictureOnScreen: pictureOnScreen,
      clock: function (seconds, withSeconds) { return clock(seconds, about && about.hour12, withSeconds); },
      days: function () { return about && about.days || 1; },
      pictureUrl: function (id) { return fileUrl('picture', id); },
      videoUrl: function (id) { return fileUrl('video', id); },
      setBadge: setBadge
    };
    var visits = window.CameraVisits.create(root, ui, { play: play, close: toLive });
    // Under everything of Frigate's and the card's title, where the live picture is.
    var clip = window.CameraClip && window.CameraClip.available() ? window.CameraClip.create(el('canvas', 'fg-clip', host.root)) : host.video;
    var replay = window.CameraReplay.create(root, clip, ui, { back: fromReplay });

    /* ---- LIVE, and who is there ---- */

    function setBadge(kind, text) {
      badge.className = 'fg-badge' + (kind ? ' on ' + kind : '');
      badge.textContent = text || '';
    }
    function drawLine() {
      if (mode === 'replay') return;
      setBadge(liveNow ? 'live' : '', t('frigate.live', 'LIVE'));
      var now = Date.now() / 1000;
      hereText.textContent = here.slice(0, MOST_HERE).map(function (h) {
        return who(h.title) + ' \u00b7 ' + forHowLong(now - h.start);
      }).join('     ') + (here.length > MOST_HERE ? '     +' + (here.length - MOST_HERE) : '');
      hereText.className = 'fg-here' + (here.length ? ' on' : '');
    }
    // The seconds run only while somebody is there to count them for.
    function keepTime() {
      clearInterval(tick);
      tick = null;
      drawLine();
      if (on && here.length && mode !== 'replay') tick = setInterval(drawLine, 1000);
    }
    function listen() {
      nowTimer = null;
      ask('now', { v: version }, function (j) {
        if (j && j.ended) return;
        if (!j || !j.ok) { nowTimer = setTimeout(listen, AGAIN_MS); return; }
        if (j.v !== version) {
          version = j.v;
          here = j.here || [];
          keepTime();
          tellNote(j.note);
          drawBoxes(j.boxes || []);
        }
        listen();
      }, NOW_WAIT_MS);
    }

    /* ---- A visit on another camera ---- */

    function tellNote(n) {
      if (!n) return;
      if (note && note.id === n.id) { note = n; return writeNote(); }
      if (toldNote === n.id) return;
      toldNote = n.id;
      if (mode !== 'live') return;
      note = n;
      noteBox.textContent = '';
      var img = el('img', 'fg-note-picture', noteBox);
      img.onerror = function () { img.style.display = 'none'; };
      img.src = ui.pictureUrl(n.id);
      el('div', 'fg-note-words', noteBox);
      writeNote();
      noteBox.className = 'fg-note on';
      hideHint();
      clearTimeout(noteTimer);
      noteTimer = setTimeout(hideNote, NOTE_MS);
    }
    function writeNote() {
      var words = noteBox.childNodes[1];
      if (!words) return;
      words.textContent = '';
      el('div', 'fg-note-title', words).textContent = t('frigate.elsewhere', '{camera}: {who}',
        { camera: note.camera, who: note.name || t('frigate.person', 'person') });
      el('div', 'fg-note-hint', words).textContent = t('frigate.hintGo', 'OK  Go there');
    }
    function hideNote() {
      clearTimeout(noteTimer);
      note = null;
      noteBox.className = 'fg-note';
      noteBox.textContent = '';
    }

    /* ---- Boxes ---- */

    function drawBoxes(list) {
      clearTimeout(boxTimer);
      boxLayer.textContent = '';
      if (!about || !about.boxes || mode === 'replay') return;
      var now = Date.now() / 1000, size = host.pictureSize(), at = pictureOnScreen(size.w, size.h), oldest = now;
      list = list.filter(function (b) { return now - b.at <= BOX_OLD_S; });
      list.forEach(function (b) {
        var s = el('div', 'fg-box', boxLayer).style;
        s.left = Math.round(at.left + b.box[0] * at.width) + 'px';
        s.top = Math.round(at.top + b.box[1] * at.height) + 'px';
        s.width = Math.round((b.box[2] - b.box[0]) * at.width) + 'px';
        s.height = Math.round((b.box[3] - b.box[1]) * at.height) + 'px';
        oldest = Math.min(oldest, b.at);
      });
      if (list.length) boxTimer = setTimeout(function () { drawBoxes(list); }, Math.max(50, (oldest + BOX_OLD_S - now) * 1000 + 20));
    }

    /* ---- What is up: the live picture, the visits, or a visit's video ---- */

    function showHint() {
      var parts = [t('frigate.hintVisits', '\u25c0 \u25b6  Visits')];
      if (about.cameras > 1) parts.push(t('frigate.hintCameras', '\u25b2 \u25bc  Other cameras'));
      parts.push(t('frigate.hintClose', 'Back  Close'));
      hint.textContent = parts.join('        ');
      hint.className = 'fg-hint on';
      clearTimeout(hintTimer);
      hintTimer = setTimeout(hideHint, HINT_MS);
    }
    function hideHint() {
      clearTimeout(hintTimer);
      hint.className = 'fg-hint';
    }
    function openVisits(back) {
      mode = 'visits';
      hideHint();
      hideNote();
      host.keepOpen();
      visits.open(back);
    }
    function toLive() {
      mode = 'live';
      visits.close();
    }
    function play(visit) {
      mode = 'replay';
      visits.hide();
      host.keepOpen();
      host.stopLive();
      drawBoxes([]);
      keepTime();
      hereText.className = 'fg-here';
      host.title(visit.camera);
      replay.play(visit, visits.newer(visit));
    }
    // From a visit's video: on to the next one, or back to the visits over the live picture.
    function fromReplay(next) {
      if (next) { visits.choose(next); return play(next); }
      mode = 'visits';
      host.title('');
      host.startLive();
      keepTime();
      visits.show();
    }

    function switchTo(to) {
      if (switching) return;
      switching = true;
      var mine = run;
      host.request('POST', '/api/hacamera/frigate/switch', { token: host.token(), to: to }, function (j) {
        switching = false;
        if (mine === run && j && j.ok && j.card) host.take(j.token, j.card);
      });
    }
    function liveKey(k) {
      if (k === KEY.left || k === KEY.right) openVisits(k === KEY.left);
      else if (k === KEY.ok && note) switchTo(note.id);
      else if (about.cameras > 1 && k === KEY.up) switchTo('next');
      else if (about.cameras > 1 && k === KEY.down) switchTo('previous');
      else return false;
      return true;
    }

    function begin() {
      ask('about', {}, function (j) {
        if (j && j.ok) {
          about = j;
          on = true;
          root.className = 'frigate on';
          keepTime();
          showHint();
          return listen();
        }
        if (!j || j.retry) nowTimer = setTimeout(begin, AGAIN_MS);
      }, NOW_WAIT_MS);
    }
    function stop() {
      run++;
      on = false;
      [nowTimer, hintTimer, noteTimer, boxTimer].forEach(clearTimeout);
      visits.close();
      replay.stop();
      mode = 'live';
      about = null;
      version = 0;
      here = [];
      toldNote = '';
      liveNow = false;
      keepTime();
      hideHint();
      hideNote();
      drawBoxes([]);
      root.className = 'frigate';
    }

    return {
      // A card goes up in the page; only one watched full screen has any of this.
      card: function (c) {
        stop();
        if (c && c.watch && c.size === 'full') begin();
      },
      // Whether the picture is moving video, which LIVE says.
      live: function (moving) {
        liveNow = moving;
        if (on) drawLine();
      },
      // Whether a switch is under way: the old card is over, the new one not here yet.
      switching: function () { return switching; },
      // True where the key was taken.
      key: function (k) {
        if (!on) return false;
        if (mode === 'visits') return visits.key(k);
        if (mode === 'replay') return replay.key(k);
        return liveKey(k);
      },
      stop: stop
    };
  }

  window.CameraFrigate = { create: create };
})();
