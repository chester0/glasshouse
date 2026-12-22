/**
 * test/test-hafrigate.js - What the camera page gets of Frigate, and above all
 * what it never gets: a camera that is not on the bar's list (a baby's room
 * here) is not asked for, named, shown or played on any route. Also the days,
 * the choices, who is there now, the note about another camera, a connection
 * that comes back, and a Home Assistant without Frigate.
 *
 * Strict ES5: runs on node 0.12.
 */
var assert = require('assert');
var frigate = require('../server/lib/hafrigate');
var haCamera = require('../server/lib/hacamera');

console.log('Running test-hafrigate.js ...');

var NOW = 1700000000;
var realNow = Date.now;
Date.now = function () { return NOW * 1000; };

var bar = { entities: [], listConfig: function () { return { entities: bar.entities, showHints: true }; } };
var LISTED = [
  { id: 'light.porch', label: 'Porch' },
  { id: 'camera.yard', label: 'Yard', open: 'full' },
  { id: 'camera.gate', label: '' },
  { id: 'camera.drive', label: 'Drive' }
];

// Home Assistant's side: what it was asked, and Frigate's events, the nursery's too.
var asked, events, sub, unsubscribed, relayed, refuse, honest;
function reset() {
  asked = []; events = []; sub = null; unsubscribed = []; relayed = []; refuse = ''; honest = true;
  bar.entities = LISTED.slice();
}
var ha = {
  configured: function () { return true; },
  read: function (id, cb) { cb({ ok: true, attributes: { friendly_name: id === 'camera.gate' ? 'Front gate' : 'Other' } }); },
  wsCommand: function (m, cb) {
    asked.push(m);
    if (refuse) return cb(refuse);
    var list = events.filter(function (e) {
      if (!honest) return true;
      return m.cameras.indexOf(e.camera) !== -1 && m.labels.indexOf(e.label) !== -1 &&
        (!m.sub_labels || m.sub_labels.indexOf(e.sub_label) !== -1) && e.start_time > m.after && e.start_time < m.before;
    }).sort(function (a, b) { return b.start_time - a.start_time; }).slice(0, m.limit);
    cb('', JSON.stringify(list));
  },
  wsSubscribe: function (m, onEvent, how) {
    asked.push(m);
    if (refuse) { onEvent({ type: 'error', message: refuse }); return function () {}; }
    sub = { send: function (ev) { onEvent(JSON.stringify(ev)); }, closed: function () { onEvent({ type: 'closed', message: 'gone' }); } };
    how.onReady();
    return function () { unsubscribed.push(how.unsubscribe(7)); };
  },
  relayFile: function (path, req, res) { relayed.push(path); res.writeHead(200); res.end('x'); }
};

haCamera.init({
  luna: function (uri, params, cb) { cb({ returnValue: true }); },
  haReady: function () { return true; },
  onEnd: function (token) { frigate.end(token); }
});

var made = 0;
function ev(at, camera, extra) {
  var e = { id: (NOW + at) + '.5-e' + (++made), camera: camera, label: 'person', sub_label: null,
    start_time: NOW + at, end_time: NOW + at + 10, has_clip: true, data: { score: 0.7 } };
  for (var k in extra) e[k] = extra[k];
  return e;
}

function start(config) {
  frigate.init({ haEntity: ha, bar: bar, camera: haCamera, config: config || {}, retryMs: 5, waitMs: 5 });
}
var realRandom = require('crypto').randomBytes;
var lastToken = '';
require('crypto').randomBytes = function (n) { var b = realRandom(n); lastToken = b.toString('hex'); return b; };
function watch(cam, size) {
  haCamera.watch('camera.' + cam, cam, size !== 'large', function () {});
  return lastToken;
}

