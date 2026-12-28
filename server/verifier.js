/* LOFI: AURORA RELAY — server-side replay verifier (GĐ3b).
 *
 * Trust model (read before deploying):
 * - The client sends ONLY { player, replay: {version, seed, mode, date,
 *   ticks, inputs} }. Any score the client claims is IGNORED; the score
 *   is recomputed here by re-simulating the replay with the exact same
 *   sim.js the browser runs. This blocks score forgery, NOT bots or
 *   tool-assisted play — a bot can produce a perfectly valid replay.
 * - Only Daily Challenge runs are signed: mode must be "daily", seed
 *   must equal dailySeed(date), and the date must be today (UTC) — or
 *   yesterday only during the first 15 minutes after 00:00 UTC, for
 *   runs that cross midnight. After 00:15 UTC yesterday is closed.
 * - Only finished runs are signed: the re-simulation must reach game
 *   over, and the client's declared ticks must cover the simulated
 *   end tick (a truncated replay is rejected as unfinished).
 * - Idempotent retry: the same player resubmitting the exact same
 *   replay (hash of version+seed+inputs) gets the exact same signed
 *   payload back, even after the date window closes — a dropped
 *   connection or failed on-chain tx must not lose the score. The
 *   exact same replay under a different player is rejected (409),
 *   here and again on-chain (used-replay table in the Move contract).
 * - LIMIT, stated plainly: this does NOT stop replay copying. Anyone
 *   who obtains another player's inputs can add a harmless extra
 *   input, producing a different hash that this server will sign for
 *   their own wallet. The mitigation is operational, not
 *   cryptographic: never publish day D inputs/replay (API, Walrus,
 *   ghost) before the server closes day D at 00:15 UTC on D+1.
 * - The signature binds Board object ID + player address + day +
 *   score + replay hash, so a signed payload cannot be reused by
 *   another wallet, for another day/score, or on another Board
 *   deployment (e.g. testnet signature on a different Board).
 *
 * Signing key: Ed25519 private key comes from the environment
 * (AURORA_SIGNING_KEY_PEM or AURORA_SIGNING_KEY_FILE). It must NEVER
 * be committed to git or shipped to the client. See server/README.md.
 */
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const sim = require('../sim.js');

const DOMAIN = Buffer.from('AURORA_RELAY_V1', 'utf8'); // 15 bytes
const DAY_MS = 86400000;
const YESTERDAY_GRACE_MS = 15 * 60 * 1000; // yesterday closes 00:15 UTC

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest(); }

// Canonical replay identity: version + seed + inputs only. Mode/date are
// implied by the seed check; score/ticks are client claims, excluded.
function replayHash(replay) {
  const canonical = JSON.stringify([replay.version, replay.seed, replay.inputs]);
  return sha256(Buffer.from(canonical, 'utf8'));
}

// Message layout — MUST match build_message() in leaderboard.move:
//   "AURORA_RELAY_V1" (15) || board_id (32) || player (32)
//   || day u64 LE (8) || score u64 LE (8) || replay_hash (32)
//   = 127 bytes. Board ID binds the signature to one deployment.
function buildMessage(boardBytes, playerBytes, day, score, hashBytes) {
  const dayBuf = Buffer.alloc(8); dayBuf.writeBigUInt64LE(BigInt(day));
  const scoreBuf = Buffer.alloc(8); scoreBuf.writeBigUInt64LE(BigInt(score));
  return Buffer.concat([DOMAIN, boardBytes, playerBytes, dayBuf, scoreBuf, hashBytes]);
}

function parseAddress(addr) {
  if (typeof addr !== 'string') return null;
  const hex = addr.startsWith('0x') ? addr.slice(2) : addr;
  if (!/^[0-9a-fA-F]{1,64}$/.test(hex)) return null;
  return Buffer.from(hex.padStart(64, '0'), 'hex');
}
const parsePlayer = parseAddress;

function utcDateStr(ms) { return new Date(ms).toISOString().slice(0, 10); }
function dayNumber(dateStr) {
  return Math.floor(Date.parse(dateStr + 'T00:00:00Z') / DAY_MS);
}

function loadSigningKey(env) {
  env = env || process.env;
  let pem = env.AURORA_SIGNING_KEY_PEM;
  if (!pem && env.AURORA_SIGNING_KEY_FILE) {
    pem = fs.readFileSync(env.AURORA_SIGNING_KEY_FILE, 'utf8');
  }
  if (!pem) {
    throw new Error(
      'No signing key: set AURORA_SIGNING_KEY_PEM or AURORA_SIGNING_KEY_FILE ' +
      '(see server/README.md). Refusing to start without one.');
  }
  const key = crypto.createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Signing key must be Ed25519');
  return key;
}

function rawPublicKey(privateKey) {
  const der = crypto.createPublicKey(privateKey)
    .export({ type: 'spki', format: 'der' });
  return der.subarray(der.length - 32); // last 32 bytes = raw Ed25519 key
}

/* Duplicate/idempotency store: in-memory map replayHash -> record
 * {player, day, score, boardId, payload}, optionally appended to a
 * JSONL file (AURORA_STORE_FILE) so restarts keep both rejecting
 * other players' exact copies and returning the same signed payload
 * to the original player. The stored payload contains only public
 * data (signature/message), never the signing key. For real
 * production use a database; the on-chain used-replay table is the
 * final line of defence either way. */
