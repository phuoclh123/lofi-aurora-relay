# Lofi: Aurora Relay 🏮

**Draw the aurora. Deliver the light.**

A cozy 75-second mini-game built for **CLAY Hackathon III** (Lofi the Yeti × Sui), mini-game track.

![Key art](assets/keyart.svg)

## Play

Open `index.html` in any modern browser, or serve the folder:

```bash
python3 -m http.server 8000
# http://localhost:8000
```

No wallet, no sign-up, no install. Works with mouse, touch, and keyboard.

## How it plays

- **Drag anywhere** to paint a glowing aurora ribbon — Lofi glides along the wind you draw.
- Collect **aurora orbs** (+100 × combo; combo grows per orb, resets on a storm hit).
- Pick up **lanterns** (carry up to five at once) and deliver them together to the **igloo** for a multiplied payout — delivering more lanterns at once scores far more per lantern.
- Dodge **storm clouds** — three hits end the run. Timer: 75 seconds.
- WASD / arrow keys also steer. `P` pauses, `M` mutes.
- End screen gives score, lanterns delivered, best combo, rank (Snow Cub → Aurora Keeper) and a copyable score card.

## Why this mechanic

Most mini-games move a character *through* a world. Aurora Relay makes the player **draw the world Lofi moves through** — every run paints a different aurora over the valley, so screenshots and demo clips never look the same twice. One input (drag) is the whole control scheme, which keeps the first 10 seconds instantly readable for judges and casual players.

## Daily Challenge & verifiable replays

- **📅 Daily Challenge**: one seed per UTC day (`dailySeed`), so everyone plays the same map; free play uses a random seed. Daily best is kept locally. Gameplay RNG is split into independent storm/orb/lantern/drop streams (and the orb timer always draws even at the on-screen cap), so different play on the same seed still sees the same sequence of storms, orb spawns and fresh lanterns.
- Every run records a **replay** `{version: 2, seed, mode, date, ticks, score, inputs}` where inputs are tick-stamped tuples `[tick, type, x, y]` with rounded coordinates (`cancel` = interrupted touch, ends the stroke with no extra point). Copy it from the end screen.
- All gameplay logic lives in **`sim.js`** — a dependency-free module that runs identically in the browser and in Node. `game.js` is presentation only (canvas, audio, HUD) and records inputs as they are applied. Re-simulating a replay with `runReplay()` reproduces the exact score, which is what the planned server verifier (GĐ3b) will sign before a score reaches the Sui leaderboard.
- Tests: `node tools/aurora_spec.js` (rules), `node tools/replay_test.js` (replay determinism; also verifies an external replay file passed as an argument).

## Tech

- Vanilla HTML/CSS/JS + Canvas 2D. Zero dependencies, zero build step.
- Original painterly art made for this entry (background, Lofi sprite, igloo/lantern/storm/orb props, logo, key art) — see `assets/`.
- Procedural lofi pad + SFX via WebAudio; no audio files.
- Local personal best via `localStorage`. Score card is local — nothing is claimed on-chain.

## Sui direction (honest status)

GĐ3b code is complete but **not deployed**: a verifier server
(`server/`) re-simulates Daily replays with `sim.js`, computes the
score itself (client score/ticks are ignored), rejects duplicates,
and Ed25519-signs the result; the Move package
(`contracts/aurora_leaderboard/`) verifies that signature on-chain,
blocks replay reuse, and keeps a top 10 per day. This blocks score
forgery, not bots. The signing key lives only in server environment
variables — never in git or the client. A wallet is only needed to
*save* a score, never to play. Deploy steps and limits:
`server/README.md`. (`contracts/aurora_relay.move` is the earlier
superseded draft.)

## QA

Automated playthrough (headless Chromium, real time) covers: start, orb scoring, lantern pickup, delivery, storm damage, pause/resume, time-up game over — 8/8 pass, no console errors. Run it with the dev server up:

```bash
node tools/qa-cdp.mjs
```

Art assets ship as SVG files wrapping the original raster art (data URI), so the whole game hosts as plain text with zero build step; visuals are identical to the original PNG/JPG art.

## License

Code: MIT. Art: original to this entry, all rights reserved by the author; Lofi the Yeti is a character of the Lofi community, featured here for the CLAY Hackathon III mini-game track.