function call(method, what, query, body, cb) {
  var res = { code: 0, writeHead: function (code) { res.code = code; }, end: function (b) { res.body = b; } };
  frigate.handle(frigate.PREFIX + what, query || {}, { method: method, headers: {} }, res, {
    send: function (r, code, text) { r.code = code; r.body = text; if (cb) cb(JSON.parse(text)); },
    readJsonBody: function (req, r, then) { then(body); }
  });
  return res;
}
function get(what, query) {
  var got = null;
  var res = call('GET', what, query, null, function (j) { got = j; });
  return got || res;
}
function post(what, body) { var got = null; call('POST', what, {}, body, function (j) { got = j; }); return got; }

/* A camera that is not listed: a baby's room. */
reset();
start({ frigateBoxes: true });
var baby = ev(-300, 'nursery', { sub_label: 'Robin', data: { score: 0.9, description: 'A baby sleeps.' } });
var ada = ev(-500, 'yard', { sub_label: 'Ada' });
events = [baby, ada, ev(-400, 'gate', { label: 'dog' })];
honest = false;   // Frigate answering with more than it was asked for
var token = watch('yard');
assert.strictEqual(get('about', { token: token }).ok, true);
var day = { token: token, from: NOW - 40000, to: NOW + 40000, who: 'all' };
function noNursery(what, j) {
  var text = JSON.stringify(j);
  ['nursery', 'Robin', 'baby', 'Nursery', baby.id].forEach(function (word) {
    assert.strictEqual(text.indexOf(word), -1, what + ' tells of ' + word + ': ' + text);
  });
}
noNursery('visits', get('visits', day));
var who = get('who', { token: token });
noNursery('who', who);
assert.deepEqual(who.choices, [{ who: 'name:Ada', name: 'Ada' }, { who: 'kind:dog', name: 'Dog' }]);
assert.strictEqual(get('visits', { token: token, from: day.from, to: day.to, who: 'name:Robin' }).ok, false, 'a name only that room had');
noNursery('a name on every camera', get('visits', { token: token, from: day.from, to: day.to, who: 'name:Ada' }));
asked.forEach(function (m) {
  if (m.type !== 'frigate/events/get') return;
  assert.ok(m.cameras.length > 0, 'every question names its cameras');
  m.cameras.forEach(function (c) { assert.ok(['yard', 'gate', 'drive'].indexOf(c) !== -1, 'asked for ' + c); });
});
function live(type, e, extra) {
  var after = { id: e.id, camera: e.camera, label: e.label, sub_label: e.sub_label ? [e.sub_label, 0.9] : null,
    start_time: e.start_time, end_time: type === 'end' ? NOW : null, false_positive: false,
    frame_time: NOW, box: [0.1, 0.1, 0.2, 0.2], path_data: [] };
  for (var k in extra) after[k] = extra[k];
  return { type: type, before: after, after: after };
}
var before = get('now', { token: token, v: -1 });
sub.send(live('new', ev(1, 'nursery', { sub_label: 'Robin' })));
sub.send(live('update', baby));
var mixed = live('update', ev(1, 'yard'));
mixed.before = live('new', baby).after;
sub.send(mixed);
var after = get('now', { token: token, v: -1 });
assert.deepEqual(after, before, 'nothing changed for the page, its boxes and note included');
noNursery('now', after);
// Its picture, video and live picture, by an event\'s id or the camera\'s own name.
assert.strictEqual(get('picture', { token: token, id: baby.id }).code, 404);
assert.strictEqual(get('video', { token: token, id: baby.id }).code, 404);
['nursery', 'camera.nursery', baby.id, 'constructor', ''].forEach(function (to) {
  assert.strictEqual(post('switch', { token: token, to: to }).ok, false, 'switched to ' + to);
});
assert.deepEqual(relayed, []);
// Nor may a card for it, however opened, ask anything.
var quietly = watch('nursery');
var count = asked.length;
['about', 'now', 'who', 'visits'].forEach(function (what) {
  assert.deepEqual(get(what, { token: quietly, from: day.from, to: day.to }), { ok: false });
});
assert.strictEqual(asked.length, count, 'Frigate was asked nothing for it');
console.log('  \u2713 a camera that is not on the list is never asked for, told of, shown, played or switched to');

