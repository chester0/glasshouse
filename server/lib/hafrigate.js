/*
 * lib/hafrigate.js - what Frigate knows, for a camera watched full screen
 *
 * Where Home Assistant has the Frigate integration, the camera page
 * (assets/hacamera.html, a card lib/hacamera.js's watch() opened full screen)
 * shows who is there now, the visits of the last days with their pictures and
 * videos, and what happens on another camera. All of it is asked over the
 * connection lib/haentity.js already has; the page gets it from
 * /api/hacamera/frigate/ with its card's token.
 *
 * Only cameras on the Home Assistant bar's own list exist here. Frigate may
 * have others, a baby's room among them, that must never reach the screen:
 *  - every question names the listed cameras, and answers are filtered again;
 *  - the subscription tells of every camera, so its events are filtered first;
 *  - the page never names a camera. It names an event, and only one it was
 *    given is known, with the camera it came from, looked up in the list again
 *    each time.
 *
 * A session lasts as long as its card. Strict ES5: runs on node 0.12.
 */
var visits = require('./frigate-visits');

var INSTANCE = 'frigate';
var PREFIX = '/api/hacamera/frigate/';
var CAMERA = /^camera\.([a-z0-9_]+)$/;
// The most events asked for at once, and how often for one stretch of time.
var PAGE_EVENTS = 200, MAX_PAGES = 20;
var DAY_S = 86400, DAYS = 14;
// Asked for around a day too, so that a visit over midnight stays one.
var MARGIN_S = 3600;
// An event of this camera and kind so soon after the last one is the same visit.
var SAME_VISIT_S = 60;
var CHOICES_MS = 10 * 60 * 1000;
// Events not over yet that began in this time are read as a camera opens.
var STILL_THERE_S = 3600;

/** @type {typeof import('./haentity') | null} */
var ha = null;
/** @type {typeof import('./habar') | null} */
var bar = null;
/** @type {typeof import('./hacamera') | null} */
var camera = null;
var config = {};
var hour12Fn = function () { return false; };
var retryMs = 5000, waitMs = 10000;

var session = null;
var choices = { key: '', at: 0, list: [], waiting: null };
var friendly = {};   // entity: Home Assistant's name for it
var sizes = {};      // camera: the picture Frigate detects in

// The listed cameras, in the bar's order: { entity, cam, name }.
function listed() {
  var out = [];
  bar.listConfig().entities.forEach(function (e) {
    var m = CAMERA.exec(e.id);
    if (m) out.push({ entity: e.id, cam: m[1], name: e.label || friendly[e.id] || visits.titleOf(m[1], '', null) });
  });
  return out;
}
function listedNames() { return listed().map(function (c) { return c.cam; }); }
function find(list, cam) { return list.filter(function (c) { return c.cam === cam; })[0] || null; }

// The owner's names for kinds (frigateNames), the usable ones.
function kindNames() {
  var raw = config.frigateNames, out = {};
  if (!raw || typeof raw !== 'object') return out;
  Object.keys(raw).forEach(function (label) {
    var name = visits.nameIn(raw[label]);
    if (/^[a-z0-9_ -]{1,40}$/.test(label) && name) out[label] = name;
  });
  return out;
}

function nowS() { return Date.now() / 1000; }

/*
 * Frigate's events between two times, as pages of at most PAGE_EVENTS, the
 * newest first: onEvents(events) for each, then done(why). query: cameras,
 * labels and what else narrows it.
 */
