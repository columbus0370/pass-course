# PASS COURSE – game prototype

Step 1: top-down practice pitch (PC browser). See `../docs/requirements/README.md` for the full spec.

- `src/core/` – simulation, pure TypeScript, no DOM. Fixed 50Hz tick, seeded RNG, deterministic (replay = same seed + same inputs).
- `src/view2d/` – top-down canvas renderer.
- `src/view3d/` – first-person Three.js view. `models.ts` generates the player and ball models in code (no external model files): articulated low-poly players with kit textures (shirt numbers, per-side kits, varied skin/hair), a run cycle driven by sim velocity, and a paneled ball that rolls with its movement. `preview.html` (vite dev only) shows the models from a third-person camera.
- `src/situations/` – situation data (JSON, schema from `05_tech.md` §7).
- `tests/` – determinism, model, and situation checks (LV-404: model answer must clear 80%+, standing still must not clear).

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