// Taken off the list while its pictures are up: gone from then on.
reset(); start();
var gate = ev(-400, 'gate');
events = [gate];
token = watch('gate');
assert.strictEqual(get('visits', { token: token, from: day.from, to: day.to }).visits.length, 1);
get('picture', { token: token, id: gate.id });
get('video', { token: token, id: gate.id });
assert.deepEqual(relayed, ['/api/frigate/notifications/' + gate.id + '/thumbnail.jpg',
  '/api/frigate/notifications/' + gate.id + '/gate/clip.mp4']);
bar.entities = LISTED.filter(function (e) { return e.id !== 'camera.gate'; });
assert.strictEqual(get('picture', { token: token, id: gate.id }).code, 404);
assert.strictEqual(get('video', { token: token, id: gate.id }).code, 404);
assert.strictEqual(relayed.length, 2);
// While watching another one: its events were seen among everybody's.
reset(); start();
events = [ev(-400, 'gate', { sub_label: 'Ada' })];
token = watch('yard');
get('who', { token: token });
get('visits', { token: token, from: day.from, to: day.to, who: 'name:Ada' });
assert.strictEqual(get('picture', { token: token, id: events[0].id }).code, 200);
bar.entities = LISTED.filter(function (e) { return e.id !== 'camera.gate'; });
assert.strictEqual(get('about', { token: token }).ok, true);
assert.strictEqual(get('picture', { token: token, id: events[0].id }).code, 404);
assert.strictEqual(get('video', { token: token, id: events[0].id }).code, 404);
assert.strictEqual(post('switch', { token: token, to: events[0].id }).ok, false);
assert.deepEqual(get('visits', { token: token, from: day.from, to: day.to, who: 'name:Ada' }).visits, []);
console.log('  \u2713 a camera taken off the list is refused at once, its known events too');

// Ids: only those the page was given, and only as Frigate writes them.
reset(); start();
events = [ev(-400, 'yard')];
token = watch('yard');
[events[0].id, '../../../api/states', events[0].id + '/../x', '', undefined].forEach(function (id) {
  assert.strictEqual(get('picture', { token: token, id: id }).code, 404, 'not given yet, or no id: ' + id);
});
get('visits', { token: token, from: day.from, to: day.to });
assert.strictEqual(get('picture', { token: token, id: events[0].id }).code, 200);
assert.strictEqual(get('picture', { token: 'beef', id: events[0].id }).code, 404, 'with another token');
assert.strictEqual(call('GET', 'switch', {}).code, 405);
// A corner card and one from an automation have none of this.
assert.deepEqual(get('about', { token: watch('yard', 'large') }), { ok: false });
haCamera.show({ camera: 'camera.yard', size: 'full' }, function () {});
assert.deepEqual(get('about', { token: lastToken }), { ok: false });
console.log('  \u2713 ids and tokens that were not given are refused; other cards have none of this');

// A day: what began in it, one visit over midnight whole and in one day only.
reset(); start();
var midnight = NOW - 50000;
events = [ev(-50030, 'yard'), ev(-49990, 'yard'), ev(-49000, 'yard'), ev(-49000, 'gate'), ev(-60000, 'yard')];
token = watch('yard');
var today = get('visits', { token: token, from: midnight, to: midnight + 86400 }).visits;
var yesterday = get('visits', { token: token, from: midnight - 86400, to: midnight }).visits;
assert.deepEqual(today.map(function (v) { return v.start - NOW; }), [-49000], 'this camera only');
assert.deepEqual(yesterday.map(function (v) { return v.start - NOW; }), [-60000, -50030]);
assert.strictEqual(yesterday[1].end - NOW, -49980, 'whole, over midnight');
assert.strictEqual(yesterday[1].camera, 'Yard');
asked.forEach(function (m) {
  if (m.type === 'frigate/events/get') assert.ok(m.after % 1 === 0 && m.before % 1 === 0, 'whole seconds only');
});
[[NOW, NOW - 10], [0, 80000], [NOW - 20 * 86400, NOW - 19 * 86400], [NOW - 9 * 86400, NOW], [NaN, NOW]].forEach(function (r) {
  assert.strictEqual(get('visits', { token: token, from: r[0], to: r[1] }).ok, false, 'refused: ' + r);
});
// More events than one answer holds.
events = [];
for (var i = 0; i < 450; i++) events.push(ev(-49000 + i * 100, 'yard'));
asked = [];
assert.strictEqual(get('visits', { token: token, from: midnight, to: midnight + 86400 }).visits.length, 450);
assert.strictEqual(asked.length, 3);
refuse = 'no websocket connection to Home Assistant';
assert.strictEqual(get('visits', { token: token, from: midnight, to: midnight + 86400 }).ok, false);
console.log('  \u2713 a day at a time, in as many questions as it takes, a visit over midnight whole');