function fetchEvents(query, after, before, onEvents, done) {
  var pages = 0, seen = {};
  function ask(until) {
    // Home Assistant takes whole seconds only.
    var message = { type: 'frigate/events/get', instance_id: INSTANCE, after: Math.floor(after), before: Math.ceil(until), limit: PAGE_EVENTS };
    Object.keys(query).forEach(function (k) { message[k] = query[k]; });
    if (!message.cameras.length) return done('');
    ha.wsCommand(message, function (err, answer) {
      if (err) return done(err);
      var raw = visits.parseJson(answer), oldest = until, fresh = 0;
      if (!Array.isArray(raw)) return done('Frigate gave no list of events');
      var full = raw.length >= PAGE_EVENTS;
      raw = raw.filter(function (e) {
        if (!e || seen[e.id]) return false;
        seen[e.id] = true;
        fresh++;
        if (typeof e.start_time === 'number') oldest = Math.min(oldest, e.start_time);
        return true;
      });
      onEvents(visits.readEvents(raw, listedNames().filter(function (c) { return query.cameras.indexOf(c) !== -1; }), kindNames()));
      if (full && fresh && ++pages < MAX_PAGES) return ask(oldest);
      done('');
    });
  }
  ask(before);
}

/* ---- A card's session ---- */

function bump(s) {
  s.v++;
  var waiting = s.waiting;
  s.waiting = [];
  waiting.forEach(function (f) { f(); });
}
function settle(s, answer) {
  var asking = s.asking;
  s.asking = [];
  asking.forEach(function (f) { f(answer); });
}

function learnNames() {
  listed().forEach(function (c) {
    if (friendly[c.entity]) return;
    ha.read(c.entity, function (r) {
      var name = r && r.ok && r.attributes && r.attributes.friendly_name;
      if (typeof name === 'string' && name) friendly[c.entity] = name;
    });
  });
}

// The session of the token's card, begun with the first question; null for a
// card that is not a listed camera watched full screen.
function sessionFor(token) {
  if (!ha || !bar || !camera || !ha.configured() || !camera.watchingFull(token)) return null;
  var m = CAMERA.exec(camera.cameraFor(token));
  if (!m || !find(listed(), m[1])) return null;
  if (session && session.token === token) return session;
  if (session) end(session.token);
  session = {
    token: token, cam: m[1], began: nowS(), known: {}, here: {}, left: {}, note: null, noted: {}, boxes: {},
    v: 1, waiting: [], asking: [], up: false, absent: false, stop: null, timer: null
  };
  learnNames();
  subscribe(session);
  return session;
}

// The card is over: Frigate is no longer listened to.
function end(token) {
  var s = session;
  if (!s || s.token !== token) return;
  session = null;
  clearTimeout(s.timer);
  if (s.stop) s.stop();
  settle(s, { ok: false });
  bump(s);
}

function subscribe(s) {
  s.timer = null;
  s.stop = ha.wsSubscribe({ type: 'frigate/events/subscribe', instance_id: INSTANCE }, function (ev) {
    if (session !== s) return;
    if (ev && (ev.type === 'error' || ev.type === 'closed') && !ev.after) return lost(s, ev);
    var message = visits.parseJson(ev);
    if (message && message.after) onMessage(s, message);
  }, {
    unsubscribe: function (id) { return { type: 'frigate/events/unsubscribe', instance_id: INSTANCE, subscription_id: id }; },
    onReady: function () {
      if (session !== s) return;
      s.up = true;
      settle(s, about(s));
      readWhoIsThere(s);
    }
  });
}

// Refused, or the connection went. Without Frigate in Home Assistant there is
// nothing to wait for; otherwise it is asked again until the card ends.
function lost(s, ev) {
  s.up = false;
  s.here = {};
  s.boxes = {};
  if (ev.type === 'error' && /unknown/i.test(String(ev.message))) s.absent = true;
  settle(s, { ok: false, retry: !s.absent });
  bump(s);
  if (s.absent) return;
  clearTimeout(s.timer);
  s.timer = setTimeout(function () { if (session === s) subscribe(s); }, retryMs);
  if (s.timer.unref) s.timer.unref();
}

function about(s) {
  return { ok: true, cameras: listed().length, hour12: !!hour12Fn(), days: DAYS, boxes: config.frigateBoxes === true };
}

/* ---- Who is there now, and what happens elsewhere ---- */

