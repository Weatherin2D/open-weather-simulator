#!/usr/bin/env node
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import vm from "vm";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const model = html.match(/<script id="model"[^>]*>([\s\S]*?)<\/script>/)[1]
  .replace("const $=s=>document.getElementById(s),", "const $=s=>null,");
const wglue = html.match(/<script id="wglue"[^>]*>([\s\S]*?)<\/script>/)[1];

function b64f32(b) {
  const buf = Buffer.from(b, "base64");
  return new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
}
function loadPack(hemi) {
  const pack = JSON.parse(fs.readFileSync(path.join(root, `data/env/${hemi}_med.json`), "utf8"));
  return { land: b64f32(pack.land), elev: b64f32(pack.elev), sst: b64f32(pack.sst) };
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function maxabs(a) { let m = 0; for (let i = 0; i < a.length; i++) { const v = Math.abs(a[i]); if (Number.isFinite(v) && v > m) m = v; } return m; }
function runCtx() {
  const ctx = { console, Math, Float64Array, Float32Array, Int32Array, Uint8Array,
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    document: { getElementById: () => null } };
  vm.createContext(ctx);
  vm.runInContext(model + "\n" + wglue + "\nthis.__lat=()=>[LAT(0),LAT(NY-1),NY,NX,D];", ctx);
  return ctx;
}

function smokeHemi(hemi) {
  const ctx = runCtx();
  const pack = loadPack(hemi > 0 ? "nh" : "sh");
  ctx.handle({ t: "setup", res: 1, hemi, startDoy: hemi > 0 ? 15 : 196, land: pack.land, elev: pack.elev, sst: pack.sst });
  const [la0, la1, NY, NX] = ctx.__lat();
  assert(Math.abs(Math.abs(la0) - 0) < 0.2, `LAT0 expected ~0 got ${la0}`);
  assert(Math.abs(Math.abs(la1) - 80) < 1.5, `LAT1 expected ~80 got ${la1}`);
  let out = ctx.handle({ t: "seed", pr: 0, time: 0 })[0];
  const max0 = maxabs(out.p);
  out = ctx.handle({ t: "step", n: 240, cfg: { sol: true, moi: true, startDoy: hemi > 0 ? 15 : 196 } })[0];
  assert(!out.bad, `bad after 10d hemi=${hemi}`);
  const max1 = maxabs(out.p);
  const ratio = max1 / max0;
  assert(ratio < 2.5, `growth too large hemi=${hemi} ratio=${ratio}`);
  out = ctx.handle({ t: "step", n: 480, cfg: { sol: true, moi: true, startDoy: hemi > 0 ? 15 : 196 } })[0];
  assert(!out.bad, `bad after 30d hemi=${hemi}`);
  assert(maxabs(out.p) < 1e12 && Number.isFinite(maxabs(out.p)), "finite bounded state");
  console.log(`OK hemi=${hemi}`, { lat: [+la0.toFixed(1), +la1.toFixed(1)], grid: [NX, NY], ratio10d: +ratio.toFixed(2), max30d: maxabs(out.p).toExponential(3) });
}

function smokeAnalysis(id) {
  const ctx = runCtx();
  const sample = JSON.parse(fs.readFileSync(path.join(root, `data/samples/${id}.json`), "utf8"));
  const hemi = sample.hemi === "nh" ? 1 : -1;
  const pack = loadPack(sample.hemi);
  ctx.handle({ t: "setup", res: 1, hemi, startDoy: sample.startDoy || 15, land: pack.land, elev: pack.elev, sst: pack.sst });
  let out = ctx.handle({ t: "seedAnalysis", sample, time: 0 })[0];
  out = ctx.handle({ t: "step", n: 72, cfg: { sol: true, moi: true, startDoy: sample.startDoy } })[0];
  assert(!out.bad, `analysis ${id} unstable`);
  assert(maxabs(out.p) < 1e12, "analysis bounded");
  console.log(`OK analysis ${id}`, { maxP: maxabs(out.p).toExponential(3) });
}

smokeHemi(1);
smokeHemi(-1);
smokeAnalysis("analysis-2024-01-15-nh");
smokeAnalysis("analysis-2024-07-15-sh");
console.log("all smoke checks passed");