// The choices: names, then kinds, on every listed camera, the owner's names used.
reset(); start({ frigateNames: { rabbit: 'Clover', bad: 7 } });
events = [ev(-100, 'yard', { label: 'rabbit' }), ev(-90000, 'gate', { sub_label: 'Bo' }), ev(-300, 'drive', { sub_label: 'Ada' }),
  ev(-900, 'gate', { sub_label: 'Ada' }), ev(-20 * 86400, 'yard', { sub_label: 'Old' }), ev(-500, 'yard')];
token = watch('yard');
assert.strictEqual(get('visits', { token: token, from: day.from, to: day.to, who: 'name:Ada' }).ok, false, 'not before it was offered');
assert.deepEqual(get('who', { token: token }).choices, [{ who: 'name:Ada', name: 'Ada' }, { who: 'name:Bo', name: 'Bo' }, { who: 'kind:rabbit', name: 'Clover' }]);
asked = [];
get('who', { token: token });
assert.strictEqual(asked.length, 0, 'kept a while');
var adas = get('visits', { token: token, from: day.from, to: day.to, who: 'name:Ada' }).visits;
assert.deepEqual(adas.map(function (v) { return v.camera; }), ['Front gate', 'Drive'], 'on all listed cameras, by name');
var clover = get('visits', { token: token, from: day.from, to: day.to, who: 'kind:rabbit' }).visits;
assert.deepEqual(clover.map(function (v) { return [v.name, v.kind]; }), [['Clover', 'animal']]);
events.push(ev(-2000, 'gate', { label: 'dog', data: { score: 0.7, description: 'Rabbit. It sits.' } }));
clover = get('visits', { token: token, from: day.from, to: day.to, who: 'kind:rabbit' }).visits;
assert.deepEqual(clover.map(function (v) { return v.camera; }).sort(), ['Front gate', 'Yard'], 'one the description made a rabbit too');
events.pop();
var all = get('visits', { token: token, from: day.from, to: day.to }).visits;
assert.deepEqual(all.map(function (v) { return [v.name, v.kind]; }), [['', 'person'], ['Clover', 'animal']]);
console.log('  \u2713 the choices come from the last days\' events, on every listed camera');

// How far Frigate's times run behind each camera, and where a visit's video really ends.
reset(); start({ frigateDelays: { yard: 0.9 } });
events = [ev(-600, 'yard')];
token = watch('yard');
get('about', { token: token });
assert.strictEqual(get('visits', { token: token, from: NOW - 3600, to: NOW }).visits[0].delay, 0.9);
var askEvents = ha.wsCommand;
ha.wsCommand = function (m, cb) {
  asked.push(m);
  cb('', JSON.stringify([{ start_time: NOW - 595.75, end_time: NOW - 585.75 }]));
};
var seen = events[0].id, count = asked.length;
assert.deepEqual(get('cut', { token: token, id: seen, end: NOW - 590 }), { ok: true, cut: NOW - 590.75 });
assert.strictEqual(asked[count].camera, 'yard', 'asked of the camera it was on');
count = asked.length;
assert.strictEqual(get('cut', { token: token, id: 'never-offered', end: NOW - 590 }).ok, false);
assert.strictEqual(asked.length, count, 'nothing is asked for a visit the page was not given');
ha.wsCommand = askEvents;
console.log('  \u2713 the times a replay needs, for the visits it was given alone');

