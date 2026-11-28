/* Flight log dashboard: cross-filtering, color-by, and the shared metric registry (metrics.js). */
(() => {
  "use strict";
  const M = window.FlightMetrics;
  const $ = (s) => document.querySelector(s);
  const root = $(".viz-root");
  const css = (name) => getComputedStyle(root).getPropertyValue(name).trim();
  const num = d3.format(",");
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const WORLD_URL = "https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json";
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const HOURS = d3.range(24).map((h) => `${String(h).padStart(2, "0")}:00`);
  const NOT_LOGGED = "Not logged";

  // Every field you can filter on (click) or color by.
  const DIMS = {
    year: { label: "Year", get: (f) => String(f.year) },
    month: { label: "Month", get: (f) => MONTHS[f.month - 1] },
    weekday: { label: "Weekday", get: (f) => f.weekday },
    hour: { label: "Departure hour", get: (f) => (f.dep_hour == null ? "" : HOURS[f.dep_hour]) },
    length: { label: "Flight length", get: (f) => f.length_bucket, ordinal: M.LENGTHS.map((l) => l[2]) },
    airline: { label: "Airline", get: (f) => f.airline_label || NOT_LOGGED },
    aircraft: { label: "Aircraft", get: (f) => f.aircraft_label || NOT_LOGGED },
    family: { label: "Aircraft family", get: (f) => f.aircraft_family || NOT_LOGGED },
    manufacturer: { label: "Manufacturer", get: (f) => f.manufacturer || NOT_LOGGED },
    airport: { label: "Airport", match: (f, v) => f.from_iata === v || f.to_iata === v },
    country: { label: "Country", match: (f, v) => f.countries.includes(v) },
    route_both: { label: "Route", get: (f) => f.route_both },
    route_dir: { label: "Route, one way", get: (f) => f.route_dir },
    segment_both: { label: "Segment", get: (f) => f.segment_both },
    segment_dir: { label: "Segment, one way", get: (f) => f.segment_dir },
    scope: { label: "Domestic or international", get: (f) => f.scope },
    class: { label: "Cabin", get: (f) => f.class || NOT_LOGGED },
    seat: { label: "Seat", get: (f) => f.seat_type || NOT_LOGGED },
    reason: { label: "Reason", get: (f) => f.reason || NOT_LOGGED },
  };
  const COLOR_BY = ["none", "scope", "airline", "family", "aircraft", "manufacturer", "class", "seat", "reason", "length", "year"];
  const matches = (f, dim, v) => (DIMS[dim].match ? DIMS[dim].match(f, v) : DIMS[dim].get(f) === v);

  const state = {
    all: [], events: [], meta: {}, world: null, worldFailed: false,
    filters: new Map(), colorBy: "none", unit: "mi", q: "", sort: { key: "date", dir: -1 }, shown: 40,
    routeMode: "both", segMode: "both", drewRoutes: false, palette: null,
  };
  try {
    state.unit = localStorage.getItem("unit") || "mi";
    state.colorBy = localStorage.getItem("colorBy") || "none";
  } catch (e) { /* storage unavailable */ }

  // ───────── helpers ─────────
  const ctx = () => ({ unit: state.unit, today: M.todayISO() });
  const dist = (f) => M.distOf(f, state.unit);
  const unitLabel = () => state.unit;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const fmtDur = (m) => (m == null ? "" : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`);
  const inferredSet = (f) => new Set((f.filled_fields || "").split(";").map((s) => s.trim().split(" ")[0]).filter(Boolean));
  /** Flights matching every active filter, optionally ignoring some dimensions (so a chart can show its own alternatives). */
  function filtered(...ignore) {
    const active = [...state.filters].filter(([d]) => !ignore.includes(d));
    return active.length ? state.all.filter((f) => active.every(([d, v]) => matches(f, d, v))) : state.all;
  }
  function toggle(dim, value, extra) {
    if (value == null || value === "") return;
    if (state.filters.get(dim) === value && !extra) state.filters.delete(dim);
    else { state.filters.set(dim, value); if (extra) for (const [d, v] of extra) state.filters.set(d, v); }
    state.shown = 40;
    renderAll();
  }
  function ago(iso) {
    if (!iso) return "";
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 90) return "just now";
    for (const [sec, name] of [[31536000, "year"], [2592000, "month"], [86400, "day"], [3600, "hour"], [60, "minute"]]) {
      const n = Math.floor(s / sec);
      if (n >= 1) return `${n} ${name}${n > 1 ? "s" : ""} ago`;
    }
    return "just now";
  }

  // ───────── color-by palette: assigned once from the whole log, so a filter never repaints an entity ─────────
  function buildPalette() {
    const dim = state.colorBy;
    if (dim === "none") { state.palette = null; return; }
    const slots = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => css(`--series-${i}`));
    let cats;
    if (DIMS[dim].ordinal || dim === "year") {
      // Ordered categories get one blue hue, light to dark.
      const order = dim === "year" ? [...new Set(state.all.map((f) => String(f.year)))].sort() : DIMS[dim].ordinal;
      const ramp = d3.scaleQuantize().domain([0, Math.max(1, order.length - 1)]).range([1, 2, 3, 4, 5, 6].map((i) => css(`--seq-${i}`)));
      state.palette = { dim, cats: order, color: new Map(order.map((c, i) => [c, ramp(i)])), ordered: true };
      return;
    }
    const counts = d3.rollups(state.all, (v) => v.length, DIMS[dim].get).filter(([k]) => k && k !== NOT_LOGGED).sort((a, b) => b[1] - a[1]);
    cats = counts.slice(0, 8).map(([k]) => k);
    const color = new Map(cats.map((c, i) => [c, slots[i]]));
    state.palette = { dim, cats, color, ordered: false };
  }
  const catOf = (f) => {
    const p = state.palette; if (!p) return "All flights";
    const k = DIMS[p.dim].get(f);
    if (!k || k === NOT_LOGGED) return NOT_LOGGED;
    return p.color.has(k) ? k : "Other";
  };
  const colorOf = (cat) => (!state.palette ? css("--series-1") : cat === NOT_LOGGED ? css("--unknown") : cat === "Other" ? css("--other") : state.palette.color.get(cat));
  const catOrder = () => (state.palette ? [...state.palette.cats, "Other", NOT_LOGGED] : ["All flights"]);
  function stackOf(rows) {
    const m = d3.rollup(rows, (v) => v.length, catOf);
    return catOrder().filter((c) => m.get(c)).map((c) => ({ cat: c, n: m.get(c) }));
  }
  // One color key for the whole page, in the sticky toolbar: every chart shares the same colors.
  function renderColorLegend() {
    const box = $("#color-legend"); box.replaceChildren();
    if (!state.palette) return;
    const present = new Set(state.all.map(catOf));
    box.append(el("span", "title", `${DIMS[state.palette.dim].label}:`));
    catOrder().filter((c) => present.has(c)).forEach((c) => {
      const k = el("span", "key"); const sw = el("span", "swatch"); sw.style.background = colorOf(c);
      k.append(sw, document.createTextNode(c)); box.append(k);
    });
  }

  // ───────── tooltip ─────────
  const tip = $("#tooltip");
  function showTip(evt, title, lines) {
    tip.replaceChildren(el("strong", null, title));
    for (const line of lines) {
      const row = el("div", "row-k");
      if (line.color) { const k = el("span", "linekey"); k.style.background = line.color; row.append(k); }
      row.append(document.createTextNode(line.text));
      tip.append(row);
    }
    tip.hidden = false;
    let x, y;
    if (evt.clientX != null && evt.type.startsWith("pointer")) { x = evt.clientX; y = evt.clientY; }
    else { const r = evt.target.getBoundingClientRect(); x = r.right; y = r.top; }
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = `${Math.min(x + 14, window.innerWidth - w - 8)}px`;
    tip.style.top = `${y + 14 + h > window.innerHeight ? y - h - 10 : y + 14}px`;
  }
  const hideTip = () => { tip.hidden = true; };
  function interact(sel, title, lines, onClick) {
    sel.on("pointermove focus", (evt, d) => showTip(evt, title(d), lines(d))).on("pointerleave blur", hideTip);
    if (onClick) {
      sel.classed("clickable", true).attr("tabindex", 0).attr("role", "button")
        .on("click", (evt, d) => { hideTip(); onClick(d); })
        .on("keydown", (evt, d) => { if (evt.key === "Enter" || evt.key === " ") { evt.preventDefault(); onClick(d); } });
    }
  }
  const stackLines = (parts) => (state.palette ? parts.map((p) => ({ text: `${p.cat} ${num(p.n)}`, color: colorOf(p.cat) })) : []);

  function dataTable(container, headers, rows) {
    const det = el("details", "data");
    det.append(el("summary", null, "Show data"));
    const t = el("table"), tr = el("tr");
    headers.forEach((h) => tr.append(el("th", null, h)));
    const thead = el("thead"); thead.append(tr); t.append(thead);
    const tb = el("tbody");
    rows.forEach((r) => { const row = el("tr"); r.forEach((c, i) => row.append(el("td", i ? "num" : null, c))); tb.append(row); });
    t.append(tb); det.append(t); container.append(det);
  }

  // ───────── data ─────────
  async function load() {
    const get = (n) => fetch(`data/${n}.json`, { cache: "no-cache" }).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    const [fl, ev, meta] = await Promise.all([get("flights"), get("events"), get("meta")]);
    state.all = M.prepare(fl.flights || []).sort((a, b) => d3.descending(a.date + a.dep_local, b.date + b.dep_local));
    state.events = ev.events || [];
    state.meta = meta || {};
    if (!state.all.length) {
      $("#headline").textContent = "No flights yet";
      $("#sync-line").textContent = "The first sync hasn't finished. Run the workflow from the Actions tab, then reload this page.";
      return;
    }
    readHash();
    setupControls();
    renderAll();
    loadWorld();
  }

  function topoFeatures(topo, obj) {
    const t = topo.transform;
    const arcs = topo.arcs.map((arc) => {
      let x = 0, y = 0;
      return arc.map(([a, b]) => (t ? [(x += a) * t.scale[0] + t.translate[0], (y += b) * t.scale[1] + t.translate[1]] : [a, b]));
    });
    const ring = (ids) => { const pts = []; ids.forEach((i, k) => { const a = i < 0 ? arcs[~i].slice().reverse() : arcs[i]; pts.push(...(k ? a.slice(1) : a)); }); return pts; };
    const geom = (g) => (g.type === "Polygon" ? { type: "Polygon", coordinates: g.arcs.map(ring) }
      : g.type === "MultiPolygon" ? { type: "MultiPolygon", coordinates: g.arcs.map((p) => p.map(ring)) } : null);
    return obj.geometries.map((g) => ({ type: "Feature", properties: g.properties || {}, geometry: geom(g) })).filter((f) => f.geometry);
  }
  async function loadWorld() {
    try { const topo = await fetch(WORLD_URL).then((r) => r.json()); state.world = topoFeatures(topo, topo.objects.countries); }
    catch (e) { state.worldFailed = true; }
    drawMap();
  }

  // Filters live in the URL hash, so a filtered view can be bookmarked or shared.
  function readHash() {
    const p = new URLSearchParams(location.hash.slice(1));
    for (const [k, v] of p) if (DIMS[k]) state.filters.set(k, v);
    if (p.get("color") && COLOR_BY.includes(p.get("color"))) state.colorBy = p.get("color");
  }
  function writeHash() {
    const p = new URLSearchParams([...state.filters]);
    if (state.colorBy !== "none") p.set("color", state.colorBy);
    const h = p.toString();
    history.replaceState(null, "", h ? `#${h}` : location.pathname + location.search);
  }

  // ───────── controls ─────────
  function setupControls() {
    const ys = $("#year");
    ys.addEventListener("change", () => { if (ys.value === "all") state.filters.delete("year"); else state.filters.set("year", ys.value); state.shown = 40; renderAll(); });
    const cb = $("#color-by");
    COLOR_BY.forEach((d) => cb.append(new Option(d === "none" ? "Nothing" : DIMS[d].label, d)));
    cb.value = state.colorBy;
    cb.addEventListener("change", () => { state.colorBy = cb.value; try { localStorage.setItem("colorBy", cb.value); } catch (e) { /* ignore */ } renderAll(); });
    document.querySelectorAll("[data-unit]").forEach((b) => b.addEventListener("click", () => {
      state.unit = b.dataset.unit; try { localStorage.setItem("unit", state.unit); } catch (e) { /* ignore */ }
      renderAll();
    }));
    document.querySelectorAll("[data-toggle]").forEach((g) => g.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
      if (g.dataset.toggle === "routes") state.routeMode = b.dataset.v; else state.segMode = b.dataset.v;
      g.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      renderAll();
    })));
    $("#search").addEventListener("input", (e) => { state.q = e.target.value.trim().toLowerCase(); state.shown = 40; renderLog(); });
    document.querySelectorAll("#log th").forEach((th) => th.querySelector("button").addEventListener("click", () => {
      const key = th.dataset.key;
      state.sort = { key, dir: state.sort.key === key ? -state.sort.dir : key === "date" ? -1 : 1 };
      document.querySelectorAll("#log th").forEach((x) => x.removeAttribute("aria-sort"));
      th.setAttribute("aria-sort", state.sort.dir > 0 ? "ascending" : "descending");
      renderLog();
    }));
    $("#more").addEventListener("click", () => { state.shown += 40; renderLog(); });
    const bar = $(".toolbar");
    new IntersectionObserver(([e]) => bar.classList.toggle("stuck", e.intersectionRatio < 1), { threshold: [1] }).observe(bar);
  }
  function syncControls() {
    const ys = $("#year"), years = d3.rollups(filtered("year"), (v) => v.length, (f) => f.year).sort((a, b) => b[0] - a[0]);
    ys.replaceChildren(new Option(`All years (${filtered("year").length})`, "all"));
    years.forEach(([y, n]) => ys.append(new Option(`${y} (${n})`, String(y))));
    if (state.filters.has("year") && !years.some(([y]) => String(y) === state.filters.get("year"))) ys.append(new Option(`${state.filters.get("year")} (0)`, state.filters.get("year")));
    ys.value = state.filters.get("year") || "all";
    $("#color-by").value = state.colorBy;
    document.querySelectorAll("[data-unit]").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.unit === state.unit)));
    const chips = $("#chips"); chips.replaceChildren();
    for (const [d, v] of state.filters) {
      const c = el("button", "chip"); c.type = "button";
      c.append(el("span", "dim", `${DIMS[d].label}:`), document.createTextNode(` ${v}`), el("span", "x", "×"));
      c.setAttribute("aria-label", `Remove filter ${DIMS[d].label} ${v}`);
      c.addEventListener("click", () => { state.filters.delete(d); renderAll(); });
      chips.append(c);
    }
    if (state.filters.size > 1) {
      const c = el("button", "text-button", "Clear all"); c.type = "button";
      c.addEventListener("click", () => { state.filters.clear(); renderAll(); });
      chips.append(c);
    }
    const q = new URLSearchParams(); if (state.unit !== "mi") q.set("unit", state.unit);
    $("#super-link").href = `super.html${q.toString() ? "?" + q : ""}`;
  }

  function renderAll() {
    buildPalette(); writeHash(); syncControls(); renderColorLegend();
    renderHeader(); renderHeadline(); renderStats(); drawMap();
    renderYears(); renderCumulative(); renderHeatmap();
    renderBars("#routes", state.routeMode === "both" ? "route_both" : "route_dir", 10, (k) => k.replace("⇄", " ⇄ ").replace("→", " → "));
    renderBars("#segments", state.segMode === "both" ? "segment_both" : "segment_dir", 10, (k) => k.replace("⇄", " ⇄ ").replace("→", " → "));
    renderBars("#airlines", "airline"); renderBars("#aircraft", "aircraft");
    renderBars("#airports", "airport"); renderBars("#countries", "country");
    renderColumns("#months", "month", MONTHS, 1, 2);
    renderColumns("#weekdays", "weekday", WEEKDAYS, 1, 1);
    renderColumns("#hours", "hour", HOURS, 1, 6, (l) => l.slice(0, 2));
    renderColumns("#lengths", "length", M.LENGTHS.map((l) => l[2]), 1, 1, (l) => l.replace(" mi", "").replace("Under ", "<").replace(" and up", "+").replace(",000", "k").replace(",000", "k"));
    renderHow(); renderMetrics(); renderChanges(); renderLog(); renderFooter();
  }

  // ───────── header / headline / stats ─────────
  function renderHeader() {
    const m = state.meta, user = m.user || "My";
    document.title = `${user} flight log`;
    $("#title").textContent = `${user}${user.endsWith("s") ? "'" : "'s"} flight log`;
    const line = $("#sync-line"); line.replaceChildren();
    if (m.last_sync && m.last_sync.status === "error") {
      line.append(el("span", "warn", `Last sync failed: ${m.last_sync.message || "unknown error"}. `),
        document.createTextNode(`Showing flights as of ${ago(m.last_sync_ok_at) || "the last good sync"}.`));
    } else {
      const a = el("a", null, "myFlightradar24"); a.href = m.profile_url || "https://my.flightradar24.com"; a.rel = "noopener";
      line.append(document.createTextNode("Synced from "), a, document.createTextNode(` ${ago(m.last_sync_ok_at || m.generated_at)}. Checks for new flights every six hours.`));
    }
  }
  function renderHeadline() {
    const fl = filtered(), total = d3.sum(fl, dist), word = M.unitWord(state.unit);
    const h = $("#headline");
    if (!state.filters.size) {
      const first = fl[fl.length - 1].date;
      h.textContent = `${num(fl.length)} flights and ${num(total)} ${word} since ${d3.timeFormat("%B %Y")(new Date(first + "T12:00:00"))}.`;
    } else {
      const only = [...state.filters.entries()];
      const phrase = only.length === 1 && only[0][0] === "year" ? ` in ${only[0][1]}` : " matching your filters";
      h.textContent = `${num(fl.length)} flight${fl.length === 1 ? "" : "s"} and ${num(total)} ${word}${phrase}.`;
    }
  }
  function renderStats() {
    const fl = filtered(), dl = $("#stats"); dl.replaceChildren();
    for (const id of ["flights", "distance", "time_aloft", "airports", "routes_combined", "segments_directional"]) {
      const m = M.BY_ID[id], r = M.compute(id, fl, ctx());
      const d = el("div"); d.append(el("dt", null, m.label));
      const dd = el("dd", null, r.text); if (r.sub) dd.append(el("small", null, r.sub.length > 70 ? r.sub.split(";")[0] : r.sub));
      d.append(dd); dl.append(d);
    }
  }

  // ───────── map ─────────
  function drawMap() {
    const svg = d3.select("#map");
    const { width, height } = svg.node().getBoundingClientRect();
    if (!width) return;
    svg.attr("viewBox", `0 0 ${width} ${height}`).selectAll("*").remove();
    const fl = filtered();
    const ap = new Map(), routes = new Map();
    for (const f of fl) {
      for (const side of ["from", "to"]) {
        const code = f[`${side}_iata`];
        if (f[`${side}_lat`] == null) continue;
        const a = ap.get(code) || { code, name: f[`${side}_name`], city: f[`${side}_city`], country: f[`${side}_country`], lon: f[`${side}_lon`], lat: f[`${side}_lat`], visits: 0 };
        a.visits += 1; ap.set(code, a);
      }
      if (f.from_lat == null || f.to_lat == null || f.from_iata === f.to_iata) continue;
      const r = routes.get(f.route_both) || { pair: f.route_both, a: [f.from_lon, f.from_lat], b: [f.to_lon, f.to_lat], rows: [], dist: dist(f) };
      r.rows.push(f); routes.set(f.route_both, r);
    }
    const pts = [...ap.values()].map((a) => [a.lon, a.lat]);
    const projection = d3.geoEqualEarth();
    if (pts.length) {
      const [[x0, y0], [x1, y1]] = d3.geoBounds({ type: "MultiPoint", coordinates: pts });
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      const sx = Math.max((x1 - x0) * 1.15, 28), sy = Math.max((y1 - y0) * 1.2, 14);
      projection.fitExtent([[24, 24], [width - 24, height - 30]], { type: "MultiPoint", coordinates: [[cx - sx / 2, cy - sy / 2], [cx + sx / 2, cy + sy / 2], ...pts] });
    } else projection.fitSize([width, height], { type: "Sphere" });
    const path = d3.geoPath(projection);
    svg.append("path").attr("class", "graticule").attr("d", path(d3.geoGraticule().step([10, 10])()));
    if (state.world) svg.append("g").selectAll("path").data(state.world).join("path").attr("class", "land").attr("d", path);
    $("#map-note").textContent = state.worldFailed ? "The coastline map couldn't load, but routes and airports are placed correctly." : "";

    // Route color: the most common color-by category among the flights on that route.
    const p = state.palette;
    const routeCat = (r) => {
      if (!p) return null;
      const ranked = d3.rollups(r.rows, (v) => v.length, catOf).sort((x, y) => y[1] - x[1]);
      // Prefer a named category over "Other"/"Not logged" when it ties for most flights.
      const best = ranked.find(([c, n]) => n === ranked[0][1] && c !== "Other" && c !== NOT_LOGGED);
      return (best || ranked[0])[0];
    };
    const rs = [...routes.values()].sort((a, b) => a.rows.length - b.rows.length);
    rs.forEach((r) => { r.cat = routeCat(r); });
    const w = d3.scaleSqrt().domain([1, d3.max(rs, (r) => r.rows.length) || 1]).range([1.2, 6]);
    const g = svg.append("g");
    const lines = g.selectAll("path.route").data(rs).join("path").attr("class", "route")
      .attr("stroke-width", (r) => w(r.rows.length)).attr("d", (r) => path({ type: "LineString", coordinates: [r.a, r.b] }))
      .style("stroke", (r) => (r.cat ? colorOf(r.cat) : null)).style("opacity", (r) => (r.cat ? 0.75 : null));
    if (!state.drewRoutes && !reduceMotion) {
      lines.each(function () { const L = this.getTotalLength(); d3.select(this).attr("stroke-dasharray", `${L} ${L}`).attr("stroke-dashoffset", L); })
        .transition().delay((_, i) => 200 + i * 12).duration(900).ease(d3.easeCubicOut).attr("stroke-dashoffset", 0)
        .on("end", function () { d3.select(this).attr("stroke-dasharray", null); });
    }
    state.drewRoutes = true;
    const hits = g.selectAll("path.route-hit").data(rs).join("path").attr("class", "route-hit").attr("d", (r) => path({ type: "LineString", coordinates: [r.a, r.b] }));
    hits.on("pointerenter", (_, r) => lines.classed("on", (x) => x === r)).on("pointerleave.on", () => lines.classed("on", false));
    interact(hits, (r) => r.pair.replace("⇄", " ⇄ "), (r) => [{ text: `${num(r.rows.length)} flight${r.rows.length > 1 ? "s" : ""}, ${num(r.dist)} ${unitLabel()} each way` },
      ...stackLines(stackOf(r.rows))], (r) => toggle("route_both", r.pair));

    const ml = $("#map-legend"); ml.replaceChildren();
    if (p) {
      const shown = [...new Set(rs.map((r) => r.cat))];
      const order = p.ordered ? p.cats : [...p.cats, "Other", NOT_LOGGED];
      order.filter((c) => shown.includes(c)).forEach((c) => {
        const k = el("span", "key"); const sw = el("span", "linekey-legend"); sw.style.background = colorOf(c);
        k.append(sw, document.createTextNode(c)); ml.append(k);
      });
    }

    const aps = [...ap.values()].sort((a, b) => a.visits - b.visits);
    const rr = d3.scaleSqrt().domain([1, d3.max(aps, (a) => a.visits) || 1]).range([2.5, 7]);
    const ag = svg.append("g");
    const xy = (a) => projection([a.lon, a.lat]);
    ag.selectAll("circle.airport").data(aps).join("circle").attr("class", "airport")
      .attr("cx", (a) => xy(a)[0]).attr("cy", (a) => xy(a)[1]).attr("r", (a) => rr(a.visits));
    const ahit = ag.selectAll("circle.airport-hit").data(aps).join("circle").attr("class", "airport-hit")
      .attr("cx", (a) => xy(a)[0]).attr("cy", (a) => xy(a)[1]).attr("r", 12);
    interact(ahit, (a) => `${a.code}  ${a.city || ""}`.trim(), (a) => [{ text: a.name || "" }, { text: a.country || "" },
      { text: `${num(a.visits)} departures and arrivals` }, { text: "Click to filter to this airport" }], (a) => toggle("airport", a.code));
    const placed = [];
    for (const a of [...aps].reverse().slice(0, 18)) {
      const [x, y] = xy(a), lx = x + rr(a.visits) + 3, ly = y + 4;
      if (placed.some(([px, py]) => Math.abs(px - lx) < 30 && Math.abs(py - ly) < 13)) continue;
      placed.push([lx, ly]);
      ag.append("text").attr("class", "code").attr("x", lx).attr("y", ly).text(a.code);
    }
  }

  // ───────── column charts (stacked by color-by) ─────────
  const plotOf = (sel) => { const p = $(`${sel} .plot`); p.replaceChildren(); return p; };
  const roundedTop = (x, y, w, h, r) => { r = Math.min(r, h, w / 2); return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`; };
  const roundedRight = (x, y, w, h, r) => { r = Math.min(r, w, h / 2); return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x}Z`; };

  function columns(sel, data, { height = 200, labelEvery = 1, short = (l) => l, dim }) {
    const p = plotOf(sel), width = p.clientWidth || 300;
    const m = { t: 18, r: 4, b: 24, l: 30 };
    const svg = d3.select(p).append("svg").attr("viewBox", `0 0 ${width} ${height}`).attr("height", height);
    const x = d3.scaleBand().domain(data.map((d) => d.label)).range([m.l, width - m.r]).padding(0.2);
    const y = d3.scaleLinear().domain([0, Math.max(1, d3.max(data, (d) => d.total))]).nice(4).range([height - m.b, m.t]);
    const ticks = y.ticks(4).filter(Number.isInteger);
    svg.append("g").selectAll("line").data(ticks.filter((t) => t > 0)).join("line").attr("class", "gridline").attr("x1", m.l).attr("x2", width - m.r).attr("y1", y).attr("y2", y);
    svg.append("g").selectAll("text").data(ticks).join("text").attr("x", m.l - 6).attr("y", (t) => y(t) + 4).attr("text-anchor", "end").text(num);
    svg.append("line").attr("class", "baseline").attr("x1", m.l).attr("x2", width - m.r).attr("y1", y(0)).attr("y2", y(0));
    const sel_ = state.filters.get(dim);
    const bw = Math.min(24, x.bandwidth());
    const cols = svg.append("g").selectAll("g").data(data).join("g").classed("dimmed", (d) => sel_ != null && d.label !== sel_);
    cols.each(function (d) {
      const g = d3.select(this); let acc = 0;
      d.parts.forEach((part, i) => {
        const y0 = y(acc), y1 = y(acc + part.n); acc += part.n;
        const top = i === d.parts.length - 1, h = Math.max(0, y0 - y1 - (top ? 0 : 2));
        const xx = x(d.label) + (x.bandwidth() - bw) / 2;
        g.append("path").attr("class", "mark").attr("fill", colorOf(part.cat))
          .attr("d", top ? roundedTop(xx, y1, bw, h, 4) : `M${xx},${y0 - h}h${bw}v${h}h${-bw}Z`);
      });
    });
    const max = d3.max(data, (d) => d.total), peak = data.find((d) => d.total === max);
    if (peak && max) svg.append("text").attr("class", "val").attr("x", x(peak.label) + x.bandwidth() / 2).attr("y", y(max) - 5).attr("text-anchor", "middle").text(num(max));
    const last = data.length - 1;
    svg.append("g").selectAll("text").data(data.filter((_, i) => i % labelEvery === 0 || (i === last && last % labelEvery > labelEvery / 2)))
      .join("text").attr("x", (d) => x(d.label) + x.bandwidth() / 2).attr("y", height - 6).attr("text-anchor", "middle").text((d) => short(d.label));
    const hits = svg.append("g").selectAll("rect").data(data).join("rect").attr("class", "hit")
      .attr("x", (d) => x(d.label) - (x.step() - x.bandwidth()) / 2).attr("width", x.step()).attr("y", m.t).attr("height", height - m.t - m.b)
      .attr("aria-label", (d) => `${d.label}: ${d.total} flights`);
    interact(hits, (d) => `${num(d.total)} flight${d.total === 1 ? "" : "s"}`, (d) => [{ text: d.label }, ...stackLines(d.parts)],
      dim ? (d) => toggle(dim, d.label) : null);
  }
  function renderColumns(sel, dim, cats, _unused, labelEvery, short) {
    const rows = filtered(dim), by = d3.group(rows, DIMS[dim].get);
    const data = cats.map((c) => { const r = by.get(c) || []; return { label: c, parts: stackOf(r), total: r.length }; });
    columns(sel, data, { height: 170, labelEvery, short, dim });
    dataTable($(`${sel} .plot`), [DIMS[dim].label, "Flights"], data.map((d) => [d.label, num(d.total)]));
  }
  function renderYears() {
    const rows = filtered("year"), ys = d3.extent(state.all, (f) => f.year), by = d3.group(rows, (f) => String(f.year));
    const data = d3.range(ys[0], ys[1] + 1).map((y) => { const r = by.get(String(y)) || []; return { label: String(y), parts: stackOf(r), total: r.length }; });
    columns("#years", data, { height: 240, labelEvery: Math.ceil(data.length / 9), dim: "year" });
    dataTable($("#years .plot"), ["Year", "Flights"], data.map((d) => [d.label, num(d.total)]));
  }

  // ───────── cumulative distance (line, crosshair) ─────────
  function renderCumulative() {
    const p = plotOf("#cumulative"), width = p.clientWidth || 300, height = 240, m = { t: 18, r: 12, b: 24, l: 52 };
    const rows = [...filtered()].sort((a, b) => d3.ascending(a.date, b.date));
    if (!rows.length) { p.append(el("p", "empty", "No flights in this selection.")); return; }
    let acc = 0;
    const pts = rows.map((f) => ({ f, d: new Date(f.date + "T12:00:00"), v: (acc += dist(f)) }));
    const svg = d3.select(p).append("svg").attr("viewBox", `0 0 ${width} ${height}`).attr("height", height);
    const x = d3.scaleTime().domain(d3.extent(pts, (q) => q.d)).range([m.l, width - m.r]);
    if (pts.length === 1) x.domain([d3.timeMonth.offset(pts[0].d, -1), d3.timeMonth.offset(pts[0].d, 1)]);
    const y = d3.scaleLinear().domain([0, acc]).nice(4).range([height - m.b, m.t]);
    const fmtY = acc >= 10000 ? d3.format("~s") : num;
    y.ticks(4).forEach((t) => {
      if (t > 0) svg.append("line").attr("class", "gridline").attr("x1", m.l).attr("x2", width - m.r).attr("y1", y(t)).attr("y2", y(t));
      svg.append("text").attr("x", m.l - 6).attr("y", y(t) + 4).attr("text-anchor", "end").text(fmtY(t).replace("k", "K"));
    });
    svg.append("line").attr("class", "baseline").attr("x1", m.l).attr("x2", width - m.r).attr("y1", y(0)).attr("y2", y(0));
    const xt = Math.max(2, Math.floor(width / 110)), xf = x.tickFormat(xt);
    x.ticks(xt).forEach((t) => svg.append("text").attr("x", x(t)).attr("y", height - 6).attr("text-anchor", "middle").text(xf(t)));
    const step = d3.curveStepAfter;
    svg.append("path").attr("class", "area").attr("d", d3.area().curve(step).x((q) => x(q.d)).y0(y(0)).y1((q) => y(q.v))(pts));
    svg.append("path").attr("class", "line").attr("d", d3.line().curve(step).x((q) => x(q.d)).y((q) => y(q.v))(pts));
    const last = pts[pts.length - 1];
    svg.append("circle").attr("class", "dot").attr("r", 4).attr("cx", x(last.d)).attr("cy", y(last.v));
    svg.append("text").attr("class", "val").attr("x", x(last.d) - 6).attr("y", y(last.v) - 9).attr("text-anchor", "end").text(`${num(Math.round(last.v))} ${unitLabel()}`);
    const cross = svg.append("line").attr("class", "crosshair").attr("y1", m.t).attr("y2", height - m.b).style("display", "none");
    const marker = svg.append("circle").attr("class", "dot").attr("r", 4).style("display", "none");
    const bis = d3.bisector((q) => q.d).right;
    svg.append("rect").attr("class", "hit").attr("x", m.l).attr("y", m.t).attr("width", width - m.l - m.r).attr("height", height - m.t - m.b)
      .on("pointermove", (evt) => {
        const [mx] = d3.pointer(evt), q = pts[Math.max(0, bis(pts, x.invert(mx)) - 1)];
        cross.style("display", null).attr("x1", x(q.d)).attr("x2", x(q.d));
        marker.style("display", null).attr("cx", x(q.d)).attr("cy", y(q.v));
        showTip(evt, `${num(Math.round(q.v))} ${unitLabel()}`, [{ text: `after ${M.fmtDate(q.f.date)}` }, { text: `${q.f.from_iata} → ${q.f.to_iata}, ${num(dist(q.f))} ${unitLabel()}` }]);
      })
      .on("pointerleave", () => { cross.style("display", "none"); marker.style("display", "none"); hideTip(); });
    const yearly = d3.rollups(pts, (v) => v[v.length - 1].v, (q) => q.d.getFullYear());
    dataTable(p, ["End of year", `Total ${unitLabel()}`], yearly.map(([yv, v]) => [String(yv), num(Math.round(v))]));
  }

  // ───────── year × month heatmap ─────────
  function renderHeatmap() {
    const p = plotOf("#heatmap"), width = p.clientWidth || 600;
    const rows = filtered("year", "month");
    const years = d3.range(d3.min(state.all, (f) => f.year), d3.max(state.all, (f) => f.year) + 1);
    const counts = d3.rollup(rows, (v) => v.length, (f) => f.year, (f) => f.month);
    const m = { t: 4, r: 0, b: 22, l: 34 };
    const cw = Math.max(8, Math.min(44, (width - m.l - m.r) / years.length)), ch = 22, height = m.t + 12 * ch + m.b;
    const svg = d3.select(p).append("svg").attr("viewBox", `0 0 ${width} ${height}`).attr("height", height);
    const max = d3.max([...counts.values()].flatMap((mm) => [...mm.values()])) || 1;
    const seq = [1, 2, 3, 4, 5, 6].map((i) => css(`--seq-${i}`));
    const color = d3.scaleQuantize().domain([1, Math.max(2, max)]).range(seq);
    MONTHS.forEach((mo, i) => svg.append("text").attr("x", m.l - 6).attr("y", m.t + i * ch + ch / 2 + 4).attr("text-anchor", "end").text(mo));
    const every = Math.ceil(years.length / Math.max(3, Math.floor((width - m.l) / 46)));
    years.forEach((yv, j) => { if (j % every === 0) svg.append("text").attr("x", m.l + j * cw + cw / 2).attr("y", height - 6).attr("text-anchor", "middle").text(yv); });
    const cells = years.flatMap((yv, j) => MONTHS.map((mo, i) => ({ yv, mo, i, j, n: (counts.get(yv) || new Map()).get(i + 1) || 0 })));
    const selY = state.filters.get("year"), selM = state.filters.get("month");
    const rects = svg.append("g").selectAll("rect").data(cells).join("rect").attr("class", "heat")
      .attr("x", (c) => m.l + c.j * cw + 1).attr("y", (c) => m.t + c.i * ch + 1).attr("width", cw - 2).attr("height", ch - 2).attr("rx", 3)
      .attr("fill", (c) => (c.n ? color(c.n) : css("--grid")))
      .style("opacity", (c) => ((selY && String(c.yv) !== selY) || (selM && c.mo !== selM) ? 0.3 : 1))
      .attr("aria-label", (c) => `${c.mo} ${c.yv}: ${c.n} flights`);
    interact(rects, (c) => `${num(c.n)} flight${c.n === 1 ? "" : "s"}`, (c) => [{ text: `${c.mo} ${c.yv}` }],
      (c) => {
        const same = selY === String(c.yv) && selM === c.mo;
        if (same) { state.filters.delete("year"); state.filters.delete("month"); renderAll(); }
        else toggle("year", String(c.yv), [["month", c.mo]]);
      });
    dataTable(p, ["Month", "Flights"], cells.filter((c) => c.n).map((c) => [`${c.mo} ${c.yv}`, num(c.n)]));
  }

  // ───────── horizontal bars (stacked by color-by) ─────────
  function renderBars(sel, dim, n = 8, display = (k) => k) {
    const p = plotOf(sel), width = p.clientWidth || 300, rowH = 28;
    const rows = filtered(dim);
    let groups;
    if (dim === "airport") {
      const m = new Map();
      for (const f of rows) for (const c of new Set([f.from_iata, f.to_iata])) { if (!m.has(c)) m.set(c, []); m.get(c).push(f); }
      groups = [...m];
    } else if (dim === "country") {
      const m = new Map();
      for (const f of rows) for (const c of f.countries) { if (!m.has(c)) m.set(c, []); m.get(c).push(f); }
      groups = [...m];
    } else groups = [...d3.group(rows, DIMS[dim].get)].filter(([k]) => k && k !== NOT_LOGGED);
    const items = groups.map(([k, v]) => ({ key: k, name: display(k), rows: v, value: v.length, parts: stackOf(v) }))
      .sort((a, b) => b.value - a.value || d3.ascending(a.name, b.name)).slice(0, n);
    const selected = state.filters.get(dim);
    if (selected && !items.some((i) => i.key === selected)) {
      const v = rows.filter((f) => matches(f, dim, selected));
      if (v.length) items.push({ key: selected, name: display(selected), rows: v, value: v.length, parts: stackOf(v) });
    }
    if (!items.length) { p.append(el("p", "empty", "No flights in this selection.")); return; }
    const height = items.length * rowH + 4;
    const labelW = Math.min(dim.startsWith("segment") ? 210 : 150, width * 0.48), valW = 34;
    const svg = d3.select(p).append("svg").attr("viewBox", `0 0 ${width} ${height}`).attr("height", height);
    const x = d3.scaleLinear().domain([0, d3.max(items, (d) => d.value)]).range([0, width - labelW - valW - 8]);
    const g = svg.selectAll("g").data(items).join("g").attr("transform", (_, i) => `translate(0,${i * rowH})`)
      .classed("dimmed", (d) => selected != null && d.key !== selected);
    g.append("text").attr("class", "name").attr("x", 0).attr("y", rowH / 2 + 4).text((d) => d.name)
      .each(function () {
        const t = d3.select(this), full = t.text(); let s = full;
        while (this.getComputedTextLength() > labelW - 8 && s.length > 3) { s = s.slice(0, -1); t.text(`${s.trimEnd()}…`); }
        if (s !== full) t.append("title").text(full);
      });
    g.append("line").attr("class", "baseline").attr("x1", labelW).attr("x2", labelW).attr("y1", 4).attr("y2", rowH - 4);
    g.each(function (d) {
      let acc = 0; const gg = d3.select(this);
      d.parts.forEach((part, i) => {
        const x0 = labelW + x(acc), x1 = labelW + x(acc + part.n); acc += part.n;
        const last = i === d.parts.length - 1, w = Math.max(last ? 2 : 0, x1 - x0 - (last ? 0 : 2));
        gg.append("path").attr("class", "mark").attr("fill", colorOf(part.cat))
          .attr("d", last ? roundedRight(x0, rowH / 2 - 7, w, 14, 4) : `M${x0},${rowH / 2 - 7}h${w}v14h${-w}Z`);
      });
    });
    g.append("text").attr("class", "val").attr("x", (d) => labelW + x(d.value) + 6).attr("y", rowH / 2 + 4).text((d) => num(d.value));
    const hits = g.append("rect").attr("class", "hit").attr("width", width).attr("height", rowH).attr("aria-label", (d) => `${d.name}: ${d.value}`);
    interact(hits, (d) => `${num(d.value)} flight${d.value === 1 ? "" : "s"}`,
      (d) => [{ text: d.name }, ...(dim.startsWith("segment") ? [{ text: `${d.rows[0].airline_label}, ${d.rows[0].aircraft_label}` }] : []),
        { text: `${num(d3.sum(d.rows, dist))} ${unitLabel()} flown` }, ...stackLines(d.parts)], (d) => toggle(dim, d.key));
    dataTable(p, [DIMS[dim].label, "Flights"], items.map((d) => [d.name, num(d.value)]));
  }

  // ───────── how you fly: segmented bars (clickable) ─────────
  function needsDarkInk(color) {
    const c = d3.rgb(color), lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const L = 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
    return (L + 0.05) / 0.0601 > 1.05 / (L + 0.05);
  }
  function renderHow() {
    const p = plotOf("#how");
    const groups = [
      ["scope", ["Domestic", "International"]],
      ["class", ["Economy", "Economy extra", "Business", "First", "Private"]],
      ["seat", ["Window", "Aisle", "Middle"]],
      ["reason", ["Leisure", "Business", "Crew", "Other"]],
      ["manufacturer", ["Airbus", "Boeing", "Embraer", "Bombardier", "De Havilland", "Piper"]],
    ];
    const slots = [1, 2, 3, 4, 5, 6, 7].map((i) => `--series-${i}`);
    const grid = el("div", "how-grid");
    const table = [];
    for (const [dim, order] of groups) {
      const fl = filtered(dim), counts = new Map(d3.rollups(fl, (v) => v.length, DIMS[dim].get));
      const extra = [...counts.keys()].filter((k) => !order.includes(k) && k !== NOT_LOGGED).sort();
      const cats = [...order, ...extra].map((k, i) => ({ name: k, n: counts.get(k) || 0, color: css(slots[i % slots.length]) })).filter((c) => c.n);
      if (counts.get(NOT_LOGGED)) cats.push({ name: NOT_LOGGED, n: counts.get(NOT_LOGGED), color: css("--unknown") });
      const total = d3.sum(cats, (c) => c.n), sel = state.filters.get(dim);
      const g = el("div", "seg-group");
      const head = el("div", "seg-head"); head.append(el("span", null, DIMS[dim].label)); g.append(head);
      const bar = el("div", "seg-bar");
      for (const c of cats) {
        const s = el("div", `seg${needsDarkInk(c.color) ? " dark-ink" : ""}${sel && sel !== c.name ? " dimmed" : ""}`);
        s.style.flex = `${c.n} 1 0`; s.style.background = c.color;
        s.dataset.label = `${Math.round((c.n / total) * 100)}%`;
        s.setAttribute("aria-label", `${DIMS[dim].label} ${c.name}: ${c.n} flights`);
        d3.select(s).datum(c);
        interact(d3.select(s), (d) => `${num(d.n)} flight${d.n === 1 ? "" : "s"}`, (d) => [{ text: d.name }, { text: `${Math.round((d.n / total) * 100)}% of this selection` }],
          (d) => toggle(dim, d.name));
        bar.append(s);
        table.push([`${DIMS[dim].label}: ${c.name}`, num(c.n)]);
      }
      g.append(bar);
      const leg = el("div", "seg-legend");
      cats.forEach((c) => { const k = el("span", "key"); const sw = el("span", "swatch"); sw.style.background = c.color; k.append(sw, document.createTextNode(`${c.name} ${num(c.n)}`)); leg.append(k); });
      g.append(leg);
      grid.append(g);
    }
    p.append(grid);
    requestAnimationFrame(() => p.querySelectorAll(".seg").forEach((s) => {
      s.textContent = s.dataset.label;
      if (s.scrollWidth > s.clientWidth || s.clientWidth < 40) s.textContent = "";
    }));
    dataTable(p, ["Category", "Flights"], table);
  }

  // ───────── all metrics ─────────
  function renderMetrics() {
    const box = $("#metrics"); box.replaceChildren();
    const fl = filtered(), c = ctx();
    for (const [group, list] of d3.groups(M.METRICS, (m) => m.group)) {
      const sec = el("div", "metric-group"); sec.append(el("h4", null, group));
      const grid = el("div", "metric-grid");
      for (const m of list) {
        const r = M.compute(m.id, fl, c);
        const a = el("a", "metric"); a.href = `super.html?metric=${m.id}${state.unit !== "mi" ? "&unit=" + state.unit : ""}`;
        a.title = `${m.desc}. Opens full-screen.`;
        a.append(el("div", "m-label", m.label), el("div", "m-value", r.text), el("div", "m-sub", r.sub));
        if (r.ranks) a.append(el("div", "m-ranks", r.ranks.slice(1).map((x, i) => `#${i + 2} ${x.label} (${x.text})`).join(", ")));
        grid.append(a);
      }
      sec.append(grid); box.append(sec);
    }
  }

  // ───────── changes feed ─────────
  const FIELD_NAMES = { seat_number: "seat", seat_type: "seat type", travel_class: "cabin", flight_number: "flight number",
    aircraft_type: "aircraft", registration: "tail", dep_local: "departure", arr_local: "arrival", distance_mi: "distance", distance_km: null,
    airline_icao: "airline", aircraft_name: null, airline_name: null, from_fr24_name: null, to_fr24_name: null, from_icao: null, to_icao: null };
  function renderChanges() {
    const ol = $("#changes"); ol.replaceChildren();
    const verbs = { new: "Added", changed: "Edited", removed: "Removed", restored: "Restored" };
    const evs = state.events.slice(0, 8);
    if (!evs.length) { ol.append(el("li", "empty", "No changes yet. Flights you log on Flightradar24 show up here within six hours.")); return; }
    for (const e of evs) {
      const li = el("li"), main = el("span", null, `${verbs[e.kind] || e.kind} ${e.summary}`);
      const parts = Object.entries(e.detail || {}).filter(([k]) => FIELD_NAMES[k] !== null)
        .map(([k, [a, b]]) => `${FIELD_NAMES[k] || k.replace(/_/g, " ")} ${a || "blank"} to ${b || "blank"}`);
      if (parts.length) main.append(el("span", "detail", parts.join("; ")));
      li.append(main, el("span", "when", ago(e.at)));
      ol.append(li);
    }
  }

  // ───────── flight log table ─────────
  const NUMERIC = new Set(["distance_km", "duration_min"]);
  function renderLog() {
    const q = state.q, { key, dir } = state.sort;
    let rows = filtered();
    if (q) rows = rows.filter((f) => [f.date, f.flight_number, f.from_iata, f.to_iata, f.from_city, f.to_city, f.airline_label,
      f.aircraft_label, f.aircraft_type, f.registration, f.seat_number, f.class].join(" ").toLowerCase().includes(q));
    rows = [...rows].sort((a, b) => {
      const va = a[key], vb = b[key];
      if (va == null || va === "") return 1; if (vb == null || vb === "") return -1;
      return (NUMERIC.has(key) ? va - vb : String(va).localeCompare(String(vb))) * dir;
    });
    const tb = $("#log tbody"); tb.replaceChildren();
    for (const f of rows.slice(0, state.shown)) {
      const inf = inferredSet(f), tr = el("tr");
      const cell = (text, fields = [], cls = "") => {
        const td = el("td", cls, text);
        if (fields.some((x) => inf.has(x))) { td.classList.add("inferred"); td.title = "Filled in from patterns in your log"; }
        tr.append(td);
      };
      cell(M.fmtDate(f.date)); cell(f.flight_number, ["flight_number"]); cell(`${f.from_iata} → ${f.to_iata}`);
      cell(f.airline_label, ["airline_icao"]); cell(f.aircraft_label, ["aircraft_type"]); cell(f.registration);
      cell([f.seat_number, f.seat_type && f.seat_type.toLowerCase()].filter(Boolean).join(" "), ["seat_type"]);
      cell(f.class, ["class", "travel_class"]);
      cell(dist(f) ? `${num(dist(f))} ${unitLabel()}` : "", [], "num"); cell(fmtDur(f.duration_min), [], "num");
      tb.append(tr);
    }
    $("#log-count").textContent = `Showing ${Math.min(state.shown, rows.length)} of ${num(rows.length)} flights`;
    $("#more").hidden = state.shown >= rows.length;
  }

  function renderFooter() {
    const f = $("#foot"); f.replaceChildren();
    const link = (t, h) => { const a = el("a", null, t); a.href = h; a.rel = "noopener"; return a; };
    f.append(document.createTextNode("Flights from "), link("myFlightradar24", state.meta.profile_url || "https://my.flightradar24.com"),
      document.createTextNode(", refreshed by a scheduled GitHub Action. Airport locations from "), link("OurAirports", "https://ourairports.com/data/"),
      document.createTextNode(". Coastlines from "), link("Natural Earth", "https://www.naturalearthdata.com/"), document.createTextNode("."));
  }

  let resizeTimer;
  window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (state.all.length) renderAll(); }, 200); });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => state.all.length && renderAll());
  load();
})();