function createStore(file) {
  const seen = new Map();
  if (file && fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line);
        if (rec && rec.replayHash) seen.set(rec.replayHash, rec); // last wins
      } catch (_) {}
    }
  }
  return {
    has: (h) => seen.has(h),
    get: (h) => seen.get(h),
    add: (h, meta) => {
      const rec = { replayHash: h, ...meta };
      seen.set(h, rec);
      if (file) fs.appendFileSync(file, JSON.stringify(rec) + '\n');
    },
    size: () => seen.size,
  };
}

function createVerifier(opts) {
  opts = opts || {};
  const env = opts.env || process.env;
  const signingKey = opts.signingKey || loadSigningKey(env);
  const store = opts.store || createStore(env.AURORA_STORE_FILE);
  const now = opts.now || (() => Date.now());
  const pubkey = rawPublicKey(signingKey);
  // Board ID is part of the signed message: one server instance signs
  // for exactly one Board deployment. Refuse to start without it, so
  // a signature can never be minted unbound / reused across Boards.
  const boardBytes = parseAddress(opts.boardId || env.AURORA_BOARD_ID);
  if (!boardBytes) {
    throw new Error(
      'No Board ID: set AURORA_BOARD_ID to the shared Board object ID ' +
      '(see server/README.md). Refusing to start without one.');
  }
  const boardId = '0x' + boardBytes.toString('hex');

  // Returns { ok:true, ...signed payload } or { ok:false, status, error }.
  function verify(body) {
    const fail = (status, error) => ({ ok: false, status, error });
    if (!body || typeof body !== 'object') return fail(400, 'body must be an object');
    const playerBytes = parsePlayer(body.player);
    if (!playerBytes) return fail(400, 'player must be a Sui address (hex, <=32 bytes)');
    const player = '0x' + playerBytes.toString('hex');
    const replay = body.replay;
    if (!replay || typeof replay !== 'object') return fail(400, 'replay missing');

    // Idempotent retry FIRST, before the date window: if this exact
    // replay was already signed for this exact player, return the
    // exact same payload. This issues no new signature, so it is safe
    // even after the day closes, and a lost response / failed tx can
    // always be retried. Exact same replay, different player: 409.
    // (A modified copy has a different hash and is NOT stopped here —
    // see the LIMIT note at the top; keep day-D inputs unpublished
    // until 00:15 UTC on D+1.)
    let hash = null, hashHex = null, existing = null;
    if (replay.version !== undefined && replay.seed !== undefined &&
        Array.isArray(replay.inputs)) {
      hash = replayHash(replay);
      hashHex = hash.toString('hex');
      existing = store.get(hashHex);
    }
    if (existing) {
      if (existing.player !== player) {
        return fail(409, 'replay already submitted by another player');
      }
      if (existing.payload && existing.payload.signature) {
        if (existing.boardId && existing.boardId !== boardId) {
          return fail(409, 'replay already signed for a different Board');
        }
        return { ...existing.payload, ok: true, idempotent: true };
      }
      // Legacy record without a stored payload: fall through and
      // re-sign only if still inside the date window below.
    }

    // Daily-only, seed bound to the UTC date. Yesterday is accepted
    // only in the first 15 minutes after 00:00 UTC.
    if (replay.mode !== 'daily') return fail(400, 'only Daily Challenge runs are signed');
    const nowMs = now();
    const today = utcDateStr(nowMs);
    const yesterday = utcDateStr(nowMs - DAY_MS);
    const msIntoToday = nowMs - Date.parse(today + 'T00:00:00Z');
    const yesterdayOpen = msIntoToday < YESTERDAY_GRACE_MS;
    if (replay.date !== today && !(replay.date === yesterday && yesterdayOpen)) {
      return fail(400,
        'replay date must be today (UTC), or yesterday before 00:15 UTC; got ' +
        replay.date);
    }
    const expectedSeed = sim.dailySeed(new Date(replay.date + 'T00:00:00Z'));
    if (replay.seed !== expectedSeed) {
      return fail(400, 'seed does not match dailySeed(' + replay.date + ')');
    }

    // Re-simulate. Client score/ticks are never trusted for the result:
    // we strip ticks so the sim always runs to game over, and ignore
    // any claimed score entirely.
    let result;
    try {
      result = sim.runReplay({ version: replay.version, seed: replay.seed, inputs: replay.inputs });
    } catch (e) {
      return fail(400, 'invalid replay: ' + e.message.replace(/^invalid replay: /, ''));
    }
    if (!result.over) return fail(422, 'run did not finish');
    if (!Number.isInteger(replay.ticks) || replay.ticks < result.ticks) {
      return fail(422, 'unfinished run: declared ticks do not cover the simulated end');
    }
    if (!hash) { hash = replayHash(replay); hashHex = hash.toString('hex'); }

    const day = dayNumber(replay.date);
    const message = buildMessage(boardBytes, playerBytes, day, result.score, hash);
    const signature = crypto.sign(null, message, signingKey);
    const payload = {
      ok: true,
      boardId,
      player,
      date: replay.date,
      day,
      score: result.score,           // server-computed, never client's
      rank: result.rank,
      delivered: result.delivered,
      bestCombo: result.bestCombo,
      ticks: result.ticks,
      replayHash: hashHex,
      message: message.toString('hex'),
      signature: signature.toString('hex'),
      serverPubkey: pubkey.toString('hex'),
    };
    store.add(hashHex, { player, day, score: result.score, boardId, payload });
    return payload;
  }

  return { verify, pubkeyHex: pubkey.toString('hex'), boardId, store };
}

module.exports = {
  createVerifier, createStore, loadSigningKey, rawPublicKey,
  buildMessage, replayHash, parsePlayer, parseAddress, dayNumber,
  DOMAIN, YESTERDAY_GRACE_MS,
};
