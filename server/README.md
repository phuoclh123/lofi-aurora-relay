# Aurora Relay verifier server + Sui leaderboard (GĐ3b)

Status: **code complete, NOT deployed.** No server is running publicly
and the Move package has not been published to testnet yet. Move unit
tests were executed 2026-12-24 with Sui CLI 1.86.1: **13/13 PASS**
(run against a local copy of the Sui framework at the same
`framework/testnet` revision because git fetch was unavailable on the
build machine; `Move.toml` still declares the git dependency).
Re-run `sui move test` in the package before publishing.

## What it proves, and what it doesn't

The server re-simulates the player's replay with the same `sim.js`
the browser runs and signs the score it computed itself. Client-sent
`score`/`ticks` are never trusted. This blocks **score forgery**; it
does **not** block bots or tool-assisted play — a bot produces a
valid replay. It also does **not** stop replay copying: anyone who
obtains another player's inputs can add a harmless extra input,
producing a different replay hash that the server will sign for their
own wallet. The mitigation is operational: **never publish day D
inputs/replay (API, Walrus, ghost) before the server closes day D at
00:15 UTC on D+1**; from 00:15 UTC they may be published. Don't
market it as absolute anti-cheat.

## Signing key — where it lives

- Ed25519 private key, read **only** from environment:
  `AURORA_SIGNING_KEY_PEM` or `AURORA_SIGNING_KEY_FILE`.
- The server refuses to start without it. It is never in git, never
  in the client bundle. `.gitignore` blocks `*.pem` / `.env`.
- Generate once, store in a secret manager:
  ```bash
  node tools/gen_server_key.js > /secure/path/aurora-key.pem
  # stderr prints the pubkey hex to set on-chain
  ```
- Rotate: generate a new key, call `set_server_pubkey` with AdminCap,
  restart the server with the new key. Old signatures stop verifying
  on-chain immediately.

## Run the server

```bash
AURORA_SIGNING_KEY_FILE=/secure/path/aurora-key.pem \
AURORA_BOARD_ID=0x<shared Board object ID> \
AURORA_STORE_FILE=/var/lib/aurora/submitted.jsonl \
PORT=8787 node server/verify-server.js
```

- `GET /health` → `{ ok, serverPubkey, boardId }`
- `POST /verify` `{ player, replay }` → signed payload
  `{ boardId, player, date, day, score, rank, replayHash, message, signature, serverPubkey }`
- The server refuses to start without `AURORA_BOARD_ID`: every
  signature is bound to that one Board deployment.
- Only Daily Challenge runs; seed must equal `dailySeed(date)`; run
  must be finished. Date = today UTC, or yesterday **only before
  00:15 UTC** (15-minute grace for runs crossing midnight).
- Idempotent retry: same player + exact same replay returns the
  exact same signed payload (also after restart / after the day
  closes), so a dropped connection or failed tx never loses a
  score. The exact same replay under another player is 409, here
  and on-chain. A *modified* copy is not stopped — see above.
- Body cap 2 MB, 30 req/min/IP. Put it behind HTTPS in production.
- Duplicate store is a JSONL file — fine for a hackathon, use a real
  database for production. The on-chain table is the backstop.

## Deploy the Move package (testnet) — Le does this

1. Install Sui CLI, create/import a testnet wallet, get testnet SUI
   from the faucet. **Never use a mainnet wallet or real funds.**
2. `cd contracts/aurora_leaderboard && sui move test` — all tests
   must pass before publishing.
3. `sui client publish --gas-budget 100000000` → note the Package ID
   and the shared `Board` object ID from the output; keep the
   `AdminCap` in the deployer wallet.
4. Start the verifier with `AURORA_BOARD_ID=<BOARD_ID>` (signatures
   are bound to this Board; a testnet signature cannot be reused on
   another Board). Then set the server pubkey (hex from `gen_server_key.js` / `/health`):
   ```bash
   sui client call --package <PKG> --module leaderboard \
     --function set_server_pubkey \
     --args <ADMIN_CAP_ID> <BOARD_ID> <PUBKEY_HEX_AS_VECTOR>
   ```
5. Players (GĐ3c UI) call `submit_score(board, clock, day, score,
   replay_hash, signature)` from their own wallet, passing the
   shared Clock object `0x6` — anyone may call it, the server
   signature bound to Board + their address is the gate. The
   contract only accepts day = today or yesterday (UTC by Clock);
   top 10 keeps each wallet's best score only. No wallet is ever
   needed to *play*.

## Message format (server ↔ Move, must stay identical)

"AURORA_RELAY_V1" || board_id(32) || player(32) || day u64 LE || score u64 LE || replay_hash(32)`
= 127 bytes, Ed25519. `day` = days since Unix epoch (UTC date of the
Daily). Implemented in `server/verifier.js:buildMessage` and
`leaderboard.move:build_message`; cross-checked by test vectors in
`contracts/aurora_leaderboard/tests/leaderboard_tests.move`.

## Known limits

- Safari/iPhone replay → Node verification not yet measured
  (Math.sin/hypot ulp differences). Test one real iPhone run before
  relying on it.
- Server is a single trusted signer: if its key leaks, anyone can
  forge scores until the pubkey is rotated on-chain.
- A player can submit many different runs per day; top 10 keeps
  only their single best score, so one wallet cannot fill the board.
- Exact-replay duplicate protection is first-come: if a copied exact
  replay is submitted by another wallet first, the original player
  gets 409. Keeping day-D inputs unpublished until 00:15 UTC on D+1
  (above) is what prevents this in practice.
