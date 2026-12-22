/*
 * test/test-hacamera-clip.js - a visit's video drawn from its file: what is
 * decoded and shown when, pausing, skipping from the keyframe before, its
 * end, and what makes it fail.
 */
var assert = require('assert');

console.log('Running test-hacamera-clip.js ...');
if (Number(process.versions.node.split('.')[0]) < 8) {
  // The page runs in the TV's browser, not on the server's node.
  console.log('test-hacamera-clip.js: browser scripts skipped on legacy node');
} else {
  run().then(function () { console.log('ALL test-hacamera-clip.js assertions passed!'); }, function (e) {
    console.error(e);
    process.exit(1);
  });
}

function settle() { return new Promise(function (r) { setImmediate(function () { setImmediate(r); }); }); }

// 10 pictures a second for 10 s, a whole one every 5 s, from a time that is not 0.
function samples() {
  var out = [];
  for (var i = 0; i < 100; i++) out.push({ key: i % 50 === 0, timestamp: 7e6 + i * 1e5, duration: 1e5, data: i });
  return out;
}

function world(opts) {
  var w = { now: 1000, raf: null, open: 0, shown: [], decoded: [], events: [] };
  function Decoder(cb) { w.decoder = this; this.cb = cb; this.state = 'unconfigured'; this.decodeQueueSize = 0; }
  Decoder.prototype = {
    configure: function () { this.state = 'configured'; },
    reset: function () { this.state = 'unconfigured'; },
    close: function () { this.state = 'closed'; },
    flush: function () { return Promise.resolve(); },
    decode: function (chunk) {
      w.decoded.push(chunk.data);
      w.open++;
      this.cb.output({ timestamp: chunk.timestamp, close: function () { w.open--; } });
    }
  };
  global.window = {
    AbortController: function () { this.abort = function () { w.aborted = true; }; },
    fetch: function () {
      var sent = false;
      return Promise.resolve({ ok: !opts.missing, body: { getReader: function () {
        return { cancel: function () {}, read: function () {
          var r = { done: sent, value: new Uint8Array(4) };
          sent = true;
          return Promise.resolve(r);
        } };
      } } });
    },
    VideoDecoder: Decoder,
    EncodedVideoChunk: function (o) { Object.assign(this, o); },
    requestAnimationFrame: function (fn) { w.raf = fn; return 1; },
    cancelAnimationFrame: function () { w.raf = null; },
    CameraLive: {
      available: function () { return true; },
      readInit: function () { return { codec: 'avc1', description: [], width: 2560, height: 1440 }; },
      readFragment: function () { return opts.samples || samples(); },
      decoderConfig: function (codec, description, cb) { cb(opts.unsupported ? null : { codec: codec }); },
      renderer: function () { return function (frame, cb) { w.shown.push(frame.timestamp); frame.close(); cb(true); }; }
    }
  };
  delete require.cache[require.resolve('../server/assets/hacamera-clip.js')];
  var clip = require('../server/assets/hacamera-clip.js');
  w.canvas = { style: {} };
  w.video = clip.create(w.canvas);
  ['onloadeddata', 'onended', 'onerror'].forEach(function (n) { w.video[n] = function () { w.events.push(n); }; });
  w.pass = function (ms) {
    for (var i = 0; i < ms; i += 20) { w.now += 20; if (w.raf) { var f = w.raf; w.raf = null; f(); } }
  };
  w.clip = clip;
  return w;
}

async function run() {
  var realNow = Date.now, w = world({});
  Date.now = function () { return w.now; };
  try {
    assert.ok(w.clip.available());
    var v = w.video;
    v.src = '/clip';
    v.play();
    assert.strictEqual(v.currentTime, 0);
    await settle();
    w.pass(40);
    assert.deepStrictEqual(w.events, ['onloadeddata']);
    assert.strictEqual(v.duration, 10);
    assert.deepStrictEqual([w.canvas.width, w.canvas.height, v.videoWidth], [1920, 1080, 2560], 'no larger than the screen');
    w.pass(2000);
    assert.ok(Math.abs(v.currentTime - 2) < 0.2, 'at the pace it was filmed: ' + v.currentTime);
    assert.ok(w.open <= 7, 'few pictures held: ' + w.open);
    console.log('  \u2713 plays at the pace it was filmed, a few pictures ahead');

    v.pause();
    var held = v.currentTime;
    w.pass(3000);
    assert.strictEqual(v.currentTime, held);
    v.play();
    w.pass(1000);
    assert.ok(Math.abs(v.currentTime - held - 1) < 0.25, 'goes on from there: ' + v.currentTime);
    console.log('  \u2713 pauses, and goes on from there');

    v.pause();
    w.decoded = []; w.shown = [];
    v.currentTime = 7;
    w.pass(200);
    assert.strictEqual(w.decoded[0], 50, 'decoded from the keyframe before');
    assert.deepStrictEqual(w.shown, [14e6], 'and only the picture asked for is shown, also while paused');
    assert.strictEqual(v.currentTime, 7);
    v.currentTime = 1;
    w.pass(40);
    assert.strictEqual(v.currentTime, 1, 'back as well');
    v.currentTime = 9;
    v.play();
    w.pass(900);
    assert.deepStrictEqual(w.events, ['onloadeddata'], 'not over before its last picture has been up');
    w.pass(400);
    assert.deepStrictEqual(w.events, ['onloadeddata', 'onended']);
    w.pass(400);
    assert.strictEqual(w.events.length, 2, 'said once');
    console.log('  \u2713 skips either way, and says once that it is over');

    v.removeAttribute('src');
    v.load();
    assert.ok(w.open === 0 && w.decoder.state === 'closed' && !w.raf, 'nothing is left running');
    console.log('  \u2713 lets go of everything');

    for (var bad of [{ missing: true }, { unsupported: true }, { samples: [] }]) {
      w = world(bad);
      w.video.src = '/clip';
      await settle();
      assert.deepStrictEqual(w.events, ['onerror'], JSON.stringify(bad));
    }
    w = world({});
    w.video.src = '/clip';
    w.video.removeAttribute('src');
    w.video.load();
    await settle();
    w.pass(100);
    assert.ok(w.aborted && !w.events.length, 'left while it loads: not heard of again');
    console.log('  \u2713 fails where there is nothing to play, and not once left');
  } finally { Date.now = realNow; delete global.window; }
}
