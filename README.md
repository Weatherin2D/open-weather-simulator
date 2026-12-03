# Open Weather Simulator

Interactive 2D quasigeostrophic weather sandbox. Edit the atmosphere, run it forward, and branch from any moment.

## Run locally

Serve the folder (needed so `data/` packs and samples can load):

```bash
python3 -m http.server 8765 --bind 127.0.0.1
```

Then visit `http://127.0.0.1:8765`.

## What it simulates

- Dual hemisphere modes: Northern or Southern, **equator to 80°**
- Five coupled levels: 850, 700, 500, 300, and 250 hPa
- Stabilized QG core tuned toward Weather3D-like midlatitude systems: softer hyperviscosity, ~3.5-day zonal relax, stationary-wave nudge, delayed condensation, land–sea flux contrast
- Above High resolution, harmonic/biharmonic viscosity scale with grid spacing so finer runs stay numerically stable
- Grids finer than High integrate one model hour at a time with packed GPU readbacks so the page stays responsive
- Synthetic starts plus baked analysis samples under `data/samples/`
- Two-layer moisture with emergent condensation–heating
- CAPE/CIN-triggered convection (deep heating profile when CAPE is large)
- Soft-capped orographic upslope rain with a weak rain shadow
- Stability-dependent boundary layer for 10 m wind and surface fluxes
- Start-date season, SST, sea ice, snow pack, soil moisture
- Natural Earth–based land/elev/SST packs and coast strokes
- Lightning stays a display diagnostic from CAPE and cloud
- CAPE uses layer RH and parcel θe (shared by physics and maps); topographic PV and Ekman turning respect hemisphere; SST season matches atmospheric heating

## Controls

- **Hemisphere / Start date / Start**: domain, season, and IC
- **Play / speed**: integrate the model (up to 768 h/s on GPU with larger step batches)
- **Resolution**: Low through Hyper (~470 km down to ~18 km); finer grids keep the same moist physics and CFL substepping
- **Warm / Cool / Add low / Add high / Move L/H**: edit *Your run*
- **Save / Load**: checkpoint JSON (`format: 3`)

## Rebuild data / smoke

```bash
node scripts/bake-env.mjs
node scripts/bake-sample.mjs
node scripts/smoke.mjs
```

## Notes

Forecast steps run only on a WebGL2 float-texture GPGPU backend (`gpu.js`). A small CPU helper still builds initial conditions and edits, then uploads them; there is no CPU forecast fallback. QG midlatitude dynamics with an equatorial sponge (QG is not valid on the equator). `index2.html` mirrors `index.html`. Teaching/prototype model, not operational NWP.
