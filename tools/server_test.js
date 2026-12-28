/* GĐ3b server verifier tests. Run: node tools/server_test.js
 * Uses an ephemeral Ed25519 key generated in-process — no real key,
 * nothing written to disk except a temp duplicate-store check. */
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sim = require('../sim.js');
const { createVerifier, createStore, buildMessage } = require('../server/verifier.js');
const { createServer } = require('../server/verify-server.js');

let fail = 0;
const check = (name, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) fail++; };

const { privateKey } = crypto.generateKeyPairSync('ed25519');
const NOW = Date.parse('2026-12-24T10:00:00Z');
const DATE = '2026-12-24';
const seed = sim.dailySeed(new Date(DATE + 'T00:00:00Z'));
const PLAYER = '0x' + 'a11ce'.padStart(64, '0');
const BOARD = '0x' + 'b0a2d1'.padStart(64, '0');

// A finished idle Daily run: no inputs, sim runs to game over.
const idle = sim.runReplay({ version: 2, seed, inputs: [] });
check('idle daily run finishes', idle.over && idle.ticks > 0);
const goodReplay = { version: 2, seed, mode: 'daily', date: DATE, ticks: idle.ticks, inputs: [] };

function freshVerifier(store, nowMs) {
  return createVerifier({
    signingKey: privateKey, boardId: BOARD,
    store: store || createStore(null), now: () => nowMs ?? NOW,
  });
}

// 1. Happy path + client score ignored.
{
  const v = freshVerifier();
  const out = v.verify({ player: PLAYER, replay: { ...goodReplay, score: 999999 } });
  check('valid daily replay signed', out.ok === true);
  check('client score ignored, server score used', out.score === idle.score && out.score !== 999999);
  check('day number correct', out.day === 20811);
  // Signature verifies against the exact Move message layout.
  const msg = buildMessage(Buffer.from(BOARD.slice(2), 'hex'),
    Buffer.from(PLAYER.slice(2), 'hex'), out.day, out.score,
    Buffer.from(out.replayHash, 'hex'));
  check('message is 127 bytes (board-bound)', msg.length === 127 && msg.toString('hex') === out.message);
  check('payload carries boardId', out.boardId === BOARD);
  const pub = crypto.createPublicKey(privateKey);
  check('signature verifies (Ed25519)',
    crypto.verify(null, msg, pub, Buffer.from(out.signature, 'hex')));
  check('tampered score fails verification',
    !crypto.verify(null,
      buildMessage(Buffer.from(BOARD.slice(2), 'hex'),
        Buffer.from(PLAYER.slice(2), 'hex'), out.day, out.score + 1,
        Buffer.from(out.replayHash, 'hex')),
      pub, Buffer.from(out.signature, 'hex')));
  check('signature does not verify for another Board',
    !crypto.verify(null,
      buildMessage(Buffer.from('badb0a2d'.padStart(64, '0'), 'hex'),
        Buffer.from(PLAYER.slice(2), 'hex'), out.day, out.score,
        Buffer.from(out.replayHash, 'hex')),
      pub, Buffer.from(out.signature, 'hex')));
}

// 2. Idempotent retry: same player + same replay => same signature,
//    even after the day closes. Different player, exact copy => 409.
{
  const store = createStore(null);
  const v = freshVerifier(store);
  const first = v.verify({ player: PLAYER, replay: goodReplay });
  check('first submit ok', first.ok);
  const dup = v.verify({ player: PLAYER, replay: goodReplay });
  check('retry same player returns same signature (no 409)',
    dup.ok && dup.idempotent === true && dup.signature === first.signature &&
    dup.message === first.message && dup.score === first.score);
  const stolen = v.verify({ player: '0x' + 'bad'.padStart(64, '0'), replay: goodReplay });
  check('exact copied replay other player rejected 409',
    !stolen.ok && stolen.status === 409);
  // Days later, after the date window closed, retry still returns the
  // already-issued payload (no new signature is minted).
  const later = freshVerifier(store, Date.parse('2026-12-27T10:00:00Z'));
  const lateRetry = later.verify({ player: PLAYER, replay: goodReplay });
  check('retry after day closed returns same signature',
    lateRetry.ok && lateRetry.signature === first.signature);
  // KNOWN LIMIT (documented, not a bug we claim to fix): a copied
  // replay with a harmless extra input has a different hash and WILL
  // be signed for another wallet. Mitigation = do not publish day D
  // inputs before 00:15 UTC on D+1.
  const modified = { ...goodReplay, inputs: [[0, 'cancel', 0, 0]] };
  const modOut = v.verify({ player: '0x' + 'bad'.padStart(64, '0'), replay: modified });
  check('KNOWN LIMIT: modified copy is signed (inputs must stay unpublished)',
    modOut.ok === true && modOut.score === idle.score);
}

