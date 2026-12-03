#!/usr/bin/env node
import { spawn } from "child_process";
import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import net from "net";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const PORT = 8766;
const DEBUG = 9230;

function contentType(p) {
  if (p.endsWith(".html")) return "text/html";
  if (p.endsWith(".js")) return "text/javascript";
  if (p.endsWith(".json")) return "application/json";
  return "application/octet-stream";
}
const server = http.createServer((req, res) => {
  let u = decodeURIComponent((req.url || "/").split("?")[0]);
  if (u === "/") u = "/index.html";
  const fp = path.join(root, u.replace(/^\//, ""));
  if (!fp.startsWith(root) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
    res.writeHead(404); res.end("missing"); return;
  }
  res.writeHead(200, { "Content-Type": contentType(fp) });
  fs.createReadStream(fp).pipe(res);
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));

fs.writeFileSync(
  path.join(root, "gpu-harness.html"),
  `<!doctype html><meta charset=utf-8><title>gpu-harness</title>
<script src="gpu.js"></script>
<script>
window.__RESULT=null;
async function main(){
  const out={ok:false,steps:0,backend:null,err:null,maxP:0};
  try{
    if(!(window.OWSGpu&&OWSGpu.available())) throw new Error('OWSGpu.available false: '+(OWSGpu.lastError&&OWSGpu.lastError()||'no lastError'));
    out.backend='webgl';
    const html=await (await fetch('index.html')).text();
    const model=html.match(/<script id="model"[^>]*>([\\s\\S]*?)<\\/script>/)[1];
    const wglue=html.match(/<script id="wglue"[^>]*>([\\s\\S]*?)<\\/script>/)[1];
    const cpu=new Function(model+"\\n"+wglue+";return handle;")();
    const gpu=new OWSGpu.GpuModel();
    if(!gpu.ok) throw new Error('GpuModel not ok');
    const env=await (await fetch('data/env/nh_med.json')).json();
    const b64=b=>new Float32Array(Uint8Array.from(atob(b),c=>c.charCodeAt(0)).buffer);
    cpu({t:'setup',res:1,hemi:1,startDoy:15,land:b64(env.land),elev:b64(env.elev),sst:b64(env.sst)});
    const meta=cpu({t:'gridmeta'})[0];
    gpu.setup(meta);
    const seeded=cpu({t:'seed',pr:0})[0];
    const z=cpu({t:'getz'})[0].z;
    gpu.uploadState(new Float32Array(z), new Float32Array(seeded.p), 0);
    gpu.physics(0);
    gpu.stepN(8);
    const light=gpu.downloadLight();
    let m=0; for(const v of light.p){const a=Math.abs(v); if(Number.isFinite(a)&&a>m)m=a}
    if(!Number.isFinite(m) || m>1e12) throw new Error('unstable light maxP='+m);
    if(!Number.isFinite(light.x[Math.floor(meta.N/2)])) throw new Error('nonfinite x');
    gpu.stepN(4);
    const d=gpu.download();
    m=0; for(const v of d.p){const a=Math.abs(v); if(Number.isFinite(a)&&a>m)m=a}
    out.maxP=m; out.steps=12; out.N=meta.N; out.NX=meta.NX; out.NY=meta.NY;
    if(!Number.isFinite(m) || m>1e12) throw new Error('unstable maxP='+m);
    if(!Number.isFinite(d.z[Math.floor(meta.N/2)])) throw new Error('nonfinite z');
    // Quick higher-res smoke (High 224×74) keeps CFL/physics path honest.
    cpu({t:'setup',res:2,hemi:1,startDoy:15,land:b64(env.land),elev:b64(env.elev),sst:b64(env.sst)});
    const metaHi=cpu({t:'gridmeta'})[0];
    gpu.setup(metaHi);
    const seededHi=cpu({t:'seed',pr:0})[0];
    const zHi=cpu({t:'getz'})[0].z;
    gpu.uploadState(new Float32Array(zHi), new Float32Array(seededHi.p), 0);
    gpu.physics(0);
    gpu.stepN(3);
    const hi=gpu.downloadLight();
    let mh=0; for(const v of hi.p){const a=Math.abs(v); if(Number.isFinite(a)&&a>mh)mh=a}
    if(!Number.isFinite(mh) || mh>1e12) throw new Error('unstable hi maxP='+mh);
    out.hi={NX:metaHi.NX,NY:metaHi.NY,maxP:mh};
    // Very high (448×149) — catches viscosity scaling regressions.
    cpu({t:'setup',res:3,hemi:1,startDoy:15,land:b64(env.land),elev:b64(env.elev),sst:b64(env.sst)});
    const metaVH=cpu({t:'gridmeta'})[0];
    gpu.setup(metaVH);
    const seededVH=cpu({t:'seed',pr:0})[0];
    const zVH=cpu({t:'getz'})[0].z;
    gpu.uploadState(new Float32Array(zVH), new Float32Array(seededVH.p), 0);
    gpu.physics(0);
    gpu.stepN(1);
    const vh=gpu.downloadLight();
    let mv=0,bv=0; for(const v of vh.p){if(!Number.isFinite(v))bv++; else {const a=Math.abs(v); if(a>mv)mv=a}}
    if(bv||!Number.isFinite(mv)||mv>1e12) throw new Error('unstable VH bad='+bv+' maxP='+mv);
    out.vh={NX:metaVH.NX,NY:metaVH.NY,maxP:mv,NU:metaVH.NU,NU4:metaVH.NU4};
    // Southern Hemisphere short run (Coriolis/TOP/SST season path).
    const envSh=await (await fetch('data/env/sh_med.json')).json();
    cpu({t:'setup',res:1,hemi:-1,startDoy:15,land:b64(envSh.land),elev:b64(envSh.elev),sst:b64(envSh.sst)});
    const metaSh=cpu({t:'gridmeta'})[0];
    if(metaSh.HEMI!==-1) throw new Error('expected HEMI=-1');
    gpu.setup(metaSh);
    const seededSh=cpu({t:'seed',pr:0})[0];
    const zSh=cpu({t:'getz'})[0].z;
    gpu.uploadState(new Float32Array(zSh), new Float32Array(seededSh.p), 0);
    gpu.physics(0);
    gpu.stepN(3);
    const sh=gpu.downloadLight();
    let ms=0; for(const v of sh.p){const a=Math.abs(v); if(Number.isFinite(a)&&a>ms)ms=a}
    if(!Number.isFinite(ms) || ms>1e12) throw new Error('unstable SH maxP='+ms);
    if(!Number.isFinite(sh.x[Math.floor(metaSh.N/2)])) throw new Error('nonfinite SH x');
    out.sh={NX:metaSh.NX,NY:metaSh.NY,HEMI:metaSh.HEMI,maxP:ms};
    // Limited-area domain + outer nest geometry.
    const dom={lat:50,lon:10,lx:4000,ly:3000,dxKm:120,outerDxKm:240,hemi:1,latS:36.5,latN:63.5,lonW:-25.5,dLon:71,NX:120,NY:92,D:120e3,periodic:0,outerRes:1,fullHemi:false};
    cpu({t:'setup',res:1,hemi:1,domain:dom,startDoy:15,land:b64(env.land),elev:b64(env.elev),sst:b64(env.sst)});
    const metaD=cpu({t:'gridmeta'})[0];
    if(metaD.NX!==120||metaD.periodic!==0) throw new Error('domain meta bad '+JSON.stringify({NX:metaD.NX,periodic:metaD.periodic,latS:metaD.latS}));
    gpu.setup(metaD);
    const seededD=cpu({t:'seed',pr:0})[0];
    const zD=cpu({t:'getz'})[0].z;
    gpu.uploadState(new Float32Array(zD), new Float32Array(seededD.p), 0);
    gpu.physics(0); gpu.stepN(2);
    const dd=gpu.downloadLight();
    let md=0; for(const v of dd.p){const a=Math.abs(v); if(Number.isFinite(a)&&a>md)md=a}
    if(!Number.isFinite(md)||md>1e12) throw new Error('unstable domain maxP='+md);
    out.domain={NX:metaD.NX,NY:metaD.NY,periodic:metaD.periodic,maxP:md}; // domain nest smoke
    out.ok=true;
  }catch(e){ out.err=String(e&&e.stack||e); }
  window.__RESULT=out;
  document.body.textContent=JSON.stringify(out);
}
main();
</script>`
);

async function waitPort(port, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      await new Promise((res, rej) => {
        const s = net.connect(port, "127.0.0.1", () => { s.end(); res(); });
        s.on("error", rej);
      });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  throw new Error("debug port not up");
}

const userData = fs.mkdtempSync("/tmp/ows-chrome-");
const chrome = spawn(
  "google-chrome",
  [
    "--headless=new",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--ignore-gpu-blocklist",
    "--use-gl=angle",
    "--enable-unsafe-swiftshader",
    "--enable-webgl",
    "--enable-webgl2",
    "--disable-gpu-sandbox",
    `--remote-debugging-port=${DEBUG}`,
    `--user-data-dir=${userData}`,
    `http://127.0.0.1:${PORT}/gpu-harness.html`,
  ],
  { stdio: ["ignore", "pipe", "pipe"] }
);
let stderr = "";
chrome.stderr.on("data", (d) => (stderr += d.toString()));

function cleanup() {
  try { chrome.kill("SIGKILL"); } catch {}
  try { server.close(); } catch {}
  try { fs.unlinkSync(path.join(root, "gpu-harness.html")); } catch {}
}

try {
  await waitPort(DEBUG);
  await new Promise((r) => setTimeout(r, 1500));
  const pages = await (await fetch(`http://127.0.0.1:${DEBUG}/json/list`)).json();
  const page = pages.find((p) => (p.url || "").includes("gpu-harness")) || pages.find((p) => p.type === "page");
  if (!page?.webSocketDebuggerUrl) throw new Error("no page ws: " + JSON.stringify(pages));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener("open", r); ws.addEventListener("error", j); });
  let id = 0;
  const pend = new Map();
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pend.has(msg.id)) {
      pend.get(msg.id)(msg);
      pend.delete(msg.id);
    }
  });
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const i = ++id;
      const t = setTimeout(() => rej(new Error("cdp timeout " + method)), 90000);
      pend.set(i, (msg) => { clearTimeout(t); res(msg); });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  await send("Runtime.enable");
  let result = null;
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    const ev = await send("Runtime.evaluate", { expression: "window.__RESULT", returnByValue: true });
    const v = ev.result?.result?.value;
    if (v) { result = v; break; }
    const err = ev.result?.exceptionDetails;
    if (err) throw new Error(JSON.stringify(err));
    await new Promise((r) => setTimeout(r, 500));
  }
  ws.close();
  if (!result) throw new Error("timeout waiting for result");
  console.log(result);
  if (!result.ok) throw new Error(result.err || "not ok");
  console.log("GPU smoke OK");
  cleanup();
  process.exit(0);
} catch (e) {
  console.error(e);
  console.error(stderr.slice(-4000));
  cleanup();
  process.exit(1);
}
