/* LOFI: AURORA RELAY — replay determinism tests (GĐ3a).
   A scripted pilot plays a full run through sim.js while recording
   tick-stamped inputs; runReplay must reproduce the exact same score.
   Also verifies an external replay file: node tools/replay_test.js <file.json> */
'use strict';
const fs = require('fs');
const S = require('../sim.js');

let fail = 0;
const check = (name, ok, extra) => {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  [' + extra + ']' : ''));
  if (!ok) fail++;
};

// ---- external replay file (e.g. recorded in the browser during QA) ----
if (process.argv[2]) {
  const replay = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const err = S.validateReplay(replay);
  check('external replay validates', err === null, err || replay.inputs.length + ' inputs');
  const res = S.runReplay(replay);
  check('external replay reproduces score', res.score === replay.score,
        'recorded ' + replay.score + ' vs replayed ' + res.score);
  check('external replay reproduces tick count', res.ticks === replay.ticks,
        'recorded ' + replay.ticks + ' vs replayed ' + res.ticks);
  process.exitCode = fail ? 1 : 0;
} else {
  // ---- scripted pilot: reads state like a player, records every input ----
  function pilotRun(seed) {
    const sim = S.createSim(seed);
    const inputs = [];
    let snapshot = null;
    const push = (type, x = 0, y = 0) =>
      inputs.push([sim.tickCount, type, Math.round(x), Math.round(y)]);
    const ribbonTo = (tx, ty) => {
      const p = sim.player;
      push('down', p.x, p.y);
      for (let i = 1; i <= 10; i++)
        push('move', p.x + (tx - p.x) * i / 10,
             p.y + (ty - p.y) * i / 10 - Math.sin(i / 10 * Math.PI) * 60);
      push('up', tx, ty);
    };
    while (!sim.over) {
      const t = sim.tickCount;
      const before = inputs.length;
      if (t % 50 === 10) {
        const target = sim.run.carried >= 3 ? sim.igloo
          : (sim.lanterns[0] || sim.orbs[0] || sim.igloo);
        ribbonTo(target.x, target.y);
      }
      // defensive pulse when a storm gets close (like a real player)
      if (sim.run.ink >= S.CONFIG.pulseCost &&
          sim.storms.some(s => Math.hypot(s.x - sim.player.x, s.y - sim.player.y) < 210))
        push('pulse');
      if (t === 600 || t === 2400) push('pulse');
      if (t === 900) push('key', S.KEY_CODES.indexOf('d'), 1);
      if (t === 960) push('key', S.KEY_CODES.indexOf('d'), 0);
      if (t === 1150) push('key', S.KEY_CODES.indexOf('w'), 1);
      if (t === 1200) push('blur');           // held key cleared by blur
      if (t === 1500) {                        // closed loop around a storm
        const s = sim.storms[0] || { x: 640, y: 330 };
        push('down', s.x + 150, s.y);
        for (let i = 1; i <= 24; i++) {
          const a = i / 24 * 2 * Math.PI;
          push('move', s.x + Math.cos(a) * 150, s.y + Math.sin(a) * 150);
        }
        push('up', s.x + 150, s.y);
      }
      S.stepSim(sim, inputs.slice(before));
      if (sim.tickCount === 1200)
        snapshot = { ticks: sim.tickCount, score: sim.run.score };
    }
    return { sim, inputs, snapshot };
  }

  const seed = S.dailySeed(new Date('2026-12-24T12:00:00Z'));
  const { sim, inputs, snapshot } = pilotRun(seed);
  const replay = { version: S.REPLAY_VERSION, seed, mode: 'daily',
                   date: '2026-12-24', ticks: sim.tickCount,
                   score: sim.run.score, inputs };
  console.log('pilot run: score', sim.run.score, 'delivered', sim.delivered,
              'hearts', sim.run.hearts, 'ticks', sim.tickCount,
              'inputs', inputs.length, 'over', sim.overReason);

  check('pilot run actually scored', sim.run.score > 0);
  check('replay validates', S.validateReplay(replay) === null);
  check('inputs rounded integers, sorted by tick',
        inputs.every((ev, i) => Number.isInteger(ev[2]) && Number.isInteger(ev[3]) &&
                                (i === 0 || ev[0] >= inputs[i - 1][0])));

  const res = S.runReplay(replay);
  check('full replay reproduces score', res.score === replay.score,
        replay.score + ' vs ' + res.score);
  check('full replay reproduces delivered/hearts/ticks',
        res.delivered === sim.delivered && res.hearts === sim.run.hearts &&
        res.ticks === sim.tickCount && res.over === true);

  const partial = S.runReplay({ ...replay, ticks: snapshot.ticks });
  check('partial replay (snapshot at tick 1200) reproduces score',
        partial.score === snapshot.score, snapshot.score + ' vs ' + partial.score);

  const again = S.runReplay(replay);
  check('replay is repeatable', again.score === res.score && again.ticks === res.ticks);

  // idle run: no inputs, full duration through all three acts
  const idle = { version: S.REPLAY_VERSION, seed: 7, inputs: [] };
  const idleA = S.runReplay(idle), idleB = S.runReplay(idle);
  check('idle full-length run deterministic and ends',
        idleA.over && idleA.score === idleB.score && idleA.ticks === idleB.ticks &&
        idleA.ticks <= (S.CONFIG.baseTime + S.CONFIG.timeBonusCap) * 60,
        'ticks ' + idleA.ticks + ' over ' + idleA.overReason);

  // daily challenge: same UTC day = same map, next day = different map
  const mapOf = sd => { const s = S.createSim(sd);
    return JSON.stringify([s.lanterns[0].x, s.orbs[0].x, s.pendingStorm.y]); };
  check('dailySeed same day same map',
        mapOf(S.dailySeed(new Date('2026-12-24T00:30:00Z'))) ===
        mapOf(S.dailySeed(new Date('2026-12-24T23:30:00Z'))));
  check('dailySeed next day different map',
        mapOf(S.dailySeed(new Date('2026-12-24T12:00:00Z'))) !==
        mapOf(S.dailySeed(new Date('2026-12-25T12:00:00Z'))));

  // ---- Daily fairness: same seed, different play, same spawn sequences ----
  // RNG streams are split (storm/orb/lantern/drop) and the orb timer
  // always draws a full orb even at the 7-orb cap, so eating orbs,
  // picking up lanterns or dropping them cannot shift future spawns.
  const streamsA = S.makeStreams(1234), streamsB = S.makeStreams(1234);
  const orbSeqA = [streamsA.orb(), streamsA.orb(), streamsA.orb()];
  streamsB.storm(); streamsB.lantern(); streamsB.drop(); streamsB.storm();
  const orbSeqB = [streamsB.orb(), streamsB.orb(), streamsB.orb()];
  check('rng streams independent (other draws do not shift orb stream)',
        JSON.stringify(orbSeqA) === JSON.stringify(orbSeqB));

  function observedRun(seed, style) {
    const sim = S.createSim(seed);
    const stormSig = s => [s.x, s.y, s.vx, s.vy, s.r, s.p];
    const seq = {
      storm: [[0, stormSig(sim.pendingStorm)]],
      orb: sim.orbs.map(o => [0, o.x, o.y]),
      lantern: sim.lanterns.filter(l => l.fresh).map(l => [l.x, l.y])
    };
    let lastPending = sim.pendingStorm;
    const seenLanterns = new Set(sim.lanterns);
    let ribbonCount = 0;
    while (!sim.over && sim.tickCount < 6000) {
      const t = sim.tickCount, inputs = [];
      const push = (type, x = 0, y = 0) =>
        inputs.push([t, type, Math.round(x), Math.round(y)]);
      const ribbonTo = (tx, ty) => {
        const p = sim.player;
        push('down', p.x, p.y);
        for (let i = 1; i <= 10; i++)
          push('move', p.x + (tx - p.x) * i / 10, p.y + (ty - p.y) * i / 10);
        push('up', tx, ty);
      };
      if (style === 'lantern-first' && t % 40 === 10) {
        const target = sim.run.carried >= 2 ? sim.igloo
          : (sim.lanterns.find(l => l.fresh) || sim.igloo);
        ribbonTo(target.x, target.y);
      }
      if (style === 'orb-first') {
        if (t % 70 === 20) {
          ribbonCount++;
          const target = ribbonCount % 3 === 0
            ? (sim.run.carried >= 1 ? sim.igloo
               : (sim.lanterns.find(l => l.fresh) || sim.igloo))
            : (sim.orbs[0] || sim.igloo);
          ribbonTo(target.x, target.y);
        }
        if (t === 300) { push('down', 300, 300); push('move', 420, 260); push('cancel'); }
        if (t === 900) push('key', S.KEY_CODES.indexOf('d'), 1);
        if (t === 990) push('key', S.KEY_CODES.indexOf('d'), 0);
        if (t % 500 === 250) push('pulse');
      }
      // both styles pulse defensively, but at different thresholds
      const pulseRange = style === 'lantern-first' ? 210 : 170;
      if (sim.run.ink >= S.CONFIG.pulseCost &&
          sim.storms.some(s => Math.hypot(s.x - sim.player.x, s.y - sim.player.y) < pulseRange))
        push('pulse');
      const events = S.stepSim(sim, inputs);
      for (const ev of events)
        if (ev.type === 'orbSpawn') seq.orb.push([sim.tickCount, ev.x, ev.y]);
      if (sim.pendingStorm !== lastPending) {
        lastPending = sim.pendingStorm;
        seq.storm.push([sim.tickCount, stormSig(sim.pendingStorm)]);
      }
      for (const l of sim.lanterns) {
        if (!seenLanterns.has(l)) {
          seenLanterns.add(l);
          if (l.fresh) seq.lantern.push([l.x, l.y]);
        }
      }
    }
    return { sim, seq };
  }
  const runA = observedRun(seed, 'lantern-first');
  const runB = observedRun(seed, 'orb-first');
  const prefixEq = (a, b) => {
    const n = Math.min(a.length, b.length);
    return n > 0 && JSON.stringify(a.slice(0, n)) === JSON.stringify(b.slice(0, n));
  };
  console.log('fairness runs: A score', runA.sim.run.score, 'ticks', runA.sim.tickCount,
              '| B score', runB.sim.run.score, 'ticks', runB.sim.tickCount,
              '| seq lens storm', runA.seq.storm.length, runB.seq.storm.length,
              'orb', runA.seq.orb.length, runB.seq.orb.length,
              'lantern', runA.seq.lantern.length, runB.seq.lantern.length);
  check('different play styles actually diverged',
        runA.sim.run.score !== runB.sim.run.score ||
        runA.sim.tickCount !== runB.sim.tickCount);
  check('same seed: same storm sequence (tick + shape)',
        Math.min(runA.seq.storm.length, runB.seq.storm.length) >= 8 &&
        prefixEq(runA.seq.storm, runB.seq.storm));
  check('same seed: same orb-spawn sequence (tick + position, incl. cap discards)',
        Math.min(runA.seq.orb.length, runB.seq.orb.length) >= 20 &&
        prefixEq(runA.seq.orb, runB.seq.orb));
  check('same seed: same fresh-lantern sequence (position order)',
        Math.min(runA.seq.lantern.length, runB.seq.lantern.length) >= 3 &&
        prefixEq(runA.seq.lantern, runB.seq.lantern));

  // ---- pointercancel: ends stroke, adds no point, no flight to (0,0) ----
  const cancelSim = S.createSim(99);
  S.stepSim(cancelSim, [[0, 'down', 400, 330], [0, 'move', 520, 300]]);
  const pathBefore = JSON.stringify(cancelSim.path);
  S.stepSim(cancelSim, [[1, 'cancel', 0, 0]]);
  check('cancel ends stroke without adding a point',
        cancelSim.strokeActive === false && cancelSim.stroke.length === 0 &&
        JSON.stringify(cancelSim.path) === pathBefore &&
        !cancelSim.path.some(p => p.x === 0 && p.y === 0));
  const cancelReplay = { version: S.REPLAY_VERSION, seed: 99, ticks: 120,
    inputs: [[0, 'down', 400, 330], [0, 'move', 520, 300], [1, 'cancel', 0, 0]] };
  check('replay with cancel validates and re-simulates',
        S.validateReplay(cancelReplay) === null &&
        S.runReplay(cancelReplay).ticks === 120);

  // tamper / malformed replays must be rejected
  const bad = (mutate) => { const r = JSON.parse(JSON.stringify(replay)); mutate(r);
    return S.validateReplay(r) !== null; };
  check('replay version is 2', S.REPLAY_VERSION === 2);
  check('rejects bad version', bad(r => { r.version = 99; }));
  check('rejects old version 1 replay', bad(r => { r.version = 1; }));
  check('rejects unsorted inputs', bad(r => { r.inputs.reverse(); }));
  check('rejects non-integer coordinates', bad(r => { r.inputs[0][2] += 0.5; }));
  check('rejects unknown input type', bad(r => { r.inputs[0][1] = 'teleport'; }));
  check('rejects out-of-bounds coordinates', bad(r => { r.inputs[0][2] = 99999; }));

  // same inputs on a different seed must not silently give the same run
  const other = [1, 2, 3].map(sd => S.runReplay({ ...replay, seed: sd }).score);
  check('different seed gives different outcome',
        other.some(sc => sc !== replay.score), 'other scores ' + other.join(','));

  process.exitCode = fail ? 1 : 0;
}
