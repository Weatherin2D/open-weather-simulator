# Open Weather Simulator

Interactive 2D quasigeostrophic weather sandbox. Edit the atmosphere, run it forward, and branch from any moment.

## Run locally

Serve the folder (needed so `data/` packs and samples can load):

```bash
python3 -m http.server 8765 --bind 127.0.0.1
```

Then visit `http://127.0.0.1:8765`.

## What it simulates

- Dual hemisphere modes: Northern `20–80°N` or Southern `20–80°S`
- Five coupled levels: 850, 700, 500, 300, and 250 hPa
- Synthetic starts (waves / blocking / trough) plus baked analysis samples under `data/samples/`
- Two-layer moisture (low / mid) with a single emergent condensation–heating path
- Surface climate: start-date season, SST, sea ice, snow pack, soil moisture
- Natural Earth–based land/elev/SST packs (`data/env/`) and richer coast strokes
- Diagnostics only: CAPE, CINH, lightning
- Web workers, CFL substepping, grids up to Extreme (~30 km)

## Controls

- **Hemisphere / Start date / Start**: domain, season, and IC
- **Play / speed**: integrate the model
- **Warm / Cool / Add low / Add high / Move L/H**: edit *Your run*
- **Make this the new start**: rebase the Original on the current state
- **Save / Load**: checkpoint JSON states (`format: 3`)

## Rebuild data (optional)

```bash
node scripts/bake-env.mjs
node scripts/bake-sample.mjs
node scripts/smoke.mjs
```

## Notes

Domain is midlatitude only (no tropics rewrite). `index2.html` mirrors `index.html`. Teaching/prototype model, not operational NWP.