// The subscription tells only of changes: who came before the card did is read once.
function readWhoIsThere(s) {
  var now = nowS();
  fetchEvents({ cameras: [s.cam], labels: visits.kinds(kindNames()) }, now - STILL_THERE_S, now + 60, function (events) {
    if (session !== s) return;
    events.forEach(function (e) {
      if (!e.end && !s.here[e.id] && !s.left[e.id]) s.here[e.id] = { title: visits.titleOf(e.label, e.name, kindNames()), start: e.start };
    });
    bump(s);
  }, function () {});
}

function onMessage(s, message) {
  var after = message.after, before = message.before;
  var cams = listed();
  var from = find(cams, after.camera);
  if (!from || (before && !find(cams, before.camera))) return;
  if (!visits.isId(after.id) || visits.kinds(kindNames()).indexOf(after.label) === -1) return;
  if (after.false_positive === true || typeof after.start_time !== 'number') return;
  var over = message.type === 'end' || typeof after.end_time === 'number';
  if (after.camera === s.cam) return onHere(s, after, over);
  onElsewhere(s, after, from, over);
}

function onHere(s, after, over) {
  var was = JSON.stringify([s.here[after.id], s.boxes[after.id]]);
  if (over) {
    s.left[after.id] = true;
    delete s.here[after.id];
    delete s.boxes[after.id];
  } else {
    s.here[after.id] = { title: visits.titleOf(after.label, visits.nameIn(after.sub_label), kindNames()), start: after.start_time };
    if (config.frigateBoxes === true) keepBox(s, after);
  }
  if (JSON.stringify([s.here[after.id], s.boxes[after.id]]) !== was) bump(s);
}

function keepBox(s, after) {
  sizes[s.cam] = visits.detectSize(after) || sizes[s.cam];
  var box = visits.readBox(after, sizes[s.cam]);
  // from: when this screen first had it, since the box shows for the first moments only.
  if (box) s.boxes[after.id] = { box: box, at: after.frame_time, from: (s.boxes[after.id] || {}).from || nowS() };
}

// A visit that began while watching, told of once; a name that comes later is added.
function onElsewhere(s, after, from, over) {
  var kind = after.camera + ' ' + after.label;
  var last = s.noted[kind] || 0;
  s.noted[kind] = nowS();
  var name = visits.titleOf(after.label, visits.nameIn(after.sub_label), kindNames());
  if (s.note && s.note.id === after.id) {
    if (s.note.name === name) return;
    s.note.name = name;
    return bump(s);
  }
  if (over || after.start_time < s.began || nowS() - last < SAME_VISIT_S) return;
  s.known[after.id] = after.camera;
  s.note = { id: after.id, camera: from.name, name: name };
  bump(s);
}

function here(s) {
  return Object.keys(s.here).map(function (id) { return s.here[id]; }).sort(function (a, b) { return a.start - b.start; });
}
function boxes(s) { return Object.keys(s.boxes).map(function (id) { return s.boxes[id]; }); }

// What the page shows over the live picture: at once where v is not its
// version, else with the next change, or after waitMs unchanged.
function now(s, v, answer) {
  var done = false;
  function tell() {
    if (done) return;
    done = true;
    clearTimeout(timer);
    if (session !== s) return answer({ ok: false, ended: true });
    var out = { ok: true, v: s.v, here: here(s), note: s.note };
    if (config.frigateBoxes === true) out.boxes = boxes(s);
    answer(out);
  }
  var timer = null;
  if (String(s.v) !== String(v)) return tell();
  timer = setTimeout(tell, waitMs);
  s.waiting.push(tell);
}

/* ---- The visits ---- */

// What the who row's choice asks Frigate for, or null for one not offered.
// Everyone is this camera's; a name or a kind is looked for on all of them.
function queryFor(s, who) {
  var all = { cameras: [s.cam], labels: visits.kinds(kindNames()), has_clip: true };
  if (!who || who === 'all') return all;
  if (!choices.list.some(function (c) { return c.who === who; })) return null;
  all.cameras = listedNames();
  if (who.indexOf('name:') === 0) all.sub_labels = [who.slice(5)];
  // Every kind is asked for: a description may have made a dog a rabbit.
  else all.kind = who.slice(5);
  return all;
}

