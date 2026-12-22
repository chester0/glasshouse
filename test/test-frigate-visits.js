/**
 * test/test-frigate-visits.js - Frigate's raw events become the visits the
 * camera page lists: one camera and kind less than a minute apart is one
 * visit, named by any name in it and pictured by its best scored event.
 *
 * Strict ES5: runs on node 0.12.
 */
var assert = require('assert');
var visits = require('../server/lib/frigate-visits');

console.log('Running test-frigate-visits.js ...');

var T = 1700000000;
var made = 0;
function raw(at, len, extra) {
  made++;
  var e = { id: (T + at) + '.12345-abc' + made, camera: 'yard', label: 'person', sub_label: null,
    start_time: T + at, end_time: T + at + len, has_clip: true, data: { score: 0.7 } };
  for (var k in extra) e[k] = extra[k];
  return e;
}
function read(list, cams) {
  return visits.readEvents(list, cams || ['yard', 'gate'], {});
}
function group(list, cams) { return visits.group(read(list, cams)); }

// The answer as the JSON text or the list Home Assistant hands on.
var one = raw(0, 10);
assert.strictEqual(visits.readEvents(JSON.stringify([one]), ['yard'], {}).length, 1);
assert.strictEqual(visits.readEvents([one], ['yard'], {}).length, 1);
assert.strictEqual(visits.readEvents('nope', ['yard'], {}).length, 0);
assert.strictEqual(visits.readEvents(null, ['yard'], {}).length, 0);

// A camera that is not listed is dropped even where Frigate answers with it.
assert.deepEqual(read([raw(0, 5, { camera: 'nursery' })]), []);
assert.deepEqual(read([raw(0, 5, { camera: 'constructor' })]), []);
assert.deepEqual(read([raw(0, 5, { camera: undefined })]), []);
// So is an id that is not one of Frigate's.
['../../states', '1.2-ab/../x', '', null, 'abc', '1700000000.1-ab?x=1'].forEach(function (id) {
  assert.deepEqual(read([raw(0, 5, { id: id })]), [], 'refused: ' + id);
});
assert.strictEqual(visits.isId('1700000000.123456-k3j9sa'), true);
console.log('  \u2713 events of a camera that is not listed, or with an id that is not Frigate\'s, are dropped');

// A description's first word outweighs the detector's kind, and is not shown.
function said(text, extra) {
  extra = extra || {};
  extra.data = { score: 0.7, description: text };
  return read([raw(0, 5, extra)])[0];
}
var sitting = said('Rabbit. It sits by the **wall**.', { label: 'dog' });
assert.deepEqual([sitting.label, sitting.text], ['rabbit', 'It sits by the wall.']);
assert.strictEqual(said('Nothing. A white stone on the path.', { label: 'rabbit' }), undefined);
assert.strictEqual(said('Person. They carry a bag.', { label: 'cat' }).label, 'person');
var ada = said('Nothing. An empty path.', { sub_label: 'Ada' });
assert.deepEqual([ada.label, ada.name], ['person', 'Ada'], 'a recognised face outweighs any word');
['Unclear. Too dark.', 'Animal. Small and dark.', 'A person walks by.'].forEach(function (text) {
  assert.strictEqual(said(text, { label: 'cat' }).label, 'cat', text);
});
console.log('  \u2713 a description\'s first word corrects the kind');

// Persons and animals; a car is neither, a kind the owner named is.
assert.deepEqual(read([raw(0, 5, { label: 'car' })]), []);
assert.strictEqual(read([raw(0, 5, { label: 'dog' })]).length, 1);
assert.strictEqual(visits.readEvents([raw(0, 5, { label: 'robot' })], ['yard'], { robot: 'Dusty' }).length, 1);
assert.strictEqual(visits.titleOf('rabbit', '', { rabbit: 'Clover' }), 'Clover');
assert.strictEqual(visits.titleOf('rabbit', '', {}), 'Rabbit');
assert.strictEqual(visits.titleOf('red_fox', '', {}), 'Red fox');
assert.strictEqual(visits.titleOf('person', 'Ada', {}), 'Ada');
assert.strictEqual(visits.titleOf('person', '', {}), '', 'the page says it was not recognised');
// The subscription gives a name with its score, the list without.
assert.strictEqual(visits.nameIn(['Ada', 0.93]), 'Ada');
assert.strictEqual(visits.nameIn('Ada'), 'Ada');
assert.strictEqual(visits.nameIn(null), '');
console.log('  \u2713 persons and animals, with the owner\'s names for a kind');

// 59 s apart is one visit; 60 is two.
assert.strictEqual(group([raw(0, 10), raw(69, 10)]).length, 1);
assert.strictEqual(group([raw(0, 10), raw(70, 10)]).length, 2);
// A long event covers a short one inside it, whatever ended last.
assert.strictEqual(group([raw(0, 300), raw(10, 5), raw(330, 5)]).length, 1);
// Another camera or kind is another visit.
assert.strictEqual(group([raw(0, 10), raw(5, 10, { camera: 'gate' }), raw(6, 10, { label: 'dog' })]).length, 3);

