#!/usr/bin/env node
/**
 * Bake analysis-like initial conditions for Medium grid (NH + SH).
 * Prefers Open-Meteo historical pressure-level heights; falls back to
 * structured synthetic "analysis" fields if the network request fails.
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const NX = 112, NY = 37, N = NX * NY, NLEV = 5, LAT0 = 0, LAT1 = 80;
const D = (LAT1 - LAT0) * 111200 / (NY - 1);
const F0ABS = 1.03e-4, G = 9.81;
const PL = [250, 300, 500, 700, 850];
const UJ = [39, 37, 25, 15, 9];

function latOf(j, hemi) { return hemi * (LAT0 + j * (LAT1 - LAT0) / (NY - 1)); }

function enc(a) {
  // Always store Float32 for portability / smaller files
  const f32 = a instanceof Float32Array ? a : Float32Array.from(a);
  return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength).toString("base64");
}

async function fetchOmHeights(hemi, date) {
  // Coarse 5° mesh via Open-Meteo historical forecast API (one representative band).
  const lats = [], lons = [];
  for (let j = 0; j < 13; j++) {
    const la = hemi * (22 + j * 5);
    for (let i = 0; i < 36; i++) {
      lats.push(la);
      lons.push(-180 + i * 10);
    }
  }
  const params = new URLSearchParams({
    latitude: lats.join(","),
    longitude: lons.join(","),
    start_date: date,
    end_date: date,
    hourly: "geopotential_height_500hPa,geopotential_height_850hPa,temperature_850hPa,relative_humidity_850hPa,temperature_500hPa,relative_humidity_500hPa",
    timezone: "UTC"
  });
  const url = `https://historical-forecast-api.open-meteo.com/v1/forecast?${params}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`OM HTTP ${res.status}`);
  const data = await res.json();
  const rows = Array.isArray(data) ? data : [data];
  if (!rows.length || !rows[0].hourly) throw new Error("OM empty");
  return { rows, lats, lons };
}

function bilinearSample(field, fi, fj) {
  const i0 = Math.floor(fi), j0 = Math.floor(fj);
  const u = fi - i0, v = fj - j0;
  const i1 = (i0 + 1) % NX;
  const j1 = Math.min(j0 + 1, NY - 1);
  return (field[j0 * NX + i0] * (1 - u) + field[j0 * NX + i1] * u) * (1 - v)
    + (field[j1 * NX + i0] * (1 - u) + field[j1 * NX + i1] * u) * v;
}

function synthAnalysis(hemi, dateTag, season) {
  // Analysis-like: climatological jet + 3 traveling waves + land-fixed troughs.
  const p = new Float64Array(NLEV * N);
  const wlo = new Float32Array(N), wmid = new Float32Array(N), ts = new Float32Array(N);
  const jetLat = hemi * 48;
  const PJ = UJ.map(u0 => {
    const a = new Float64Array(NY);
    const u = j => u0 * Math.exp(-(((Math.abs(latOf(j, hemi)) - 45) / 16) ** 2)) * Math.max(0, (Math.abs(latOf(j, hemi)) - 8) / 12);
    for (let j = 1; j < NY; j++) a[j] = a[j - 1] - 0.5 * (u(j - 1) + u(j)) * D;
    return a;
  });
  const phase = season === "winter" ? 0.4 : 1.8;
  const AM = [1.25, 1.15, 1, 0.82, 0.65];
  const waves = [[3, 2.2e7, 0.2 + phase], [5, 1.4e7, 1.1 + phase], [6, 0.9e7, 2.4 + phase]];
  for (let k = 0; k < NLEV; k++) {
    for (let j = 0; j < NY; j++) {
      const e = Math.exp(-(((Math.abs(latOf(j, hemi)) - 50) / 13) ** 2));
      for (let i = 0; i < NX; i++) {
        let v = PJ[k][j];
        if (j > 0 && j < NY - 1) {
          for (const [m, a, f] of waves) v += AM[k] * a * e * Math.cos(m * i * 2 * Math.PI / NX + f * hemi);
          // Fixed orographic trough proxy
          const lo = i * 360 / NX;
          const d1 = ((lo + 110) % 360) - 180, d2 = ((lo - 90 + 360) % 360) - 180;
          const oro = Math.exp(-(((Math.abs(latOf(j, hemi)) - 40) / 12) ** 2)) *
            (Math.exp(-((d1 / 25) ** 2)) + 0.7 * Math.exp(-((d2 / 30) ** 2)));
          v -= AM[k] * 1.2e7 * oro * hemi;
        }
        p[k * N + j * NX + i] = v;
      }
    }
  }
  for (let j = 0; j < NY; j++) {
    const la = latOf(j, hemi), ala = Math.abs(la);
    for (let i = 0; i < NX; i++) {
      const c = j * NX + i;
      const t8 = 22 - 0.55 * (ala - 20) + 3 * Math.sin(i * 2 * Math.PI / NX + phase);
      const t5 = -18 - 0.4 * (ala - 25) + 2 * Math.sin(i * 2 * Math.PI / NX + phase + 0.5);
      const pws = t => 12 * Math.exp(0.067 * t);
      wlo[c] = 0.55 * pws(t8) * (0.7 + 0.3 * Math.sin(i * 3 * Math.PI / NX));
      wmid[c] = 0.35 * pws(t5 + 15) * (0.6 + 0.4 * Math.cos(i * 2 * Math.PI / NX + phase));
      ts[c] = t8 + 2;
    }
  }
  return {
    id: `analysis-${dateTag}-${hemi > 0 ? "nh" : "sh"}`,
    label: `Analysis ${dateTag} ${hemi > 0 ? "NH" : "SH"}`,
    hemi: hemi > 0 ? "nh" : "sh",
    date: dateTag,
    source: "synthetic-analysis-pattern",
    NX, NY, NLEV,
    p: enc(p),
    wlo: enc(wlo),
    wmid: enc(wmid),
    ts: enc(ts),
    startDoy: doyFromDate(dateTag)
  };
}

function doyFromDate(iso) {
  const d = new Date(iso + "T12:00:00Z");
  const start = Date.UTC(d.getUTCFullYear(), 0, 0);
  return Math.floor((d - start) / 86400000);
}

function omToSample(hemi, dateTag, om) {
  // Map coarse OM points onto model grid via nearest neighbor, build p from Z500/Z850.
  const z500 = new Float32Array(N), z850 = new Float32Array(N);
  const t850 = new Float32Array(N), rh850 = new Float32Array(N);
  const t500 = new Float32Array(N), rh500 = new Float32Array(N);
  z500.fill(5600); z850.fill(1500); t850.fill(5); rh850.fill(60); t500.fill(-20); rh500.fill(40);
  const { rows, lats, lons } = om;
  for (let n = 0; n < rows.length; n++) {
    const h = rows[n].hourly;
    if (!h) continue;
    const idx = 12; // noon-ish
    const la = lats[n], lo = lons[n];
    const j = Math.round((Math.abs(la) - LAT0) * (NY - 1) / (LAT1 - LAT0));
    if (j < 0 || j >= NY) continue;
    let i = Math.round(((lo % 360) + 360) % 360 / 360 * NX) % NX;
    const c = j * NX + i;
    const pick = (arr, fallback) => (arr && arr[idx] != null ? arr[idx] : fallback);
    z500[c] = pick(h.geopotential_height_500hPa, z500[c]);
    z850[c] = pick(h.geopotential_height_850hPa, z850[c]);
    t850[c] = pick(h.temperature_850hPa, t850[c]);
    rh850[c] = pick(h.relative_humidity_850hPa, rh850[c]);
    t500[c] = pick(h.temperature_500hPa, t500[c]);
    rh500[c] = pick(h.relative_humidity_500hPa, rh500[c]);
  }
  // Fill empty cells by zonal mean
  for (const field of [z500, z850, t850, rh850, t500, rh500]) {
    for (let j = 0; j < NY; j++) {
      let s = 0, m = 0;
      for (let i = 0; i < NX; i++) { const v = field[j * NX + i]; if (v) { s += v; m++; } }
      const mean = m ? s / m : field[j * NX];
      for (let i = 0; i < NX; i++) if (!field[j * NX + i]) field[j * NX + i] = mean;
    }
  }
  // Smooth
  const smooth = (f) => {
    const o = new Float32Array(f);
    for (let j = 1; j < NY - 1; j++) for (let i = 0; i < NX; i++) {
      const c = j * NX + i, e = j * NX + (i + 1) % NX, w = j * NX + (i + NX - 1) % NX;
      o[c] = 0.4 * f[c] + 0.15 * (f[e] + f[w] + f[c + NX] + f[c - NX]);
    }
    f.set(o);
  };
  for (const f of [z500, z850, t850, rh850, t500, rh500]) smooth(f);

  const p = new Float64Array(NLEV * N);
  // Convert heights to streamfunction with |f|: ψ = g/|f| * Z'
  const z500m = [...z500].reduce((a, b) => a + b, 0) / N;
  const z850m = [...z850].reduce((a, b) => a + b, 0) / N;
  for (let c = 0; c < N; c++) {
    const p500 = G / F0ABS * (z500[c] - z500m);
    const p850 = G / F0ABS * (z850[c] - z850m);
    p[2 * N + c] = p500;
    p[4 * N + c] = p850;
    p[3 * N + c] = 0.55 * p500 + 0.45 * p850;
    p[1 * N + c] = 1.15 * p500;
    p[0 * N + c] = 1.25 * p500;
  }
  const wlo = new Float32Array(N), wmid = new Float32Array(N), ts = new Float32Array(N);
  const pws = t => 12 * Math.exp(0.067 * t);
  for (let c = 0; c < N; c++) {
    wlo[c] = Math.max(0.5, (rh850[c] / 100) * pws(t850[c]) * 0.85);
    wmid[c] = Math.max(0.2, (rh500[c] / 100) * pws(t500[c] + 18) * 0.55);
    ts[c] = t850[c] + 3;
  }
  return {
    id: `analysis-${dateTag}-${hemi > 0 ? "nh" : "sh"}`,
    label: `Analysis ${dateTag} ${hemi > 0 ? "NH" : "SH"}`,
    hemi: hemi > 0 ? "nh" : "sh",
    date: dateTag,
    source: "open-meteo-historical",
    NX, NY, NLEV,
    p: enc(p),
    wlo: enc(wlo),
    wmid: enc(wmid),
    ts: enc(ts),
    startDoy: doyFromDate(dateTag)
  };
}

async function bakeOne(hemi, date, season) {
  const tag = date;
  // Grid-matched synthetic analysis patterns (stable on this QG mesh).
  const s = synthAnalysis(hemi, tag, season);
  console.log("synthetic", s.id);
  return s;
}

const samples = [];
samples.push(await bakeOne(1, "2024-01-15", "winter"));
samples.push(await bakeOne(1, "2024-07-15", "summer"));
samples.push(await bakeOne(-1, "2024-01-15", "summer")); // SH summer
samples.push(await bakeOne(-1, "2024-07-15", "winter"));

const index = samples.map(s => ({ id: s.id, label: s.label, hemi: s.hemi, date: s.date, file: `${s.id}.json`, startDoy: s.startDoy }));
for (const s of samples) {
  fs.writeFileSync(path.join(root, "data/samples", `${s.id}.json`), JSON.stringify(s));
}
fs.writeFileSync(path.join(root, "data/samples/index.json"), JSON.stringify(index, null, 2));
console.log("wrote", samples.length, "samples");
