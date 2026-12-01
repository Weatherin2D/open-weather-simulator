#!/usr/bin/env node
/** Headless smoke: NH + SH Medium, synthetic + baked analysis. */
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
  return new Float32Array(Buffer.from(b, "base64").buffer);
}

function loadPack(hemi) {
  const pack = JSON.parse(fs.readFileSync(path.join(root, `data/env/${hemi}_med.json`), "utf8"));
  return { land: b64f32(pack.land), elev: b64f32(pack.elev), sst: b64f32(pack.sst) };
}

function runCtx() {
  const ctx = {
    console, Math, Float64Array, Float32Array, Int32Array, Uint8Array,
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    document: { getElementById: () => null }
  };
  vm.createContext(ctx);
  vm.runInContext(model + "\n" + wglue, ctx);
  return ctx;
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function maxabs(a, n) {
  let m = 0;
  for (let i = 0; i < (n ?? a.length); i++) {
    const v = Math.abs(a[i]);
    if (Number.isFinite(v) && v > m) m = v;
  }
  return m;
}

function smokeHemi(hemi) {
  const ctx = runCtx();
  const { handle } = ctx;
  const pack = loadPack(hemi > 0 ? "nh" : "sh");
  handle({ t: "setup", res: 1, hemi, startDoy: hemi > 0 ? 15 : 196, land: pack.land, elev: pack.elev, sst: pack.sst });
  let out = handle({ t: "seed", pr: 0, time: 0 })[0];
  assert(out.p && out.x, "seed returned state");
  const N = out.p.length / 5;
  assert(out.x.length === 10 * N, `NAUX*N expected ${10 * N} got ${out.x.length}`);
  for (let h = 0; h < 48; h++) {
    const r = handle({ t: "step", n: 1, cfg: { sol: true, moi: true, startDoy: hemi > 0 ? 15 : 196 } })[0];
    assert(!r.bad, `bad state at hour ${h} hemi=${hemi}`);
    out = r;
  }
  // seasonal SST should have moved for ocean cells
  const SSTC = vm.runInContext("SSTC", ctx);
  let drift = 0, nOcean = 0;
  for (let c = 0; c < N; c++) if (pack.land[c] < 0.3) { drift += Math.abs(SSTC[c] - pack.sst[c]); nOcean++; }
  assert(nOcean > 0 && drift / nOcean > 0.01, "expected seasonal SST drift");
  assert(Number.isFinite(maxabs(out.p)), "finite p");
  assert(Number.isFinite(maxabs(out.x)), "finite x");
  assert(maxabs(out.p) < 1e12, "p not exploded");
  let pw = 0;
  for (let c = 0; c < N; c++) pw += out.x[N + c];
  assert(pw > 0, "precipitable water positive");
  console.log(`OK synthetic hemi=${hemi}`, {
    time: 48,
    sstDrift: +(drift / nOcean).toFixed(3),
    maxP: +maxabs(out.p).toFixed(2),
    pwMean: +(pw / N).toFixed(2)
  });
}

function smokeAnalysis(id) {
  const ctx = runCtx();
  const sample = JSON.parse(fs.readFileSync(path.join(root, `data/samples/${id}.json`), "utf8"));
  const hemi = sample.hemi === "nh" ? 1 : -1;
  const pack = loadPack(sample.hemi);
  ctx.handle({ t: "setup", res: 1, hemi, startDoy: sample.startDoy || 15, land: pack.land, elev: pack.elev, sst: pack.sst });
  let out = ctx.handle({ t: "seedAnalysis", sample, time: 0 })[0];
  for (let h = 0; h < 12; h++) {
    const r = ctx.handle({ t: "step", n: 1, cfg: { sol: true, moi: true, startDoy: sample.startDoy } })[0];
    assert(!r.bad, `analysis ${id} bad at ${h}`);
    out = r;
  }
  assert(Number.isFinite(maxabs(out.p)) && maxabs(out.p) < 1e12, "analysis stable");
  console.log(`OK analysis ${id}`, { maxP: +maxabs(out.p).toFixed(2) });
}

smokeHemi(1);
smokeHemi(-1);
smokeAnalysis("analysis-2024-01-15-nh");
smokeAnalysis("analysis-2024-07-15-sh");
console.log("all smoke checks passed");