// Who is there now: those who came before, then as they come, are named and go.
reset(); start();
var sleeper = ev(-600, 'yard', { label: 'dog', end_time: null });
events = [sleeper, ev(-700, 'yard')];
token = watch('yard');
get('about', { token: token });
var state = get('now', { token: token, v: 0 });
assert.deepEqual(state.here, [{ title: 'Dog', start: NOW - 600 }]);
assert.strictEqual(state.boxes, undefined, 'no boxes unless asked for');
var visitor = ev(2, 'yard');
var told = null;
call('GET', 'now', { token: token, v: state.v }, null, function (j) { told = j; });
assert.strictEqual(told, null, 'waits for a change');
sub.send(live('new', visitor));
assert.deepEqual(told.here.map(function (h) { return h.title; }), ['Dog', ''], 'told at once');
visitor.sub_label = 'Ada';
sub.send(live('update', visitor));
sub.send(live('end', sleeper));
state = get('now', { token: token, v: 0 });
assert.deepEqual(state.here, [{ title: 'Ada', start: NOW + 2 }]);
sub.send(live('update', visitor));
sub.send(live('update', ev(3, 'yard', { label: 'car' })));
sub.send(live('new', ev(3, 'yard'), { false_positive: true }));
assert.strictEqual(get('now', { token: token, v: 0 }).v, state.v, 'nothing new, nothing told');
console.log('  \u2713 who is there now, from before the card and as it changes');

// Elsewhere: a new visit on another listed camera, once; OK goes there.
var g = ev(5, 'gate');
sub.send(live('new', ev(-50, 'gate')));
assert.strictEqual(get('now', { token: token, v: 0 }).note, null, 'one that was under way is not news');
NOW += 100;
sub.send(live('new', g));
state = get('now', { token: token, v: 0 });
assert.deepEqual(state.note, { id: g.id, camera: 'Front gate', name: '' });
assert.strictEqual(get('picture', { token: token, id: g.id }).code, 200, 'with its picture');
NOW += 30;
sub.send(live('new', ev(0, 'gate')));
assert.strictEqual(get('now', { token: token, v: 0 }).note.id, g.id, 'the same visit still');
g.sub_label = 'Bo';
sub.send(live('update', g));
assert.strictEqual(get('now', { token: token, v: 0 }).note.name, 'Bo', 'the name, once known');
unsubscribed = [];
var moved = post('switch', { token: token, to: g.id });
assert.strictEqual(moved.ok, true);
assert.ok(moved.token !== token && moved.card.title === 'Front gate' && moved.card.watch && moved.card.size === 'full');
assert.strictEqual(haCamera.cameraFor(moved.token), 'camera.gate');
assert.strictEqual(haCamera.cameraFor(token), '', 'the old card is over');
assert.deepEqual(unsubscribed, [{ type: 'frigate/events/unsubscribe', instance_id: 'frigate', subscription_id: 7 }]);
console.log('  \u2713 a new visit on another listed camera is told of once, and gone to');

// Next and previous, round the bar\'s list, its lights left out.
function go(to) { moved = post('switch', { token: moved.token, to: to }); return haCamera.cameraFor(moved.token); }
assert.strictEqual(go('next'), 'camera.drive');
assert.strictEqual(go('next'), 'camera.yard');
assert.strictEqual(go('previous'), 'camera.drive');
bar.entities = [{ id: 'camera.drive', label: 'Drive' }];
assert.strictEqual(post('switch', { token: moved.token, to: 'next' }).ok, false, 'one camera: nowhere to go');
unsubscribed = [];
haCamera.close();
assert.strictEqual(unsubscribed.length, 1, 'the subscription ends with the card');
console.log('  \u2713 next and previous go round the listed cameras, and closing ends the subscription');

