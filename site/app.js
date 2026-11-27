/* Flight log dashboard. Reads data/flights.json, events.json and meta.json written by fr24_sync.py. */
(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const root = $(".viz-root");
  const css = (name) => getComputedStyle(root).getPropertyValue(name).trim();
  const num = d3.format(",");
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const WORLD_URL = "https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json";
  const EARTH = { mi: 24901, km: 40075 };
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

  const state = {
    all: [], events: [], meta: {}, world: null, worldFailed: false,
    year: "all", unit: "mi", q: "", sort: { key: "date", dir: -1 }, shown: 40, drewRoutes: false,
  };
  try { state.unit = localStorage.getItem("unit") || "mi"; } catch (e) { /* storage unavailable */ }

  // ───────── helpers ─────────
  const dist = (f) => (state.unit === "mi" ? f.distance_mi : f.distance_km) || 0;
  const unitLabel = () => (state.unit === "mi" ? "mi" : "km");
  const flights = () => (state.year === "all" ? state.all : state.all.filter((f) => String(f.year) === state.year));
  const countBy = (arr, key) => d3.rollups(arr, (v) => v.length, key).filter(([k]) => k);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const fmtDate = (iso) => (iso ? d3.timeFormat("%b %-d, %Y")(new Date(iso + "T12:00:00")) : "");
  const fmtDur = (m) => (m == null ? "" : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`);
  const inferredSet = (f) => new Set((f.filled_fields || "").split(";").map((s) => s.trim().split(" ")[0]).filter(Boolean));
  function ago(iso) {
    if (!iso) return "";
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 90) return "just now";
    const units = [[86400 * 365, "year"], [86400 * 30, "month"], [86400, "day"], [3600, "hour"], [60, "minute"]];
    for (const [sec, name] of units) {
      const n = Math.floor(s / sec);
      if (n >= 1) return `${n} ${name}${n > 1 ? "s" : ""} ago`;
    }
    return "just now";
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
  function hover(sel, title, lines) {
    sel.on("pointermove focus", (evt, d) => showTip(evt, title(d), lines(d))).on("pointerleave blur", hideTip);
  }

  // A collapsible data table under each chart (the non-hover way to read every value).
  function dataTable(container, headers, rows) {
    const det = el("details", "data");
    det.append(el("summary", null, "Show data"));
    const t = el("table"); const tr = el("tr");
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
    state.all = (fl.flights || []).sort((a, b) => d3.descending(a.date + a.dep_local, b.date + b.dep_local));
    state.events = ev.events || [];
    state.meta = meta || {};
    if (!state.all.length) {
      $("#headline").textContent = "No flights yet";
      $("#sync-line").textContent = "The first sync hasn't finished. Run the workflow from the Actions tab, then reload this page.";
      return;
    }
    setupFilters();
    renderAll();
    loadWorld();
  }

  // Decode a TopoJSON object into GeoJSON features (enough of topojson-client for world-atlas).
  function topoFeatures(topo, obj) {
    const t = topo.transform;
    const arcs = topo.arcs.map((arc) => {
      let x = 0, y = 0;
      return arc.map(([a, b]) => (t ? [(x += a) * t.scale[0] + t.translate[0], (y += b) * t.scale[1] + t.translate[1]] : [a, b]));
    });
    const ring = (ids) => {
      const pts = [];
      ids.forEach((i, k) => { const a = i < 0 ? arcs[~i].slice().reverse() : arcs[i]; pts.push(...(k ? a.slice(1) : a)); });
      return pts;
    };
    const geom = (g) => (g.type === "Polygon" ? { type: "Polygon", coordinates: g.arcs.map(ring) }
      : g.type === "MultiPolygon" ? { type: "MultiPolygon", coordinates: g.arcs.map((p) => p.map(ring)) } : null);
    return obj.geometries.map((g) => ({ type: "Feature", properties: g.properties || {}, geometry: geom(g) })).filter((f) => f.geometry);
  }
  async function loadWorld() {
    try {
      const topo = await fetch(WORLD_URL).then((r) => r.json());
      state.world = topoFeatures(topo, topo.objects.countries);
    } catch (e) {
      state.worldFailed = true;
    }
    drawMap();
  }

  // ───────── filters ─────────
  function setupFilters() {
    const sel = $("#year");
    const years = d3.rollups(state.all, (v) => v.length, (f) => f.year).sort((a, b) => b[0] - a[0]);
    sel.replaceChildren();
    sel.append(new Option(`All years (${state.all.length})`, "all"));
    years.forEach(([y, n]) => sel.append(new Option(`${y} (${n})`, String(y))));
    sel.value = state.year;
    sel.addEventListener("change", () => { state.year = sel.value; state.shown = 40; renderAll(); });
    document.querySelectorAll("[data-unit]").forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset.unit === state.unit));
      b.addEventListener("click", () => {
        state.unit = b.dataset.unit;
        try { localStorage.setItem("unit", state.unit); } catch (e) { /* ignore */ }
        document.querySelectorAll("[data-unit]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
        renderAll();
      });
    });
    $("#search").addEventListener("input", (e) => { state.q = e.target.value.trim().toLowerCase(); state.shown = 40; renderLog(); });
    document.querySelectorAll("#log th").forEach((th) => th.querySelector("button").addEventListener("click", () => {
      const key = th.dataset.key;
      state.sort = { key, dir: state.sort.key === key ? -state.sort.dir : key === "date" ? -1 : 1 };
      document.querySelectorAll("#log th").forEach((x) => x.removeAttribute("aria-sort"));
      th.setAttribute("aria-sort", state.sort.dir > 0 ? "ascending" : "descending");
      renderLog();
    }));
    $("#more").addEventListener("click", () => { state.shown += 40; renderLog(); });
  }

  function renderAll() {
    renderHeader(); renderHeadline(); renderStats(); drawMap(); renderByTime();
    renderBars("#routes", topRoutes()); renderBars("#airlines", topBy((f) => f.airline_name || f.airline_icao));
    renderBars("#aircraft", topBy((f) => f.aircraft_name || f.aircraft_type)); renderBars("#airports", topAirports());
    renderPattern("#months", MONTHS, (f) => MONTHS[f.month - 1]);
    renderPattern("#weekdays", WEEKDAYS, (f) => f.weekday);
    renderHow(); renderRecords(); renderChanges(); renderLog(); renderFooter();
  }

  // ───────── header / headline / stats ─────────
  function renderHeader() {
    const m = state.meta, user = m.user || "My";
    document.title = `${user} flight log`;
    $("#title").textContent = `${user}${user.endsWith("s") ? "'" : "'s"} flight log`;
    const line = $("#sync-line"); line.replaceChildren();
    const last = m.last_sync;
    if (last && last.status === "error") {
      const w = el("span", "warn", `Last sync failed: ${last.message || "unknown error"}. `);
      line.append(w, document.createTextNode(`Showing flights as of ${ago(m.last_sync_ok_at) || "the last good sync"}.`));
    } else {
      line.append(document.createTextNode(`Synced from `));
      const a = el("a", null, "myFlightradar24"); a.href = m.profile_url || "https://my.flightradar24.com"; a.rel = "noopener";
      line.append(a, document.createTextNode(` ${ago(m.last_sync_ok_at || m.generated_at)}. Checks for new flights every six hours.`));
    }
  }
  function renderHeadline() {
    const fl = flights(), total = d3.sum(fl, dist);
    const first = fl.length ? fl[fl.length - 1].date : null;
    const h = $("#headline");
    h.textContent = state.year === "all"
      ? `${num(fl.length)} flights and ${num(total)} ${state.unit === "mi" ? "miles" : "kilometers"} since ${d3.timeFormat("%B %Y")(new Date(first + "T12:00:00"))}.`
      : `${num(fl.length)} flight${fl.length === 1 ? "" : "s"} and ${num(total)} ${state.unit === "mi" ? "miles" : "kilometers"} in ${state.year}.`;
  }
  function renderStats() {
    const fl = flights(), dl = $("#stats"); dl.replaceChildren();
    const intl = fl.filter((f) => f.domestic_or_intl === "International").length;
    const total = d3.sum(fl, dist);
    const timed = fl.filter((f) => f.duration_min != null), mins = d3.sum(timed, (f) => f.duration_min);
    const codes = new Set(fl.flatMap((f) => [f.from_iata, f.to_iata]));
    const countries = new Set(fl.flatMap((f) => [f.from_country, f.to_country]).filter(Boolean));
    const tails = new Set(fl.map((f) => f.registration).filter(Boolean));
    const items = [
      ["Flights", num(fl.length), `${num(fl.length - intl)} domestic, ${num(intl)} international`],
      ["Distance", `${num(total)} ${unitLabel()}`, `${(total / EARTH[state.unit]).toFixed(1)} times around the Earth`],
      ["Time in the air", `${num(Math.round(mins / 60))} hours`,
        timed.length < fl.length ? `${fl.length - timed.length} flights have no logged times` : `${(mins / 1440).toFixed(1)} days`],
      ["Airports", num(codes.size), `in ${countries.size} countr${countries.size === 1 ? "y" : "ies"}`],
      ["Airlines", num(new Set(fl.map((f) => f.airline_name || f.airline_icao).filter(Boolean)).size), ""],
      ["Aircraft types", num(new Set(fl.map((f) => f.aircraft_type).filter(Boolean)).size), `${num(tails.size)} different tails logged`],
    ];
    for (const [k, v, sub] of items) {
      const d = el("div"); d.append(el("dt", null, k));
      const dd = el("dd", null, v); if (sub) dd.append(el("small", null, sub));
      d.append(dd); dl.append(d);
    }
  }

  // ───────── map ─────────
  function drawMap() {
    const svg = d3.select("#map");
    const { width, height } = svg.node().getBoundingClientRect();
    if (!width) return;
    svg.attr("viewBox", `0 0 ${width} ${height}`).selectAll("*").remove();
    const fl = flights();
    const ap = new Map(), routes = new Map();
    for (const f of fl) {
      for (const [code, side] of [[f.from_iata, "from"], [f.to_iata, "to"]]) {
        if (f[`${side}_lat`] == null) continue;
        const a = ap.get(code) || { code, name: f[`${side}_name`], city: f[`${side}_city`], country: f[`${side}_country`],
          lon: f[`${side}_lon`], lat: f[`${side}_lat`], visits: 0 };
        a.visits += 1; ap.set(code, a);
      }
      if (f.from_lat == null || f.to_lat == null || f.from_iata === f.to_iata) continue;
      const r = routes.get(f.route_pair) || { pair: f.route_pair, a: [f.from_lon, f.from_lat], b: [f.to_lon, f.to_lat], count: 0, dist: dist(f) };
      r.count += 1; routes.set(f.route_pair, r);
    }
    const pts = [...ap.values()].map((a) => [a.lon, a.lat]);
    const projection = d3.geoEqualEarth();
    if (pts.length) {
      const [[x0, y0], [x1, y1]] = d3.geoBounds({ type: "MultiPoint", coordinates: pts });
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      const sx = Math.max((x1 - x0) * 1.15, 28), sy = Math.max((y1 - y0) * 1.2, 14);
      const box = { type: "MultiPoint", coordinates: [[cx - sx / 2, cy - sy / 2], [cx + sx / 2, cy + sy / 2], ...pts] };
      projection.fitExtent([[24, 24], [width - 24, height - 30]], box);
    } else {
      projection.fitSize([width, height], { type: "Sphere" });
    }
    const path = d3.geoPath(projection);
    svg.append("path").attr("class", "graticule").attr("d", path(d3.geoGraticule().step([10, 10])()));
    if (state.world) svg.append("g").selectAll("path").data(state.world).join("path").attr("class", "land").attr("d", path);
    $("#map-note").textContent = state.worldFailed ? "The coastline map couldn't load, but routes and airports are placed correctly." : "";

    const rs = [...routes.values()].sort((a, b) => a.count - b.count);
    const w = d3.scaleSqrt().domain([1, d3.max(rs, (r) => r.count) || 1]).range([1.2, 6]);
    const g = svg.append("g");
    const lines = g.selectAll("path.route").data(rs).join("path").attr("class", "route")
      .attr("stroke-width", (r) => w(r.count)).attr("d", (r) => path({ type: "LineString", coordinates: [r.a, r.b] }));
    if (!state.drewRoutes && !reduceMotion) {
      lines.each(function () { const L = this.getTotalLength(); d3.select(this).attr("stroke-dasharray", `${L} ${L}`).attr("stroke-dashoffset", L); })
        .transition().delay((_, i) => 200 + i * 12).duration(900).ease(d3.easeCubicOut).attr("stroke-dashoffset", 0)
        .on("end", function () { d3.select(this).attr("stroke-dasharray", null); });
    }
    state.drewRoutes = true;
    const hits = g.selectAll("path.route-hit").data(rs).join("path").attr("class", "route-hit")
      .attr("d", (r) => path({ type: "LineString", coordinates: [r.a, r.b] }));
    hits.on("pointerenter", (_, r) => lines.classed("on", (x) => x === r)).on("pointerleave.on", () => lines.classed("on", false));
    hover(hits, (r) => r.pair.replace("-", " ⇄ "), (r) => [{ text: `${num(r.count)} flight${r.count > 1 ? "s" : ""}` },
      { text: `${num(r.dist)} ${unitLabel()} each way` }]);

    const aps = [...ap.values()].sort((a, b) => a.visits - b.visits);
    const rr = d3.scaleSqrt().domain([1, d3.max(aps, (a) => a.visits) || 1]).range([2.5, 7]);
    const ag = svg.append("g");
    ag.selectAll("circle.airport").data(aps).join("circle").attr("class", "airport")
      .attr("cx", (a) => projection([a.lon, a.lat])[0]).attr("cy", (a) => projection([a.lon, a.lat])[1]).attr("r", (a) => rr(a.visits));
    const ahit = ag.selectAll("circle.airport-hit").data(aps).join("circle").attr("class", "airport-hit")
      .attr("cx", (a) => projection([a.lon, a.lat])[0]).attr("cy", (a) => projection([a.lon, a.lat])[1]).attr("r", 12);
    hover(ahit, (a) => `${a.code}  ${a.city || ""}`.trim(), (a) => [{ text: a.name || "" }, { text: a.country || "" },
      { text: `${num(a.visits)} departure${a.visits > 1 ? "s" : ""} and arrivals` }]);
    // Label the busiest airports, skipping any that would collide.
    const placed = [];
    for (const a of [...aps].reverse().slice(0, 18)) {
      const [x, y] = projection([a.lon, a.lat]);
      const lx = x + rr(a.visits) + 3, ly = y + 4;
      if (placed.some(([px, py]) => Math.abs(px - lx) < 30 && Math.abs(py - ly) < 13)) continue;
      placed.push([lx, ly]);
      ag.append("text").attr("class", "code").attr("x", lx).attr("y", ly).text(a.code);
    }
  }

  // ───────── charts ─────────
  function plotOf(sel) { const p = $(`${sel} .plot`); p.replaceChildren(); return p; }
  const roundedTop = (x, y, w, h, r) => {
    r = Math.min(r, h, w / 2);
    return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
  };
  const roundedRight = (x, y, w, h, r) => {
    r = Math.min(r, w, h / 2);
    return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x}Z`;
  };

  function renderByTime() {
    const fl = flights(), single = state.year !== "all";
    let cats;
    if (single) cats = MONTHS.map((m, i) => ({ label: m, rows: fl.filter((f) => f.month === i + 1) }));
    else {
      const ys = d3.extent(state.all, (f) => f.year);
      cats = d3.range(ys[0], ys[1] + 1).map((y) => ({ label: String(y), rows: fl.filter((f) => f.year === y) }));
    }
    $("#by-time-title").textContent = single ? `Flights by month, ${state.year}` : "Flights per year";
    const series = [
      { key: "Domestic", color: css("--series-1"), test: (f) => f.domestic_or_intl !== "International" },
      { key: "International", color: css("--series-2"), test: (f) => f.domestic_or_intl === "International" },
    ];
    const leg = $("#by-time-legend"); leg.replaceChildren();
    series.forEach((s) => { const k = el("span", "key"); const sw = el("span", "swatch"); sw.style.background = s.color; k.append(sw, document.createTextNode(s.key)); leg.append(k); });
    const data = cats.map((c) => ({ label: c.label, parts: series.map((s) => c.rows.filter(s.test).length), total: c.rows.length }));
    columns("#by-time", data, series, 240, single ? 1 : Math.ceil(data.length / 9));
    dataTable($("#by-time .plot"), [single ? "Month" : "Year", "Domestic", "International", "Total"],
      data.map((d) => [d.label, ...d.parts.map(num), num(d.total)]));
  }

  function columns(sel, data, series, height, labelEvery) {
    const p = plotOf(sel), width = p.clientWidth || 300;
    const m = { t: 18, r: 4, b: 24, l: 30 };
    const svg = d3.select(p).append("svg").attr("viewBox", `0 0 ${width} ${height}`).attr("height", height);
    const x = d3.scaleBand().domain(data.map((d) => d.label)).range([m.l, width - m.r]).padding(0.2);
    const y = d3.scaleLinear().domain([0, Math.max(1, d3.max(data, (d) => d.total))]).nice(4).range([height - m.b, m.t]);
    const ticks = y.ticks(4).filter(Number.isInteger);
    svg.append("g").selectAll("line").data(ticks.filter((t) => t > 0)).join("line").attr("class", "gridline")
      .attr("x1", m.l).attr("x2", width - m.r).attr("y1", y).attr("y2", y);
    svg.append("g").selectAll("text").data(ticks).join("text").attr("x", m.l - 6).attr("y", (t) => y(t) + 4).attr("text-anchor", "end").text(num);
    svg.append("line").attr("class", "baseline").attr("x1", m.l).attr("x2", width - m.r).attr("y1", y(0)).attr("y2", y(0));
    const bw = Math.min(24, x.bandwidth());
    const cols = svg.append("g").selectAll("g").data(data).join("g");
    cols.each(function (d) {
      const g = d3.select(this); let acc = 0;
      const top = d.parts.reduce((a, v, i) => (v ? i : a), -1);
      d.parts.forEach((v, i) => {
        if (!v) return;
        const y0 = y(acc), y1 = y(acc + v); acc += v;
        const h = Math.max(0, y0 - y1 - (i === top ? 0 : 2)); // 2px surface gap between stacked segments
        const xx = x(d.label) + (x.bandwidth() - bw) / 2;
        g.append("path").attr("class", "mark").attr("fill", series[i].color)
          .attr("d", i === top ? roundedTop(xx, y1, bw, h, 4) : `M${xx},${y0 - h}h${bw}v${h}h${-bw}Z`);
      });
    });
    const max = d3.max(data, (d) => d.total);
    const peak = data.find((d) => d.total === max);
    if (peak && max) svg.append("text").attr("class", "val").attr("x", x(peak.label) + x.bandwidth() / 2).attr("y", y(max) - 5)
      .attr("text-anchor", "middle").text(num(max));
    const last = data.length - 1; // label the last bar too, unless it would crowd its labeled neighbour
    svg.append("g").selectAll("text").data(data.filter((_, i) => i % labelEvery === 0 || (i === last && last % labelEvery > labelEvery / 2)))
      .join("text").attr("x", (d) => x(d.label) + x.bandwidth() / 2).attr("y", height - 6).attr("text-anchor", "middle").text((d) => d.label);
    const hits = svg.append("g").selectAll("rect").data(data).join("rect").attr("class", "hit")
      .attr("x", (d) => x(d.label) - (x.step() - x.bandwidth()) / 2).attr("width", x.step()).attr("y", m.t).attr("height", height - m.t - m.b)
      .attr("tabindex", 0).attr("aria-label", (d) => `${d.label}: ${d.total} flights`);
    hover(hits, (d) => `${num(d.total)} flight${d.total === 1 ? "" : "s"}`, (d) => [{ text: d.label },
      ...series.map((s, i) => ({ text: `${s.key} ${num(d.parts[i])}`, color: s.color }))]);
  }

  function topBy(key, n = 8) {
    const fl = flights();
    return d3.rollups(fl, (v) => ({ count: v.length, dist: d3.sum(v, dist) }), key).filter(([k]) => k)
      .sort((a, b) => b[1].count - a[1].count || b[1].dist - a[1].dist).slice(0, n)
      .map(([name, v]) => ({ name, value: v.count, extra: `${num(v.dist)} ${unitLabel()} flown` }));
  }
  function topRoutes() {
    return topBy((f) => f.route_pair).map((r) => ({ ...r, name: r.name.replace("-", " ⇄ ") }));
  }
  function topAirports() {
    const fl = flights(), m = new Map();
    for (const f of fl) for (const [c, n] of [[f.from_iata, f.from_city], [f.to_iata, f.to_city]]) {
      const a = m.get(c) || { name: c, city: n, value: 0 }; a.value += 1; m.set(c, a);
    }
    return [...m.values()].sort((a, b) => b.value - a.value).slice(0, 8).map((a) => ({ name: a.name, value: a.value, extra: a.city || "" }));
  }

  function renderBars(sel, items) {
    const p = plotOf(sel), width = p.clientWidth || 300, rowH = 28;
    if (!items.length) { p.append(el("p", "empty", "No flights in this range.")); return; }
    const height = items.length * rowH + 4;
    const labelW = Math.min(150, width * 0.42), valW = 34;
    const svg = d3.select(p).append("svg").attr("viewBox", `0 0 ${width} ${height}`).attr("height", height);
    const x = d3.scaleLinear().domain([0, d3.max(items, (d) => d.value)]).range([0, width - labelW - valW - 8]);
    const rows = svg.selectAll("g").data(items).join("g").attr("transform", (_, i) => `translate(0,${i * rowH})`);
    rows.append("text").attr("class", "name").attr("x", 0).attr("y", rowH / 2 + 4).text((d) => d.name)
      .each(function () { // ellipsize names that don't fit the label column
        const t = d3.select(this), full = t.text(); let s = full;
        while (this.getComputedTextLength() > labelW - 8 && s.length > 3) { s = s.slice(0, -1); t.text(`${s.trimEnd()}…`); }
        if (s !== full) t.append("title").text(full);
      });
    rows.append("line").attr("class", "baseline").attr("x1", labelW).attr("x2", labelW).attr("y1", 4).attr("y2", rowH - 4);
    rows.append("path").attr("class", "mark").attr("fill", css("--series-1"))
      .attr("d", (d) => roundedRight(labelW, rowH / 2 - 7, Math.max(2, x(d.value)), 14, 4));
    rows.append("text").attr("class", "val").attr("x", (d) => labelW + x(d.value) + 6).attr("y", rowH / 2 + 4).text((d) => num(d.value));
    const hits = rows.append("rect").attr("class", "hit").attr("width", width).attr("height", rowH)
      .attr("tabindex", 0).attr("aria-label", (d) => `${d.name}: ${d.value}`);
    hover(hits, (d) => `${num(d.value)} flight${d.value === 1 ? "" : "s"}`, (d) => [{ text: d.name }, ...(d.extra ? [{ text: d.extra }] : [])]);
    dataTable(p, ["Name", "Flights"], items.map((d) => [d.name, num(d.value)]));
  }

  function renderPattern(sel, cats, key) {
    const fl = flights(), counts = new Map(countBy(fl, key));
    const data = cats.map((c) => ({ label: c, parts: [counts.get(c) || 0], total: counts.get(c) || 0 }));
    columns(sel, data, [{ key: "Flights", color: css("--series-1") }], 170, sel === "#months" ? 2 : 1);
    dataTable($(`${sel} .plot`), [sel === "#months" ? "Month" : "Weekday", "Flights"], data.map((d) => [d.label, num(d.total)]));
  }

  // White label text unless the fill is light enough that near-black reads better (WCAG contrast).
  function needsDarkInk(color) {
    const c = d3.rgb(color), lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const L = 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
    return (L + 0.05) / 0.0601 > 1.05 / (L + 0.05); // contrast vs #0f1a2b beats contrast vs white
  }

  // ───────── how you fly: segmented bars ─────────
  function renderHow() {
    const p = plotOf("#how"), fl = flights();
    const groups = [
      ["Cabin", (f) => f.class, ["Economy", "Economy extra", "Business", "First", "Private"]],
      ["Seat", (f) => f.seat_type, ["Window", "Aisle", "Middle"]],
      ["Reason", (f) => f.reason, ["Leisure", "Business", "Crew", "Other"]],
    ];
    const slots = ["--series-1", "--series-2", "--series-3", "--series-4", "--series-5"];
    for (const [title, key, order] of groups) {
      const counts = new Map(countBy(fl, key));
      const extra = [...counts.keys()].filter((k) => !order.includes(k));
      const cats = [...order, ...extra].map((k, i) => ({ name: k, n: counts.get(k) || 0, color: css(slots[i % slots.length]) }))
        .filter((c) => c.n);
      const missing = fl.filter((f) => !key(f)).length;
      if (missing) cats.push({ name: "Not logged", n: missing, color: css("--unknown") });
      cats.forEach((c) => { c.dark = needsDarkInk(c.color); });
      const total = d3.sum(cats, (c) => c.n);
      const g = el("div", "seg-group");
      const head = el("div", "seg-head"); head.append(el("span", null, title)); g.append(head);
      const bar = el("div", "seg-bar"); bar.setAttribute("role", "img");
      bar.setAttribute("aria-label", `${title}: ${cats.map((c) => `${c.name} ${c.n}`).join(", ")}`);
      for (const c of cats) {
        const s = el("div", `seg${c.dark ? " dark-ink" : ""}`);
        s.style.flex = `${c.n} 1 0`; s.style.background = c.color; s.tabIndex = 0;
        s.dataset.label = `${Math.round((c.n / total) * 100)}%`;
        s.setAttribute("aria-label", `${c.name}: ${c.n} flights`);
        d3.select(s).datum(c);
        hover(d3.select(s), (d) => `${num(d.n)} flight${d.n === 1 ? "" : "s"}`, (d) => [{ text: d.name }, { text: `${Math.round((d.n / total) * 100)}% of ${title.toLowerCase()} entries` }]);
        bar.append(s);
      }
      g.append(bar);
      const leg = el("div", "seg-legend");
      cats.forEach((c) => { const k = el("span", "key"); const sw = el("span", "swatch"); sw.style.background = c.color; k.append(sw, document.createTextNode(`${c.name} ${num(c.n)}`)); leg.append(k); });
      g.append(leg);
      p.append(g);
    }
    // Print each share inside its block only where it fits.
    requestAnimationFrame(() => p.querySelectorAll(".seg").forEach((s) => {
      s.textContent = s.dataset.label;
      if (s.scrollWidth > s.clientWidth || s.clientWidth < 40) s.textContent = "";
    }));
    dataTable(p, ["Category", "Flights"], groups.flatMap(([t, key]) => countBy(fl, key).sort((a, b) => b[1] - a[1]).map(([k, n]) => [`${t}: ${k}`, num(n)])));
  }

  // ───────── records ─────────
  function renderRecords() {
    const fl = flights(), dl = $("#records"); dl.replaceChildren();
    const add = (k, v) => { dl.append(el("dt", null, k), el("dd", null, v)); };
    const desc = (f) => `${f.flight_number || "Private flight"} ${f.from_iata} to ${f.to_iata}, ${fmtDate(f.date)}`;
    const byDist = fl.filter((f) => dist(f) > 0).sort((a, b) => dist(b) - dist(a));
    if (byDist.length) {
      add("Longest flight", `${num(dist(byDist[0]))} ${unitLabel()}: ${desc(byDist[0])}`);
      const s = byDist[byDist.length - 1];
      add("Shortest flight", `${num(dist(s))} ${unitLabel()}: ${desc(s)}`);
    }
    const timed = fl.filter((f) => f.duration_min != null).sort((a, b) => b.duration_min - a.duration_min);
    if (timed.length) add("Longest time aloft", `${fmtDur(timed[0].duration_min)}: ${desc(timed[0])}`);
    const tails = countBy(fl, (f) => f.registration).sort((a, b) => b[1] - a[1]);
    if (tails.length && tails[0][1] > 1) add("Same plane most often", `${tails[0][0]}, ${tails[0][1]} flights`);
    const countries = [...new Set(fl.flatMap((f) => [f.from_country, f.to_country]).filter(Boolean))].sort();
    if (countries.length) add("Countries", countries.join(", "));
    if (fl.length) add("First flight in view", desc(fl[fl.length - 1]));
  }

  // ───────── changes feed ─────────
  const FIELD_NAMES = { seat_number: "seat", seat_type: "seat type", travel_class: "cabin", flight_number: "flight number",
    aircraft_type: "aircraft", registration: "tail", dep_local: "departure", arr_local: "arrival", distance_mi: "distance", distance_km: null,
    airline_icao: "airline", aircraft_name: null, airline_name: null, from_fr24_name: null, to_fr24_name: null, from_icao: null, to_icao: null };
  function renderChanges() {
    const ol = $("#changes"); ol.replaceChildren();
    const verbs = { new: "Added", changed: "Edited", removed: "Removed", restored: "Restored" };
    const evs = state.events.slice(0, 8);
    if (!evs.length) {
      ol.append(el("li", "empty", "No changes yet. Flights you log on Flightradar24 show up here within six hours."));
      return;
    }
    for (const e of evs) {
      const li = el("li"); const main = el("span", null, `${verbs[e.kind] || e.kind} ${e.summary}`);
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
    let rows = flights();
    if (q) rows = rows.filter((f) => [f.date, f.flight_number, f.from_iata, f.to_iata, f.from_city, f.to_city, f.airline_name,
      f.aircraft_name, f.aircraft_type, f.registration, f.seat_number, f.class].join(" ").toLowerCase().includes(q));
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
      cell(fmtDate(f.date));
      cell(f.flight_number, ["flight_number"]);
      cell(`${f.from_iata} → ${f.to_iata}`);
      cell(f.airline_name || f.airline_icao, ["airline_icao"]);
      cell(f.aircraft_name || f.aircraft_type, ["aircraft_type"]);
      cell(f.registration);
      cell([f.seat_number, f.seat_type && f.seat_type.toLowerCase()].filter(Boolean).join(" "), ["seat_type"]);
      cell(f.class, ["class", "travel_class"]);
      cell(dist(f) ? `${num(dist(f))} ${unitLabel()}` : "", [], "num");
      cell(fmtDur(f.duration_min), [], "num");
      tb.append(tr);
    }
    $("#log-count").textContent = `Showing ${Math.min(state.shown, rows.length)} of ${num(rows.length)} flights`;
    $("#more").hidden = state.shown >= rows.length;
  }

  function renderFooter() {
    const f = $("#foot"); f.replaceChildren();
    const a = el("a", null, "myFlightradar24"); a.href = state.meta.profile_url || "https://my.flightradar24.com"; a.rel = "noopener";
    const o = el("a", null, "OurAirports"); o.href = "https://ourairports.com/data/"; o.rel = "noopener";
    const n = el("a", null, "Natural Earth"); n.href = "https://www.naturalearthdata.com/"; n.rel = "noopener";
    f.append(document.createTextNode("Flights from "), a, document.createTextNode(", refreshed by a scheduled GitHub Action. Airport locations from "),
      o, document.createTextNode(". Coastlines from "), n, document.createTextNode("."));
  }

  let resizeTimer;
  window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (state.all.length) renderAll(); }, 200); });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => state.all.length && renderAll());
  load();
})();
