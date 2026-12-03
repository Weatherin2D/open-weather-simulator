# Open Weather Simulator

Interactive 2D quasigeostrophic weather sandbox. Edit the atmosphere, run it forward, and branch from any moment.

## Run locally

Serve the folder (needed so `data/` packs and samples can load):

```bash
python3 -m http.server 8765 --bind 127.0.0.1
```

Then visit `http://127.0.0.1:8765`.

## Domain setup

On launch, pick a rectangular domain on the world map (drag to move, corner handles to resize). Choose **domain resolution** (grid spacing inside the box) and **outer resolution** (coarser parent hemisphere that nests into the domain rim each hour). **Full hemisphere** keeps the classic equator–80° channel. Use **Change domain** in the toolbar to return to the picker.

## What it simulates

- Limited-area domains anywhere midlatitude, or a full-hemisphere channel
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

- **Domain picker**: area, size, domain Δx, outer Δx, start date
- **Sandbox UI** (Weather3D-like): top clock/speed bar, left tabs (Weather / Layers / Edit / Settings), full-bleed map
- **Play / speed**: integrate the model; scrub the timeline to branch edits
- **Edit tools**: Warm / Cool / Add low / Add high / Move L/H on the map
- **Save / Load**: checkpoint JSON (`format: 3`)

## Rebuild data / smoke

```bash
node scripts/bake-env.mjs
node scripts/bake-sample.mjs
node scripts/smoke.mjs
```

## Notes

Forecast steps run only on a WebGL2 float-texture GPGPU backend (`gpu.js`). A small CPU helper still builds initial conditions and edits, then uploads them; there is no CPU forecast fallback. QG midlatitude dynamics with an equatorial sponge (QG is not valid on the equator). `index2.html` mirrors `index.html`. Teaching/prototype model, not operational NWP.
