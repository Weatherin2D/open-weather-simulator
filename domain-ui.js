// Weather3D-like domain picker on a full world map (slippy tiles + NE fallback).
(function () {
  const P = window.OWSDomain;
  if (!P) return;
  const $ = (id) => document.getElementById(id);
  const st = { lat: 50, lon: 10, lx: 4000, ly: 3000, dxKm: 120, outerDxKm: 240 };
  try {
    Object.assign(st, JSON.parse(localStorage.getItem("ows-domain") || "{}"));
  } catch (_) {}
  const save = () => {
    try {
      localStorage.setItem("ows-domain", JSON.stringify(st));
    } catch (_) {}
  };

  const cv = $("ttMap"),
    ctx = cv.getContext("2d");
  // Mercator view: cx,cy in 0…1 world space; zoom like Weather3D (tile scale = 256·2^z)
  const view = { cx: 0.5, cy: 0.35, zoom: 2.2 };
  const Z_MIN = 1.2,
    Z_MAX = 12.5,
    TZ_MIN = 2,
    TZ_MAX = 12;

  // Esri World Imagery (high detail) + light reference overlay
  const TILE_IMG = (z, x, y) =>
    `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
  const TILE_REF = (z, x, y) =>
    `https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places_Alternate/MapServer/tile/${z}/${y}/${x}`;

  for (const km of P.SIZE_CHIPS) {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.km = km;
    b.textContent = km >= 1000 ? km / 1000 + "k km" : km + " km";
    b.onclick = () => {
      st.lx = km;
      st.ly = km;
      fitView();
      ui();
    };
    $("ttSizes").appendChild(b);
  }
  for (const d of P.DOMAIN_DX) {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.d = d;
    b.textContent = d + " km";
    b.onclick = () => {
      st.dxKm = d;
      ui();
    };
    $("ttDx").appendChild(b);
  }
  for (const d of P.OUTER_DX) {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.d = d;
    b.textContent = d + " km";
    b.onclick = () => {
      st.outerDxKm = d;
      ui();
    };
    $("ttOuter").appendChild(b);
  }
  $("ttLx").onchange = () => {
    st.lx = P.clamp(+$("ttLx").value || st.lx, 400, 20000);
    fitView();
    ui();
  };
  $("ttLy").onchange = () => {
    st.ly = P.clamp(+$("ttLy").value || st.ly, 400, 9000);
    fitView();
    ui();
  };

  function plan() {
    return P.planDomain(st);
  }

  function ui() {
    const g = plan();
    $("ttLx").value = String(Math.round(st.lx));
    $("ttLy").value = String(Math.round(st.ly));
    for (const b of $("ttSizes").children)
      b.classList.toggle("on", +b.dataset.km === Math.round(st.lx) && +b.dataset.km === Math.round(st.ly));
    for (const b of $("ttDx").children) b.classList.toggle("on", +b.dataset.d === st.dxKm);
    for (const b of $("ttOuter").children) b.classList.toggle("on", +b.dataset.d === st.outerDxKm);
    $("ttPlace").textContent = P.fmtLL(st.lat, st.lon);
    const nest = g.fullHemi ? "single grid (full hemisphere)" : `outer parent ~${g.outerDxKm} km nests into the domain rim`;
    $("ttInfo").innerHTML =
      `Domain grid <b>${g.dxKm} km</b> · <b>${g.NX} × ${g.NY}</b> cells` +
      ` · ${Math.round(g.lx)} × ${Math.round(g.ly)} km<br>` +
      `Outer resolution <b>~${g.outerDxKm} km</b> (${nest})` +
      (g.periodic ? "<br>Channel wraps in longitude." : "<br>Limited-area open east–west boundaries.");
    save();
    drawReq();
  }

  function merc(lat, lon) {
    const x = (lon + 180) / 360;
    const s = Math.sin((lat * Math.PI) / 180);
    const y = 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
    return [x, Math.max(0, Math.min(1, y))];
  }
  function unmerc(mx, my) {
    const lon = mx * 360 - 180;
    const t = Math.PI * (1 - 2 * my);
    const lat = (2 * Math.atan(Math.exp(t)) - Math.PI / 2) * (180 / Math.PI);
    return [P.clamp(lat, -80, 80), ((lon + 540) % 360) - 180];
  }
  const mod = (a, n) => ((a % n) + n) % n;
  const scale = () => 256 * 2 ** view.zoom;
  function toPx(mx, my) {
    let d = mx - view.cx;
    d -= Math.round(d);
    return [cv.clientWidth / 2 + d * scale(), cv.clientHeight / 2 + (my - view.cy) * scale()];
  }
  function fromPx(x, y) {
    return [view.cx + (x - cv.clientWidth / 2) / scale(), view.cy + (y - cv.clientHeight / 2) / scale()];
  }

  // ---- slippy tiles ----
  const tiles = new Map(); // key -> HTMLImageElement | 1 (loading) | 0 (failed)
  let netFail = false;
  function tileKey(kind, z, x, y) {
    return kind + "/" + z + "/" + x + "/" + y;
  }
  function getTile(kind, z, x, y) {
    const n = 2 ** z;
    x = mod(x, n);
    if (y < 0 || y >= n) return null;
    const k = tileKey(kind, z, x, y);
    const e = tiles.get(k);
    if (e === 1 || e === 0) return null;
    if (e) return e;
    tiles.set(k, 1);
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      tiles.set(k, img);
      drawReq();
    };
    img.onerror = () => {
      tiles.set(k, 0);
      if (!netFail) {
        netFail = true;
        ensureFallback();
      }
      drawReq();
    };
    img.src = kind === "ref" ? TILE_REF(z, x, y) : TILE_IMG(z, x, y);
    return null;
  }

  // Natural Earth vector fallback (offline / tile failure)
  let fallbackCanvas = null,
    fallbackReady = false,
    fallbackLoading = false;
  function ensureFallback() {
    if (fallbackReady || fallbackLoading) return;
    fallbackLoading = true;
    fetch("data/coasts/ne_110m_land.geojson")
      .then((r) => r.json())
      .then((gj) => {
        const W = 2048,
          H = 1024;
        const c = document.createElement("canvas");
        c.width = W;
        c.height = H;
        const g = c.getContext("2d");
        g.fillStyle = "#0a2744";
        g.fillRect(0, 0, W, H);
        // soft ocean gradient
        const grd = g.createLinearGradient(0, 0, 0, H);
        grd.addColorStop(0, "#071c33");
        grd.addColorStop(0.5, "#0c3a5c");
        grd.addColorStop(1, "#071c33");
        g.fillStyle = grd;
        g.fillRect(0, 0, W, H);
        g.fillStyle = "#3d6b45";
        g.strokeStyle = "rgba(200,220,180,.35)";
        g.lineWidth = 1;
        const drawRing = (ring) => {
          if (!ring || ring.length < 3) return;
          g.beginPath();
          for (let i = 0; i < ring.length; i++) {
            const lon = ring[i][0],
              lat = ring[i][1];
            const x = ((lon + 180) / 360) * W;
            const y = ((90 - lat) / 180) * H;
            if (i === 0) g.moveTo(x, y);
            else g.lineTo(x, y);
          }
          g.closePath();
          g.fill();
        };
        const drawPoly = (coords) => {
          // exterior + holes: evenodd
          g.beginPath();
          for (const ring of coords) {
            for (let i = 0; i < ring.length; i++) {
              const lon = ring[i][0],
                lat = ring[i][1];
              const x = ((lon + 180) / 360) * W;
              const y = ((90 - lat) / 180) * H;
              if (i === 0) g.moveTo(x, y);
              else g.lineTo(x, y);
            }
            g.closePath();
          }
          g.fill("evenodd");
        };
        for (const f of gj.features || []) {
          const geom = f.geometry;
          if (!geom) continue;
          if (geom.type === "Polygon") drawPoly(geom.coordinates);
          else if (geom.type === "MultiPolygon") for (const p of geom.coordinates) drawPoly(p);
        }
        // coast strokes for extra clarity
        g.strokeStyle = "rgba(230,240,220,.55)";
        g.lineWidth = 1.2;
        for (const f of gj.features || []) {
          const geom = f.geometry;
          if (!geom) continue;
          const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.type === "MultiPolygon" ? geom.coordinates : [];
          for (const poly of polys) {
            const ring = poly[0];
            if (!ring) continue;
            g.beginPath();
            for (let i = 0; i < ring.length; i++) {
              const x = ((ring[i][0] + 180) / 360) * W;
              const y = ((90 - ring[i][1]) / 180) * H;
              if (i === 0) g.moveTo(x, y);
              else g.lineTo(x, y);
            }
            g.closePath();
            g.stroke();
          }
        }
        fallbackCanvas = c;
        fallbackReady = true;
        drawReq();
      })
      .catch(() => {
        // Last-resort solid ocean so the canvas is never pure black
        const c = document.createElement("canvas");
        c.width = 8;
        c.height = 4;
        const g = c.getContext("2d");
        g.fillStyle = "#0a2744";
        g.fillRect(0, 0, 8, 4);
        fallbackCanvas = c;
        fallbackReady = true;
        drawReq();
      });
  }

  function drawFallbackWorld() {
    if (!fallbackReady) {
      ensureFallback();
      return;
    }
    const c = fallbackCanvas;
    for (let k = -1; k <= 1; k++) {
      const [x0, y0] = toPx(k, 0);
      const [x1, y1] = toPx(k + 1, 1);
      ctx.drawImage(c, x0, y0, x1 - x0, y1 - y0);
    }
  }

  function drawTiles() {
    const W = cv.clientWidth,
      H = cv.clientHeight;
    const tz = Math.min(TZ_MAX, Math.max(TZ_MIN, Math.round(view.zoom)));
    const n = 2 ** tz;
    const s = 256 * 2 ** (view.zoom - tz);
    const x0 = Math.floor(view.cx * n - W / 2 / s) - 1;
    const x1 = Math.floor(view.cx * n + W / 2 / s) + 1;
    const y0 = Math.max(0, Math.floor(view.cy * n - H / 2 / s) - 1);
    const y1 = Math.min(n - 1, Math.floor(view.cy * n + H / 2 / s) + 1);
    ctx.imageSmoothingEnabled = true;
    let drew = 0;
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const px = (tx - view.cx * n) * s + W / 2;
        const py = (ty - view.cy * n) * s + H / 2;
        let img = getTile("img", tz, tx, ty);
        if (!img) {
          // parent tile while loading
          for (let z = tz - 1; z >= TZ_MIN; z--) {
            const f = 2 ** (tz - z);
            const pc = getTile("img", z, Math.floor(tx / f), Math.floor(ty / f));
            if (!pc) continue;
            const a = 256 / f;
            ctx.drawImage(pc, mod(tx, f) * a, mod(ty, f) * a, a, a, px, py, s + 0.6, s + 0.6);
            drew++;
            img = null;
            break;
          }
        }
        if (img) {
          ctx.drawImage(img, px, py, s + 0.6, s + 0.6);
          drew++;
          const ref = getTile("ref", tz, tx, ty);
          if (ref) {
            ctx.globalAlpha = 0.85;
            ctx.drawImage(ref, px, py, s + 0.6, s + 0.6);
            ctx.globalAlpha = 1;
          }
        }
      }
    }
    if (!drew) drawFallbackWorld();
  }

  function rect() {
    const g = plan();
    const cl = Math.max(0.25, Math.cos((st.lat * Math.PI) / 180));
    const dLat = g.ly / 2 / P.KM_DEG;
    const dLon = g.lx / 2 / (P.KM_DEG * cl);
    const [ax, ay] = merc(st.lat + dLat, st.lon - dLon);
    const [bx, by] = merc(st.lat - dLat, st.lon + dLon);
    const [x0, y0] = toPx(ax, ay);
    const [x1, y1] = toPx(bx, by);
    return { x0, y0, x1, y1, x1b: x0 + (bx - ax) * scale(), lx: g.lx, ly: g.ly };
  }

  let raf = 0;
  function drawReq() {
    if (!raf)
      raf = requestAnimationFrame(() => {
        raf = 0;
        draw();
      });
  }

  function draw() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = cv.clientWidth,
      H = cv.clientHeight;
    if (!W || !H) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#07101a";
    ctx.fillRect(0, 0, W, H);
    if (netFail) drawFallbackWorld();
    else drawTiles();

    // Domain rect overlay
    const r = rect();
    const xa = r.x0,
      xb = r.x1b,
      ya = r.y0,
      yb = r.y1;
    ctx.fillStyle = "rgba(0,0,18,0.38)";
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.rect(xa, ya, xb - xa, yb - ya);
    ctx.fill("evenodd");
    ctx.strokeStyle = "rgba(0,0,0,0.75)";
    ctx.lineWidth = 4;
    ctx.strokeRect(xa, ya, xb - xa, yb - ya);
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 2;
    ctx.strokeRect(xa, ya, xb - xa, yb - ya);
    ctx.fillStyle = "#d9d9d9";
    ctx.strokeStyle = "#0b6bcb";
    ctx.lineWidth = 1.5;
    for (const [x, y] of [
      [xa, ya],
      [xb, ya],
      [xa, yb],
      [xb, yb],
    ]) {
      ctx.fillRect(x - 5, y - 5, 10, 10);
      ctx.strokeRect(x - 5, y - 5, 10, 10);
    }
    const lab = `${Math.round(r.lx)} × ${Math.round(r.ly)} km`;
    ctx.font = "700 13px system-ui,sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    const lx = (xa + xb) / 2,
      ly = Math.max(16, ya - 8),
      tw = ctx.measureText(lab).width;
    ctx.fillStyle = "rgba(12,12,39,0.85)";
    ctx.fillRect(lx - tw / 2 - 6, ly - 16, tw + 12, 18);
    ctx.fillStyle = "#fff";
    ctx.fillText(lab, lx, ly);
    // Attribution
    ctx.font = "11px system-ui,sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(W - 210, H - 22, 204, 18);
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.fillText(netFail ? "Natural Earth (offline)" : "Esri World Imagery", W - 10, H - 6);
  }

  function fitView() {
    const W = cv.clientWidth || 800,
      H = cv.clientHeight || 600;
    const cl = Math.max(0.25, Math.cos((st.lat * Math.PI) / 180));
    const [mx, my] = merc(st.lat, st.lon);
    view.cx = mx;
    view.cy = my;
    const wFrac = st.lx / (40075 * cl);
    const hFrac = st.ly / 40075;
    const z = Math.log2(Math.min((0.45 * W) / (wFrac * 256), (0.45 * H) / (hFrac * 256)));
    view.zoom = P.clamp(z, Z_MIN, Z_MAX);
  }
  function clampView() {
    view.cy = P.clamp(view.cy, 0, 1);
    view.cx = mod(view.cx, 1);
  }

  cv.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const b = cv.getBoundingClientRect(),
        x = e.clientX - b.left,
        y = e.clientY - b.top,
        [mx, my] = fromPx(x, y);
      view.zoom = P.clamp(view.zoom - e.deltaY * 0.0015, Z_MIN, Z_MAX);
      view.cx = mx - (x - cv.clientWidth / 2) / scale();
      view.cy = my - (y - cv.clientHeight / 2) / scale();
      clampView();
      drawReq();
    },
    { passive: false }
  );

  let drag = null;
  function hit(x, y) {
    const r = rect(),
      xs = [r.x0, r.x1b],
      ys = [r.y0, r.y1];
    for (let a = 0; a < 2; a++)
      for (let b = 0; b < 2; b++)
        if (Math.abs(x - xs[a]) <= 8 && Math.abs(y - ys[b]) <= 8) return { k: "corner", a, b };
    return x > r.x0 && x < r.x1b && y > r.y0 && y < r.y1 ? { k: "move" } : { k: "pan" };
  }
  cv.addEventListener("pointerdown", (e) => {
    const b = cv.getBoundingClientRect(),
      x = e.clientX - b.left,
      y = e.clientY - b.top,
      h = hit(x, y);
    drag = { ...h, sx: x, sy: y, cx: view.cx, cy: view.cy, moved: false, m0: merc(st.lat, st.lon) };
    if (h.k === "corner") {
      const r = rect();
      drag.fix = fromPx(h.a ? r.x0 : r.x1b, h.b ? r.y0 : r.y1);
    }
    cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener("pointermove", (e) => {
    const b = cv.getBoundingClientRect(),
      x = e.clientX - b.left,
      y = e.clientY - b.top;
    if (!drag) {
      const h = hit(x, y);
      cv.style.cursor = h.k === "corner" ? (h.a === h.b ? "nwse-resize" : "nesw-resize") : h.k === "move" ? "move" : "grab";
      return;
    }
    const dx = x - drag.sx,
      dy = y - drag.sy;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    if (!drag.moved) return;
    if (drag.k === "pan") {
      view.cx = drag.cx - dx / scale();
      view.cy = drag.cy - dy / scale();
      clampView();
      drawReq();
    } else if (drag.k === "move") {
      [st.lat, st.lon] = unmerc(mod(drag.m0[0] + dx / scale(), 1), P.clamp(drag.m0[1] + dy / scale(), 0, 1));
      ui();
    } else {
      const [fx, fy] = drag.fix,
        [mx, my] = fromPx(x, y);
      const [la1, lo1] = unmerc(mod(fx, 1), fy),
        [la2, lo2] = unmerc(mod(mx, 1), my);
      let dl = lo2 - lo1;
      dl -= 360 * Math.round(dl / 360);
      st.lat = (la1 + la2) / 2;
      st.lon = ((lo1 + dl / 2 + 540) % 360) - 180;
      st.ly = P.clamp(Math.abs(la2 - la1) * P.KM_DEG, 400, 9000);
      st.lx = P.clamp(Math.abs(dl) * P.KM_DEG * Math.cos((st.lat * Math.PI) / 180), 400, 20000);
      ui();
    }
  });
  const up = (e) => {
    if (drag && !drag.moved && drag.k === "pan") {
      const b = cv.getBoundingClientRect(),
        [mx, my] = fromPx(e.clientX - b.left, e.clientY - b.top);
      [st.lat, st.lon] = unmerc(mod(mx, 1), P.clamp(my, 0, 1));
      ui();
    }
    drag = null;
    cv.style.cursor = "grab";
  };
  cv.addEventListener("pointerup", up);
  cv.addEventListener("pointercancel", () => {
    drag = null;
  });
  cv.addEventListener("dblclick", () => {
    fitView();
    drawReq();
  });
  new ResizeObserver(() => {
    fitView();
    drawReq();
  }).observe(cv.parentElement || cv);

  async function start(fullHemi) {
    if (fullHemi) {
      st.lat = +$("hemi")?.value < 0 ? -45 : 45;
      st.lon = 0;
      st.lx = 20000;
      st.ly = 8900;
      st.dxKm = st.outerDxKm;
    }
    const g = plan();
    if (fullHemi) {
      g.fullHemi = true;
      g.periodic = 1;
      g.lonW = 0;
      g.dLon = 360;
      g.latS = g.hemi > 0 ? 0 : -80;
      g.latN = g.hemi > 0 ? 80 : 0;
      const ri = g.outerRes;
      g.NX = window.SIZES ? window.SIZES[ri][0] : g.NX;
      g.NY = window.SIZES ? window.SIZES[ri][1] : g.NY;
      g.D = (80 * 111200) / Math.max(1, g.NY - 1);
      g.dxKm = Math.round(g.D / 1000);
    }
    save();
    if (window.OWSSetDomain) window.OWSSetDomain(g);
    else window.DOMAIN = g;
    $("sdate").value = $("ttDate").value;
    $("hemi").value = String(g.hemi);
    $("setup").classList.add("off");
    $("simui").classList.remove("hidden");
    $("reg").value = "domain";
    if (typeof exec === "function") {
      exec(async () => {
        await init($("pre").value);
      });
    }
  }
  $("ttStart").onclick = () => start(false);
  $("ttHemi").onclick = () => start(true);

  const boot = async () => {
    if (typeof loadEnvAssets === "function") await loadEnvAssets();
    ensureFallback(); // warm vector fallback while tiles load
    ui();
    // Layout may need a frame before canvas has size
    requestAnimationFrame(() => {
      fitView();
      drawReq();
      setTimeout(() => {
        fitView();
        drawReq();
      }, 50);
    });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