var mixed = [
  raw(20, 10, { data: { score: 0.9, description: 'A person waits. ' + new Array(200).join('More words. ') } }),
  raw(0, 10, { data: { score: 0.5 } }),
  raw(40, 10, { sub_label: 'Ada', data: { score: 0.6 } })
];
var v = group(mixed);
assert.strictEqual(v.length, 1);
assert.strictEqual(v[0].start, T);
assert.strictEqual(v[0].end, T + 50);
assert.strictEqual(v[0].name, 'Ada', 'a name in any of them names it');
assert.strictEqual(v[0].picture, mixed[0].id, 'the best scored picture');
assert.strictEqual(v[0].id, mixed[1].id, 'known by its first event');
assert.ok(/^A person waits\. More words\./.test(v[0].text) && v[0].text.length <= visits.TEXT_CHARS, 'the first sentences');
assert.ok(/\.$/.test(v[0].text), 'cut at a sentence');
assert.deepEqual(v[0].clips.map(function (c) { return c.id; }), [mixed[1].id, mixed[0].id, mixed[2].id], 'played in order');
assert.strictEqual(group([raw(0, 9, { sub_label: 'Ada' }), raw(5, 9, { sub_label: 'Bo' }), raw(9, 9, { sub_label: 'Ada' })])[0].name, 'Ada, Bo');
console.log('  \u2713 events less than a minute apart are one visit, named and pictured by the best of them');

// No clip, or not over yet: not listed.
assert.deepEqual(group([raw(0, 10, { has_clip: false })]), []);
assert.deepEqual(group([raw(0, 10, { end_time: null })]), []);
// One wholly inside another is the same video again: not played twice.
assert.strictEqual(group([raw(0, 60), raw(10, 5)])[0].clips.length, 1);
console.log('  \u2713 a visit without a clip is not listed');

// The path, small: rounded, in order, nothing that is not a point.
var path = visits.readPath([[[0.123456, 0.5], T + 1.23456], ['x'], [[2, 0.5], T], null, [[0.2, 0.6], T + 2]]);
assert.deepEqual(path, [[0.123, 0.5, T + 1.23], [0.2, 0.6, T + 2]]);
assert.deepEqual(visits.readPath(null), []);
var long = [];
for (var i = 0; i < 1000; i++) long.push([[i / 1000, 0.5], T + i]);
var thinned = visits.readPath(long);
assert.ok(thinned.length <= 121 && thinned.length > 50);
assert.strictEqual(thinned[thinned.length - 1][2], T + 999, 'the last point is kept');
console.log('  \u2713 the path walked, rounded and thinned');

// Where a video that ends between two whole seconds of its recording was cut.
var recorded = [{ start_time: 100.4, end_time: 110.4 }, { start_time: 110.4, end_time: 120.4 }];
assert.ok(Math.abs(visits.cutAt(recorded, 115.2) - 114.4) < 0.001);
assert.strictEqual(visits.cutAt(recorded, 130), 0);
assert.strictEqual(visits.cutAt(null, 115), 0);

// The box along the path: as tall as others were that low in the picture.
function stood(foot, tall) { return { box: [0.4, foot - tall, 0.1, tall] }; }
var line = visits.growth([0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.35].map(function (y) { return stood(y, y / 2); })
  .concat(stood(1, 0.1), stood(0.5, 0.9), { box: null }));
assert.ok(Math.abs(line[0] - 0.5) < 0.01 && Math.abs(line[1]) < 0.01, 'cut-off and odd ones do not count: ' + line);
assert.strictEqual(visits.growth([stood(0.5, 0.2), stood(0.9, 0.4)]), null, 'too few to tell');
function walked(box, lines) {
  return visits.group(visits.readEvents([{ id: T + '.1-abc', camera: 'yard', label: 'person', start_time: T, end_time: T + 9, has_clip: true,
    data: { box: box, path_data: [[[0.5, 0.4], T], [[0.5, 0.8], T + 5]] } }], ['yard']), lines)[0].clips[0].path;
}
assert.deepEqual(walked([0.45, 0.4, 0.1, 0.4], { 'yard person': line }), [[0.5, 0.4, T, 0.05, 0.2], [0.5, 0.8, T + 5, 0.1, 0.4]]);
assert.deepEqual(walked([0.45, 0.4, 0.1, 0.4]), [[0.5, 0.4, T, 0.1, 0.4], [0.5, 0.8, T + 5, 0.1, 0.4]], 'one size until that is known');
assert.deepEqual(walked([0.45, 'x', 0.1, 0.4]), [[0.5, 0.4, T], [0.5, 0.8, T + 5]]);
console.log('  \u2713 the box along the way, smaller further off');

// The box in the subscription is in pixels of the detection picture, whose
// size shows from a path point of the same frame.
var after = { frame_time: T, box: [100, 50, 300, 360], path_data: [[[0.3125, 1], T]] };
assert.deepEqual(visits.detectSize(after), { w: 640, h: 360 });
assert.strictEqual(visits.detectSize({ frame_time: T + 1, box: [100, 50, 300, 360], path_data: [[[0.3125, 1], T]] }), null, 'another frame says nothing');
assert.deepEqual(visits.readBox(after, { w: 640, h: 360 }), [0.156, 0.139, 0.469, 1]);
assert.strictEqual(visits.readBox(after, null), null, 'no size known, no box');
assert.deepEqual(visits.readBox({ box: [0.1, 0.2, 0.3, 0.4] }, null), [0.1, 0.2, 0.3, 0.4], 'already 0 to 1');
console.log('  \u2713 a live box, scaled once the detection size is known');

console.log('\nALL test-frigate-visits.js assertions passed!\n');
