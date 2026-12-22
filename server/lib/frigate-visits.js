/*
 * lib/frigate-visits.js - Frigate's events as the visits the camera page lists
 *
 * Frigate tells of every object it tracks: about 100 events a day for a
 * garden, one person often giving several. Events of one camera and one kind
 * less than GAP_S apart are one visit here. Only what is read from Frigate's
 * answers is in this file; lib/hafrigate.js does the asking.
 *
 * Strict ES5: runs on node 0.12.
 */

// Less than this between two events, and they are one visit.
var GAP_S = 60;
var TEXT_CHARS = 320;
var MAX_POINTS = 120;
var MAX_NAME = 60;
var ID = /^\d{9,11}\.\d{1,9}-[a-z0-9]{1,16}$/;
var PERSON = 'person';
// The animals among the kinds of COCO and Frigate+ models. A kind the owner
// gave a name of its own (frigateNames) counts as one too.
var ANIMALS = ['bear', 'bird', 'cat', 'cow', 'deer', 'dog', 'elephant', 'fox', 'giraffe', 'goat', 'horse',
  'rabbit', 'raccoon', 'sheep', 'skunk', 'squirrel', 'zebra'];

// A description may start with one word and a full stop that says what is really
// in the picture ("Rabbit. It sits by the wall."). It outweighs the kind that
// Frigate's detector gave; Nothing is no visit at all.
var FIRST_WORD = /^(Person|Dog|Rabbit|Cat|Bird|Animal|Nothing|Unclear)\.(?:\s+|$)/;
var NOTHING = 'nothing';

function isId(id) { return typeof id === 'string' && ID.test(id); }

// The kinds shown: persons, animals, and what the owner named.
function kinds(names) {
  var list = [PERSON].concat(ANIMALS);
  Object.keys(names || {}).forEach(function (label) { if (list.indexOf(label) === -1) list.push(label); });
  return list;
}

// A name as the list gives it ("Ada") or the subscription (["Ada", 0.93]).
function nameIn(sub) {
  var name = Array.isArray(sub) ? sub[0] : sub;
  return typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME) : '';
}

// How a kind is shown: its name, else the owner's name for the kind, else the
// kind itself; '' for a person without a name, which the page puts in words.
function titleOf(label, name, names) {
  if (name) return name;
  if (names && Object.prototype.hasOwnProperty.call(names, label)) return names[label];
  if (label === PERSON) return '';
  var words = String(label).replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function round(n, places) {
  var by = Math.pow(10, places);
  return Math.round(n * by) / by;
}
function unit(n) { return typeof n === 'number' && n >= 0 && n <= 1; }

// path_data as [x, y, time] points, thinned to about MAX_POINTS, the last kept.
function readPath(data) {
  var points = [];
  (Array.isArray(data) ? data : []).forEach(function (p) {
    if (!p || !Array.isArray(p[0]) || !unit(p[0][0]) || !unit(p[0][1]) || typeof p[1] !== 'number') return;
    points.push([round(p[0][0], 3), round(p[0][1], 3), round(p[1], 2)]);
  });
  var every = Math.ceil(points.length / MAX_POINTS);
  return points.filter(function (p, i) { return i % every === 0 || i === points.length - 1; });
}

/*
 * Frigate keeps one box of an event, its best picture's, and the way the foot
 * of it went. How tall somebody is there depends on how far away they are, so
 * on how low in the picture they stand: the middle line through the events of
 * one camera and one kind, [slope, height at the top], or null of too few.
 */
var FEW = 8, MOST = 100, CUT_OFF = 0.98, APART = 0.05;
function middle(list) { return list.sort(function (a, b) { return a - b; })[Math.floor(list.length / 2)]; }
function growth(events) {
  var seen = events.filter(function (e) { return e.box && e.box[1] + e.box[3] < CUT_OFF; }).slice(0, MOST);
  if (seen.length < FEW) return null;
  var slopes = [];
  function foot(e) { return e.box[1] + e.box[3]; }
  seen.forEach(function (a, i) {
    for (var j = i + 1; j < seen.length; j++) {
      var apart = foot(seen[j]) - foot(a);
      if (Math.abs(apart) > APART) slopes.push((seen[j].box[3] - a.box[3]) / apart);
    }
  });
  if (!slopes.length) return null;
  var slope = middle(slopes);
  return [slope, middle(seen.map(function (e) { return e.box[3] - slope * foot(e); }))];
}
// The path's points with the box's width and height at each: [x, y, time, w, h].
var LEAST_TALL = 0.03, LEAST_TIMES = 0.4, MOST_TIMES = 2.5;
function withSizes(e, line) {
  if (!e.box) return e.path;
  function tall(y) { return Math.max(LEAST_TALL, line[0] * y + line[1]); }
  var own = line ? tall(Math.min(1, e.box[1] + e.box[3])) : 1;
  return e.path.map(function (p) {
    var times = line ? Math.max(LEAST_TIMES, Math.min(MOST_TIMES, tall(p[1]) / own)) : 1;
    return [p[0], p[1], p[2], round(e.box[2] * times, 3), round(e.box[3] * times, 3)];
  });
}
function sharesBox(b) { return Array.isArray(b) && b.length === 4 && b.every(unit) && b[2] > 0 && b[3] > 0 ? b : null; }

// The first sentences of a description, up to TEXT_CHARS.
function firstSentences(text) {
  var t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t.length <= TEXT_CHARS) return t;
  t = t.slice(0, TEXT_CHARS);
  var end = Math.max(t.lastIndexOf('. '), t.lastIndexOf('! '), t.lastIndexOf('? '), /[.!?]$/.test(t) ? t.length - 1 : -1);
  return end > 0 ? t.slice(0, end + 1) : t.slice(0, TEXT_CHARS - 1) + '\u2026';
}

