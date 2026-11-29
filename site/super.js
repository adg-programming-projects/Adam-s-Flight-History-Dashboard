/* SUPER METRIC MODE
 * URL options (all optional; the on-screen controls remember your last choice):
 *   ?metric=distance            show one metric only
 *   ?metrics=flights,airports   your own playlist, or ?metrics=all for every metric
 *   ?interval=14                seconds per metric (minimum 5)
 *   ?motion=still|slow|normal|fast   animation speed (?motion=off = still)
 *   ?shuffle=1                  random order (every metric once before any repeats); ?shuffle=0 for in order
 *   ?unit=km  ?year=2025  ?theme=light
 */
(() => {
  "use strict";
  const M = window.FlightMetrics;
  const params = new URLSearchParams(location.search);
  const store = {
    get: (k) => { try { return localStorage.getItem(`super.${k}`); } catch (e) { return null; } },
    set: (k, v) => { try { localStorage.setItem(`super.${k}`, v); } catch (e) { /* ignore */ } },
  };
  const unit = params.get("unit") === "km" ? "km" : "mi";
  const year = params.get("year");
  if (params.get("theme") === "light") document.documentElement.classList.add("light");
  const SPEEDS = [6, 10, 15, 30, 60];
  const MOTION = { still: 0, slow: 0.45, normal: 1, fast: 2.2 };
  let intervalSec = Math.max(5, Number(params.get("interval")) || Number(store.get("interval")) || 15);
  let motionName = params.get("motion") === "off" ? "still" : MOTION[params.get("motion")] != null ? params.get("motion")
    : store.get("motion") || (window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "still" : "normal");

  const WORLD_URL = "https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json";
  const DEFAULT = ["flights", "distance", "around_earth", "time_aloft", "days_since_last", "top_airport", "countries",
    "segments_directional", "segments_combined", "top_route", "top_segment", "longest_flight", "busiest_year",
    "longest_duration", "equator_crossings", "top_airline", "top_aircraft", "window_share", "northernmost",
    "international", "busiest_month", "avg_speed", "to_moon", "southernmost", "overnight", "busiest_weekday",
    "flights_this_year", "manufacturers", "premium_share", "tails"];
  // Which background scene each metric gets. Anything not listed uses the globe.
  const SCENE = {
    flights: "constellation", domestic: "constellation", international: "constellation", flight_numbers: "constellation",
    flights_per_year: "constellation", business_trips: "constellation",
    distance: "laps", around_earth: "laps", to_moon: "moon",
    time_aloft: "dial", days_aloft: "dial", avg_duration: "dial", avg_speed: "dial", overnight: "dial",
    years_flying: "calendar", busiest_year: "calendar", busiest_month: "calendar", flights_this_year: "calendar",
    days_since_last: "calendar", upcoming: "calendar",
    top_airline: "ranking", airlines: "ranking", top_aircraft: "ranking", aircraft_types: "ranking", manufacturers: "ranking",
    tails: "ranking", repeat_tails: "ranking", busiest_weekday: "ranking",
    window_share: "seats", aisle_share: "seats", middle_seats: "seats", premium_share: "seats",
  };
  const WEEKDAY = { Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Fri: "Friday", Sat: "Saturday", Sun: "Sunday" };
  const RANK_KEY = {
    top_airline: (f) => f.airline_label, airlines: (f) => f.airline_label, top_aircraft: (f) => f.aircraft_label,
    aircraft_types: (f) => f.aircraft_family, manufacturers: (f) => f.manufacturer, tails: (f) => f.registration,
    repeat_tails: (f) => f.registration, busiest_weekday: (f) => WEEKDAY[f.weekday],
  };
  const MONTH_ABBR = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];
  const MONTH_FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

  let shuffle = params.has("shuffle") ? params.get("shuffle") !== "0" : store.get("shuffle") === "1";
  const pinned = params.get("metric");
  let playlist = pinned ? [pinned] : params.get("metrics") === "all" ? M.METRICS.map((m) => m.id)
    : (params.get("metrics") || "").split(",").filter((id) => M.BY_ID[id]);
  if (!playlist.length || (pinned && !M.BY_ID[pinned])) playlist = DEFAULT.filter((id) => M.BY_ID[id]);

  const $ = (s) => document.getElementById(s);
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const light = () => document.documentElement.classList.contains("light");
  const state = { flights: [], byDate: [], meta: {}, idx: 0, order: [], paused: false, elapsed: 0, land: null, routes: [], airports: [],
    rotation: [70, -15, 0], target: null, scene: null, phase: 0, comet: 0 };

  // ───────── data ─────────
  async function loadData() {
    const get = (n) => fetch(`data/${n}.json`, { cache: "no-cache" }).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    const [fl, meta] = await Promise.all([get("flights"), get("meta")]);
    let flights = M.prepare(fl.flights || []);
    if (year) flights = flights.filter((f) => String(f.year) === year);
    state.flights = flights;
    state.byDate = [...flights].sort((a, b) => (a.date + a.dep_local).localeCompare(b.date + b.dep_local));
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

  // ───────── canvas + layout ─────────
  const canvas = $("scene"), ctx = canvas.getContext("2d");
  const projection = d3.geoOrthographic().clipAngle(90).precision(0.6);
  const path = d3.geoPath(projection, ctx);
  const mini = d3.geoOrthographic().clipAngle(90).precision(1);
  const miniPath = d3.geoPath(mini, ctx);
  const graticule = d3.geoGraticule10();
  let W = 0, H = 0, landscape = true;
  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth; H = window.innerHeight; landscape = W >= H;
    canvas.width = W * dpr; canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const r = landscape ? Math.min(H * 0.6, W * 0.4) : W * 0.62;
    projection.scale(r).translate(landscape ? [W * 0.7, H * 0.52] : [W * 0.5, H * 0.34]);
    fitValue();
  }
  // The area beside (landscape) or above (portrait) the text, where non-globe scenes draw.
  function box() {
    if (landscape) {
      const x = W * 0.5, w = W * 0.47;
      return { x, y: H * 0.08, w, h: H * 0.8, cx: x + w * 0.52, cy: H * 0.48, r: Math.min(w * 0.42, H * 0.38) };
    }
    const h = H * 0.5;
    return { x: W * 0.06, y: H * 0.05, w: W * 0.88, h, cx: W * 0.5, cy: H * 0.05 + h * 0.5, r: Math.min(W * 0.4, h * 0.44) };
  }
  const font = (size, weight = 600) => `${weight} ${Math.round(size)}px "Barlow Semi Condensed", Barlow, system-ui, sans-serif`;
  const ease = (t, d = 1.4) => d3.easeCubicOut(Math.min(1, Math.max(0, t / d)));
  const rgba = (color, a) => { const c = d3.rgb(color); return `rgba(${c.r},${c.g},${c.b},${a})`; };
  function glow(on, color, blur = 16) { ctx.shadowColor = on && !light() ? color : "transparent"; ctx.shadowBlur = on && !light() ? blur : 0; }
  function rankBadge(x, y, n, size = 20) {
    ctx.save(); glow(false);
    ctx.fillStyle = n === 1 ? css("--airway") : css("--ink");
    ctx.beginPath(); ctx.arc(x, y, size * 0.62, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = css("--bg"); ctx.font = font(size * 0.78, 700); ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(String(n), x, y + 1); ctx.restore();
  }
  function miniGlobe(x, y, r, spin) {
    mini.scale(r).translate([x, y]).rotate([state.phase * 6 * spin, -18, 0]);
    ctx.beginPath(); miniPath({ type: "Sphere" }); ctx.fillStyle = css("--bg"); ctx.fill();
    if (state.land) { ctx.beginPath(); miniPath(state.land); ctx.fillStyle = css("--land"); ctx.fill(); }
    ctx.beginPath(); miniPath(graticule); ctx.strokeStyle = rgba(css("--ink-2"), 0.12); ctx.lineWidth = 0.6; ctx.stroke();
    ctx.save(); glow(true, css("--airway"), 22);
    ctx.beginPath(); miniPath({ type: "Sphere" }); ctx.strokeStyle = rgba(css("--airway"), 0.6); ctx.lineWidth = 1.5; ctx.stroke(); ctx.restore();
  }

  // ───────── scenes ─────────
  const scenes = {
    globe(S) {
      const [cx, cy] = projection.translate(), r = projection.scale(), airway = css("--airway");
      projection.rotate(state.rotation);
      const halo = ctx.createRadialGradient(cx, cy, r * 0.92, cx, cy, r * 1.18);
      halo.addColorStop(0, rgba(airway, light() ? 0.10 : 0.16)); halo.addColorStop(1, rgba(airway, 0));
      ctx.fillStyle = halo; ctx.beginPath(); ctx.arc(cx, cy, r * 1.18, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); path({ type: "Sphere" }); ctx.fillStyle = css("--bg"); ctx.fill();
      ctx.beginPath(); path(graticule); ctx.strokeStyle = css("--grat"); ctx.lineWidth = 0.8; ctx.stroke();
      if (state.land) { ctx.beginPath(); path(state.land); ctx.fillStyle = css("--land"); ctx.fill(); ctx.strokeStyle = css("--land-edge"); ctx.lineWidth = 0.6; ctx.stroke(); }
      ctx.beginPath(); path({ type: "Sphere" }); ctx.strokeStyle = rgba(light() ? css("--ink") : airway, light() ? 0.15 : 0.25); ctx.lineWidth = 1; ctx.stroke();
      const ranks = (S.r.ranks || []).filter((x) => x.arc || x.focus);
      const focusMode = ranks.length || S.r.arc;
      ctx.save();
      if (!light()) ctx.globalCompositeOperation = "lighter";
      ctx.strokeStyle = airway; ctx.lineCap = "round";
      for (const rt of state.routes) {
        ctx.globalAlpha = focusMode ? 0.16 : 0.38;
        ctx.lineWidth = Math.min(3.5, 0.8 + Math.sqrt(rt.n) * 0.45);
        ctx.beginPath(); path({ type: "LineString", coordinates: [rt.a, rt.b] }); ctx.stroke();
      }
      ctx.restore();
      const center = projection.invert([cx, cy]);
      const visible = (p) => d3.geoDistance(p, center) < Math.PI / 2 - 0.02;
      ctx.fillStyle = css("--ink");
      for (const p of state.airports) {
        if (!visible(p)) continue;
        const [x, y] = projection(p); ctx.globalAlpha = 0.7; ctx.beginPath(); ctx.arc(x, y, 1.8, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
      // #3 and #2 first, so #1 draws on top.
      const list = ranks.length ? ranks.map((x, i) => ({ ...x, n: i + 1 })) : S.r.arc ? [{ arc: S.r.arc, n: 1 }] : S.r.focus ? [{ focus: S.r.focus, n: 1 }] : [];
      for (const it of [...list].reverse()) {
        const top = it.n === 1;
        ctx.save();
        if (it.arc) {
          ctx.strokeStyle = airway; ctx.lineCap = "round";
          ctx.globalAlpha = top ? 1 : 0.75; ctx.lineWidth = top ? 3.5 : 2.2; glow(top, airway, 18);
          if (!top) ctx.setLineDash([7, 6]);
          ctx.beginPath(); path({ type: "LineString", coordinates: it.arc }); ctx.stroke();
          ctx.setLineDash([]);
          if (top) {
            const interp = d3.geoInterpolate(it.arc[0], it.arc[1]);
            for (let k = 0; k < 14; k++) {
              const t = state.comet - k * 0.012;
              if (t < 0 || t > 1) continue;
              const p = interp(t);
              if (!visible(p)) continue;
              const [x, y] = projection(p);
              ctx.globalAlpha = 1 - k / 14; ctx.fillStyle = k ? airway : "#fff";
              ctx.beginPath(); ctx.arc(x, y, k ? 3.2 - k * 0.18 : 4, 0, Math.PI * 2); ctx.fill();
            }
          }
          ctx.globalAlpha = 1; glow(false);
          for (const p of it.arc) if (visible(p)) { const [x, y] = projection(p); ctx.fillStyle = css("--ink"); ctx.beginPath(); ctx.arc(x, y, top ? 4.5 : 3.4, 0, Math.PI * 2); ctx.fill(); }
          if (list.length > 1) {
            const mid = d3.geoInterpolate(it.arc[0], it.arc[1])(0.5);
            if (visible(mid)) { const [x, y] = projection(mid); rankBadge(x, y, it.n, top ? 24 : 20); }
          }
        } else if (it.focus && visible(it.focus)) {
          const [x, y] = projection(it.focus), pulse = top ? 1 + 0.25 * Math.sin(S.t * 3) : 1;
          ctx.strokeStyle = top ? airway : css("--ink"); ctx.lineWidth = top ? 3 : 2; glow(top, airway, 20);
          ctx.beginPath(); ctx.arc(x, y, (top ? 14 : 10) * pulse, 0, Math.PI * 2); ctx.stroke(); glow(false);
          ctx.fillStyle = css("--ink"); ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fill();
          if (list.length > 1) rankBadge(x + (top ? 26 : 20), y - (top ? 22 : 18), it.n, top ? 24 : 20);
        }
        ctx.restore();
      }
    },

    // One dot per flight, oldest at the center, newest at the edge.
    constellation(S) {
      const b = box(), fl = state.byDate, N = fl.length, airway = css("--airway"), ink = css("--ink");
      if (!N) return;
      const hi = S.id === "international" ? (f) => f.scope === "International" : S.id === "domestic" ? (f) => f.scope === "Domestic"
        : S.id === "business_trips" ? (f) => f.reason === "Business" : (f) => f.scope === "International";
      const focused = ["international", "domestic", "business_trips"].includes(S.id);
      const shown = Math.ceil(N * ease(S.t, 2.4)), size = Math.max(1.6, (b.r / Math.sqrt(N)) * 0.5), spin = state.phase * 0.02;
      for (let i = 0; i < shown; i++) {
        const f = fl[i], rr = b.r * Math.sqrt((i + 0.5) / N), a = i * 2.399963 + spin;
        const x = b.cx + rr * Math.cos(a), y = b.cy + rr * Math.sin(a), on = hi(f);
        const tw = 0.6 + 0.4 * Math.sin(S.t * 1.4 + i * 0.77);
        ctx.globalAlpha = focused ? (on ? 0.95 * tw + 0.05 : 0.14) : on ? 0.9 * tw + 0.1 : 0.5 * tw + 0.15;
        ctx.fillStyle = on ? airway : ink;
        ctx.beginPath(); ctx.arc(x, y, on ? size * 1.15 : size, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
      if (shown >= N) { // the latest flight pulses
        const i = N - 1, rr = b.r * Math.sqrt((i + 0.5) / N), a = i * 2.399963 + spin;
        ctx.save(); glow(true, airway, 18); ctx.strokeStyle = airway; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(b.cx + rr * Math.cos(a), b.cy + rr * Math.sin(a), size * 2.6 + 3 * Math.sin(S.t * 3), 0, Math.PI * 2); ctx.stroke(); ctx.restore();
      }
    },

    // Laps around the Earth: one ring per lap, the last one partial.
    laps(S) {
      const b = box(), airway = css("--airway");
      const total = state.flights.reduce((s, f) => s + M.distOf(f, unit), 0), L = total / (unit === "mi" ? 24901 : 40075);
      const rings = Math.max(1, Math.ceil(L)), grow = ease(S.t, 2.4) * L, tilt = -0.32;
      const ringR = (k) => b.r * (0.3 + (0.7 * (k + 1)) / rings);
      for (let k = 0; k < rings; k++) {
        const frac = Math.max(0, Math.min(1, grow - k)), rx = ringR(k), ry = rx * 0.34;
        ctx.strokeStyle = rgba(airway, 0.12); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.ellipse(b.cx, b.cy, rx, ry, tilt, 0, Math.PI * 2); ctx.stroke();
        if (frac <= 0) continue;
        ctx.save(); glow(k === rings - 1, airway, 14);
        ctx.strokeStyle = rgba(airway, k === rings - 1 ? 0.95 : 0.45); ctx.lineWidth = k === rings - 1 ? 2.4 : 1.3;
        ctx.beginPath(); ctx.ellipse(b.cx, b.cy, rx, ry, tilt, Math.PI / 2, Math.PI / 2 + frac * Math.PI * 2); ctx.stroke(); ctx.restore();
      }
      const last = rings - 1, rx = ringR(last), ry = rx * 0.34;
      const a = Math.PI / 2 + Math.min(1, Math.max(0, grow - last)) * Math.PI * 2;
      const px = b.cx + rx * Math.cos(a) * Math.cos(tilt) - ry * Math.sin(a) * Math.sin(tilt);
      const py = b.cy + rx * Math.cos(a) * Math.sin(tilt) + ry * Math.sin(a) * Math.cos(tilt);
      miniGlobe(b.cx, b.cy, b.r * 0.2, 1);
      ctx.save(); glow(true, airway, 20); ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(px, py, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.restore();
      ctx.fillStyle = rgba(css("--ink-2"), 0.9); ctx.font = font(Math.max(13, b.r * 0.07), 500); ctx.textAlign = "center";
      ctx.fillText(`${Math.floor(L)} full laps of ${unit === "mi" ? "24,901 mi" : "40,075 km"}`, b.cx, b.cy + b.r * 0.62);
    },

    // Earth to Moon and back: each trip is one arc; the last one partial.
    moon(S) {
      const b = box(), airway = css("--airway");
      const total = state.flights.reduce((s, f) => s + M.distOf(f, unit), 0), v = total / (unit === "mi" ? 238855 : 384400);
      const ex = b.x + b.w * 0.15, mx = b.x + b.w * 0.87, y = b.cy;
      const er = b.r * 0.22, mr = b.r * 0.13, grow = ease(S.t, 2.6) * v, trips = Math.min(4, Math.ceil(v));
      for (let k = 0; k < trips; k++) {
        const out = k % 2 === 0, sign = out ? -1 : 1, lift = b.r * (0.55 + Math.floor(k / 2) * 0.22) * sign;
        const p0 = out ? [ex + er, y] : [mx - mr, y], p1 = out ? [mx - mr, y] : [ex + er, y], c = [(ex + mx) / 2, y + lift];
        const at = (t) => [(1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * c[0] + t * t * p1[0], (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * c[1] + t * t * p1[1]];
        ctx.setLineDash([3, 7]); ctx.strokeStyle = rgba(css("--ink-2"), 0.35); ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.moveTo(...p0); ctx.quadraticCurveTo(...c, ...p1); ctx.stroke(); ctx.setLineDash([]);
        const frac = Math.max(0, Math.min(1, grow - k));
        if (frac <= 0) continue;
        ctx.save(); glow(true, airway, 14); ctx.strokeStyle = airway; ctx.lineWidth = 2.4; ctx.beginPath(); ctx.moveTo(...p0);
        for (let s = 1; s <= 60; s++) { const q = at((s / 60) * frac); ctx.lineTo(q[0], q[1]); }
        ctx.stroke();
        if (frac < 1) { const q = at(frac); ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(q[0], q[1], 4.5, 0, Math.PI * 2); ctx.fill(); }
        ctx.restore();
      }
      miniGlobe(ex, y, er, 1);
      const g = ctx.createRadialGradient(mx - mr * 0.35, y - mr * 0.35, mr * 0.2, mx, y, mr);
      g.addColorStop(0, light() ? "#d9dde2" : "#e9edf2"); g.addColorStop(1, light() ? "#9aa3ad" : "#7d8794");
      ctx.save(); glow(true, "#ffffff", 26); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(mx, y, mr, 0, Math.PI * 2); ctx.fill(); ctx.restore();
      ctx.fillStyle = "rgba(60,70,82,0.35)";
      [[-0.3, -0.2, 0.22], [0.25, 0.1, 0.16], [-0.05, 0.35, 0.12], [0.35, -0.35, 0.1]].forEach(([dx, dy, rr]) => { ctx.beginPath(); ctx.arc(mx + dx * mr, y + dy * mr, rr * mr, 0, Math.PI * 2); ctx.fill(); });
    },

    // A 24-hour clock of departure times, with a sweeping hand.
    dial(S) {
      const b = box(), airway = css("--airway"), ink = css("--ink");
      const counts = new Array(24).fill(0), hot = new Array(24).fill(0);
      for (const f of state.flights) if (f.dep_hour != null) { counts[f.dep_hour] += 1; if (f.overnight) hot[f.dep_hour] += 1; }
      const max = Math.max(1, ...counts), g = ease(S.t, 1.6), R = b.r;
      ctx.strokeStyle = rgba(ink, 0.18); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(b.cx, b.cy, R, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(b.cx, b.cy, R * 0.28, 0, Math.PI * 2); ctx.stroke();
      const ang = (h) => (h / 24) * Math.PI * 2 - Math.PI / 2;
      const bw = ((2 * Math.PI * R * 0.5) / 24) * 0.55;
      for (let h = 0; h < 24; h++) {
        const a = ang(h + 0.5), r0 = R * 0.3, r1 = r0 + (R * 0.66 * counts[h] * g) / max;
        ctx.strokeStyle = rgba(ink, 0.25); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(b.cx + R * 0.97 * Math.cos(ang(h)), b.cy + R * 0.97 * Math.sin(ang(h))); ctx.lineTo(b.cx + R * Math.cos(ang(h)), b.cy + R * Math.sin(ang(h))); ctx.stroke();
        if (!counts[h]) continue;
        const emph = S.id === "overnight" ? hot[h] > 0 : true;
        ctx.save(); glow(emph, airway, 10);
        ctx.strokeStyle = emph ? airway : rgba(ink, 0.3); ctx.globalAlpha = emph ? 0.9 : 1; ctx.lineWidth = bw; ctx.lineCap = "round";
        ctx.beginPath(); ctx.moveTo(b.cx + r0 * Math.cos(a), b.cy + r0 * Math.sin(a)); ctx.lineTo(b.cx + r1 * Math.cos(a), b.cy + r1 * Math.sin(a)); ctx.stroke(); ctx.restore();
      }
      ctx.fillStyle = rgba(css("--ink-2"), 0.95); ctx.font = font(Math.max(12, R * 0.08), 600); ctx.textAlign = "center"; ctx.textBaseline = "middle";
      [0, 6, 12, 18].forEach((h) => ctx.fillText(`${String(h).padStart(2, "0")}:00`, b.cx + R * 1.12 * Math.cos(ang(h)), b.cy + R * 1.12 * Math.sin(ang(h))));
      const hand = ang((state.phase * 0.35) % 24);
      ctx.save(); glow(true, css("--gold"), 16); ctx.strokeStyle = css("--gold"); ctx.lineWidth = 2; ctx.lineCap = "round";
      ctx.beginPath(); ctx.moveTo(b.cx, b.cy); ctx.lineTo(b.cx + R * 0.96 * Math.cos(hand), b.cy + R * 0.96 * Math.sin(hand)); ctx.stroke();
      ctx.fillStyle = css("--gold"); ctx.beginPath(); ctx.arc(b.cx, b.cy, 4, 0, Math.PI * 2); ctx.fill(); ctx.restore();
      ctx.textBaseline = "alphabetic";
    },

    // Years across, months down; brighter cells had more flights.
    calendar(S) {
      const b = box(), airway = css("--airway"), ink = css("--ink"), fl = state.flights;
      if (!fl.length) return;
      const y0 = d3.min(fl, (f) => f.year), y1 = Math.max(d3.max(fl, (f) => f.year), Number(M.todayISO().slice(0, 4)));
      const years = d3.range(y0, y1 + 1), counts = d3.rollup(fl, (v) => v.length, (f) => f.year, (f) => f.month);
      const max = d3.max([...counts.values()].flatMap((m) => [...m.values()])) || 1;
      const cell = Math.min((b.w * 0.86) / years.length, (b.h * 0.72) / 12), gx = b.cx - (cell * years.length) / 2, gy = b.cy - cell * 6;
      const reveal = ease(S.t, 1.8) * (years.length + 2);
      const ranks = (S.r.ranks || []).map((x) => x.label);
      const today = M.todayISO();
      const pad = Math.max(1, cell * 0.1);
      for (let j = 0; j < years.length; j++) {
        for (let i = 0; i < 12; i++) {
          const n = (counts.get(years[j]) || new Map()).get(i + 1) || 0, vis = Math.max(0, Math.min(1, reveal - j));
          ctx.globalAlpha = vis * (n ? 0.25 + 0.75 * (n / max) : 1);
          ctx.fillStyle = n ? airway : rgba(ink, 0.07);
          ctx.beginPath(); ctx.roundRect(gx + j * cell + pad / 2, gy + i * cell + pad / 2, cell - pad, cell - pad, cell * 0.18); ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = rgba(css("--ink-2"), 0.9); ctx.font = font(Math.max(11, cell * 0.42), 500); ctx.textAlign = "right"; ctx.textBaseline = "middle";
      MONTH_ABBR.forEach((m, i) => ctx.fillText(m, gx - 8, gy + i * cell + cell / 2));
      ctx.textAlign = "center"; ctx.textBaseline = "top";
      const every = Math.ceil(years.length / 6);
      years.forEach((yv, j) => { if (j % every === 0 || j === years.length - 1) ctx.fillText(String(yv), gx + j * cell + cell / 2, gy + 12 * cell + 6); });
      const outline = (x, y, w, h, n) => {
        ctx.save(); glow(n === 1, airway, 16); ctx.strokeStyle = n === 1 ? airway : ink; ctx.globalAlpha = n === 1 ? 1 : 0.7; ctx.lineWidth = n === 1 ? 2.5 : 1.5;
        ctx.beginPath(); ctx.roundRect(x - 2, y - 2, w + 4, h + 4, 6); ctx.stroke(); ctx.restore();
      };
      if (S.id === "busiest_year" || S.id === "flights_this_year") {
        const list = S.id === "busiest_year" ? ranks : [today.slice(0, 4)];
        list.forEach((yv, k) => { const j = years.indexOf(Number(yv)); if (j < 0) return;
          outline(gx + j * cell, gy, cell, cell * 12, k + 1); if (list.length > 1) rankBadge(gx + j * cell + cell / 2, gy - 18, k + 1, 20); });
      } else if (S.id === "busiest_month") {
        ranks.forEach((m, k) => { const i = MONTH_FULL.indexOf(m); if (i < 0) return;
          outline(gx, gy + i * cell, cell * years.length, cell, k + 1); rankBadge(gx + cell * years.length + 18, gy + i * cell + cell / 2, k + 1, 18); });
      } else if (S.id === "days_since_last" || S.id === "upcoming") {
        const f = S.id === "upcoming" ? state.byDate.find((x) => x.date > today) : [...state.byDate].reverse().find((x) => x.date <= today);
        if (f) { const j = years.indexOf(f.year), i = f.month - 1, cxl = gx + j * cell + cell / 2, cyl = gy + i * cell + cell / 2;
          ctx.save(); glow(true, airway, 20); ctx.strokeStyle = airway; ctx.lineWidth = 2.5;
          ctx.beginPath(); ctx.arc(cxl, cyl, cell * (0.8 + 0.25 * Math.sin(S.t * 3)), 0, Math.PI * 2); ctx.stroke(); ctx.restore(); }
      } else if (S.id === "years_flying") {
        const j = Math.floor((state.phase * 0.12) % years.length);
        outline(gx + j * cell, gy, cell, cell * 12, 1);
      }
      ctx.textBaseline = "alphabetic";
    },

    // Top entities as bars; #1, #2 and #3 lit, the rest dim.
    ranking(S) {
      const b = box(), airway = css("--airway"), ink = css("--ink"), key = RANK_KEY[S.id];
      const m = new Map(); for (const f of state.flights) { const k = key(f); if (k) m.set(k, (m.get(k) || 0) + 1); }
      const items = [...m].sort((a, c) => c[1] - a[1] || String(a[0]).localeCompare(String(c[0]))).slice(0, 8);
      if (!items.length) return;
      const rowH = Math.min(64, (b.h * 0.8) / items.length), top = b.cy - (rowH * items.length) / 2;
      const x0 = b.x + b.w * 0.1, x1 = b.x + b.w * 0.86, max = items[0][1];
      items.forEach(([name, n], i) => {
        const y = top + i * rowH, g = ease(S.t - i * 0.08, 1.2), w = Math.max(3, ((x1 - x0) * n * g) / max), rank = i + 1, lit = rank <= 3;
        ctx.save();
        ctx.fillStyle = lit ? ink : rgba(ink, 0.45); ctx.font = font(Math.max(13, rowH * 0.32), lit ? 600 : 500);
        ctx.textAlign = "left"; ctx.textBaseline = "alphabetic"; ctx.fillText(name, x0, y + rowH * 0.42);
        glow(rank === 1, airway, 18);
        ctx.fillStyle = rank === 1 ? airway : lit ? rgba(airway, 0.6) : rgba(ink, 0.16);
        ctx.beginPath(); ctx.roundRect(x0, y + rowH * 0.52, w, rowH * 0.28, rowH * 0.08); ctx.fill(); glow(false);
        ctx.fillStyle = lit ? ink : rgba(ink, 0.45); ctx.font = font(Math.max(12, rowH * 0.3), 600); ctx.textBaseline = "middle";
        ctx.fillText(String(Math.round(n * g)), x0 + w + 10, y + rowH * 0.66);
        ctx.restore();
        if (lit) rankBadge(x0 - rowH * 0.45, y + rowH * 0.5, rank, Math.max(16, rowH * 0.36));
      });
    },

    // A cabin seat map: the seats the metric is about light up.
    seats(S) {
      const b = box(), airway = css("--airway"), ink = css("--ink");
      const rows = 16, cols = 6, s = Math.min((b.h * 0.8) / (rows + 3), (b.w * 0.5) / (cols + 1.6));
      const fw = s * (cols + 1.6), fx = b.cx - fw / 2, fy = b.cy - (s * (rows + 3)) / 2, fh = s * (rows + 3);
      ctx.strokeStyle = rgba(ink, 0.25); ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(fx, fy + fw * 0.9); ctx.bezierCurveTo(fx, fy, fx + fw, fy, fx + fw, fy + fw * 0.9);
      ctx.lineTo(fx + fw, fy + fh); ctx.lineTo(fx, fy + fh); ctx.closePath(); ctx.stroke();
      const lit = { window_share: [0, 5], aisle_share: [2, 3], middle_seats: [1, 4] }[S.id];
      const premiumRows = 4;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const x = fx + s * (0.8 + c + (c >= 3 ? 0.4 : 0)) - s * 0.2, y = fy + fw * 0.75 + r * s;
          const on = lit ? lit.includes(c) : r < premiumRows;
          const wave = ease(S.t - r * 0.06, 0.6);
          ctx.save();
          if (on) { glow(true, airway, 10); ctx.fillStyle = rgba(airway, 0.35 + 0.6 * wave * (0.75 + 0.25 * Math.sin(S.t * 2 + r * 0.4))); }
          else ctx.fillStyle = rgba(ink, 0.1);
          ctx.beginPath(); ctx.roundRect(x, y, s * 0.78, s * 0.8, s * 0.2); ctx.fill(); ctx.restore();
        }
      }
    },
  };

  function draw() {
    ctx.clearRect(0, 0, W, H);
    if (!state.scene) return;
    (scenes[state.scene.name] || scenes.globe)(state.scene);
  }

  // ───────── metric display ─────────
  const stage = $("stage"), elLabel = $("label"), elValue = $("value"), elSub = $("sub"), elPodium = $("podium");
  let countAnim = null;
  function setValue(text, numeric) {
    if (countAnim) countAnim.stop();
    elValue.replaceChildren(); elValue.style.fontSize = "";
    const m = numeric ? text.match(/^(\D*?)(\d[\d,]*(?:\.\d+)?)(.*)$/) : null;
    if (!m || /\d/.test(m[3])) { elValue.textContent = text; fitValue(); return; }
    const [, pre, numStr, post] = m;
    const n = document.createElement("span"); n.textContent = pre + numStr; elValue.append(n);
    if (post.trim()) { const u = document.createElement("span"); u.className = "unit"; u.textContent = post; elValue.append(u); }
    fitValue();
    const target = Number(numStr.replace(/,/g, "")), decimals = (numStr.split(".")[1] || "").length;
    if (motionName === "still" || /^\d{4}$/.test(numStr)) return; // years don't count up
    const fmt = (v) => v.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    countAnim = d3.timer((t) => { const k = Math.min(1, t / 1600); n.textContent = pre + fmt(target * d3.easeCubicOut(k)); if (k === 1) countAnim.stop(); });
  }
  function fitValue() {
    if (!elValue.childNodes.length) return;
    elValue.style.fontSize = "";
    let size = parseFloat(getComputedStyle(elValue).fontSize);
    while (elValue.scrollWidth > stage.clientWidth + 1 && size > 28) { size *= 0.93; elValue.style.fontSize = `${size}px`; }
  }
  // ───────── playback order ─────────
  const sceneOf = (k) => SCENE[playlist[k]] || "globe";
  /** Shuffled playlist positions: every metric once, the same background never twice in a row,
   *  and `first` (if given) up front so toggling shuffle doesn't jump away from what's on screen. */
  function shuffled(first, avoidScene) {
    const rest = d3.shuffle(d3.range(playlist.length).filter((k) => k !== first));
    const out = first != null ? [first] : [];
    let prevScene = first != null ? sceneOf(first) : avoidScene;
    while (rest.length) {
      // Take the most common remaining background that differs from the last one; this spreads the
      // many globe metrics out so they never have to bunch up at the end.
      const left = d3.rollup(rest, (v) => v.length, sceneOf);
      let j = -1;
      rest.forEach((k, idx) => { const sc = sceneOf(k); if (sc !== prevScene && (j < 0 || left.get(sc) > left.get(sceneOf(rest[j])))) j = idx; });
      if (j < 0) j = 0; // only one kind of background left
      const [k] = rest.splice(j, 1);
      out.push(k); prevScene = sceneOf(k);
    }
    return out;
  }
  function setShuffle(on) {
    const current = state.order.length ? state.order[state.idx] : on ? Math.floor(Math.random() * playlist.length) : 0;
    shuffle = on;
    state.order = on ? shuffled(current) : d3.range(playlist.length);
    state.idx = on ? 0 : current;
    state.prevOrder = null;
  }
  function show(i, instant) {
    const n = playlist.length;
    if (i >= n) {
      if (shuffle && n > 1) { // new round: reshuffle, but don't start with what was just shown or its background
        const last = state.order[state.idx];
        let next = shuffled(null, sceneOf(last));
        if (next[0] === last) next = [...next.slice(1), next[0]];
        state.prevOrder = state.order; state.order = next; i = 0;
      } else i %= n;
    } else if (i < 0) {
      if (shuffle && state.prevOrder) { state.order = state.prevOrder; state.prevOrder = null; } // step back into the last round
      i = n - 1;
    }
    state.idx = i;
    state.elapsed = 0;
    const id = playlist[state.order[state.idx]], m = M.BY_ID[id];
    const r = M.compute(id, state.flights, { unit, today: M.todayISO() });
    const apply = () => {
      elLabel.textContent = year ? `${m.label}, ${year}` : m.label;
      const numeric = /^\D{0,2}\d/.test(r.text) && r.text.length <= 16;
      elValue.className = `value${numeric ? " numeric" : r.text.length > 16 ? " word long" : " word"}`;
      setValue(r.text, numeric);
      elSub.textContent = r.sub || m.desc;
      elPodium.replaceChildren();
      for (const [k, x] of (r.ranks || []).slice(1).entries()) {
        const li = document.createElement("li");
        const rank = document.createElement("span"); rank.className = "rank"; rank.textContent = `#${k + 2}`;
        const name = document.createElement("span"); name.className = "name"; name.textContent = x.label;
        const what = document.createElement("span"); what.className = "what"; what.textContent = x.text;
        li.append(rank, name, what); elPodium.append(li);
      }
      stage.style.setProperty("--dx", `${Math.round((Math.random() - 0.5) * 40)}px`); // burn-in drift
      stage.style.setProperty("--dy", `${Math.round((Math.random() - 0.5) * 30)}px`);
      stage.classList.remove("out"); stage.classList.add("in");
      state.scene = { name: SCENE[id] || "globe", id, r, t: 0 };
      state.comet = 0;
      const first = r.ranks && (r.ranks[0].arc || r.ranks[0].focus) ? r.ranks[0] : r;
      const focus = first.arc ? d3.geoInterpolate(first.arc[0], first.arc[1])(0.5) : first.focus;
      state.target = focus ? [-focus[0], Math.max(-35, Math.min(35, -focus[1])), 0] : null;
      if (motionName === "still" && state.target) state.rotation = state.target;
      canvas.classList.remove("fading");
      draw();
    };
    if (instant) apply();
    else { stage.classList.remove("in"); stage.classList.add("out"); canvas.classList.add("fading"); setTimeout(apply, 650); }
  }

  // ───────── loop ─────────
  let last = performance.now(), acc = 0;
  function frame(now) {
    const dt = Math.min(100, now - last); last = now;
    const interval = intervalSec * 1000;
    if (playlist.length > 1) {
      if (!state.paused) state.elapsed += dt;
      $("bar").style.width = `${Math.min(100, (state.elapsed / interval) * 100)}%`;
      if (state.elapsed >= interval) show(state.idx + 1);
    } else {
      state.elapsed += dt;
      if (state.elapsed >= 60000) show(state.idx, true); // pinned metric: recompute each minute
    }
    acc += dt;
    if (acc >= 33) { // ~30 fps is plenty and kind to wall tablets
      const k = acc / 1000, speed = MOTION[motionName]; acc = 0;
      if (state.scene) state.scene.t += speed ? k * Math.max(0.6, speed) : 10; // "still" jumps straight to the finished scene
      state.phase += k * speed * 10;
      if (speed) {
        if (state.target) {
          const [l0, p0] = state.rotation, [l1, p1] = state.target, dl = ((l1 - l0 + 540) % 360) - 180, e = Math.min(1, k * 1.6 * Math.max(0.6, speed));
          state.rotation = [l0 + dl * e, p0 + (p1 - p0) * e, 0];
        } else state.rotation = [state.rotation[0] + k * 4 * speed, state.rotation[1] + (-15 - state.rotation[1]) * Math.min(1, k * 0.5), 0];
        state.comet = (state.comet + k * 0.28 * speed) % 1.25;
      } else if (state.target) state.rotation = state.target;
      draw();
    }
    requestAnimationFrame(frame);
  }

  // ───────── controls ─────────
  function buildControls() {
    const speed = $("speed"), spin = $("spin"), order = $("order");
    [["in-order", "In order"], ["shuffle", "Shuffle"]].forEach(([v, t]) => { const b = document.createElement("button"); b.type = "button"; b.textContent = t; b.dataset.v = v; order.append(b); });
    SPEEDS.forEach((s) => { const b = document.createElement("button"); b.type = "button"; b.textContent = `${s}s`; b.dataset.v = s; speed.append(b); });
    Object.keys(MOTION).forEach((k) => { const b = document.createElement("button"); b.type = "button"; b.textContent = k[0].toUpperCase() + k.slice(1); b.dataset.v = k; spin.append(b); });
    const sync = () => {
      speed.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.v) === intervalSec)));
      spin.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === motionName)));
      order.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String((b.dataset.v === "shuffle") === shuffle)));
      document.body.classList.toggle("paused", state.paused);
      $("play").setAttribute("aria-label", state.paused ? "Play" : "Pause");
    };
    speed.addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; intervalSec = Number(b.dataset.v); store.set("interval", intervalSec); sync(); });
    spin.addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; motionName = b.dataset.v; store.set("motion", motionName); sync(); });
    order.addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; setShuffle(b.dataset.v === "shuffle"); store.set("shuffle", shuffle ? "1" : "0"); sync(); });
    $("prev").addEventListener("click", () => show(state.idx - 1));
    $("next").addEventListener("click", () => show(state.idx + 1));
    $("play").addEventListener("click", () => { state.paused = !state.paused; sync(); });
    if (playlist.length < 2) { $("speed").parentElement.hidden = true; order.parentElement.hidden = true; document.querySelector(".transport").hidden = true; }
    sync();
    return sync;
  }
  let syncControls = () => {};
  let hideTimer;
  const controls = $("controls");
  function showControls() {
    document.body.classList.add("show-controls");
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (controls.matches(":hover") || controls.contains(document.activeElement)) showControls();
      else document.body.classList.remove("show-controls");
    }, 4000);
  }
  const hideControls = () => { clearTimeout(hideTimer); document.body.classList.remove("show-controls"); };
  window.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") showControls(); });
  // Tap shows or hides the controls; swipe left/right changes metric.
  let down = null;
  window.addEventListener("pointerdown", (e) => { down = { x: e.clientX, y: e.clientY }; });
  window.addEventListener("pointerup", (e) => {
    if (!down || controls.contains(e.target)) { down = null; return; }
    const dx = e.clientX - down.x, dy = e.clientY - down.y; down = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) { show(state.idx + (dx < 0 ? 1 : -1)); return; }
    if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
      if (document.body.classList.contains("show-controls") && e.pointerType !== "mouse") hideControls(); else showControls();
    }
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") show(state.idx + 1);
    else if (e.key === "ArrowLeft") show(state.idx - 1);
    else if (e.key === " ") { state.paused = !state.paused; syncControls(); e.preventDefault(); }
    else if (e.key === "s" || e.key === "S") { setShuffle(!shuffle); store.set("shuffle", shuffle ? "1" : "0"); syncControls(); }
    else if (e.key === "+" || e.key === "=") { intervalSec = SPEEDS[Math.max(0, SPEEDS.indexOf(intervalSec) - 1)] || 10; store.set("interval", intervalSec); syncControls(); }
    else if (e.key === "-") { intervalSec = SPEEDS[Math.min(SPEEDS.length - 1, SPEEDS.indexOf(intervalSec) + 1)] || 30; store.set("interval", intervalSec); syncControls(); }
    else return;
    showControls();
  });

  // ───────── clock, sync age, wake lock ─────────
  function tick() {
    $("clock").textContent = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const iso = state.meta.last_sync_ok_at;
    if (iso) { const h = Math.round((Date.now() - new Date(iso)) / 3600000); $("synced").textContent = h < 1 ? "Synced within the hour" : `Synced ${h} hour${h === 1 ? "" : "s"} ago`; }
  }
  async function keepAwake() {
    try { if ("wakeLock" in navigator && document.visibilityState === "visible") await navigator.wakeLock.request("screen"); }
    catch (e) { /* not allowed here; the display's own settings apply */ }
  }
  document.addEventListener("visibilitychange", keepAwake);
  window.addEventListener("resize", () => { resize(); draw(); });

  (async () => {
    if (!SPEEDS.includes(intervalSec)) { SPEEDS.push(intervalSec); SPEEDS.sort((a, b) => a - b); }
    syncControls = buildControls();
    resize();
    await loadData();
    if (!state.flights.length) { elLabel.textContent = "No flights yet"; elSub.textContent = "Run the sync workflow, then reload."; return; }
    setShuffle(shuffle);
    show(0, true);
    tick(); setInterval(tick, 15000);
    keepAwake();
    requestAnimationFrame(frame);
    loadWorld().then(draw);
    setInterval(async () => { await loadData(); }, 30 * 60 * 1000); // pick up new flights without a reload
  })();
})();
