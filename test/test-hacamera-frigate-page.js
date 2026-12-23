/*
 * test/test-hacamera-frigate-page.js - the keys and states of a camera watched
 * full screen where Home Assistant has Frigate: other cameras with Up and
 * Down, the visits and who with the arrows, a visit's video and the way back
 * from it, who is there now, the note about another camera, and the boxes.
 * Without Frigate, and on any other card, every key does what it did.
 */
var fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');

console.log('Running test-hacamera-frigate-page.js ...');
if (Number(process.versions.node.split('.')[0]) < 8) {
  // The page runs in the TV's browser, not on the server's node.
  console.log('test-hacamera-frigate-page.js: browser scripts skipped on legacy node');
} else {
  run();
}
console.log('ALL test-hacamera-frigate-page.js assertions passed!');

function run() {
  var assets = path.join(__dirname, '..', 'server', 'assets');
  var html = fs.readFileSync(path.join(assets, 'hacamera.html'), 'utf8');
  var inline = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));
  var scripts = ['hacamera-visits.js', 'hacamera-replay.js', 'hacamera-frigate.js'].map(function (f) {
    assert.ok(html.indexOf('<script src="/assets/' + f + '"></script>') !== -1, 'the page loads ' + f);
    return fs.readFileSync(path.join(assets, f), 'utf8');
  });
  var KEY = { left: 37, up: 38, right: 39, down: 40, ok: 13, back: 461 };
  // Midday, so that a visit an hour old is today's.
  var NOON = new Date(2030, 4, 15, 12, 0, 0).getTime();

  // As much of the DOM as the page touches.
  function Element(tag) {
    this.tag = tag; this.className = ''; this.style = {}; this.childNodes = []; this.attrs = {}; this.text = '';
    this.offsetLeft = 0; this.offsetWidth = 100;
  }
  Element.prototype = {
    appendChild: function (e) { this.childNodes.push(e); return e; },
    removeChild: function (e) { this.childNodes.splice(this.childNodes.indexOf(e), 1); },
    setAttribute: function (n, v) { this.attrs[n] = String(v); },
    getAttribute: function (n) { return n in this.attrs ? this.attrs[n] : null; },
    removeAttribute: function (n) { delete this.attrs[n]; },
    addEventListener: function () {},
    getContext: function () {
      var draws = this.draws = [];
      return new Proxy({}, { get: function (o, k) { return function () { draws.push([k].concat([].slice.call(arguments))); }; }, set: function () { return true; } });
    },
    play: function () { this.playing = true; }, pause: function () { this.playing = false; }, load: function () {}
  };
  Object.defineProperty(Element.prototype, 'src', {
    get: function () { return this.attrs.src || ''; }, set: function (v) { this.attrs.src = String(v); }
  });
  Object.defineProperty(Element.prototype, 'textContent', {
    get: function () { return this.text + this.childNodes.map(function (c) { return c.textContent; }).join('|'); },
    set: function (v) { this.childNodes = []; this.text = String(v); }
  });

  // The page with a card on it, the server's side answered by the test, and a clock the test moves.
  function open(card, about) {
    var p = { now: NOON, timers: [], asks: [], els: {}, keys: [], closed: false };
    function timer(every) {
      return function (fn, ms) {
        p.timers.push({ id: p.timers.length + 1, fn: fn, at: p.now + (ms || 0), every: every ? ms : 0 });
        return p.timers.length;
      };
    }
    function clear(id) { if (id && p.timers[id - 1]) p.timers[id - 1].fn = null; }
    function FakeDate(a, b, c, d) {
      return arguments.length > 1 ? new Date(a, b, c, d || 0) : new Date(a);
    }
    FakeDate.now = function () { return p.now; };
    function Request() {}
    Request.prototype = {
      open: function (method, url) { this.method = method; this.url = url; },
      setRequestHeader: function () {},
      abort: function () { this.aborted = true; },
      send: function (body) { this.body = body; p.asks.push(this); }
    };
    var win = { close: function () { p.closed = true; }, PalmSystem: null,
      URL: { createObjectURL: function () { return 'blob:one'; }, revokeObjectURL: function (u) { p.revoked = u; } } };
    var context = {
      document: {
        body: new Element('body'), createElement: function (tag) { return new Element(tag); },
        getElementById: function (id) { return p.els[id] || (p.els[id] = new Element(id)); },
        addEventListener: function (type, fn) { if (type === 'keydown') p.keys.push(fn); }
      },
      location: { search: '?token=abc' }, window: win, XMLHttpRequest: Request, Date: FakeDate,
      setTimeout: timer(false), setInterval: timer(true), clearTimeout: clear, clearInterval: clear,
      encodeURIComponent: encodeURIComponent, isFinite: isFinite, isNaN: isNaN, parseInt: parseInt,
      JSON: JSON, Math: Math, String: String, Number: Number, Object: Object, Array: Array
    };
    scripts.concat(inline).forEach(function (s) { vm.runInNewContext(s, context); });

    p.window = win;
    p.body = context.document.body;
    p.waiting = function (what) { return p.asks.filter(function (x) { return !x.answered && !x.aborted && x.url.indexOf('/api/hacamera/' + what) === 0; }); };
    p.answer = function (what, body) {
      var x = p.waiting(what)[0];
      assert.ok(x, 'the page asked ' + what);
      x.answered = true;
      x.responseText = JSON.stringify(body);
      x.onload();
      return x;
    };
    // Through the time given, each timer in its turn.
    p.wait = function (ms) {
      var end = p.now + ms;
      for (;;) {
        var next = p.timers.filter(function (t) { return t.fn && t.at <= end; }).sort(function (a, b) { return a.at - b.at; })[0];
        if (!next) break;
        p.now = Math.max(p.now, next.at);
        var fn = next.fn;
        if (next.every) next.at += next.every; else next.fn = null;
        fn();
      }
      p.now = end;
    };
    // Whether the page took the key.
    p.key = function (name) {
      var taken = false;
      p.keys.forEach(function (fn) { fn({ keyCode: KEY[name], preventDefault: function () { taken = true; } }); });
      return taken;
    };
    p.find = function (cls, from) {
      var found = [];
      (function walk(e) {
        if ((' ' + e.className + ' ').indexOf(' ' + cls + ' ') !== -1) found.push(e);
        e.childNodes.forEach(walk);
      })(from || p.els.card);
      return found;
    };
    p.one = function (cls) { var f = p.find(cls); assert.strictEqual(f.length, 1, 'one ' + cls + ', not ' + f.length); return f[0]; };
    p.up = function (cls) { return / on( |$)/.test(p.one(cls).className); };
    p.answer('current', { ok: true, card: card });
    if (about) p.answer('frigate/about', about);
    return p;
  }
  function card(extra) {
    var c = { seq: 1, id: 'habar', title: 'Yard', message: '', picture: true, position: 'top-right', size: 'full', watch: true, options: [], focus: 0, timeout: 600 };
    for (var k in extra) c[k] = extra[k];
    return c;
  }
  var ABOUT = { ok: true, cameras: 3, hour12: false, days: 14, boxes: false };
  function query(x) {
    var q = {};
    x.url.split('?')[1].split('&').forEach(function (part) { q[part.split('=')[0]] = decodeURIComponent(part.split('=')[1]); });
    return q;
  }
  // A visit so many minutes before noon.
  function visit(ago, name, extra) {
    var start = NOON / 1000 - ago * 60;
    var v = { id: 'v' + ago, picture: 'p' + ago, name: name, camera: 'Yard', kind: 'known', start: start, end: start + 20, text: name + ' came by.',
      clips: [{ id: 'c' + ago, start: start, end: start + 20, path: [[0.2, 0.5, start, 0.1, 0.2], [0.4, 0.5, start + 5, 0.1, 0.2], [0.6, 0.5, start + 10, 0.1, 0.4]] }] };
    for (var k in extra) v[k] = extra[k];
    return v;
  }
  function noDays(p, n) { for (var i = 0; i < n; i++) p.answer('frigate/visits', { ok: true, visits: [] }); }
  function chosen(p) { return p.one('chosen').textContent; }

  /* Without Frigate, and on other cards: as it was. */
  var plain = open(card(), { ok: false });
  assert.strictEqual(plain.one('frigate').className, 'frigate', 'nothing shows');
  ['left', 'up', 'right', 'down'].forEach(function (k) { plain.key(k); });
  assert.strictEqual(plain.waiting('frigate').length, 0, 'and nothing is asked');
  plain.key('ok');
  assert.strictEqual(plain.waiting('answer').length, 1, 'OK closes the card');
  plain.wait(20000);
  assert.strictEqual(plain.waiting('frigate/about').length, 0);
  [card({ size: 'large' }), card({ watch: false })].forEach(function (c) {
    assert.strictEqual(open(c).waiting('frigate').length, 0, 'only a camera watched full screen');
  });
  var away = open(card(), { ok: false, retry: true });
  away.wait(5000);
  away.answer('frigate/about', ABOUT);
  assert.ok(away.up('frigate'), 'there once Home Assistant is');
  console.log('  \u2713 without Frigate, and on other cards, the page is as it was');

  /* An arrow Frigate takes still brings back a name that was rested. */
  var rested = open(card({ video: false }), ABOUT);
  rested.els.cam.onload();   // the spinner down: the name may rest
  rested.wait(6000);
  assert.strictEqual(rested.body.className, 'on rest', 'left alone');
  assert.ok(rested.key('up'), 'Frigate takes it');
  assert.strictEqual(rested.body.className, 'on', 'and the name is back');
  console.log('  \u2713 an arrow Frigate takes brings the name back');

  /* Up and Down: another camera, in the same page. */
  var p = open(card(), ABOUT);
  assert.ok(p.up('fg-hint') && /Other cameras/.test(p.one('fg-hint').textContent), 'the keys are told');
  assert.ok(p.key('up'));
  p.key('up');
  assert.strictEqual(p.waiting('frigate/switch').length, 1, 'one at a time');
  // The old card is over on the server before the page has heard of the new one.
  p.wait(1000);
  p.answer('current', { ok: true, card: null });
  assert.strictEqual(p.waiting('frigate/switch')[0].method, 'POST');
  assert.deepEqual(JSON.parse(p.waiting('frigate/switch')[0].body), { token: 'abc', to: 'next' });
  p.answer('frigate/switch', { ok: true, token: 'def', card: card({ seq: 2, title: 'Drive' }) });
  assert.strictEqual(p.els.title.textContent, 'Drive');
  assert.ok(/token=def/.test(p.els.cam.src), 'its picture, with its own token');
  p.answer('frigate/about', ABOUT);
  p.key('down');
  assert.strictEqual(JSON.parse(p.waiting('frigate/switch')[0].body).to, 'previous');
  assert.strictEqual(p.closed, false);
  p = open(card(), { ok: true, cameras: 1, days: 14 });
  p.key('up');
  assert.strictEqual(p.waiting('frigate/switch').length, 0, 'one camera: nowhere to go');
  console.log('  \u2713 Up and Down go to the other cameras without closing the page');

  /* Left: the visits, the newest chosen; back a day at a time; away after 20 s. */
  p = open(card(), ABOUT);
  p.key('left');
  assert.ok(p.up('fg-visits') && !p.up('fg-hint'));
  var q = query(p.waiting('frigate/visits')[0]);
  assert.strictEqual(q.who, 'all');
  assert.strictEqual(+q.from, new Date(2030, 4, 15).getTime() / 1000, 'from midnight');
  assert.strictEqual(+q.to, new Date(2030, 4, 16).getTime() / 1000);
  var bo = visit(200, 'Bo'), unknown = visit(100, '', { kind: 'person', text: '' }), ada = visit(60, 'Ada');
  p.answer('frigate/visits', { ok: true, visits: [bo, unknown, ada] });
  assert.ok(/Ada/.test(chosen(p)) && /11:00/.test(chosen(p)));
  assert.strictEqual(p.one('fg-words').textContent, 'Ada came by.');
  assert.strictEqual(p.one('fg-day-name').textContent, 'Today');
  assert.strictEqual(p.find('fg-mark').length, 3);
  assert.strictEqual(+query(p.waiting('frigate/visits')[0]).to, +q.from, 'the day before is read ahead');
  p.answer('frigate/visits', { ok: true, visits: [1500, 1490, 1480, 1470].map(function (m) { return visit(m, 'Old'); }) });
  assert.ok(/Ada/.test(chosen(p)), 'the chosen one stays');
  assert.strictEqual(p.waiting('frigate/visits').length, 0, 'no further than needed');
  p.key('left');
  assert.ok(/Not recognised/.test(chosen(p)));
  p.key('left'); p.key('left');
  assert.ok(/Old/.test(chosen(p)));
  assert.strictEqual(p.one('fg-day-name').textContent, 'Yesterday', 'the bar goes to the day before');
  assert.strictEqual(p.find('fg-mark').length, 4);
  assert.ok(p.find('fg-tile').length <= 7, 'only the pictures on the strip');
  p.key('right');
  p.wait(19900);
  assert.ok(p.up('fg-visits'));
  p.wait(200);
  assert.ok(!p.up('fg-visits'), 'gone 20 s after the last key');
  assert.strictEqual(p.find('fg-tile').length, 0, 'its pictures too');
  p.key('right');
  p.answer('frigate/visits', { ok: true, visits: [ada] });
  assert.strictEqual(chosen(p), 'LIVE', 'Right begins at Live');
  p.key('ok');
  assert.ok(!p.up('fg-visits'), 'OK on Live is the live picture');
  p.key('left');
  p.key('back');
  assert.ok(!p.up('fg-visits') && p.waiting('answer').length === 0, 'Back: to live');
  p.key('back');
  assert.strictEqual(p.waiting('answer').length, 1, 'Back again closes');
  console.log('  \u2713 the visits: the newest first, back a day at a time, away after 20 s');

  /* Nobody for days, and an answer that fails. */
  p = open(card(), ABOUT);
  p.key('left');
  noDays(p, 14);
  assert.strictEqual(p.waiting('frigate/visits').length, 0, 'fourteen days and no more');
  assert.ok(/Nobody/.test(p.one('fg-words').textContent));
  p.key('back'); p.key('left');
  p.answer('frigate/visits', { ok: false });
  assert.ok(/could not be read/.test(p.one('fg-words').textContent));
  assert.strictEqual(p.waiting('frigate/visits').length, 0);
  console.log('  \u2713 no visits, or none to be had, is said');

  /* Who: a row above, on every camera. */
  p = open(card(), ABOUT);
  p.key('left');
  p.answer('frigate/visits', { ok: true, visits: [bo, unknown, ada, visit(50, 'Bo'), visit(40, 'Bo')] });
  p.answer('frigate/who', { ok: true, choices: [{ who: 'name:Ada', name: 'Ada' }, { who: 'kind:rabbit', name: 'Clover' }] });
  assert.deepEqual(p.find('fg-chip').map(function (c) { return c.textContent; }), ['Everyone', 'Ada', 'Clover']);
  p.key('up');
  p.key('right'); p.key('right');
  assert.ok(/ on/.test(p.find('fg-chip')[2].className));
  p.key('down'); p.key('ok');
  assert.strictEqual(p.els.vid.src, '', 'not one of the last choice\'s visits');
  p.wait(300);
  q = p.waiting('frigate/visits').map(query);
  assert.strictEqual(q[q.length - 1].who, 'kind:rabbit', 'read once, for the one stopped at');
  p.waiting('frigate/visits').slice(0, -1).forEach(function (x) { x.answered = true; });
  p.answer('frigate/visits', { ok: true, visits: [visit(30, 'Clover', { camera: 'Drive', kind: 'animal' })] });
  assert.ok(/Drive/.test(chosen(p)) && /Clover/.test(chosen(p)), 'with its camera\'s name');
  assert.strictEqual(p.find('fg-mark')[0].className, 'fg-mark animal');
  console.log('  \u2713 the choice of who');

  /* OK: the visit's video, the live stream stopped meanwhile. */
  p = open(card(), ABOUT);
  p.key('left');
  p.answer('frigate/visits', { ok: true, visits: [bo, ada] });
  p.key('left');
  assert.ok(/Bo/.test(chosen(p)));
  p.key('ok');
  var vid = p.els.vid;
  assert.ok(!p.up('fg-visits'));
  assert.strictEqual(p.els.cam.src, '', 'the live picture is stopped');
  assert.ok(/frigate\/video\?token=abc&id=c200$/.test(vid.src) && vid.playing);
  // The answer that would have started the live stream comes too late.
  p.answer('stream-types', { ok: true, types: ['hls', 'web_rtc'] });
  assert.strictEqual(p.waiting('webrtc').length + p.waiting('hls').length, 0, 'and starts nothing');
  vid.duration = Infinity; vid.currentTime = 4; vid.videoWidth = 1280; vid.videoHeight = 720;
  vid.onloadeddata();
  assert.strictEqual(vid.style.display, 'block');
  assert.ok(p.up('fg-caption') && /^Ada \u00b7 11:00\|Ada came by\.$|^Bo \u00b7 08:40\|Bo came by\.$/.test(p.one('fg-caption').textContent), p.one('fg-caption').textContent);
  assert.ok(p.one('fg-tag').textContent === 'Bo' && p.one('fg-tag').style.display === 'block', 'the box says who');
  assert.ok(/^REPLAY\s+Today 08:40:02$/.test(p.one('fg-badge').textContent), p.one('fg-badge').textContent);
  var around = p.one('fg-path').draws.filter(function (d) { return d[0] === 'strokeRect'; })[0];
  assert.deepEqual(around.slice(1).map(Math.round), [240, 162, 96, 108], 'the box is where they were 2.5 s into the visit');
  vid.currentTime = 6.5;
  p.one('fg-path').draws.length = 0;
  p.wait(100);
  assert.ok(p.one('fg-tag').style.display === 'none' && !p.one('fg-path').draws.some(function (d) { return d[0] === 'strokeRect' || d[0] === 'stroke'; }), 'after 4 s the picture is clear');
  // Skipping: within what the player can reach, else with the whole video taken.
  vid.seekable = { length: 1, start: function () { return 0; }, end: function () { return 60; } };
  p.key('right');
  assert.strictEqual(vid.currentTime, 11.5);
  vid.seekable = { length: 0 };
  p.key('left');
  assert.strictEqual(vid.currentTime, 11.5, 'not moved about in what cannot be');
  var whole = p.waiting('frigate/video')[0];
  whole.answered = true; whole.status = 200; whole.response = {};
  whole.onload();
  assert.strictEqual(vid.src, 'blob:one');
  vid.onloadeddata();
  assert.strictEqual(vid.currentTime, 6.5);
  p.key('ok');
  assert.ok(!vid.playing && /PAUSED/.test(p.one('fg-badge').textContent));
  p.key('ok');
  assert.ok(vid.playing);
  // Its end: the next newer one is offered, then played; after the newest, the visits.
  vid.onended();
  assert.ok(p.up('fg-offer') && /Next: Ada, 11:00/.test(p.one('fg-offer').textContent));
  p.key('ok');
  assert.ok(/id=c60$/.test(vid.src) && !p.up('fg-offer'));
  assert.strictEqual(p.revoked, 'blob:one', 'the video taken whole is let go');
  vid.onended();
  assert.ok(p.up('fg-visits') && /Ada/.test(chosen(p)), 'back to the visits, at the one played');
  assert.ok(!vid.getAttribute('src') && vid.style.display === 'none');
  assert.ok(/api\/hacamera\/stream\?/.test(p.els.cam.src), 'over the live picture, started again');
  p.key('ok');
  p.key('back');
  assert.ok(p.up('fg-visits') && !vid.getAttribute('src'), 'Back: from a video to the visits');
  p.key('back');
  assert.ok(!p.up('fg-visits') && p.waiting('answer').length === 0, 'to live');
  p.key('back');
  assert.strictEqual(p.waiting('answer').length, 1, 'closed');
  console.log('  \u2713 a visit\'s video: its time and path, pause, skipping, the next one, and Back');

  /* A video that will not play, or never starts; a card in place of a replay. */
  function playing() {
    p = open(card(), ABOUT);
    p.key('left');
    p.answer('frigate/visits', { ok: true, visits: [visit(60, 'Ada', { camera: 'Drive' })] });
    p.key('ok');
    return p;
  }
  playing().els.vid.onerror();
  assert.ok(p.up('fg-message') && /could not be played/.test(p.one('fg-message').textContent));
  assert.strictEqual(p.els.title.textContent, 'Drive', 'titled with the visit\'s camera');
  p.wait(3000);
  assert.ok(p.up('fg-visits') && !p.up('fg-message'));
  assert.strictEqual(p.els.title.textContent, 'Yard');
  playing().wait(15000);
  assert.ok(p.up('fg-message'), 'nothing for 15 s');
  playing().wait(1000);
  p.answer('current', { ok: true, card: card({ seq: 9, watch: false, title: 'Door' }) });
  assert.strictEqual(p.one('frigate').className, 'frigate', 'a doorbell\'s card takes the place of it all');
  assert.ok(!p.els.vid.getAttribute('src') && /hacamera\/stream\?/.test(p.els.cam.src));
  assert.strictEqual(p.els.title.textContent, 'Door');
  console.log('  \u2713 a video that fails says so and goes back; another card takes over');

  // Frigate's times behind the camera's recordings: the box a second further on.
  p = open(card(), ABOUT);
  p.key('left');
  p.answer('frigate/visits', { ok: true, visits: [visit(60, 'Ada', { delay: 1 })] });
  p.key('ok');
  vid = p.els.vid;
  vid.duration = Infinity; vid.currentTime = 3; vid.videoWidth = 1280; vid.videoHeight = 720;
  vid.onloadeddata();
  around = p.one('fg-path').draws.filter(function (d) { return d[0] === 'strokeRect'; })[0];
  assert.deepEqual(around.slice(1).map(Math.round), [240, 162, 96, 108]);

  // Several events: one video after another.
  p = open(card(), ABOUT);
  p.key('left');
  var two = visit(60, 'Ada');
  two.clips.push({ id: 'c59', start: two.end + 10, end: two.end + 30, path: [] });
  p.answer('frigate/visits', { ok: true, visits: [two] });
  p.key('ok');
  p.els.vid.onended();
  assert.ok(/id=c59$/.test(p.els.vid.src));
  p.els.vid.onended();
  assert.ok(p.up('fg-visits'));

  // Where the video starts: before its event, by what its length shows.
  var leadOf = p.window.CameraReplay.leadOf, clip = { start: 100, end: 120 };
  assert.strictEqual(leadOf(clip, Infinity), 1.5, 'not known yet');
  assert.strictEqual(leadOf(clip, 21), 1.5);
  assert.strictEqual(leadOf(clip, 30), 5, 'five before and after');
  assert.strictEqual(leadOf(clip, 12), 0, 'recordings missing');
  assert.strictEqual(leadOf({ start: 100, end: 120, cut: 119.5 }, 22), 2.5, 'told the exact end');
  assert.strictEqual(leadOf({ start: 100, end: 120, cut: 119.5 }, 10), 0, 'part of it missing');
  var boxAt = p.window.CameraReplay.boxAt, sized = [[0.2, 0.5, 100, 0.1, 0.2], [0.4, 0.5, 110, 0.1, 0.4]];
  function rounded(b) { return b && b.map(function (v) { return Math.round(v * 100) / 100; }); }
  assert.deepEqual(rounded(boxAt(sized, 105)), [0.25, 0.2, 0.1, 0.3], 'between two places, and two sizes');
  assert.deepEqual(rounded(boxAt(sized, 112)), [0.35, 0.1, 0.1, 0.4]);
  assert.ok(!boxAt(sized, 99) && !boxAt(sized, 114) && !boxAt([], 105), 'none before, once gone, or of no path');
  assert.ok(!boxAt([[0.2, 0.5, 100]], 100), 'none where Frigate gave no box');
  var trailAt = p.window.CameraReplay.trailAt, way = [[0, 0, 100], [0.5, 0, 110], [1, 0, 120]];
  assert.deepEqual(trailAt(way, 99), []);
  assert.deepEqual(trailAt(way, 114), [[0.3, 0, 106], [0.5, 0, 110], [0.7, 0, 114]], 'the last 8 s of the way');
  assert.deepEqual(trailAt(way, 140), [[1, 0, 132], [1, 0, 140]], 'then where they stayed');
  console.log('  \u2713 a visit of several events, and the path in step');

  /* Who is there now, and what happens elsewhere. */
  p = open(card(), ABOUT);
  p.answer('frigate/now', { ok: true, v: 2, here: [{ title: 'Ada', start: NOON / 1000 - 12 }, { title: '', start: NOON / 1000 - 130 }], note: null });
  assert.ok(/^Ada \u00b7 12 s\s+Not recognised \u00b7 2 min$/.test(p.one('fg-here').textContent), p.one('fg-here').textContent);
  p.wait(3000);
  assert.ok(/^Ada \u00b7 15 s/.test(p.one('fg-here').textContent), 'the seconds run');
  assert.strictEqual(query(p.waiting('frigate/now')[0]).v, '2', 'asked on from there');
  p.answer('frigate/now', { ok: true, v: 3, here: [], note: { id: 'n1', camera: 'Drive', name: '' } });
  assert.ok(!p.up('fg-here'));
  assert.ok(p.up('fg-note') && /Drive: person/.test(p.one('fg-note').textContent));
  assert.ok(/picture\?token=abc&id=n1$/.test(p.one('fg-note-picture').src));
  p.answer('frigate/now', { ok: true, v: 4, here: [], note: { id: 'n1', camera: 'Drive', name: 'Bo' } });
  assert.ok(/Drive: Bo/.test(p.one('fg-note').textContent), 'named once known');
  p.key('ok');
  assert.strictEqual(JSON.parse(p.waiting('frigate/switch')[0].body).to, 'n1', 'OK goes there');
  p.answer('frigate/switch', { ok: false });
  p.wait(10000);
  assert.ok(!p.up('fg-note'), 'gone after 10 s');
  p.answer('frigate/now', { ok: true, v: 5, here: [], note: { id: 'n1', camera: 'Drive', name: 'Bo' } });
  assert.ok(!p.up('fg-note'), 'and told once');
  p.key('ok');
  assert.strictEqual(p.waiting('answer').length, 1, 'without it OK does what it did');
  p = open(card(), ABOUT);
  p.key('left');
  p.answer('frigate/now', { ok: true, v: 3, here: [], note: { id: 'n1', camera: 'Drive', name: '' } });
  assert.ok(!p.up('fg-note'), 'not over the visits');
  console.log('  \u2713 who is there now, and a note about another camera');

  /* Boxes: only where asked for, and for the first 4 s. */
  function boxed(on, from) {
    p = open(card(), { ok: true, cameras: 1, days: 14, boxes: on });
    p.els.cam.naturalWidth = 1280; p.els.cam.naturalHeight = 960;
    p.answer('frigate/now', { ok: true, v: 2, here: [], note: null, boxes: [{ box: [0.5, 0.5, 0.75, 1], at: NOON / 1000, from: NOON / 1000 - from }] });
    return p.find('fg-box');
  }
  assert.strictEqual(boxed(false, 0).length, 0);
  assert.strictEqual(boxed(true, 4.5).length, 0, 'shown long enough, still told of or not');
  var s = boxed(true, 0.5)[0].style;
  assert.deepEqual([s.left, s.top, s.width, s.height], ['960px', '540px', '360px', '540px'], 'on a 4:3 picture in the middle of the screen');
  p.wait(3000);
  assert.strictEqual(p.find('fg-box').length, 1);
  p.wait(600);
  assert.strictEqual(p.find('fg-box').length, 0, 'gone after 4 s');
  console.log('  \u2713 boxes where asked for, for the first moments');
}
