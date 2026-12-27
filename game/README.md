# PASS COURSE – game prototype

First-person soccer decision game. See `../docs/requirements/README.md` for the full spec.

- `src/core/` – simulation, pure TypeScript, no DOM. Fixed 50Hz tick, seeded RNG, deterministic (replay = same seed + same inputs).
- `src/core/variation.ts` – a fresh layout per attempt from a seed: mirrored sides, nudged positions, one open teammate, keeper off-centre.
- `src/core/evaluation.ts` – scores look / receive / decide from outside the simulation, writes the advice and the replay pauses.
- `src/ui/` – touch controls, synthesized audio, glossary, tutorial coach.
- `src/view2d/` – top-down canvas renderer (briefing board, Eagle Eye, replay).
- `src/view3d/` – first-person Three.js view. `models.ts` generates the player and ball models in code (no external model files): articulated low-poly players with kit textures (shirt numbers, per-side kits, varied skin/hair), a run cycle driven by sim velocity, and a paneled ball that rolls with its movement. `preview.html` (vite dev only) shows the models from a third-person camera.
- `src/situations/` – situation data (JSON, schema from `05_tech.md` §7).
- `tests/` – determinism, model, and situation checks (LV-404: the model answer must clear 80%+, standing still must not clear, and a player who never looks around must clear 30% or less over 60 random layouts). Stage checks are split into `stages-*.test.ts` so they run in parallel.

Add `?dev` to the URL for the overhead view during play and the event log.

```sh
npm install
npm run dev     # local dev server
npm test        # simulation tests
npm run build   # static site in dist/ (deploy to Cloudflare Pages)
```

## Deviations from the requirement docs (to fold back into GD)
- GD-104 (pass cut): the receiver is part of the race. A defender only wins a point on the ball's path if he gets there before both the ball and the receiver. Without this, a CB 7m away "cut" passes the receiver was already standing on.
- GD-P15: cut sigmoid slope k = 8 (spec: 4). With k = 4 a defender 0.3s late still cut 23% of passes and almost no lane ever passed the 70% request threshold.
- Receive assist: with no movement input, the player steps onto the line of a pass coming to him.
- Pass cuts: a lane at 80%+ is never cut and a defender who wins the cut roll really reaches the ball, so what the player saw is what happens. Teammates only answer a call at 80%+ (D-20 says 70%).
- Calm time: while a teammate holds the ball, the press only shadows for the first 10s (14s with assist).
- Pass stages: one teammate is kept open and most others are closed off; giving the ball straight back does not clear, it restarts step 1.
- Scoring uses look / receive / decide instead of position / pass / dribble themes (weights 30/30/40, then 70% process + 30% outcome as specified).
- Eagle Eye gauge: +25% per useful scan (spec 12%), because the gauge does not carry over and attempts last 10-20s.
- Player movement (`PLAYER_MOVE`): friction-based like PC shooters instead of a flat 7 m/s^2. Stops in about 0.25s (was 0.6-1.0s), reverses in under 0.1s. AI players keep the old limits. Checked by `tests/feel.test.ts`.
- Shoulder check: the flick gesture (UX-121/122) is replaced by a look-around button (hold and drag = head only, tap = look behind), so a fast look swipe never takes the view over.
- Camera: drawn between simulation steps, light head bob and sprint FOV (+4 deg vertical); both can be turned off in the menu.
- The open teammate stays put once the lane from the player on the ball is 80%+, instead of running into cover.
- Shots: the keeper is modelled by reach over time (no xG); scoring without receiving in the zone also clears.
