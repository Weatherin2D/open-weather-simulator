// Domain + outer grid planning (Weather3D-like title choices).
(function (global) {
  const KM_DEG = 111.2;
  const DOMAIN_DX = [30, 40, 60, 80, 120, 180, 240]; // km
  const OUTER_DX = [120, 240, 470]; // km ≈ High / Medium / Low hemisphere packs
  const SIZE_CHIPS = [1000, 2000, 3000, 4000, 6000, 8000]; // km square presets
  const r4 = (n) => Math.max(16, 4 * Math.round(n / 4));

  function clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
  }

  function outerResIndex(dxKm) {
    // Match existing SIZES Δy over 0–80°: Low≈470, Med≈240, High≈120
    if (dxKm <= 150) return 2;
    if (dxKm <= 320) return 1;
    return 0;
  }

  function planDomain(st) {
    const lat = clamp(st.lat, -75, 75);
    const lon = ((st.lon + 540) % 360) - 180;
    const lx = clamp(st.lx, 400, 20000);
    const ly = clamp(st.ly, 400, 9000);
    const dxKm = DOMAIN_DX.includes(+st.dxKm) ? +st.dxKm : 120;
    const outerDxKm = OUTER_DX.includes(+st.outerDxKm) ? +st.outerDxKm : 240;
    const cl = Math.max(0.25, Math.cos((lat * Math.PI) / 180));
    let latS = lat - ly / 2 / KM_DEG;
    let latN = lat + ly / 2 / KM_DEG;
    // Keep the channel on one side of the equator (QG β-plane).
    if (lat >= 0) {
      latS = Math.max(2, latS);
      latN = Math.min(80, latN);
    } else {
      latS = Math.max(-80, latS);
      latN = Math.min(-2, latN);
    }
    const dLon = lx / (KM_DEG * cl);
    let lonW = lon - dLon / 2;
    let lonE = lon + dLon / 2;
    const spanLat = Math.abs(latN - latS);
    const spanLon = Math.min(360, Math.max(dLon, 5));
    const NY = clamp(r4(spanLat * KM_DEG / dxKm + 1), 20, 448);
    let NX = clamp(r4(spanLon * KM_DEG * cl / dxKm), 24, 896);
    const periodic = spanLon >= 350;
    if (periodic) {
      // Full zonal channel: lon wraps, lat band only.
      lonW = 0;
      lonE = 360;
      NX = clamp(r4(360 * KM_DEG * cl / dxKm), 48, 896);
    }
    const D = (spanLat * 111200) / Math.max(1, NY - 1);
    const hemi = lat >= 0 ? 1 : -1;
    const cells = NX * NY;
    const cost = cells / (112 * 37);
    return {
      lat,
      lon,
      lx,
      ly,
      dxKm,
      outerDxKm,
      latS,
      latN,
      lonW: periodic ? 0 : lonW,
      lonE: periodic ? 360 : lonE,
      dLon: periodic ? 360 : lonE - lonW,
      NX,
      NY,
      D,
      periodic: periodic ? 1 : 0,
      hemi,
      outerRes: outerResIndex(outerDxKm),
      cells,
      cost,
      fullHemi: Math.abs(latS) <= 3 && Math.abs(latN) >= 78 && periodic,
    };
  }

  function fmtLL(lat, lon) {
    return `${Math.abs(lat).toFixed(1)}°${lat >= 0 ? "N" : "S"} ${Math.abs(lon).toFixed(1)}°${lon >= 0 ? "E" : "W"}`;
  }

  global.OWSDomain = {
    KM_DEG,
    DOMAIN_DX,
    OUTER_DX,
    SIZE_CHIPS,
    planDomain,
    outerResIndex,
    fmtLL,
    clamp,
  };
})(typeof window !== "undefined" ? window : globalThis);
