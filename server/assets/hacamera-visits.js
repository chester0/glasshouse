/*
 * The visits Frigate saw, over the live picture (hacamera-frigate.js brings
 * them up): a strip of pictures, the chosen one larger with its description,
 * its day as a bar with a mark for each visit, and above it the choice of who.
 *
 * Read a day at a time, today first and further back as one goes. Only the
 * pictures on the strip are kept, and nothing once it closes. Strict ES5: the
 * TV's own browser runs it.
 */
(function () {
  var HIDE_MS = 20000;   // long enough to read a description
  var WHO_MS = 300;        // the choices are gone through faster than read
  var ASK_MS = 20000;      // Home Assistant reads a busy day from Frigate's database
  var CHOICES_ASK_MS = 60000;
  var EACH_SIDE = 3;       // pictures on either side of the chosen one
  var STEP = 296, BESIDE = 34;   // from one to the next, and more beside the larger one
  var HOURS_EACH = 3;
  var EVERYONE = 'all';

  /*
   * told: play(visit) as OK is pressed on one, close() for the live picture.
   */
  function create(parent, ui, told) {
    var KEY = ui.KEY, el = ui.el, t = ui.t;
    var root = el('div', 'fg-visits', parent);
    var whoRow = el('div', 'fg-who', root);
    var whoList = el('div', 'fg-who-list', whoRow);
    var keys = el('div', 'fg-keys', root);
    var strip = el('div', 'fg-strip', root);
    var words = el('div', 'fg-words', root);
    var day = el('div', 'fg-day', root);
    var dayLabel = el('div', 'fg-day-name', day);
    var bar = el('div', 'fg-bar', day);
    var marks = el('div', 'fg-marks', bar);
    var cursor = el('div', 'fg-cursor', bar);
    var hours = el('div', 'fg-hours', bar);

    var list = [];        // the visits read so far, the oldest first
    var chosen = 0;       // its place in list; list.length is Live
    var daysRead = 0, reading = false, failed = false, goBack = false;
    var asked = 0;        // answers to an earlier choice of who are dropped
    var tiles = {}, drawnDay = '';
    var choices = null, choice = 0, onWho = false, whoTimer = null, hideTimer = null;

    function choiceNow() { return choices && choices[choice] || { who: EVERYONE, name: t('frigate.everyone', 'Everyone') }; }
    function isLive() { return chosen >= list.length; }
    function allRead() { return daysRead >= ui.days(); }

    /* ---- Reading ---- */

    function startOver(back) {
      asked++;
      list = [];
      chosen = 0;
      daysRead = 0;
      reading = failed = false;
      goBack = back;
      readMore();
    }
    // The next day back, while the strip has room for more on its left.
    function readMore() {
      if (reading || failed || allRead() || chosen > EACH_SIDE) return draw();
      reading = true;
      var mine = asked, span = ui.dayAgo(daysRead);
      ui.ask('visits', { who: choiceNow().who, from: span.from, to: span.to }, function (j) {
        if (mine !== asked) return;
        reading = false;
        if (!j || !j.ok) { failed = true; return draw(); }
        daysRead++;
        list = j.visits.concat(list);
        chosen += j.visits.length;
        if (goBack && j.visits.length) { chosen--; goBack = false; }
        readMore();
      }, ASK_MS);
      draw();
    }
    function readChoices() {
      if (choices) return;
      ui.ask('who', {}, function (j) {
        choices = [choiceNow()].concat(j && j.ok ? j.choices : []);
        choice = 0;
        drawWho();
        // Not kept where it failed: asked again the next time.
        if (!j || !j.ok) choices = null;
      }, CHOICES_ASK_MS);
    }

    /* ---- Drawing ---- */

    function makeTile(v) {
      var tile = el('div', 'fg-tile', strip);
      var box = el('div', 'fg-picture', tile);
      if (!v) {
        el('div', 'fg-tile-live', box).textContent = t('frigate.live', 'LIVE');
        return tile;
      }
      tile.picture = el('img', '', box);
      tile.picture.onerror = function () { tile.picture.style.visibility = 'hidden'; };
      tile.picture.src = ui.pictureUrl(v.picture);
      if (choiceNow().who !== EVERYONE) el('div', 'fg-tile-camera', box).textContent = v.camera;
      el('div', 'fg-tile-name', tile).textContent = ui.who(v.name);
      el('div', 'fg-tile-time', tile).textContent =
        (v.start < ui.dayAgo(0).from ? ui.dayName(v.start) + ' ' : '') + ui.clock(v.start);
      return tile;
    }
    function dropTile(id) {
      var tile = tiles[id];
      delete tiles[id];
      // An emptied src lets the picture's memory go at once.
      if (tile.picture) { tile.picture.onerror = null; tile.picture.removeAttribute('src'); }
      strip.removeChild(tile);
    }
    function placeTile(tile, offset) {
      var x = offset * STEP + (offset > 0 ? BESIDE : offset < 0 ? -BESIDE : 0);
      tile.className = 'fg-tile' + (offset === 0 ? ' chosen' : '');
      tile.style.webkitTransform = tile.style.transform = 'translate3d(' + x + 'px,0,0) scale(' + (offset === 0 ? 1.24 : 1) + ')';
    }
    function drawStrip() {
      var keep = {};
      for (var i = Math.max(0, chosen - EACH_SIDE); i <= Math.min(list.length, chosen + EACH_SIDE); i++) {
        var v = list[i], id = v ? v.id : 'live';
        keep[id] = true;
        if (!tiles[id]) tiles[id] = makeTile(v);
        placeTile(tiles[id], i - chosen);
      }
      Object.keys(tiles).forEach(function (id) { if (!keep[id]) dropTile(id); });
    }
    function drawWords() {
      var v = list[chosen], text = v ? v.text : '';
      if (reading && (!list.length || chosen === 0)) text = text || t('frigate.reading', 'Looking for visits\u2026');
      else if (failed && !v) text = t('frigate.failed', 'The visits could not be read.');
      else if (!list.length) text = t('frigate.none', 'Nobody seen in the last {n} days.', { n: ui.days() });
      words.textContent = text;
      words.className = 'fg-words' + (v && v.text ? '' : ' quiet');
    }
    // The day of the chosen visit, today for Live.
    function dayShown() {
      var at = list[chosen] ? list[chosen].start : Date.now() / 1000;
      for (var n = 0; n < ui.days(); n++) {
        var span = ui.dayAgo(n);
        if (at >= span.from) return span;
      }
      return ui.dayAgo(0);
    }
    function percent(at, span) { return Math.max(0, Math.min(100, (at - span.from) / (span.to - span.from) * 100)); }
    function drawDay() {
      var span = dayShown(), v = list[chosen];
      var its = list.filter(function (x) { return x.start >= span.from && x.start < span.to; });
      var drawn = span.from + ' ' + its.length + ' ' + choiceNow().who;
      cursor.style.left = percent(v ? v.start : Date.now() / 1000, span) + '%';
      if (drawn === drawnDay) return;
      drawnDay = drawn;
      dayLabel.textContent = ui.dayName(span.from);
      marks.textContent = '';
      its.forEach(function (x) {
        var mark = el('div', 'fg-mark ' + x.kind, marks);
        mark.style.left = percent(x.start, span) + '%';
        mark.style.width = percent(span.from + x.end - x.start, span) + '%';
      });
      hours.textContent = '';
      var d = new Date(span.from * 1000);
      for (var h = 0; h < 24; h += HOURS_EACH) {
        var at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h).getTime() / 1000;
        var hour = el('div', 'fg-hour', hours);
        hour.style.left = percent(at, span) + '%';
        hour.textContent = ui.clock(at).replace(/:00/, '');
      }
    }
    function drawWho() {
      whoList.textContent = '';
      var chips = (choices || [choiceNow()]).map(function (c, i) {
        var e = el('div', 'fg-chip' + (i === choice ? ' on' : ''), whoList);
        e.textContent = c.name;
        return e;
      });
      var chip = chips[choice];
      whoRow.className = 'fg-who' + (onWho ? ' focus' : '');
      var past = Math.max(0, chip.offsetLeft + chip.offsetWidth - whoRow.offsetWidth);
      whoList.style.webkitTransform = whoList.style.transform = 'translateX(' + -past + 'px)';
      keys.textContent = onWho ? t('frigate.keysWho', '\u25c0 \u25b6  Who        \u25bc  Visits')
        : t('frigate.keysVisits', '\u25c0 \u25b6  Time        \u25b2  Who        OK  Play');
    }
    function draw() {
      drawStrip();
      drawWords();
      drawDay();
    }

    /* ---- Keys ---- */

    function stayUp() {
      clearTimeout(hideTimer);
      hideTimer = setTimeout(told.close, HIDE_MS);
    }
    function move(by) {
      goBack = false;
      chosen = Math.max(0, Math.min(list.length, chosen + by));
      failed = false;
      readMore();
    }
    function moveWho(by) {
      if (!choices) return;
      var to = Math.max(0, Math.min(choices.length - 1, choice + by));
      if (to === choice) return;
      choice = to;
      drawWho();
      clearTimeout(whoTimer);
      whoTimer = setTimeout(function () { whoTimer = null; clearTiles(); startOver(true); }, WHO_MS);
    }
    function toWho(on) {
      onWho = on;
      drawWho();
    }
    function press() {
      if (onWho) return toWho(false);
      // Another choice of who is about to be read: these are not its visits.
      if (whoTimer) return;
      if (isLive()) return told.close();
      told.play(list[chosen]);
    }
    function clearTiles() {
      Object.keys(tiles).forEach(dropTile);
    }

    function show() {
      root.className = 'fg-visits on';
      drawWho();
      draw();
      stayUp();
    }
    // Out of sight, while one of them plays: its place on the strip is kept.
    function hide() {
      clearTimeout(hideTimer);
      root.className = 'fg-visits';
    }
    return {
      // back: on the newest visit at once, rather than on Live.
      open: function (back) {
        choice = 0;
        onWho = false;
        startOver(back);
        readChoices();
        show();
      },
      show: show,
      hide: hide,
      close: function () {
        hide();
        clearTimeout(whoTimer);
        whoTimer = null;
        asked++;
        reading = false;
        clearTiles();
        list = [];
        drawnDay = '';
        marks.textContent = '';
      },
      // The one after it, or null for the newest.
      newer: function (v) {
        return list[list.indexOf(v) + 1] || null;
      },
      choose: function (v) {
        chosen = list.indexOf(v);
      },
      key: function (k) {
        stayUp();
        if (k === KEY.back || k === KEY.backspace) told.close();
        else if (k === KEY.ok) press();
        else if (k === KEY.up) toWho(true);
        else if (k === KEY.down) toWho(false);
        else if (k === KEY.left || k === KEY.right) (onWho ? moveWho : move)(k === KEY.left ? -1 : 1);
        else return false;
        return true;
      }
    };
  }

  window.CameraVisits = { create: create };
})();
