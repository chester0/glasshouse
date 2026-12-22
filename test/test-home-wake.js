/**
 * test/test-home-wake.js - A Home page that opened as a preload although it was
 * already on the screen wakes at the next heartbeat or key
 *
 * Runs the preload code from home.html with a page of its own.
 */
var assert = require('assert');
var fs = require('fs');
var path = require('path');

console.log('Running test-home-wake.js ...');

var src = fs.readFileSync(path.join(__dirname, '..', 'server', 'assets', 'home.html'), 'utf8');
var start = src.indexOf('  var preloaded = ');
var end = src.indexOf('  function reloadPage()', start);
assert.ok(start !== -1 && end !== -1, 'the preload code is in home.html');

function page(search, hidden) {
  var calls = [];
  function note(name) { return function (arg) { calls.push(arg === undefined ? name : name + ' ' + arg); }; }
  var made = new Function('env', 'var location = env.location, document = env.document, iptvAppMode = false;' +
    'var preloadNavSounds = env.sounds, returned = env.returned, animRun = env.animRun, syncHaPolling = env.poll;' +
    src.slice(start, end) + 'return { wake: wakeInFront, unseen: isUnseen };')({
    location: { search: search }, document: { hidden: hidden },
    sounds: note('sounds'), returned: note('returned'), animRun: note('background'), poll: note('tiles')
  });
  made.calls = calls;
  return made;
}

var front = page('?t=1&preload=1', false);
assert.strictEqual(front.unseen(), true, 'asleep at first');
front.wake();
assert.strictEqual(front.unseen(), false);
assert.deepEqual(front.calls, ['sounds', 'returned shown', 'background', 'tiles true'], 'as when it is shown again');
front.wake();
assert.strictEqual(front.calls.length, 4, 'once');

var behind = page('?t=1&preload=1', true);
behind.wake();
assert.strictEqual(behind.unseen(), true, 'a hidden page stays asleep');

var plain = page('?t=1', false);
plain.wake();
assert.deepEqual(plain.calls, [], 'a page opened as usual is left alone');

assert.ok(/if \(r\.inFront && !r\.covered\) wakeInFront\(\);/.test(src), 'the heartbeat wakes it');
assert.ok(/function onKeyDown\(e\) \{\s+guideTilePending = false;\s+wakeInFront\(\);/.test(src), 'and a key does');
console.log('  \u2713 a page loaded as a preload while on the screen wakes up');
console.log('test-home-wake.js: all passed');