// Boxes, in the picture\'s own measure, once the detection size shows.
reset(); start({ frigateBoxes: true });
token = watch('yard');
assert.strictEqual(get('about', { token: token }).boxes, true);
var boxed = ev(1, 'yard');
sub.send(live('new', boxed, { box: [100, 50, 300, 360], path_data: [[[0.3125, 1], NOW]] }));
var first = get('now', { token: token, v: 0 }).boxes;
assert.deepEqual([first.length, first[0].box, first[0].at], [1, [0.156, 0.139, 0.469, 1], NOW]);
sub.send(live('update', boxed, { frame_time: NOW + 5, box: [100, 50, 300, 360], path_data: [[[0.3125, 1], NOW]] }));
var later = get('now', { token: token, v: 0 }).boxes[0];
assert.ok(later.at === NOW + 5 && later.from === first[0].from, 'the page is told since when it has the box');
sub.send(live('end', boxed));
assert.deepEqual(get('now', { token: token, v: 0 }).boxes, []);
console.log('  \u2713 boxes only where the config asks for them');

// The server's route: from the TV itself only.
reset(); start();
events = [];
token = watch('yard');
var routes = require('../server/lib/routes-apps');
var fromTV = false, sent = null;
routes.init({ NOT_HANDLED: {}, haCameraModule: haCamera, haEntityModule: ha, haFrigateModule: frigate,
  fromTV: function () { return fromTV; }, send: function (r, code, text) { sent = { code: code, body: JSON.parse(text) }; } });
function route() {
  routes.handleAppsAndOverlaysRoute({ method: 'GET', headers: {} }, {}, { query: { token: token } }, frigate.PREFIX + 'about');
  return sent;
}
assert.strictEqual(route().code, 403);
fromTV = true;
assert.strictEqual(route().body.ok, true);
routes.init({ haFrigateModule: null });
console.log('  \u2713 the route answers the TV\'s own page only');

// No Frigate in Home Assistant: nothing, and it is not asked again.
reset(); start();
refuse = 'Unknown command.';
token = watch('yard');
assert.deepEqual(get('about', { token: token }), { ok: false });
assert.deepEqual(get('about', { token: token }), { ok: false });
assert.strictEqual(asked.length, 1);

// The connection to Home Assistant down as the card opens, and lost while it is up.
reset(); start();
refuse = 'no websocket connection to Home Assistant';
token = watch('yard');
assert.strictEqual(get('about', { token: token }).retry, true, 'to be asked again');
refuse = '';
events = [ev(-60, 'yard', { sub_label: 'Ada', end_time: null })];
var waitFor = require('./wait-for').waitFor;
Date.now = realNow;
waitFor(function () { return get('about', { token: token }).ok; }, function () {
  assert.strictEqual(get('now', { token: token, v: 0 }).here.length, 0, 'real time is years on: nothing of the last hour');
  var first = sub;
  sub.closed();
  waitFor(function () { return sub !== first; }, function () {
    assert.strictEqual(get('about', { token: token }).ok, true, 'subscribed again');
    // Unchanged, the page is answered after the wait; ended, it is told so.
    var v = get('now', { token: token, v: -1 }).v, last = null;
    call('GET', 'now', { token: token, v: v }, null, function (j) { last = j; });
    waitFor(function () { return !!last; }, function () {
      assert.strictEqual(last.v, v);
      call('GET', 'now', { token: token, v: v }, null, function (j) { last = j; });
      haCamera.close();
      assert.deepEqual(last, { ok: false, ended: true });
      console.log('  \u2713 without Frigate nothing is offered; a lost connection is taken up again');
      console.log('\nALL test-hafrigate.js assertions passed!\n');
    }, 'the wait to end');
  }, 'a new subscription');
}, 'the connection back');
