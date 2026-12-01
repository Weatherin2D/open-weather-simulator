#!/usr/bin/env node
/**
 * Bake Medium-resolution land / elev / SST packs for NH and SH.
 * Uses Natural Earth 110m land polygons + Gaussian orography catalog.
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const geo = JSON.parse(fs.readFileSync(path.join(root, "data/coasts/ne_110m_land.geojson"), "utf8"));

const NX = 112, NY = 37, N = NX * NY, LAT0 = 0, LAT1 = 80;
const D = (LAT1 - LAT0) * 111200 / (NY - 1);

const M_NH = [
  [40,-110,550,160,4200,15],[44,-114,420,140,3800,20],[48,-120,320,120,3200,10],[38,-119,220,90,4000,-15],
  [37,-106,300,120,3600,5],[35,-111,240,100,3400,25],[48,-122,200,80,2600,0],[63,-151,420,160,3000,30],
  [60,-140,320,140,2600,40],[36,-82,420,140,1800,35],[39,-79,340,110,1600,40],[44,-71,220,90,1800,20],
  [20,-100,280,140,3400,20],[25,-105,240,110,3800,15],[72,-40,700,320,3200,10],[66,-48,400,220,2600,-20],
  [76,-35,320,180,2400,0],[46,8,220,90,4200,40],[47,11,180,70,4000,50],[42,1,180,65,3200,90],
  [37,-4,160,60,3000,80],[31,5,280,110,3200,70],[42,44,200,85,4500,110],[39,46,180,70,4000,100],
  [33,50,320,120,3600,120],[36,68,300,120,5000,100],[29,84,420,180,7000,110],[35,78,400,180,5800,100],
  [28,87,360,160,7200,110],[33,95,380,180,5200,95],[42,78,300,140,4800,90],[48,88,280,120,4000,80],
  [50,96,240,110,3200,70],[55,100,300,140,2600,60],[62,105,340,160,2200,50],[36,138,160,70,3200,20],
  [37,128,150,60,2200,10],[42,143,140,55,2000,15],[62,10,280,110,2200,15],[65,18,240,95,2000,20],
  [68,25,220,90,1800,25],[45,7,130,55,3400,45],[40,72,200,90,4400,95],[27,88,260,120,6800,105],
  [32,80,300,140,6200,100],[34,88,1100,700,4800,100],[42,-105,900,600,1600,0],[58,95,1200,700,1000,0]
];
const M_SH = [
  [-33,-70,420,160,5200,20],[-40,-72,300,120,2800,15],[-50,-73,280,100,2200,10],
  [-25,-65,260,140,4800,25],[-18,-68,220,100,4200,30],[-32,20,280,140,2800,-20],
  [-30,28,200,90,2800,15],[-25,30,180,80,2600,20],[-33,150,360,140,1800,30],
  [-36,148,280,120,1600,25],[-42,172,220,100,2200,40],[-44,170,180,80,2000,35],
  [-43,147,200,90,1400,20],[-41,175,160,70,1800,30],[-54,-70,400,180,2000,15],
  [-55,-68,320,140,1800,10],[-78,0,2000,800,2800,0],[-75,120,1800,700,2600,0],
  [-72,-90,1600,600,2400,0],[-70,45,1400,500,2200,0],[-25,135,1100,700,400,0],
  [-20,30,900,600,800,0],[-45,70,800,500,500,0]
];

function pip(ring, x, y) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1] + 1e-15) + a[0]) c = !c;
  }
  return c;
}

function isLand(lon, lat) {
  lon = ((lon + 180) % 360 + 360) % 360 - 180;
  for (const f of geo.features) {
    const g = f.geometry;
    if (!g) continue;
    const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    for (const poly of polys) {
      if (!pip(poly[0], lon, lat)) continue;
      let hole = false;
      for (let h = 1; h < poly.length; h++) if (pip(poly[h], lon, lat)) hole = true;
      if (!hole) return true;
    }
  }
  return false;
}

function latOf(j, hemi) { return hemi * (LAT0 + j * (LAT1 - LAT0) / (NY - 1)); }

function paintOro(elev, mountains, hemi) {
  for (const [la0, lo0, rx, ry, h, ang] of mountains) {
    const ca = Math.cos(ang * Math.PI / 180), sa = Math.sin(ang * Math.PI / 180), plateau = rx > 800 ? 0.7 : 1;
    for (let j = 1; j < NY - 1; j++) {
      const la = latOf(j, hemi), dy0 = (la - la0) * 111.2, cs = Math.cos(la * Math.PI / 180);
      for (let i = 0; i < NX; i++) {
        let dl = ((i * 360 / NX - lo0) % 360 + 360) % 360; if (dl > 180) dl -= 360;
        const dx0 = dl * 111.2 * cs, x = dx0 * ca + dy0 * sa, y = -dx0 * sa + dy0 * ca;
        const r2 = (x * x) / (rx * rx) + (y * y) / (ry * ry);
        if (r2 < 6) {
          const c = j * NX + i, v = h * plateau * Math.exp(-r2);
          if (v > elev[c]) elev[c] = v;
        }
      }
    }
  }
}

function ld(a, b) { let x = Math.abs((((a - b) % 360) + 360) % 360); return x > 180 ? 360 - x : x; }

function sstAt(la, lo, hemi) {
  const ala = Math.abs(la);
  let s = 24.5 - 0.32 * (ala - 20) - 0.004 * (ala - 20) * (ala - 20);
  if (hemi > 0) {
    s += 7.5 * Math.exp(-(((ala - 37) / 9) ** 2) - (ld(lo, -68) / 14) ** 2);
    s += 5.5 * Math.exp(-(((ala - 32) / 10) ** 2) - (ld(lo, -72) / 22) ** 2);
    s += 4 * Math.exp(-(((ala - 26) / 8) ** 2) - (ld(lo, -88) / 12) ** 2);
    s += 6.5 * Math.exp(-(((ala - 35) / 8) ** 2) - (ld(lo, 148) / 12) ** 2);
    s -= 5 * Math.exp(-(((ala - 33) / 9) ** 2) - (ld(lo, -124) / 9) ** 2);
  } else {
    s += 5 * Math.exp(-(((ala - 40) / 10) ** 2) - (ld(lo, -50) / 16) ** 2); // Brazil Current / Falklands contrast
    s += 4.5 * Math.exp(-(((ala - 35) / 9) ** 2) - (ld(lo, 25) / 14) ** 2); // Agulhas
    s += 5.5 * Math.exp(-(((ala - 35) / 10) ** 2) - (ld(lo, 155) / 16) ** 2); // EAC
    s -= 4 * Math.exp(-(((ala - 25) / 8) ** 2) - (ld(lo, -75) / 12) ** 2);
    s -= 3.5 * Math.exp(-(((ala - 30) / 9) ** 2) - (ld(lo, 15) / 12) ** 2);
  }
  if (ala > 68) s = Math.min(s, 0.5 - (ala - 68) * 0.7);
  return Math.max(-1.8, Math.min(32, s));
}

function bake(hemi) {
  const land = new Float32Array(N), elev = new Float32Array(N), sst = new Float32Array(N);
  const dl = 360 / NX / 3, da = D / 111200 / 3;
  for (let j = 0; j < NY; j++) {
    for (let i = 0; i < NX; i++) {
      let k = 0;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        if (isLand(i * 360 / NX + a * dl, latOf(j, hemi) + b * da * hemi)) k++;
      }
      land[j * NX + i] = k / 9;
    }
  }
  paintOro(elev, hemi > 0 ? M_NH : M_SH, hemi);
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const c = j * NX + i, lf = land[c], la = latOf(j, hemi), lo = i * 360 / NX;
    if (lf < 0.25) elev[c] *= 0.08; else if (lf < 0.6) elev[c] *= 0.35 + 0.65 * lf;
    sst[c] = sstAt(la, lo, hemi);
  }
  const enc = (a) => Buffer.from(a.buffer).toString("base64");
  return {
    hemi: hemi > 0 ? "nh" : "sh",
    NX, NY, N,
    land: enc(land),
    elev: enc(elev),
    sst: enc(sst)
  };
}

function extractCoasts(hemi) {
  // simplified polylines for canvas stroke: sample outer rings intersecting domain
  const out = [];
  const latMin = hemi > 0 ? -2 : -82, latMax = hemi > 0 ? 82 : 2;
  for (const f of geo.features) {
    const g = f.geometry;
    if (!g) continue;
    const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    for (const poly of polys) {
      const ring = poly[0];
      let hit = false;
      for (const [x, y] of ring) if (y >= latMin && y <= latMax) { hit = true; break; }
      if (!hit) continue;
      const step = Math.max(1, Math.floor(ring.length / 180));
      const pts = [];
      for (let i = 0; i < ring.length; i += step) {
        const [x, y] = ring[i];
        if (y >= latMin - 2 && y <= latMax + 2) pts.push([+x.toFixed(2), +y.toFixed(2)]);
      }
      if (pts.length > 4) out.push(pts.map(p => p.join(",")).join(" "));
    }
  }
  return out;
}

const nh = bake(1), sh = bake(-1);
fs.writeFileSync(path.join(root, "data/env/nh_med.json"), JSON.stringify(nh));
fs.writeFileSync(path.join(root, "data/env/sh_med.json"), JSON.stringify(sh));
const coasts = { nh: extractCoasts(1), sh: extractCoasts(-1) };
fs.writeFileSync(path.join(root, "data/coasts/strokes.json"), JSON.stringify(coasts));
console.log("baked env", {
  nhLand: nh.land.length, shLand: sh.land.length,
  nhCoasts: coasts.nh.length, shCoasts: coasts.sh.length
});
