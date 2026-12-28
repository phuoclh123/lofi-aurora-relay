/* Aurora Relay verifier HTTP server (GĐ3b). Zero dependencies.
 *   AURORA_SIGNING_KEY_FILE=/path/to/key.pem \
 *   AURORA_BOARD_ID=0x<shared Board object ID> \
 *   node server/verify-server.js
 * Endpoints:
 *   GET  /health  -> { ok, serverPubkey, boardId }
 *   POST /verify  -> { player, replay } => signed score payload
 *     (same player + same replay again => same payload, idempotent)
 * See server/README.md for key generation and deployment notes.
 * The signing key is read from the environment only — never commit it.
 * No endpoint serves replay inputs: day D inputs must stay unpublished
 * until the server closes day D at 00:15 UTC on D+1 (copying limit).
 */
'use strict';
const http = require('http');
const { createVerifier } = require('./verifier.js');

const MAX_BODY = 2 * 1024 * 1024; // replays are small; cap abuse
const RATE = { windowMs: 60000, max: 30 }; // per IP per minute

function createServer(verifier) {
  const hits = new Map();
  return http.createServer((req, res) => {
    const send = (status, obj) => {
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      });
      res.end(JSON.stringify(obj));
    };
    if (req.method === 'OPTIONS') return send(204, {});
    if (req.method === 'GET' && req.url === '/health') {
      return send(200, { ok: true, serverPubkey: verifier.pubkeyHex, boardId: verifier.boardId });
    }
    if (req.method !== 'POST' || req.url !== '/verify') {
      return send(404, { ok: false, error: 'not found' });
    }
    const ip = req.socket.remoteAddress || '?';
    const now = Date.now();
    const bucket = (hits.get(ip) || []).filter((t) => now - t < RATE.windowMs);
    if (bucket.length >= RATE.max) return send(429, { ok: false, error: 'rate limited' });
    bucket.push(now); hits.set(ip, bucket);

    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { send(413, { ok: false, error: 'body too large' }); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => {
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch (_) { return send(400, { ok: false, error: 'invalid JSON' }); }
      const out = verifier.verify(body);
      send(out.ok ? 200 : out.status, out);
    });
  });
}

if (require.main === module) {
  const verifier = createVerifier(); // throws if no key/Board ID — by design
  const port = Number(process.env.PORT || 8787);
  createServer(verifier).listen(port, () => {
    console.log('Aurora verifier on :' + port);
    console.log('Board ID (signatures are bound to it): ' + verifier.boardId);
    console.log('Server pubkey (set this on-chain): ' + verifier.pubkeyHex);
  });
}

module.exports = { createServer };