// 3. Seed/date/mode gates.
{
  const v = freshVerifier();
  check('wrong seed rejected',
    !v.verify({ player: PLAYER, replay: { ...goodReplay, seed: seed ^ 1 } }).ok);
  check('free-play mode rejected',
    !v.verify({ player: PLAYER, replay: { ...goodReplay, mode: 'free' } }).ok);
  const oldSeed = sim.dailySeed(new Date('2026-12-20T00:00:00Z'));
  check('old date rejected',
    !v.verify({ player: PLAYER, replay: { ...goodReplay, date: '2026-12-20', seed: oldSeed } }).ok);
  const ySeed = sim.dailySeed(new Date('2026-12-23T00:00:00Z'));
  const yIdle = sim.runReplay({ version: 2, seed: ySeed, inputs: [] });
  const yReplay = { version: 2, seed: ySeed, mode: 'daily', date: '2026-12-23', ticks: yIdle.ticks, inputs: [] };
  check('yesterday at 10:00 UTC rejected (closed 00:15)',
    !v.verify({ player: PLAYER, replay: yReplay }).ok);
  check('yesterday at 00:10 UTC accepted (15-min grace)',
    freshVerifier(null, Date.parse('2026-12-24T00:10:00Z'))
      .verify({ player: PLAYER, replay: yReplay }).ok);
  check('yesterday at 00:14:59 UTC accepted',
    freshVerifier(null, Date.parse('2026-12-24T00:14:59Z'))
      .verify({ player: PLAYER, replay: yReplay }).ok);
  check('yesterday at 00:15:00 UTC rejected',
    !freshVerifier(null, Date.parse('2026-12-24T00:15:00Z'))
      .verify({ player: PLAYER, replay: yReplay }).ok);
}

// 4. Unfinished / invalid replays rejected.
{
  const v = freshVerifier();
  check('truncated ticks rejected as unfinished',
    v.verify({ player: PLAYER, replay: { ...goodReplay, ticks: 10 } }).status === 422);
  check('bad version rejected',
    !v.verify({ player: PLAYER, replay: { ...goodReplay, version: 1 } }).ok);
  check('garbage inputs rejected',
    !v.verify({ player: PLAYER, replay: { ...goodReplay, inputs: [[0, 'teleport', 0, 0]] } }).ok);
  check('bad player rejected',
    !v.verify({ player: 'not-an-address', replay: goodReplay }).ok);
}

// 5. Duplicate store persists across restarts (file-backed).
{
  const file = path.join(os.tmpdir(), 'aurora-store-test-' + process.pid + '.jsonl');
  try {
    const v1 = freshVerifier(createStore(file));
    const first = v1.verify({ player: PLAYER, replay: goodReplay });
    check('persist: first ok', first.ok);
    const v2 = freshVerifier(createStore(file)); // simulated restart
    const retry = v2.verify({ player: PLAYER, replay: goodReplay });
    check('persist: retry after restart returns same signature',
      retry.ok && retry.signature === first.signature);
    check('persist: exact copy other player after restart rejected 409',
      v2.verify({ player: '0x' + 'bad'.padStart(64, '0'), replay: goodReplay }).status === 409);
  } finally { fs.rmSync(file, { force: true }); }
}

// 6. Server refuses to sign unbound: no Board ID => throw at startup.
{
  let threw = false;
  try {
    createVerifier({ signingKey: privateKey, store: createStore(null), env: {} });
  } catch (_) { threw = true; }
  check('missing AURORA_BOARD_ID refuses to start', threw);
}

// 7. HTTP integration.
async function httpTest() {
  const v = freshVerifier();
  const server = createServer(v);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const health = await (await fetch(base + '/health')).json();
    check('HTTP /health exposes pubkey + boardId',
      health.ok && health.serverPubkey === v.pubkeyHex && health.boardId === BOARD);
    const res = await fetch(base + '/verify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ player: PLAYER, replay: { ...goodReplay, score: 1 } }),
    });
    const out = await res.json();
    check('HTTP /verify signs server score', res.status === 200 && out.score === idle.score);
    const res2 = await fetch(base + '/verify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ player: PLAYER, replay: goodReplay }),
    });
    const out2 = await res2.json();
    check('HTTP retry -> 200 same signature',
      res2.status === 200 && out2.signature === out.signature && out2.idempotent === true);
    const res3 = await fetch(base + '/verify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ player: '0x' + 'bad'.padStart(64, '0'), replay: goodReplay }),
    });
    check('HTTP exact copy other player -> 409', res3.status === 409);
  } finally { server.close(); }
}

httpTest().then(() => {
  console.log(fail ? fail + ' FAILURES' : 'ALL PASS');
  process.exitCode = fail ? 1 : 0;
}).catch((e) => { console.error(e); process.exitCode = 1; });
