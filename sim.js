/* LOFI: AURORA RELAY — deterministic simulation core (GĐ3a).
   Pure logic, no DOM/audio: runs identically in the browser and in Node,
   so a recorded replay {version, seed, inputs} re-simulates to the exact
   same score. The server verifier (GĐ3b) will require this same file.
   Inputs are tuples [tick, type, x, y] with x,y rounded to integers;
   type is 'down' | 'move' | 'up' | 'cancel' | 'pulse' | 'key' | 'blur'.
   'cancel' (pointercancel) ends the stroke without adding a point.
   Gameplay RNG is split into independent storm/orb/lantern/drop streams
   derived from the seed, so different play on the same Daily seed still
   sees the same sequence of storms, orb spawns and fresh lanterns.
   For 'key', x is an index into KEY_CODES and y is 1 (down) / 0 (up).
   Note: Math.sin/Math.hypot may differ in the last ulp across JS engines
   (e.g. Safari vs V8); replays recorded in one engine should be verified
   in the same engine family until that is measured. */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AuroraSim = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ===== CONFIG + spec rules (advisory team) — do not change numbers ===== */
  var CONFIG = Object.freeze({
    step: 1 / 60,
    baseTime: 75,
    timeBonus: [5, 3, 2], timeBonusAfter: 1, timeBonusCap: 25,
    orbPoints: 100, comboMax: 8,
    lanternPoints: 800, lanternMax: 5, lanternSlow: 0.03, lanternRespawnSec: 6,
    dropOnHit: 2, dropLifeSec: 4,
    loopPoints: 300, loopSnap: 30, loopMinGap: 8, loopMinArea: 6000,
    inkMax: 1200, inkRegen: 350, inkPerOrb: 150, pulseCost: 600, pulseRadius: 190,
    feverStreak: 8, feverSec: 6,
    acts: [ {from: 0,  wind: 0,  stormSpeed: 1.0,  stormEvery: 4.8},
            {from: 25, wind: 45, stormSpeed: 1.2,  stormEvery: 3.6},
            {from: 50, wind: 0,  stormSpeed: 1.45, stormEvery: 2.4} ],
    ranks: [ [45000,'Aurora Keeper'], [28000,'Code Yeti'], [16000,'Lantern Runner'],
             [8000,'Flurry Friend'], [3000,'Snow Scout'], [0,'Snow Cub'] ],
    bestKey: 'aurora-relay-best-v2'
  });
  var W = 1280, H = 720;
  var REPLAY_VERSION = 2;
  var KEY_CODES = ['w','a','s','d','arrowup','arrowdown','arrowleft','arrowright'];
  var STROKE_START_INK = 40;
  var MAX_TICKS = (CONFIG.baseTime + CONFIG.timeBonusCap) * 60 + 120;

  function makeRng(seed) {            // mulberry32
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // Independent RNG streams per spawn kind, derived from the run seed.
  // Drawing from one stream never perturbs another, so how a player
  // plays (orbs eaten, lanterns picked up, storms hit) cannot shift the
  // sequence of future storms / orb spawns / fresh lanterns on a seed.
  var STREAM_SALTS = { storm: 0x53544F52, orb: 0x4F524221,
                       lantern: 0x4C414E54, drop: 0x44524F50 };
  function streamRng(seed, salt) {
    var a = ((seed >>> 0) ^ salt) >>> 0;
    a = Math.imul(a ^ (a >>> 16), 0x45D9F3B);
    a = Math.imul(a ^ (a >>> 16), 0x45D9F3B);
    a = (a ^ (a >>> 16)) >>> 0;
    return makeRng(a);
  }
  function makeStreams(seed) {
    return { storm: streamRng(seed, STREAM_SALTS.storm),
             orb: streamRng(seed, STREAM_SALTS.orb),
             lantern: streamRng(seed, STREAM_SALTS.lantern),
             drop: streamRng(seed, STREAM_SALTS.drop) };
  }
  function dailySeed(date) {          // same UTC day = same map
    var h = 2166136261;
    var s = date.toISOString().slice(0, 10);
    for (var i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  }
  function dailyDateStr(date) { return date.toISOString().slice(0, 10); }

  /* ---------- spec rules ---------- */
  function orbScore(combo) { return CONFIG.orbPoints * combo; }
  function nextCombo(combo) { return Math.min(CONFIG.comboMax, combo + 1); }
  function lanternScore(n) { return CONFIG.lanternPoints * n * (n + 1) / 2; }
  function speedFactor(n) { return 1 - CONFIG.lanternSlow * n; }
  function rank(s) { return CONFIG.ranks.find(function (r) { return s >= r[0]; })[1]; }
  function actAt(sec) {
    return CONFIG.acts.slice().reverse().find(function (a) { return sec >= a.from; });
  }
  function timeBonus(tripIndex, alreadyGiven) {
    var raw = tripIndex < CONFIG.timeBonus.length
      ? CONFIG.timeBonus[tripIndex] : CONFIG.timeBonusAfter;
    return Math.max(0, Math.min(raw, CONFIG.timeBonusCap - alreadyGiven));
  }
  function polyArea(p) {
    var s = 0;
    for (var i = 0, j = p.length - 1; i < p.length; j = i++)
      s += p[j].x * p[i].y - p[i].x * p[j].y;
    return Math.abs(s) / 2;
  }
  function findLoop(stroke) {
    var end = stroke[stroke.length - 1];
    for (var i = stroke.length - 1 - CONFIG.loopMinGap; i >= 0; i--) {
      if (Math.hypot(end.x - stroke[i].x, end.y - stroke[i].y) <= CONFIG.loopSnap) {
        var poly = stroke.slice(i);
        if (polyArea(poly) >= CONFIG.loopMinArea) return poly;
      }
    }
    return null;
  }
  function inside(pt, p) {
    var hit = false;
    for (var i = 0, j = p.length - 1; i < p.length; j = i++) {
      if ((p[i].y > pt.y) !== (p[j].y > pt.y) &&
          pt.x < (p[j].x - p[i].x) * (pt.y - p[i].y) / (p[j].y - p[i].y) + p[i].x)
        hit = !hit;
    }
    return hit;
  }
  function newRun() {
    return { score: 0, combo: 1, streak: 0, hearts: 3, carried: 0, trips: 0,
             bonusGiven: 0, timeLeft: CONFIG.baseTime, fever: 0, ink: CONFIG.inkMax };
  }
  function onOrb(r) {
    r.score += orbScore(r.combo);
    r.combo = nextCombo(r.combo);
    r.ink = Math.min(CONFIG.inkMax, r.ink + CONFIG.inkPerOrb);
    if (r.fever === 0 && ++r.streak >= CONFIG.feverStreak) {
      r.fever = CONFIG.feverSec; r.streak = 0;
    }
  }
  function onLantern(r) {
    if (r.carried >= CONFIG.lanternMax) return false;
    r.carried++; return true;
  }
  function onDeliver(r) {
    if (!r.carried) return;
    r.score += lanternScore(r.carried);
    var b = timeBonus(r.trips++, r.bonusGiven);
    r.bonusGiven += b; r.timeLeft += b; r.carried = 0;
  }
  function onStormHit(r) {
    if (r.fever > 0) return 0;
    var drop = Math.min(CONFIG.dropOnHit, r.carried);
    r.carried -= drop; r.hearts--; r.combo = 1; r.streak = 0;
    return drop;
  }
  function tickRun(r, dt) {
    r.timeLeft -= dt;
    r.fever = Math.max(0, r.fever - dt);
    r.ink = Math.min(CONFIG.inkMax, r.ink + CONFIG.inkRegen * dt);
  }

  /* ---------- simulation state ---------- */
  var clamp = function (v, a, b) { return Math.max(a, Math.min(b, v)); };
  var dist = function (a, b) { return Math.hypot(a.x - b.x, a.y - b.y); };

  function createSim(seed) {
    var sim = {
      seed: seed >>> 0,
      rngs: makeStreams(seed),
      tickCount: 0,
      run: newRun(),
      bestCombo: 1, delivered: 0, elapsed: 0,
      invuln: 0, spawnT: 0, stormT: 0, pendingStorm: null,
      actIndex: 0, windDir: 1, lanternRespawnT: 0,
      player: { x: 240, y: 330, vx: 0, vy: 0, face: 1, bob: 0 },
      path: [], stroke: [], strokeActive: false,
      orbs: [], storms: [], lanterns: [],
      igloo: { x: 1120, y: 560 },
      keys: {}, over: false, overReason: null
    };
    ensureLantern(sim);
    for (var i = 0; i < 5; i++) spawnOrb(sim);
    scheduleStorm(sim);
    return sim;
  }
  function rand(rng, a, b) { return a + rng() * (b - a); }
  // Draw (but do not place) the next orb from the orb stream. The orb
  // respawn timer always draws a full orb even when 7 are already on
  // screen, so the orb-spawn sequence depends only on the seed.
  function drawOrb(sim) {
    var rng = sim.rngs.orb;
    return { x: rand(rng, 90, W - 90), y: rand(rng, 110, 520),
             r: 30, p: rand(rng, 0, 6.28), taken: false };
  }
  function spawnOrb(sim) { sim.orbs.push(drawOrb(sim)); }
  function spawnLantern(sim) {
    var rng = sim.rngs.lantern, p, tries = 0;
    do { p = { x: rand(rng, 110, 900), y: rand(rng, 120, 500) }; tries++; }
    while (dist(p, sim.igloo) < 260 && tries < 20);
    sim.lanterns.push({ x: p.x, y: p.y, r: 34, p: rand(rng, 0, 6.28),
                        life: Infinity, fresh: true });
  }
  // A fresh lantern respawns lanternRespawnSec after the previous fresh
  // one is picked up. Dropped lanterns neither count nor reset the timer.
  function ensureLantern(sim) {
    if (sim.run.carried < CONFIG.lanternMax && sim.lanternRespawnT <= 0 &&
        !sim.lanterns.some(function (l) { return l.fresh; }))
      spawnLantern(sim);
  }
  function scheduleStorm(sim) {
    var act = actAt(sim.elapsed), rng = sim.rngs.storm;
    sim.stormT = act.stormEvery;
    var side = rng() < 0.5 ? -90 : W + 90;
    sim.pendingStorm = {
      x: side, y: rand(rng, 110, 500),
      vx: (side < 0 ? 1 : -1) * rand(rng, 55, 95) * act.stormSpeed,
      vy: rand(rng, -16, 16), r: sim.elapsed >= 50 ? 64 : 52, p: rand(rng, 0, 6.28)
    };
  }

  /* ---------- input application (head of tick) ---------- */
  // Stroke is kept separate from the path Lofi consumes, so a closed
  // loop is still recognised after Lofi has flown along part of it.
  function addStrokePoint(sim, p, isStart, events) {
    var run = sim.run;
    if (isStart) {
      if (run.ink < STROKE_START_INK) return false; // no ink, no flight path
      run.ink -= STROKE_START_INK;
    }
    var last = sim.stroke[sim.stroke.length - 1];
    if (last) {
      var seg = Math.hypot(p.x - last.x, p.y - last.y);
      if (run.ink < seg) return false; // out of ink: stop adding points
      run.ink -= seg;
    }
    sim.stroke.push(p);
    if (sim.stroke.length > 220) sim.stroke.shift();
    sim.path.push(p);
    if (sim.path.length > 90) sim.path.shift();
    var poly = findLoop(sim.stroke);
    if (poly) {
      var cleared = 0;
      sim.storms = sim.storms.filter(function (s) {
        if (inside(s, poly)) { cleared++; return false; }
        return true;
      });
      if (cleared > 0) {
        run.score += CONFIG.loopPoints * cleared;
        events.push({ type: 'loop', x: poly[0].x, y: poly[0].y, cleared: cleared });
      }
      sim.stroke = [p];
    }
    return true;
  }
  function pulse(sim, events) {
    var run = sim.run;
    if (run.ink < CONFIG.pulseCost) {
      events.push({ type: 'pulseFail' });
      return;
    }
    run.ink -= CONFIG.pulseCost;
    var cleared = 0;
    sim.storms = sim.storms.filter(function (s) {
      if (dist(sim.player, s) <= CONFIG.pulseRadius) { cleared++; return false; }
      return true;
    });
    events.push({ type: 'pulse', cleared: cleared });
  }
  function applyInput(sim, ev, events) {
    var type = ev[1], x = ev[2], y = ev[3];
    if (type === 'down') {
      sim.stroke = []; sim.path = [];
      sim.strokeActive = addStrokePoint(sim, { x: x, y: y }, true, events);
      if (!sim.strokeActive) {
        sim.stroke = []; sim.path = [];
        events.push({ type: 'inkFail' });
      }
    } else if (type === 'move') {
      if (sim.strokeActive) addStrokePoint(sim, { x: x, y: y }, false, events);
    } else if (type === 'up') {
      if (sim.strokeActive && x !== undefined && x !== null)
        addStrokePoint(sim, { x: x, y: y }, false, events);
      sim.stroke = []; sim.strokeActive = false;
    } else if (type === 'cancel') {
      // pointercancel: end the stroke only — never add a point (the
      // event carries no usable coordinates; x/y are ignored). The
      // already-drawn path stays for Lofi to glide along.
      sim.stroke = []; sim.strokeActive = false;
    } else if (type === 'key') {
      var k = KEY_CODES[x];
      if (k) sim.keys[k] = !!y;
    } else if (type === 'pulse') {
      pulse(sim, events);
    } else if (type === 'blur') {
      sim.keys = {};
    }
  }

  /* ---------- one fixed step; inputs = tuples stamped for this tick ---------- */
  function stepSim(sim, inputs) {
    var events = [];
    if (sim.over) return events;
    var dt = CONFIG.step, run = sim.run, player = sim.player;
    (inputs || []).forEach(function (ev) { applyInput(sim, ev, events); });
    sim.elapsed += dt;
    tickRun(run, dt);
    sim.invuln = Math.max(0, sim.invuln - dt);
    sim.tickCount++;
    if (run.timeLeft <= 0 || sim.tickCount >= MAX_TICKS) {
      run.timeLeft = Math.max(0, run.timeLeft);
      sim.over = true; sim.overReason = 'time';
      events.push({ type: 'gameover', reason: 'time' });
      return events;
    }

    // three acts: calm -> crosswinds -> storm surge, announced ahead
    var act = actAt(sim.elapsed);
    var idx = CONFIG.acts.indexOf(act);
    if (idx !== sim.actIndex) {
      sim.actIndex = idx;
      events.push({ type: 'act', idx: idx });
    }
    if (sim.actIndex === 0 && sim.elapsed >= 23 && sim.elapsed < 23 + dt * 2)
      events.push({ type: 'warn', kind: 'crosswinds' });
    if (sim.actIndex === 1 && sim.elapsed >= 48 && sim.elapsed < 48 + dt * 2)
      events.push({ type: 'warn', kind: 'surge' });
    // wind: horizontal push (px/s), flips direction every 6s during Act II
    if (act.wind > 0) {
      var seg = Math.floor((sim.elapsed - 25) / 6);
      sim.windDir = seg % 2 === 0 ? 1 : -1;
      player.x = clamp(player.x + sim.windDir * act.wind * dt, 60, W - 60);
    }

    // steering: follow drawn ribbon, else keys, else gentle hover drift.
    // Each carried lantern slows Lofi by 3% (speedFactor from spec).
    var speed = (355 + Math.min(90, sim.elapsed * 1.4)) * speedFactor(run.carried);
    var tx = 0, ty = 0, hasTarget = false;
    while (sim.path.length && dist(player, sim.path[0]) < 26) sim.path.shift();
    if (sim.path.length) {
      var d0 = dist(player, sim.path[0]) || 1;
      tx = (sim.path[0].x - player.x) / d0;
      ty = (sim.path[0].y - player.y) / d0;
      hasTarget = true;
    }
    var kx = (sim.keys['d'] || sim.keys['arrowright'] ? 1 : 0) -
             (sim.keys['a'] || sim.keys['arrowleft'] ? 1 : 0);
    var ky = (sim.keys['s'] || sim.keys['arrowdown'] ? 1 : 0) -
             (sim.keys['w'] || sim.keys['arrowup'] ? 1 : 0);
    if (kx || ky) {
      var kd = Math.hypot(kx, ky);
      tx = kx / kd; ty = ky / kd; hasTarget = true;
      sim.path = []; sim.stroke = []; sim.strokeActive = false;
    }
    if (hasTarget) {
      player.vx += (tx * speed - player.vx) * Math.min(1, dt * 5.2);
      player.vy += (ty * speed - player.vy) * Math.min(1, dt * 5.2);
    } else {
      player.vx *= Math.pow(0.12, dt); player.vy *= Math.pow(0.12, dt);
      player.vy += Math.sin(sim.elapsed * 2.1) * 22 * dt;
    }
    player.x = clamp(player.x + player.vx * dt, 60, W - 60);
    player.y = clamp(player.y + player.vy * dt, 80, 600);
    if (Math.abs(player.vx) > 24) player.face = player.vx > 0 ? 1 : -1;
    player.bob += dt * (2 + Math.hypot(player.vx, player.vy) / 160);

    // spawns
    sim.lanternRespawnT = Math.max(0, sim.lanternRespawnT - dt);
    sim.spawnT -= dt;
    if (sim.spawnT <= 0) {
      sim.spawnT = rand(sim.rngs.orb, 1.5, 2.6);
      var nextOrb = drawOrb(sim); // always draw, even at the 7-orb cap
      var placed = sim.orbs.length < 7;
      if (placed) sim.orbs.push(nextOrb);
      events.push({ type: 'orbSpawn', x: nextOrb.x, y: nextOrb.y, placed: placed });
    }
    sim.stormT -= dt;
    if (sim.stormT <= 0) { sim.storms.push(sim.pendingStorm); scheduleStorm(sim); }
    ensureLantern(sim);

    // orbs — Fever magnet pulls them in; onOrb owns score/combo/ink/streak
    sim.orbs.forEach(function (o) {
      if (o.taken) return;
      if (run.fever > 0) {
        var d = dist(player, o);
        if (d < 280 && d > 1) {
          o.x += (player.x - o.x) / d * 430 * dt;
          o.y += (player.y - o.y) / d * 430 * dt;
        }
      }
      if (dist(player, o) < 62) {
        o.taken = true;
        var before = run.score, wasFever = run.fever > 0;
        onOrb(run);
        sim.bestCombo = Math.max(sim.bestCombo, run.combo);
        events.push({ type: 'orb', x: o.x, y: o.y, pts: run.score - before, combo: run.combo });
        if (!wasFever && run.fever > 0) events.push({ type: 'fever' });
      }
    });
    sim.orbs = sim.orbs.filter(function (o) { return !o.taken; });

    // lantern pickup (up to 5) / delivery — spec functions own the rules
    sim.lanterns.forEach(function (l) { if (l.life !== Infinity) l.life -= dt; });
    sim.lanterns = sim.lanterns.filter(function (l) { return l.life > 0; });
    for (var i = sim.lanterns.length - 1; i >= 0; i--) {
      var l = sim.lanterns[i];
      if (dist(player, l) < 70 && onLantern(run)) {
        sim.lanterns.splice(i, 1);
        if (l.fresh) sim.lanternRespawnT = CONFIG.lanternRespawnSec;
        events.push({ type: 'pickup', x: l.x, y: l.y, carried: run.carried });
      }
    }
    ensureLantern(sim);
    if (run.carried > 0 && dist(player, sim.igloo) < 105) {
      var n = run.carried, scoreBefore = run.score, timeBefore = run.timeLeft;
      onDeliver(run);
      sim.delivered += n;
      events.push({ type: 'deliver', n: n, pts: run.score - scoreBefore,
                    bonus: Math.round(run.timeLeft - timeBefore) });
      ensureLantern(sim);
    }

    // storms — Fever makes Lofi immune; onStormHit owns hearts/combo/drop
    sim.storms.forEach(function (s) {
      s.x += s.vx * dt;
      s.y += Math.sin(sim.elapsed * 1.6 + s.p) * 26 * dt + s.vy * dt;
      s.y = clamp(s.y, 90, 540);
      if (sim.invuln <= 0 && dist(player, s) < (s.r + 26)) {
        if (run.fever > 0) {
          s.dead = true; sim.invuln = 0.6;
          events.push({ type: 'feverShield', x: s.x, y: s.y });
          return;
        }
        var drop = onStormHit(run);
        sim.invuln = 1.6;
        events.push({ type: 'stormHit', x: s.x, y: s.y, drop: drop });
        for (var j = 0; j < drop; j++)
          sim.lanterns.push({
            x: clamp(player.x + rand(sim.rngs.drop, -90, 90), 80, W - 80),
            y: clamp(player.y + rand(sim.rngs.drop, 30, 110), 110, 560),
            r: 34, p: rand(sim.rngs.drop, 0, 6.28), life: CONFIG.dropLifeSec, fresh: false
          });
        player.vx += (player.x < s.x ? -1 : 1) * 330;
        player.vy -= 170;
        sim.path = []; // stroke survives the hit
        if (run.hearts <= 0 && !sim.over) {
          sim.over = true; sim.overReason = 'hearts';
          events.push({ type: 'gameover', reason: 'hearts' });
        }
      }
    });
    sim.storms = sim.storms.filter(function (s) {
      return !s.dead && s.x > -180 && s.x < W + 180;
    });
    return events;
  }

  /* ---------- replay ---------- */
  var INPUT_TYPES = { down: 1, move: 1, up: 1, cancel: 1, pulse: 1, key: 1, blur: 1 };
  function validateReplay(replay) {
    if (!replay || typeof replay !== 'object') return 'replay is not an object';
    if (replay.version !== REPLAY_VERSION) return 'unsupported replay version';
    if (!Number.isInteger(replay.seed) || replay.seed < 0 || replay.seed > 0xFFFFFFFF)
      return 'seed must be a uint32';
    if (!Array.isArray(replay.inputs)) return 'inputs must be an array';
    if (replay.inputs.length > 30000) return 'too many inputs';
    var prevTick = -1;
    for (var i = 0; i < replay.inputs.length; i++) {
      var ev = replay.inputs[i];
      if (!Array.isArray(ev) || ev.length !== 4) return 'input ' + i + ' is not a 4-tuple';
      var tick = ev[0], type = ev[1], x = ev[2], y = ev[3];
      if (!Number.isInteger(tick) || tick < 0 || tick >= MAX_TICKS)
        return 'input ' + i + ' tick out of range';
      if (tick < prevTick) return 'inputs not sorted by tick';
      prevTick = tick;
      if (!INPUT_TYPES[type]) return 'input ' + i + ' unknown type';
      if (!Number.isInteger(x) || !Number.isInteger(y))
        return 'input ' + i + ' x/y must be rounded integers';
      if (type === 'key' && (x < 0 || x >= KEY_CODES.length || (y !== 0 && y !== 1)))
        return 'input ' + i + ' bad key code';
      if ((type === 'down' || type === 'move' || type === 'up') &&
          (x < -200 || x > W + 200 || y < -200 || y > H + 200))
        return 'input ' + i + ' coordinates out of bounds';
    }
    return null;
  }
  // Re-simulate a replay. Runs replay.ticks steps when given (partial
  // snapshot), otherwise until game over. Returns the final state summary.
  function runReplay(replay) {
    var err = validateReplay(replay);
    if (err) throw new Error('invalid replay: ' + err);
    var sim = createSim(replay.seed);
    var byTick = new Map();
    replay.inputs.forEach(function (ev) {
      if (!byTick.has(ev[0])) byTick.set(ev[0], []);
      byTick.get(ev[0]).push(ev);
    });
    var limit = Number.isInteger(replay.ticks) ? replay.ticks : MAX_TICKS;
    while (!sim.over && sim.tickCount < limit)
      stepSim(sim, byTick.get(sim.tickCount) || []);
    return {
      score: sim.run.score, delivered: sim.delivered, bestCombo: sim.bestCombo,
      hearts: sim.run.hearts, ticks: sim.tickCount, over: sim.over,
      overReason: sim.overReason, rank: rank(sim.run.score)
    };
  }

  return {
    CONFIG: CONFIG, W: W, H: H, REPLAY_VERSION: REPLAY_VERSION,
    KEY_CODES: KEY_CODES, MAX_TICKS: MAX_TICKS, STROKE_START_INK: STROKE_START_INK,
    makeRng: makeRng, makeStreams: makeStreams,
    dailySeed: dailySeed, dailyDateStr: dailyDateStr,
    orbScore: orbScore, nextCombo: nextCombo, lanternScore: lanternScore,
    speedFactor: speedFactor, rank: rank, actAt: actAt, timeBonus: timeBonus,
    findLoop: findLoop, polyArea: polyArea, inside: inside,
    newRun: newRun, onOrb: onOrb, onLantern: onLantern, onDeliver: onDeliver,
    onStormHit: onStormHit, tickRun: tickRun,
    createSim: createSim, stepSim: stepSim,
    validateReplay: validateReplay, runReplay: runReplay
  };
});