// The visits that began from one time to another, a day of the page's own.
function visitsBetween(s, who, from, to, answer) {
  var query = queryFor(s, who);
  if (!query || !(from > 0 && to > from && to - from <= DAY_S + 2 * 3600) || from < nowS() - (DAYS + 2) * DAY_S) {
    return answer({ ok: false, error: 'not a day or choice to look at' });
  }
  var events = [], kind = query.kind;
  delete query.kind;
  fetchEvents(query, from - MARGIN_S, to + MARGIN_S, function (more) { events = events.concat(more); }, function (err) {
    if (err) return answer({ ok: false, error: err });
    if (kind) events = events.filter(function (e) { return e.label === kind; });
    answer({ ok: true, visits: visits.group(events, choices.lines).filter(function (v) {
      return v.start >= from && v.start < to;
    }).map(function (v) { return forPage(s, v); }) });
  });
}

/*
 * When an event's video really ends. Frigate cuts it to whole seconds after the
 * beginning of the recording it ends in, so the page can tell from the video's
 * length when it begins.
 */
var RECORDING_S = 20;
function cutOf(s, id, end, answer) {
  if (!Object.prototype.hasOwnProperty.call(s.known, id) || !(end > 0)) return answer({ ok: false });
  ha.wsCommand({ type: 'frigate/recordings/get', instance_id: INSTANCE, camera: s.known[id],
    after: Math.floor(end - RECORDING_S), before: Math.ceil(end + RECORDING_S) }, function (err, list) {
    var cut = err ? 0 : visits.cutAt(visits.parseJson(list), end);
    answer(cut ? { ok: true, cut: cut } : { ok: false });
  });
}

// One visit as the page gets it, its events known from here on.
function forPage(s, v) {
  var from = find(listed(), v.camera);
  s.known[v.picture] = v.camera;
  v.clips.forEach(function (c) { s.known[c.id] = v.camera; });
  return {
    id: v.id, picture: v.picture, name: visits.titleOf(v.label, v.name, kindNames()), camera: from ? from.name : '',
    kind: v.label !== visits.PERSON ? 'animal' : v.name ? 'known' : 'person',
    start: v.start, end: v.end, text: v.text, clips: v.clips,
    // How far Frigate's times for what it saw run behind this camera's recordings.
    delay: Number((config.frigateDelays || {})[v.camera]) || 0
  };
}

/*
 * The who row: each name Frigate gave in the last DAYS days, then each kind of
 * animal, the ones seen most first. Read from the events themselves, a page
 * at a time, and kept a while: a fortnight is over a thousand of them.
 */
function readChoices(answer) {
  var key = listedNames().join(' ');
  if (choices.key === key && choices.waiting) return choices.waiting.push(answer);
  if (choices.key === key && choices.at && Date.now() - choices.at < CHOICES_MS) return answer({ ok: true, choices: choices.list });
  var mine = choices = { key: key, at: 0, list: [], waiting: [answer], lines: choices.lines };
  var counts = {}, titles = {}, seen = {}, now = nowS();
  function count(who, title) {
    counts[who] = (counts[who] || 0) + 1;
    titles[who] = title;
  }
  fetchEvents({ cameras: listedNames(), labels: visits.kinds(kindNames()), has_clip: true }, now - DAYS * DAY_S, now + 60, function (events) {
    events.forEach(function (e) {
      var place = e.camera + ' ' + e.label;
      (seen[place] = seen[place] || []).push(e);
      if (e.name) count('name:' + e.name, e.name);
      if (e.label !== visits.PERSON) count('kind:' + e.label, visits.titleOf(e.label, '', kindNames()));
    });
  }, function (err) {
    mine.list = Object.keys(counts).sort(function (a, b) {
      return (a.indexOf('name:') - b.indexOf('name:')) * -1 || counts[b] - counts[a];
    }).map(function (who) { return { who: who, name: titles[who] }; });
    if (!err) {
      mine.at = Date.now();
      mine.lines = {};
      Object.keys(seen).forEach(function (place) { mine.lines[place] = visits.growth(seen[place]); });
    }
    var waiting = mine.waiting;
    mine.waiting = null;
    waiting.forEach(function (f) { f(err ? { ok: false, error: err } : { ok: true, choices: mine.list }); });
  });
}

