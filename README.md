# Open Weather Simulator

Interactive 2D quasigeostrophic weather sandbox. Edit the atmosphere, run it forward, and branch from any moment.

## Run locally

Open `index.html` in a browser, or serve the folder:

```bash
python3 -m http.server 8765 --bind 127.0.0.1
```

Then visit `http://127.0.0.1:8765`.

## What it simulates

- Five coupled levels: 850, 700, 500, 300, and 250 hPa
- Synthetic start states (waves on a jet, blocking high, deep trough)
- Derived fields: temperature, wind, rain/snow, cloud, MSLP
- Severe-weather diagnostics: CAPE, CINH, lightning probability
- Surface-based / 850 hPa parcel convection that can feed convective rain
- Higher-resolution terrain, land/sea mask and SST climate that change drag, heating, orographic rain and near-surface temperature
- Extended grids up to Extreme (~30 km), web-worker integration, CFL substepping, surface energy budget, moisture and convective rain

## Controls

- **Play / speed**: integrate the model
- **Warm / Cool / Add low / Add high / Move L/H**: edit *Your run*
- **Make this the new start**: rebase the Original on the current state
- **Save / Load**: checkpoint JSON states
- Layer, region, resolution, palette, and opacity controls are in the top bar

## Notes

Coastlines are coarse outlines. Domain is 20–80°N. This is a teaching/prototype model, not operational NWP.