function readEvent(e) {
  var data = e.data && typeof e.data === 'object' ? e.data : {};
  var said = String(data.description || '').replace(/\*\*/g, '').replace(/^\s+/, '');
  var word = (FIRST_WORD.exec(said) || ['', ''])[1].toLowerCase();
  var name = nameIn(e.sub_label);
  // A recognised face stays that person, whatever was said.
  var label = !name && (word === PERSON || word === NOTHING || ANIMALS.indexOf(word) !== -1) ? word : e.label;
  return {
    id: e.id,
    camera: e.camera,
    label: label,
    name: name,
    start: e.start_time,
    end: typeof e.end_time === 'number' ? e.end_time : 0,
    clip: e.has_clip === true,
    score: Number(data.score || data.top_score || e.top_score) || 0,
    text: firstSentences(said.replace(FIRST_WORD, '')),
    path: readPath(data.path_data),
    box: sharesBox(data.box)
  };
}

/*
 * Frigate's answer, a list or its JSON text, as events. Those of a camera not
 * in cameras are dropped here, whatever was asked for, as are kinds not shown.
 */
function readEvents(answer, cameras, names) {
  var list = parseJson(answer);
  var shown = kinds(names);
  return (Array.isArray(list) ? list : []).filter(function (e) {
    return !!e && isId(e.id) && cameras.indexOf(e.camera) !== -1 && shown.indexOf(e.label) !== -1 &&
      typeof e.start_time === 'number';
  }).map(readEvent).filter(function (e) { return e.label !== NOTHING; });
}

// The end of a video cut at end, from the recordings around it; 0 where none holds it.
function cutAt(recordings, end) {
  var cut = 0;
  (Array.isArray(recordings) ? recordings : []).forEach(function (r) {
    if (r && r.start_time <= end && r.end_time > end) cut = r.start_time + Math.floor(end - r.start_time);
  });
  return cut;
}

function parseJson(v) {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch (e) { return null; }
}

// The events' videos in order, without one that lies inside another.
function clipsOf(events, lines) {
  var until = 0;
  return events.filter(function (e) {
    if (e.end <= until) return false;
    until = e.end;
    return true;
  }).map(function (e) {
    return { id: e.id, start: e.start, end: e.end, path: withSizes(e, lines && lines[e.camera + ' ' + e.label]) };
  });
}

function visitOf(events, lines) {
  var best = events[0], text = '', textScore = -1, names = [], end = 0;
  events.forEach(function (e) {
    if (e.score > best.score) best = e;
    if (e.text && e.score > textScore) { text = e.text; textScore = e.score; }
    if (e.name && names.indexOf(e.name) === -1) names.push(e.name);
    end = Math.max(end, e.end);
  });
  return {
    id: events[0].id, camera: events[0].camera, label: events[0].label, name: names.join(', '),
    start: events[0].start, end: end, picture: best.id, text: text, clips: clipsOf(events, lines)
  };
}

// Events, in any order, as visits, the oldest first. One that is not over, or
// has no clip, is left out: there is nothing to play yet. lines: growth() by
// camera and kind ('yard person'), where it is known.
function group(events, lines) {
  var open = {}, groups = [];
  events.filter(function (e) { return e.clip && e.end > 0; }).sort(function (a, b) { return a.start - b.start; })
    .forEach(function (e) {
      var key = e.camera + ' ' + e.label;
      var g = open[key];
      if (!g || e.start - g.end >= GAP_S) {
        g = open[key] = { events: [], end: 0 };
        groups.push(g);
      }
      g.events.push(e);
      g.end = Math.max(g.end, e.end);
    });
  return groups.map(function (g) { return visitOf(g.events, lines); });
}

function boxIn(after) {
  var b = after && after.box;
  return Array.isArray(b) && b.length === 4 && b.every(function (n) { return typeof n === 'number' && n >= 0; }) ? b : null;
}

/*
 * The size of the picture Frigate detects in, which its messages leave out.
 * A path point is the middle of the box's foot as a share of that picture, so
 * one of the message's own frame gives it. Null without one.
 */
function detectSize(after) {
  var b = boxIn(after);
  var path = after && Array.isArray(after.path_data) ? after.path_data : [];
  var last = path[path.length - 1];
  if (!b || !last || last[1] !== after.frame_time || !Array.isArray(last[0])) return null;
  var x = last[0][0], y = last[0][1];
  if (!(x > 0.05 && y > 0.05) || b[3] <= 1) return null;
  return { w: Math.round((b[0] + b[2]) / 2 / x), h: Math.round(b[3] / y) };
}

// The message's box as left, top, right, bottom, 0 to 1, or null.
function readBox(after, size) {
  var b = boxIn(after);
  if (!b) return null;
  if (!b.every(unit)) {
    if (!size) return null;
    b = [b[0] / size.w, b[1] / size.h, b[2] / size.w, b[3] / size.h];
  }
  return b.map(function (n) { return round(Math.min(1, n), 3); });
}

module.exports = {
  PERSON: PERSON,
  TEXT_CHARS: TEXT_CHARS,
  isId: isId,
  kinds: kinds,
  nameIn: nameIn,
  titleOf: titleOf,
  parseJson: parseJson,
  readPath: readPath,
  readEvents: readEvents,
  group: group,
  detectSize: detectSize,
  readBox: readBox,
  growth: growth,
  cutAt: cutAt
};