/* ---- Another camera ---- */

// 'next' or 'previous' on the list, or an event the page was given: its camera.
function switchTo(s, to, answer) {
  var list = listed(), at = -1, target = null;
  list.forEach(function (c, i) { if (c.cam === s.cam) at = i; });
  if (to === 'next' || to === 'previous') {
    if (list.length > 1) target = list[(at + (to === 'next' ? 1 : list.length - 1)) % list.length];
  } else if (Object.prototype.hasOwnProperty.call(s.known, to)) {
    target = find(list, s.known[to]);
  }
  var token = target ? camera.watchOther(s.token, target.entity, target.name) : '';
  answer(token ? { ok: true, token: token, card: camera.current(token) } : { ok: false });
}

/* ---- The page's questions ---- */

// The picture or video of an event the page was given, of a camera still listed.
function relay(s, id, file, req, res) {
  var cam = s && visits.isId(id) && Object.prototype.hasOwnProperty.call(s.known, id) ? s.known[id] : '';
  if (!cam || !find(listed(), cam)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('not found');
  }
  ha.relayFile('/api/frigate/notifications/' + id + '/' + file(cam), req, res);
}
function pictureFile() { return 'thumbnail.jpg'; }
function videoFile(cam) { return cam + '/clip.mp4'; }

/*
 * /api/hacamera/frigate/<what>, asked by the TV's own page (lib/routes-apps.js
 * sees to that). tools: send(res, code, body) and readJsonBody(req, res, cb).
 */
function handle(pathname, query, req, res, tools) {
  var what = pathname.slice(PREFIX.length);
  function answer(j) { tools.send(res, 200, JSON.stringify(j)); }
  if (what === 'switch') {
    if (req.method !== 'POST') return tools.send(res, 405, JSON.stringify({ ok: false, error: 'POST only' }));
    return tools.readJsonBody(req, res, function (body) {
      var from = sessionFor(String(body.token || ''));
      if (!from) return answer({ ok: false });
      switchTo(from, String(body.to || ''), answer);
    });
  }
  var s = sessionFor(String(query.token || ''));
  if (what === 'picture') return relay(s, String(query.id || ''), pictureFile, req, res);
  if (what === 'video') return relay(s, String(query.id || ''), videoFile, req, res);
  if (!s) return answer({ ok: false });
  if (what === 'about') {
    if (s.up) return answer(about(s));
    if (s.absent) return answer({ ok: false });
    if (s.timer) return answer({ ok: false, retry: true });
    return s.asking.push(answer);
  }
  if (what === 'now') return now(s, query.v, answer);
  if (what === 'who') return readChoices(answer);
  if (what === 'cut') return cutOf(s, String(query.id || ''), Number(query.end), answer);
  if (what === 'visits') return visitsBetween(s, String(query.who || ''), Number(query.from), Number(query.to), answer);
  tools.send(res, 404, JSON.stringify({ ok: false, error: 'not found' }));
}

/*
 * opts: haEntity, bar (its list is the cameras allowed), camera (the cards),
 * config (frigateNames, frigateBoxes), hour12(), and in tests retryMs, waitMs.
 */
function init(opts) {
  opts = opts || {};
  if (session) end(session.token);
  choices = { key: '', at: 0, list: [], waiting: null };
  friendly = {};
  sizes = {};
  ha = opts.haEntity || null;
  bar = opts.bar || null;
  camera = opts.camera || null;
  config = opts.config || {};
  if (typeof opts.hour12 === 'function') hour12Fn = opts.hour12;
  if (typeof opts.retryMs === 'number') retryMs = opts.retryMs;
  if (typeof opts.waitMs === 'number') waitMs = opts.waitMs;
}

module.exports = {
  PREFIX: PREFIX,
  init: init,
  handle: handle,
  end: end
};
