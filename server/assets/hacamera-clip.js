/*
 * A visit's video decoded with WebCodecs and drawn on a canvas, for
 * hacamera-replay.js: the TV's own <video> plays it (OLED55G26LA, webOS 10.3)
 * and shows nothing but black in the card's overlay window. It stands in for
 * a <video> with the few members the replay uses. Its reading, decoder
 * settings and drawing are the live picture's (hacamera-live.js).
 *
 * Frigate sends a fragmented MP4 of some hundred kilobytes a second, taken
 * whole before it plays; of one too large for the TV's memory, the beginning.
 * Strict ES5: the TV's own browser runs it.
 */
/** @param {any} root */
(function (root) {
  'use strict';

  var MAX_BYTES = 48 * 1024 * 1024;
  // Pictures decoded ahead: a 1080p one takes 3 MB.
  var AHEAD = 6;
  // A picture this late puts the clock back to it: slower, not stuck.
  var BEHIND_US = 500000;

  function live() { return root.CameraLive; }

  // The whole of url, or its first MAX_BYTES: done(bytes or null). Returns what stops it.
  function take(url, done) {
    var stopper = new root.AbortController(), parts = [], size = 0;
    function whole() {
      var bytes = new Uint8Array(size), at = 0;
      parts.forEach(function (p) { bytes.set(p, at); at += p.length; });
      done(bytes);
    }
    root.fetch(url, { signal: stopper.signal }).then(function (r) {
      if (!r.ok || !r.body) return done(null);
      var reader = r.body.getReader();
      function more(x) {
        if (x.done) return whole();
        parts.push(x.value);
        size += x.value.length;
        if (size < MAX_BYTES) return reader.read().then(more);
        reader.cancel();
        whole();
      }
      return reader.read().then(more);
    }).then(null, function () { done(null); });
    return function () { stopper.abort(); };
  }

  // The last sample to start decoding from, to show the picture at time.
  function keyBefore(samples, time) {
    var key = 0;
    for (var i = 0; i < samples.length && samples[i].timestamp <= time; i++) if (samples[i].key) key = i;
    return key;
  }

  function create(canvas) {
    var url = '', run = 0, stopTaking = null, raf = null;
    var samples = [], config = null, decoder = null, render = null, start = 0, end = 0;
    var next = 0, flushed = false, frames = [], from = 0, clock = null, shown = 0;
    var playing = false, drawing = false, wanted = true, ready = false, over = false;

    var video = {
      style: canvas.style, duration: NaN, videoWidth: 0, videoHeight: 0,
      onloadeddata: null, onended: null, onerror: null,
      play: function () { playing = true; clock = null; },
      pause: function () { playing = false; },
      load: function () { if (!url) stop(); },
      getAttribute: function (n) { return n === 'src' && url ? url : null; },
      removeAttribute: function (n) { if (n === 'src') url = ''; }
    };
    Object.defineProperty(video, 'src', { get: function () { return url; }, set: function (u) { open(String(u)); } });
    Object.defineProperty(video, 'currentTime', {
      get: function () { return ready ? Math.max(0, shown - start) / 1e6 : 0; },
      set: function (s) { if (ready) seek(start + Math.max(0, s) * 1e6); }
    });
    Object.defineProperty(video, 'seekable', {
      get: function () {
        return { length: ready ? 1 : 0, start: function () { return 0; }, end: function () { return video.duration; } };
      }
    });

    function dropFrames() { while (frames.length) frames.shift().close(); }
    function stop() {
      run++;
      if (stopTaking) stopTaking();
      stopTaking = null;
      if (raf) root.cancelAnimationFrame(raf);
      raf = null;
      dropFrames();
      if (decoder && decoder.state !== 'closed') decoder.close();
      decoder = config = clock = null;
      samples = [];
      playing = drawing = ready = false;
      video.duration = NaN;
      video.videoWidth = video.videoHeight = 0;
    }
    function fail() {
      stop();
      if (video.onerror) video.onerror();
    }

    function open(u) {
      stop();
      url = u;
      var mine = run;
      stopTaking = take(u, function (bytes) {
        if (mine !== run) return;
        stopTaking = null;
        var init = bytes && live().readInit(bytes);
        samples = init ? live().readFragment(bytes, init) : [];
        while (samples.length && !samples[0].key) samples.shift();
        if (!samples.length) return fail();
        live().decoderConfig(init.codec, init.description, function (c) {
          if (mine !== run) return;
          if (!c) return fail();
          config = c;
          begin(init);
        });
      });
    }
    function begin(init) {
      var last = samples[samples.length - 1], scale = Math.min(1, 1920 / init.width, 1080 / init.height), mine = run;
      start = samples[0].timestamp;
      end = last.timestamp + last.duration;
      video.duration = (end - start) / 1e6;
      video.videoWidth = init.width;
      video.videoHeight = init.height;
      canvas.width = Math.round(init.width * scale);
      canvas.height = Math.round(init.height * scale);
      render = live().renderer(canvas);
      decoder = new root.VideoDecoder({
        output: function (frame) {
          if (mine !== run || frame.timestamp < from) return frame.close();
          frames.push(frame);
        },
        error: function () { if (mine === run) fail(); }
      });
      seek(start);
      tick();
    }
    function seek(time) {
      dropFrames();
      try {
        decoder.reset();
        decoder.configure(config);
      } catch (e) { return fail(); }
      next = keyBefore(samples, time);
      // The picture on screen at that time began before it.
      from = samples[next].timestamp;
      for (var i = next; i < samples.length && samples[i].timestamp <= time; i++) from = Math.max(from, samples[i].timestamp);
      shown = from;
      clock = null;
      flushed = over = false;
      wanted = true;
    }
    function feed() {
      while (next < samples.length && frames.length < AHEAD && decoder.decodeQueueSize < AHEAD) {
        var s = samples[next++];
        decoder.decode(new root.EncodedVideoChunk({
          type: s.key ? 'key' : 'delta', timestamp: s.timestamp, duration: s.duration, data: s.data
        }));
      }
      if (next < samples.length || flushed) return;
      flushed = true;
      // Refused when a skip cuts it short.
      decoder.flush().then(null, function () {});
    }
    // The picture due now; the first after a skip also while paused.
    function due(now) {
      if (!frames.length) return null;
      if (wanted) return frames.shift();
      if (!playing) return null;
      if (!clock || clock.ts + (now - clock.wall) * 1000 - frames[0].timestamp > BEHIND_US) {
        clock = { wall: now, ts: clock ? frames[0].timestamp : shown };
      }
      var time = clock.ts + (now - clock.wall) * 1000, show = null;
      while (frames.length && frames[0].timestamp <= time) {
        if (show) show.close();
        show = frames.shift();
      }
      return show;
    }
    function tick() {
      var mine = run, now = Date.now();
      try { feed(); } catch (e) { return fail(); }
      var frame = drawing ? null : due(now);
      if (frame) {
        drawing = true;
        wanted = false;
        shown = frame.timestamp;
        render(frame, function (ok) {
          if (mine !== run) return;
          drawing = false;
          if (!ok) return fail();
          if (ready) return;
          ready = true;
          if (video.onloadeddata) video.onloadeddata();
        });
      } else if (ready && playing && !over && !drawing && !frames.length && clock && next >= samples.length &&
          clock.ts + (now - clock.wall) * 1000 >= end) {
        over = true;
        shown = end;
        if (video.onended) video.onended();
      }
      if (mine === run) raf = root.requestAnimationFrame(tick);
    }
    return video;
  }

  var api = {
    available: function () { return !!(live() && live().available() && root.fetch && root.AbortController); },
    create: create,
    keyBefore: keyBefore
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CameraClip = api;
})(/** @type {any} */ (typeof window !== 'undefined' ? window : this));
