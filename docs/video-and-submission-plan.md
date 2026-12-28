# Video + submission plan — Lofi: Aurora Relay

**Rule: do not submit until Le approves the visuals.** Safe deadline 30/12/2026 (VN).

## Demo video 3–5 min (record only after Le approves art)
1. 0:00–0:20 — Menu/key art. One line: "Draw the aurora. Deliver the light." Click Play.
2. 0:20–1:20 — Full run, mouse drag only: draw long ribbons, collect orbs, combo climbs.
3. 1:20–2:00 — Lantern pickup → delivery to igloo (+500, +5s). Show objective text change.
4. 2:00–2:30 — Storm hit (heart + combo reset), recover, second delivery.
5. 2:30–3:10 — Timer ends → score card, rank, Copy score card. Show personal best on menu.
6. 3:10–3:40 — Phone landscape clip (touch drag) + keyboard steering, 10s each.
7. 3:40–4:10 — Repo tour: zero-dependency code, original art, Move draft (state clearly: not deployed), QA script 8/8.
8. Close: logo + "Built for CLAY Hackathon III — Lofi × Sui."

Recording notes: 1280×720 window, hide bookmarks bar, game sound on (lofi pad is procedural), no face cam needed. Export 1080p MP4, upload unlisted/public per form requirement, paste link in README + form.

## Submission checklist
- [ ] Le approves visuals (menu + gameplay screenshots)
- [ ] Public GitHub repo created, README/key art/logo in place, play link (GitHub Pages) verified live
- [ ] Demo video recorded + link tested logged-out
- [ ] Form at hackathon.lofitheyeti.com: title "Lofi: Aurora Relay", logo `assets/logo.svg`, repo URL, video URL
- [ ] Ask organizers (X/Discord) about payout method + VN eligibility before final submit if no reply by 29/12, submit anyway only with Le's call
- [ ] Submit before 30/12/2026 VN; screenshot confirmation email/page
- [ ] Post score card / clip to X tagging @lofitheyeti only after submission (Le approves text)

## Repo plan
- Name: `lofi-aurora-relay`
- Structure: `index.html`, `style.css`, `game.js`, `assets/`, `contracts/`, `docs/`, `screenshots/`, `tools/`
- GitHub Pages from `main` root → playable link for judges.
- Do not commit `assets/raw/` generation intermediates or `dist/` standalone build.
