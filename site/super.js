/* SUPER METRIC MODE
 * URL options (all optional):
 *   ?metric=distance            show one metric only
 *   ?metrics=flights,airports   your own playlist, or ?metrics=all for every metric
 *   ?interval=14                seconds per metric (minimum 5)
 *   ?unit=km                    kilometers instead of miles
 *   ?year=2025                  only count one year
 *   ?theme=light                light background for bright rooms
 *   ?motion=off                 no spinning globe or count-up (also follows the OS reduced-motion setting)
 */
(() => {
  "use strict";
  const M = window.FlightMetrics;
  const params = new URLSearchParams(location.search);
  const unit = params.get("unit") === "km" ? "km" : "mi";
  const interval = Math.max(5, Number(params.get("interval")) || 14) * 1000;
  const year = params.get("year");
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches || params.get("motion") === "off";
  if (params.get("theme") === "light") document.documentElement.classList.add("light");
  const WORLD_URL = "https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json";
  const DEFAULT = ["flights", "distance", "around_earth", "time_aloft", "days_since_last", "airports", "countries",
    "segments_directional", "segments_combined", "routes_combined", "top_route", "top_segment", "longest_flight",
    "longest_duration", "equator_crossings", "top_airline", "top_aircraft", "tails", "window_share", "northernmost",
    "southernmost", "flights_this_year", "busiest_year", "avg_speed", "to_moon", "days_aloft"];

  const pinned = params.get("metric");
  let playlist = pinned ? [pinned]
    : params.get("metrics") === "all" ? M.METRICS.map((m) => m.id)
    : (params.get("metrics") || "").split(",").filter((id) => M.BY_ID[id]);
  if (!playlist.length || (pinned && !M.BY_ID[pinned])) playlist = DEFAULT;

  const $ = (s) => document.getElementById(s);
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const state = { flights: [], meta: {}, idx: -1, paused: false, elapsed: 0, land: null, routes: [], airports: [],
    rotation: [70, -15, 0], target: null, arc: null, comet: 0 };

  // ───────── data ─────────
  async function loadData() {
    const get = (n) => fetch(`data/${n}.json`, { cache: "no-cache" }).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    const [fl, meta] = await Promise.all([get("flights"), get("meta")]);
    let flights = M.prepare(fl.flights || []);
    if (year) flights = flights.filter((f) => String(f.year) === year);
    state.flights = flights;
    state.meta = meta || {};
    const routes = new Map(), aps = new Map();
    for (const f of flights) {
      if (f.from_lat == null || f.to_lat == null) continue;
      const r = routes.get(f.route_both) || { a: [f.from_lon, f.from_lat], b: [f.to_lon, f.to_lat], n: 0 };
      r.n += 1; routes.set(f.route_both, r);
      aps.set(f.from_iata, [f.from_lon, f.from_lat]); aps.set(f.to_iata, [f.to_lon, f.to_lat]);
    }
    state.routes = [...routes.values()].filter((r) => r.a[0] !== r.b[0] || r.a[1] !== r.b[1]);
    state.airports = [...aps.values()];
  }
  async function loadWorld() {
    try {
      const topo = await fetch(WORLD_URL).then((r) => r.json());
      const t = topo.transform;
      const arcs = topo.arcs.map((arc) => { let x = 0, y = 0; return arc.map(([a, b]) => [(x += a) * t.scale[0] + t.translate[0], (y += b) * t.scale[1] + t.translate[1]]); });
      const ring = (ids) => { const p = []; ids.forEach((i, k) => { const a = i < 0 ? arcs[~i].slice().reverse() : arcs[i]; p.push(...(k ? a.slice(1) : a)); }); return p; };
      const polys = [];
      for (const g of topo.objects.countries.geometries) {
        if (g.type === "Polygon") polys.push(g.arcs.map(ring));
        else if (g.type === "MultiPolygon") g.arcs.forEach((p) => polys.push(p.map(ring)));
      }
      state.land = { type: "MultiPolygon", coordinates: polys };
    } catch (e) { state.land = null; }
  }

  // ───────── globe (canvas) ─────────
  const canvas = $("globe"), ctx = canvas.getContext("2d");
  const projection = d3.geoOrthographic().clipAngle(90).precision(0.6);
  const path = d3.geoPath(projection, ctx);
  const graticule = d3.geoGraticule10();
  let W = 0, H = 0, dpr = 1;
  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth; H = window.innerHeight;
    canvas.width = W * dpr; canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const landscape = W >= H;
    const r = landscape ? Math.min(H * 0.6, W * 0.4) : W * 0.62;
    projection.scale(r).translate(landscape ? [W * 0.7, H * 0.52] : [W * 0.5, H * 0.34]);
    draw();
  }
  function draw() {
    const [cx, cy] = projection.translate(), r = projection.scale();
    const airway = css("--airway"), light = document.documentElement.classList.contains("light");
    projection.rotate(state.rotation);
    ctx.clearRect(0, 0, W, H);
    // halo
    const halo = ctx.createRadialGradient(cx, cy, r * 0.92, cx, cy, r * 1.18);
    halo.addColorStop(0, light ? "rgba(179,38,125,0.10)" : "rgba(255,95,176,0.16)");
    halo.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = halo; ctx.beginPath(); ctx.arc(cx, cy, r * 1.18, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); path({ type: "Sphere" }); ctx.fillStyle = css("--bg"); ctx.fill();
    ctx.beginPath(); path(graticule); ctx.strokeStyle = css("--grat"); ctx.lineWidth = 0.8; ctx.stroke();
    if (state.land) { ctx.beginPath(); path(state.land); ctx.fillStyle = css("--land"); ctx.fill(); ctx.strokeStyle = css("--land-edge"); ctx.lineWidth = 0.6; ctx.stroke(); }
    ctx.beginPath(); path({ type: "Sphere" }); ctx.strokeStyle = light ? "rgba(21,36,59,0.15)" : "rgba(255,95,176,0.25)"; ctx.lineWidth = 1; ctx.stroke();
    // routes
    ctx.save();
    if (!light) ctx.globalCompositeOperation = "lighter";
    ctx.strokeStyle = airway; ctx.lineCap = "round";
    for (const rt of state.routes) {
      ctx.globalAlpha = state.arc ? 0.18 : 0.38;
      ctx.lineWidth = Math.min(3.5, 0.8 + Math.sqrt(rt.n) * 0.45);
      ctx.beginPath(); path({ type: "LineString", coordinates: [rt.a, rt.b] }); ctx.stroke();
    }
    ctx.restore();
    // airports
    const center = projection.invert([cx, cy]);
    ctx.fillStyle = css("--ink");
    for (const p of state.airports) {
      if (d3.geoDistance(p, center) > Math.PI / 2 - 0.02) continue;
      const [x, y] = projection(p); ctx.globalAlpha = 0.75; ctx.beginPath(); ctx.arc(x, y, 1.8, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
    // highlighted arc with a travelling comet
    if (state.arc) {
      ctx.save();
      ctx.strokeStyle = airway; ctx.lineWidth = 3.5; ctx.shadowColor = airway; ctx.shadowBlur = light ? 0 : 18; ctx.lineCap = "round";
      ctx.beginPath(); path({ type: "LineString", coordinates: state.arc }); ctx.stroke();
      const interp = d3.geoInterpolate(state.arc[0], state.arc[1]);
      for (let k = 0; k < 14; k++) {
        const t = state.comet - k * 0.012;
        if (t < 0 || t > 1) continue;
        const p = interp(t);
        if (d3.geoDistance(p, center) > Math.PI / 2) continue;
        const [x, y] = projection(p);
        ctx.globalAlpha = 1 - k / 14; ctx.fillStyle = k ? airway : "#fff";
        ctx.beginPath(); ctx.arc(x, y, k ? 3.2 - k * 0.18 : 4, 0, Math.PI * 2); ctx.fill();
      }
      for (const p of state.arc) {
        if (d3.geoDistance(p, center) > Math.PI / 2) continue;
        const [x, y] = projection(p); ctx.globalAlpha = 1; ctx.fillStyle = css("--ink");
        ctx.beginPath(); ctx.arc(x, y, 4.5, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    }
  }

  // ───────── metric display ─────────
  const stage = $("stage"), elLabel = $("label"), elValue = $("value"), elSub = $("sub");
  let countAnim = null;
  // Split "8,449 mi" into the number and a smaller unit; numbers never wrap and shrink to fit the stage.
  function setValue(text, numeric) {
    if (countAnim) countAnim.stop();
    elValue.replaceChildren();
    elValue.style.fontSize = "";
    const m = numeric ? text.match(/^(\D*?)(\d[\d,]*(?:\.\d+)?)(.*)$/) : null;
    if (!m || /\d/.test(m[3])) { elValue.textContent = text; fit(); return; }
    const [, pre, numStr, post] = m;
    const n = document.createElement("span"); n.textContent = pre + numStr;
    elValue.append(n);
    if (post.trim()) { const u = document.createElement("span"); u.className = "unit"; u.textContent = post; elValue.append(u); }
    fit();
    const target = Number(numStr.replace(/,/g, "")), decimals = (numStr.split(".")[1] || "").length;
    if (reduce || /^\d{4}$/.test(numStr)) return; // years don't count up
    const fmt = (v) => v.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    countAnim = d3.timer((t) => {
      const k = Math.min(1, t / 1600);
      n.textContent = pre + fmt(target * d3.easeCubicOut(k));
      if (k === 1) countAnim.stop();
    });
  }
  function fit() {
    const max = stage.clientWidth;
    let size = parseFloat(getComputedStyle(elValue).fontSize);
    while (elValue.scrollWidth > max + 1 && size > 28) { size *= 0.93; elValue.style.fontSize = `${size}px`; }
  }
  function show(i, instant) {
    state.idx = (i + playlist.length) % playlist.length;
    state.elapsed = 0;
    const id = playlist[state.idx], m = M.BY_ID[id];
    const r = M.compute(id, state.flights, { unit, today: M.todayISO() });
    const apply = () => {
      elLabel.textContent = year ? `${m.label}, ${year}` : m.label;
      const numeric = /^\D{0,2}\d/.test(r.text) && r.text.length <= 16;
      elValue.className = `value${numeric ? " numeric" : r.text.length > 16 ? " word long" : " word"}`;
      setValue(r.text, numeric);
      elSub.textContent = r.sub || m.desc;
      // Small drift each time so nothing sits on the same pixels for hours (burn-in protection).
      stage.style.setProperty("--dx", `${Math.round((Math.random() - 0.5) * 40)}px`);
      stage.style.setProperty("--dy", `${Math.round((Math.random() - 0.5) * 30)}px`);
      stage.classList.remove("out"); stage.classList.add("in");
      state.arc = r.arc || null; state.comet = 0;
      const focus = r.arc ? d3.geoInterpolate(r.arc[0], r.arc[1])(0.5) : r.focus;
      state.target = focus ? [-focus[0], Math.max(-35, Math.min(35, -focus[1])), 0] : null;
      if (reduce && state.target) { state.rotation = state.target; draw(); }
    };
    if (instant) apply();
    else { stage.classList.remove("in"); stage.classList.add("out"); setTimeout(apply, 650); }
  }

  // ───────── loop ─────────
  let last = performance.now(), acc = 0;
  function frame(now) {
    const dt = Math.min(100, now - last); last = now;
    if (!state.paused && playlist.length > 1) {
      state.elapsed += dt;
      $("bar").style.width = `${Math.min(100, (state.elapsed / interval) * 100)}%`;
      if (state.elapsed >= interval) show(state.idx + 1);
    } else if (playlist.length === 1) {
      state.elapsed += dt;
      if (state.elapsed >= 60000) show(state.idx, true); // pinned metric: recompute each minute (e.g. days since last flight)
    }
    if (!reduce) {
      acc += dt;
      if (acc >= 33) { // ~30 fps is plenty and kind to wall tablets
        const k = acc / 1000; acc = 0;
        if (state.target) {
          const [l0, p0] = state.rotation, [l1, p1] = state.target;
          const dl = ((l1 - l0 + 540) % 360) - 180;
          state.rotation = [l0 + dl * Math.min(1, k * 1.6), p0 + (p1 - p0) * Math.min(1, k * 1.6), 0];
        } else {
          state.rotation = [state.rotation[0] + k * 4, state.rotation[1] + (-15 - state.rotation[1]) * Math.min(1, k * 0.5), 0];
        }
        if (state.arc) state.comet = (state.comet + k * 0.28) % 1.25;
        draw();
      }
    }
    requestAnimationFrame(frame);
  }

  // ───────── chrome: clock, sync age, input, wake lock ─────────
  function tick() {
    $("clock").textContent = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const iso = state.meta.last_sync_ok_at;
    if (iso) {
      const h = Math.round((Date.now() - new Date(iso)) / 3600000);
      $("synced").textContent = h < 1 ? "Synced within the hour" : `Synced ${h} hour${h === 1 ? "" : "s"} ago`;
    }
  }
  let hideTimer;
  window.addEventListener("pointermove", () => {
    document.body.classList.add("pointer");
    clearTimeout(hideTimer); hideTimer = setTimeout(() => document.body.classList.remove("pointer"), 3000);
  });
  window.addEventListener("click", (e) => { if (!e.target.closest("a")) show(state.idx + 1); });
  window.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") show(state.idx + 1);
    else if (e.key === "ArrowLeft") show(state.idx - 1);
    else if (e.key === " ") { state.paused = !state.paused; e.preventDefault(); }
  });
  let wakeLock = null;
  async function keepAwake() {
    try { if ("wakeLock" in navigator && document.visibilityState === "visible") wakeLock = await navigator.wakeLock.request("screen"); }
    catch (e) { /* not allowed here; the display's own settings apply */ }
  }
  document.addEventListener("visibilitychange", keepAwake);
  window.addEventListener("resize", resize);

  (async () => {
    resize();
    await loadData();
    if (!state.flights.length) { elLabel.textContent = "No flights yet"; elSub.textContent = "Run the sync workflow, then reload."; return; }
    show(0, true);
    tick(); setInterval(tick, 15000);
    keepAwake();
    requestAnimationFrame(frame);
    loadWorld().then(draw);
    setInterval(async () => { await loadData(); draw(); }, 30 * 60 * 1000); // pick up new flights without a reload
  })();
})();
