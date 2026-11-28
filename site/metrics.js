/* Flight metrics shared by the dashboard (index.html) and the screensaver (super.html).
 * Pure JavaScript, no dependencies: works in the browser (window.FlightMetrics) and in Node (require).
 *
 * prepare(flights)          adds derived fields (labels, segment keys, dep hour, …) once.
 * METRICS                   the registry: {id, group, label, desc, compute(flights, ctx) -> result}
 * compute(id, flights, ctx) runs one metric. ctx = {unit: "mi"|"km", today: "YYYY-MM-DD"}
 * result = {value: number|null, text: string, sub: string, focus?: [lon,lat], arc?: [[lon,lat],[lon,lat]],
 *           ranks?: [{label, text, arc?, focus?}] for #1, #2, #3 on ranked metrics}
 */
(function (root) {
  "use strict";

  const EARTH = { mi: 24901, km: 40075 };
  const MOON = { mi: 238855, km: 384400 };
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const WEEKDAYS = { Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Fri: "Friday", Sat: "Saturday", Sun: "Sunday" };
  const MAKERS = [[/^BCS|^A\d|^A3/, "Airbus"], [/^B7|^B3/, "Boeing"], [/^E\d|^E1|^E7/, "Embraer"], [/^CRJ/, "Bombardier"],
    [/^DH8/, "De Havilland"], [/^P28/, "Piper"]];
  // ICAO type code -> family, so variants (A319/A320/A321, 737-700/-800/MAX…) group together.
  const FAMILIES = [[/^A3(18|19|20|21)$|^A2[01]N$/, "Airbus A320 family"], [/^BCS[13]$/, "Airbus A220"], [/^A33/, "Airbus A330"],
    [/^A34/, "Airbus A340"], [/^A35/, "Airbus A350"], [/^A38/, "Airbus A380"], [/^B73|^B3[789]M$|^B737$/, "Boeing 737"],
    [/^B74/, "Boeing 747"], [/^B75/, "Boeing 757"], [/^B76/, "Boeing 767"], [/^B77/, "Boeing 777"], [/^B78/, "Boeing 787"],
    [/^E17|^E75/, "Embraer E170/E175"], [/^E19|^E29/, "Embraer E190/E195"], [/^E1[34]5$/, "Embraer ERJ"], [/^CRJ/, "Bombardier CRJ"],
    [/^DH8/, "Dash 8"], [/^P28/, "Piper PA-28"]];
  const LENGTHS = [[0, 500, "Under 500 mi"], [500, 1000, "500–1,000 mi"], [1000, 2000, "1,000–2,000 mi"],
    [2000, 4000, "2,000–4,000 mi"], [4000, 99999, "4,000 mi and up"]];

  // ───────── formatting ─────────
  const int = (n) => Math.round(n).toLocaleString("en-US");
  const dec = (n, d = 1) => n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  const pct = (n) => `${Math.round(n * 100)}%`;
  const plural = (n, word, many) => `${int(n)} ${n === 1 ? word : many || word + "s"}`;
  const dur = (m) => `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, "0")}m`;
  const fmtDate = (iso) => {
    if (!iso) return "";
    const [y, m, d] = iso.split("-").map(Number);
    return `${MONTHS[m - 1].slice(0, 3)} ${d}, ${y}`;
  };
  const unitWord = (u) => (u === "mi" ? "miles" : "kilometers");
  const distOf = (f, u) => (u === "mi" ? f.distance_mi : f.distance_km) || 0;
  const describe = (f) => `${f.flight_number || "Private flight"} ${f.from_iata} to ${f.to_iata}, ${fmtDate(f.date)}`;
  const pt = (f, side) => (f[side + "_lon"] == null ? null : [f[side + "_lon"], f[side + "_lat"]]);
  const arcOf = (f) => (pt(f, "from") && pt(f, "to") ? [pt(f, "from"), pt(f, "to")] : undefined);

  // ───────── derived fields ─────────
  function makerOf(f) {
    const name = (f.aircraft_name || "").split(" ")[0];
    if (name === "De") return "De Havilland";
    if (name) return name;
    for (const [re, m] of MAKERS) if (re.test(f.aircraft_type || "")) return m;
    return "";
  }
  function prepare(flights) {
    const typeNames = {}, airlineNames = {};
    for (const f of flights) {
      if (f.aircraft_type && f.aircraft_name) typeNames[f.aircraft_type] = f.aircraft_name;
      if (f.airline_icao && f.airline_name) airlineNames[f.airline_icao] = f.airline_name;
    }
    for (const f of flights) {
      f.airline_label = f.airline_name || airlineNames[f.airline_icao] || f.airline_icao || "";
      f.aircraft_label = f.aircraft_name || typeNames[f.aircraft_type] || f.aircraft_type || "";
      f.manufacturer = makerOf(f);
      f.aircraft_family = f.aircraft_type ? ((FAMILIES.find(([re]) => re.test(f.aircraft_type)) || [])[1] || f.aircraft_label) : "";
      f.route_dir = `${f.from_iata}→${f.to_iata}`;
      f.route_both = [f.from_iata, f.to_iata].sort().join("⇄");
      const known = f.airline_icao && f.aircraft_type;
      // A segment is route + airline + aircraft type. Flights missing airline or aircraft can't form one.
      f.segment_dir = known ? `${f.route_dir} · ${f.airline_icao} · ${f.aircraft_type}` : "";
      f.segment_both = known ? `${f.route_both} · ${f.airline_icao} · ${f.aircraft_type}` : "";
      f.dep_hour = /^\d\d:/.test(f.dep_local || "") ? Number(f.dep_local.slice(0, 2)) : null;
      f.overnight = !!(f.dep_local && f.arr_local && f.arr_local < f.dep_local);
      f.scope = f.domestic_or_intl === "International" ? "International" : "Domestic";
      const mi = f.distance_mi || 0;
      f.length_bucket = (LENGTHS.find(([a, b]) => mi >= a && mi < b) || LENGTHS[0])[2];
      f.countries = [...new Set([f.from_country, f.to_country].filter(Boolean))];
    }
    return flights;
  }

  // ───────── helpers for metrics ─────────
  const distinct = (fl, key) => new Set(fl.map(key).filter((v) => v !== "" && v != null)).size;
  // Same tie-break as the #1/#2/#3 rankings below, so the headline and the podium always agree.
  function top(fl, key) { return topN(fl, key, 1)[0] || null; }
  const sum = (fl, fn) => fl.reduce((a, f) => a + (fn(f) || 0), 0);
  const timed = (fl) => fl.filter((f) => f.duration_min != null && f.duration_min > 0);
  const airportsOf = (fl) => {
    const m = new Map();
    for (const f of fl) for (const s of ["from", "to"]) {
      const code = f[s + "_iata"];
      if (code && !m.has(code)) m.set(code, { code, city: f[s + "_city"], country: f[s + "_country"], lon: f[s + "_lon"], lat: f[s + "_lat"] });
    }
    return [...m.values()].filter((a) => a.lat != null);
  };
  const extreme = (fl, cmp, word) => {
    const aps = airportsOf(fl);
    if (!aps.length) return none();
    const a = aps.reduce((x, y) => (cmp(y, x) ? y : x));
    return { value: null, text: a.code, sub: `${a.city || ""}${a.country ? ", " + a.country : ""} is your ${word} airport`, focus: [a.lon, a.lat] };
  };
  const none = () => ({ value: null, text: "–", sub: "No flights in this selection" });
  const past = (fl, today) => fl.filter((f) => f.date <= today);
  const share = (fl, test, label) => {
    const known = fl.filter((f) => test(f) !== null);
    if (!known.length) return none();
    const n = known.filter((f) => test(f)).length;
    return { value: n / known.length, text: pct(n / known.length), sub: `${plural(n, "flight")} of ${int(known.length)} ${label}` };
  };

  // ───────── the registry ─────────
  const METRICS = [
    // Volume
    { id: "flights", group: "Volume", label: "Flights", desc: "Flights logged",
      compute: (fl) => ({ value: fl.length, text: int(fl.length), sub: `${int(fl.filter((f) => f.scope === "Domestic").length)} domestic, ${int(fl.filter((f) => f.scope === "International").length)} international` }) },
    { id: "domestic", group: "Volume", label: "Domestic flights", desc: "Both airports in the same country",
      compute: (fl) => { const n = fl.filter((f) => f.scope === "Domestic").length; return { value: n, text: int(n), sub: fl.length ? `${pct(n / fl.length)} of flights` : "" }; } },
    { id: "international", group: "Volume", label: "International flights", desc: "Airports in different countries",
      compute: (fl) => { const n = fl.filter((f) => f.scope === "International").length; return { value: n, text: int(n), sub: fl.length ? `${pct(n / fl.length)} of flights` : "" }; } },
    { id: "flight_numbers", group: "Volume", label: "Flight numbers", desc: "Distinct flight numbers flown",
      compute: (fl) => { const n = distinct(fl, (f) => f.flight_number); return { value: n, text: int(n), sub: "different flight numbers" }; } },
    { id: "flights_per_year", group: "Volume", label: "Flights per active year", desc: "Average over years with at least one flight",
      compute: (fl) => { const y = distinct(fl, (f) => f.year); return y ? { value: fl.length / y, text: dec(fl.length / y), sub: `across ${plural(y, "active year")}` } : none(); } },

    // Distance
    { id: "distance", group: "Distance", label: "Distance flown", desc: "Great-circle distance, as FR24 logs it",
      compute: (fl, c) => { const d = sum(fl, (f) => distOf(f, c.unit)); return { value: d, text: `${int(d)} ${c.unit}`, sub: `${dec(d / EARTH[c.unit])} times around the Earth` }; } },
    { id: "avg_distance", group: "Distance", label: "Average flight", desc: "Mean distance per flight",
      compute: (fl, c) => (fl.length ? { value: sum(fl, (f) => distOf(f, c.unit)) / fl.length, text: `${int(sum(fl, (f) => distOf(f, c.unit)) / fl.length)} ${c.unit}`, sub: "average distance per flight" } : none()) },
    { id: "longest_flight", group: "Distance", label: "Longest flight", desc: "By distance",
      compute: (fl, c) => { const f = fl.filter((x) => distOf(x, c.unit) > 0).sort((a, b) => distOf(b, c.unit) - distOf(a, c.unit))[0];
        return f ? { value: distOf(f, c.unit), text: `${int(distOf(f, c.unit))} ${c.unit}`, sub: describe(f), arc: arcOf(f) } : none(); } },
    { id: "shortest_flight", group: "Distance", label: "Shortest flight", desc: "By distance, ignoring 0-distance returns",
      compute: (fl, c) => { const f = fl.filter((x) => distOf(x, c.unit) > 0).sort((a, b) => distOf(a, c.unit) - distOf(b, c.unit))[0];
        return f ? { value: distOf(f, c.unit), text: `${int(distOf(f, c.unit))} ${c.unit}`, sub: describe(f), arc: arcOf(f) } : none(); } },
    { id: "around_earth", group: "Distance", label: "Times around the Earth", desc: "Distance ÷ equatorial circumference",
      compute: (fl, c) => { const v = sum(fl, (f) => distOf(f, c.unit)) / EARTH[c.unit]; return { value: v, text: `${dec(v)}×`, sub: `${int(EARTH[c.unit])} ${c.unit} per lap` }; } },
    { id: "to_moon", group: "Distance", label: "Of the way to the Moon", desc: "Distance ÷ average Earth–Moon distance",
      compute: (fl, c) => { const v = sum(fl, (f) => distOf(f, c.unit)) / MOON[c.unit]; return { value: v * 100, text: v >= 1 ? `${dec(v, 2)}×` : pct(v), sub: v >= 1 ? "trips to the Moon" : "of the way to the Moon" }; } },
    { id: "equator_crossings", group: "Distance", label: "Equator crossings", desc: "Flights between the northern and southern hemispheres",
      compute: (fl) => { const n = fl.filter((f) => f.from_lat != null && f.to_lat != null && Math.sign(f.from_lat) !== Math.sign(f.to_lat)).length;
        return { value: n, text: int(n), sub: "flights that crossed the equator", focus: [20, 0] }; } },

    // Time
    { id: "time_aloft", group: "Time", label: "Time in the air", desc: "Sum of gate-to-gate times; flights without times are skipped",
      compute: (fl) => { const t = timed(fl), m = sum(t, (f) => f.duration_min);
        return { value: m / 60, text: `${int(m / 60)} hours`, sub: t.length < fl.length ? `${plural(fl.length - t.length, "flight")} with no logged times` : `${dec(m / 1440)} days` }; } },
    { id: "days_aloft", group: "Time", label: "Days in the air", desc: "Time in the air ÷ 24 hours",
      compute: (fl) => { const m = sum(timed(fl), (f) => f.duration_min); return { value: m / 1440, text: dec(m / 1440), sub: "days spent flying" }; } },
    { id: "avg_duration", group: "Time", label: "Average flight time", desc: "Mean of flights with logged times",
      compute: (fl) => { const t = timed(fl); return t.length ? { value: sum(t, (f) => f.duration_min) / t.length, text: dur(sum(t, (f) => f.duration_min) / t.length), sub: `across ${plural(t.length, "timed flight")}` } : none(); } },
    { id: "longest_duration", group: "Time", label: "Longest time aloft", desc: "Longest single flight by logged time",
      compute: (fl) => { const f = timed(fl).sort((a, b) => b.duration_min - a.duration_min)[0]; return f ? { value: f.duration_min / 60, text: dur(f.duration_min), sub: describe(f), arc: arcOf(f) } : none(); } },
    { id: "avg_speed", group: "Time", label: "Average speed", desc: "Total distance ÷ total time, timed flights only",
      compute: (fl, c) => { const t = timed(fl), h = sum(t, (f) => f.duration_min) / 60;
        return h ? { value: sum(t, (f) => distOf(f, c.unit)) / h, text: `${int(sum(t, (f) => distOf(f, c.unit)) / h)} ${c.unit === "mi" ? "mph" : "km/h"}`, sub: "gate to gate, including taxi" } : none(); } },
    { id: "overnight", group: "Time", label: "Overnight flights", desc: "Arrived on a later local date than departure",
      compute: (fl) => { const n = fl.filter((f) => f.overnight).length; return { value: n, text: int(n), sub: "landed the next day, local time" }; } },

    // Places
    { id: "airports", group: "Places", label: "Airports", desc: "Distinct airports visited",
      compute: (fl) => { const n = distinct(fl.flatMap((f) => [f.from_iata, f.to_iata]), (x) => x); return { value: n, text: int(n), sub: `in ${plural(distinct(fl.flatMap((f) => f.countries), (x) => x), "country", "countries")}` }; } },
    { id: "countries", group: "Places", label: "Countries", desc: "Distinct countries of departure or arrival",
      compute: (fl) => { const c = [...new Set(fl.flatMap((f) => f.countries))].sort(); return { value: c.length, text: int(c.length), sub: c.join(", ") }; } },
    { id: "continents", group: "Places", label: "Continents", desc: "Distinct continents",
      compute: (fl) => { const c = [...new Set(fl.flatMap((f) => [f.from_continent, f.to_continent]).filter(Boolean))].sort(); return { value: c.length, text: int(c.length), sub: c.join(", ") }; } },
    { id: "top_airport", group: "Places", label: "Home airport", desc: "Most departures plus arrivals",
      compute: (fl) => { const t = top(fl.flatMap((f) => [f.from_iata, f.to_iata]), (x) => x); if (!t) return none();
        const a = airportsOf(fl).find((x) => x.code === t[0]) || {}; return { value: t[1], text: t[0], sub: `${a.city || ""}: ${plural(t[1], "visit")}`, focus: a.lon != null ? [a.lon, a.lat] : undefined }; } },
    { id: "northernmost", group: "Places", label: "Farthest north", desc: "Highest-latitude airport", compute: (fl) => extreme(fl, (a, b) => a.lat > b.lat, "northernmost") },
    { id: "southernmost", group: "Places", label: "Farthest south", desc: "Lowest-latitude airport", compute: (fl) => extreme(fl, (a, b) => a.lat < b.lat, "southernmost") },
    { id: "easternmost", group: "Places", label: "Farthest east", desc: "Highest-longitude airport", compute: (fl) => extreme(fl, (a, b) => a.lon > b.lon, "easternmost") },
    { id: "westernmost", group: "Places", label: "Farthest west", desc: "Lowest-longitude airport", compute: (fl) => extreme(fl, (a, b) => a.lon < b.lon, "westernmost") },

    // Routes & segments
    { id: "routes_directional", group: "Routes & segments", label: "Routes, each direction", desc: "Distinct origin → destination pairs; BOS→DCA and DCA→BOS count separately",
      compute: (fl) => { const n = distinct(fl, (f) => f.route_dir); return { value: n, text: int(n), sub: "origin and destination treated as distinct" }; } },
    { id: "routes_combined", group: "Routes & segments", label: "Routes, either direction", desc: "Distinct airport pairs; BOS→DCA and DCA→BOS count once",
      compute: (fl) => { const n = distinct(fl, (f) => f.route_both); return { value: n, text: int(n), sub: "airport pairs, direction ignored" }; } },
    { id: "segments_directional", group: "Routes & segments", label: "Segments, each direction", desc: "Distinct route + airline + aircraft type, with direction",
      compute: (fl) => { const n = distinct(fl, (f) => f.segment_dir), miss = fl.filter((f) => !f.segment_dir).length;
        return { value: n, text: int(n), sub: `route + airline + aircraft, direction counts${miss ? `; ${plural(miss, "flight")} lack airline or aircraft` : ""}` }; } },
    { id: "segments_combined", group: "Routes & segments", label: "Segments, either direction", desc: "Distinct airport pair + airline + aircraft type",
      compute: (fl) => { const n = distinct(fl, (f) => f.segment_both), miss = fl.filter((f) => !f.segment_both).length;
        return { value: n, text: int(n), sub: `route + airline + aircraft, direction ignored${miss ? `; ${plural(miss, "flight")} lack airline or aircraft` : ""}` }; } },
    { id: "top_route", group: "Routes & segments", label: "Most-flown route", desc: "Airport pair, both directions",
      compute: (fl) => { const t = top(fl, (f) => f.route_both); if (!t) return none(); const f = fl.find((x) => x.route_both === t[0]);
        return { value: t[1], text: t[0].replace("⇄", " ⇄ "), sub: plural(t[1], "flight"), arc: arcOf(f) }; } },
    { id: "top_segment", group: "Routes & segments", label: "Most-flown segment", desc: "Route + airline + aircraft, either direction",
      compute: (fl) => { const t = top(fl, (f) => f.segment_both); if (!t) return none(); const f = fl.find((x) => x.segment_both === t[0]);
        return { value: t[1], text: f.route_both.replace("⇄", " ⇄ "), sub: `${f.airline_label} ${f.aircraft_label}: ${plural(t[1], "flight")}`, arc: arcOf(f) }; } },
    { id: "repeat_routes", group: "Routes & segments", label: "Routes flown 5+ times", desc: "Airport pairs with at least five flights",
      compute: (fl) => { const m = {}; fl.forEach((f) => { m[f.route_both] = (m[f.route_both] || 0) + 1; }); const n = Object.values(m).filter((v) => v >= 5).length;
        return { value: n, text: int(n), sub: "your regular routes" }; } },

    // Airlines & aircraft
    { id: "airlines", group: "Airlines & aircraft", label: "Airlines", desc: "Distinct airlines",
      compute: (fl) => { const n = distinct(fl, (f) => f.airline_label); return { value: n, text: int(n), sub: "different airlines" }; } },
    { id: "top_airline", group: "Airlines & aircraft", label: "Favorite airline", desc: "Most flights",
      compute: (fl) => { const t = top(fl, (f) => f.airline_label); return t ? { value: t[1], text: t[0], sub: `${plural(t[1], "flight")}, ${pct(t[1] / fl.length)} of the total` } : none(); } },
    { id: "aircraft_types", group: "Airlines & aircraft", label: "Aircraft types", desc: "Distinct ICAO type codes",
      compute: (fl) => { const n = distinct(fl, (f) => f.aircraft_type); return { value: n, text: int(n), sub: "different aircraft types" }; } },
    { id: "top_aircraft", group: "Airlines & aircraft", label: "Most-flown aircraft", desc: "Most flights by type",
      compute: (fl) => { const t = top(fl, (f) => f.aircraft_label); return t ? { value: t[1], text: t[0], sub: plural(t[1], "flight") } : none(); } },
    { id: "manufacturers", group: "Airlines & aircraft", label: "Manufacturers", desc: "Distinct aircraft makers",
      compute: (fl) => { const m = [...new Set(fl.map((f) => f.manufacturer).filter(Boolean))].sort(); return { value: m.length, text: int(m.length), sub: m.join(", ") }; } },
    { id: "tails", group: "Airlines & aircraft", label: "Individual planes", desc: "Distinct registrations (tail numbers) logged",
      compute: (fl) => { const n = distinct(fl, (f) => f.registration); return { value: n, text: int(n), sub: `tail numbers logged on ${plural(fl.filter((f) => f.registration).length, "flight")}` }; } },
    { id: "repeat_tails", group: "Airlines & aircraft", label: "Planes flown twice or more", desc: "Registrations seen on more than one flight",
      compute: (fl) => { const m = {}; fl.forEach((f) => { if (f.registration) m[f.registration] = (m[f.registration] || 0) + 1; });
        const r = Object.entries(m).filter(([, v]) => v > 1).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
        return { value: r.length, text: int(r.length), sub: r.length ? `most often ${r[0][0]}, ${plural(r[0][1], "time")}` : "no repeat planes yet" }; } },

    // Seats & cabins
    { id: "window_share", group: "Seats & cabins", label: "Window seats", desc: "Share of flights with a logged seat type",
      compute: (fl) => share(fl, (f) => (f.seat_type ? f.seat_type === "Window" : null), "with a seat type") },
    { id: "aisle_share", group: "Seats & cabins", label: "Aisle seats", desc: "Share of flights with a logged seat type",
      compute: (fl) => share(fl, (f) => (f.seat_type ? f.seat_type === "Aisle" : null), "with a seat type") },
    { id: "middle_seats", group: "Seats & cabins", label: "Middle seats", desc: "Flights in a middle seat",
      compute: (fl) => { const n = fl.filter((f) => f.seat_type === "Middle").length; return { value: n, text: int(n), sub: "flights stuck in the middle" }; } },
    { id: "premium_share", group: "Seats & cabins", label: "Premium cabins", desc: "Economy extra, Business or First",
      compute: (fl) => share(fl, (f) => (f.class ? ["Economy extra", "Business", "First"].includes(f.class) : null), "with a cabin") },
    { id: "business_trips", group: "Seats & cabins", label: "Business trips", desc: "Flights with reason Business",
      compute: (fl) => { const n = fl.filter((f) => f.reason === "Business").length; return { value: n, text: int(n), sub: fl.length ? `${pct(n / fl.length)} of flights` : "" }; } },

    // Calendar
    { id: "years_flying", group: "Calendar", label: "Years flying", desc: "From first to last flight year",
      compute: (fl) => { if (!fl.length) return none(); const ys = fl.map((f) => f.year); const a = Math.min(...ys), b = Math.max(...ys);
        return { value: b - a + 1, text: int(b - a + 1), sub: `${a} to ${b}` }; } },
    { id: "busiest_year", group: "Calendar", label: "Busiest year", desc: "Year with the most flights",
      compute: (fl) => { const t = top(fl, (f) => String(f.year)); return t ? { value: Number(t[0]), text: t[0], sub: plural(t[1], "flight") } : none(); } },
    { id: "busiest_month", group: "Calendar", label: "Busiest month", desc: "Calendar month with the most flights, all years together",
      compute: (fl) => { const t = top(fl, (f) => MONTHS[f.month - 1]); return t ? { value: null, text: t[0], sub: `${plural(t[1], "flight")} across all years` } : none(); } },
    { id: "busiest_weekday", group: "Calendar", label: "Busiest weekday", desc: "Day of the week with the most departures",
      compute: (fl) => { const t = top(fl, (f) => WEEKDAYS[f.weekday]); return t ? { value: null, text: t[0], sub: plural(t[1], "flight") } : none(); } },
    { id: "flights_this_year", group: "Calendar", label: "Flights this year", desc: "Flights dated in the current calendar year",
      compute: (fl, c) => { const y = c.today.slice(0, 4), n = fl.filter((f) => String(f.year) === y && f.date <= c.today).length;
        return { value: n, text: int(n), sub: `so far in ${y}` }; } },
    { id: "days_since_last", group: "Calendar", label: "Days since last flight", desc: "Days since the most recent flight up to today",
      compute: (fl, c) => { const p = past(fl, c.today).sort((a, b) => b.date.localeCompare(a.date))[0]; if (!p) return none();
        const d = Math.round((Date.parse(c.today) - Date.parse(p.date)) / 86400000);
        return { value: d, text: int(d), sub: `last flight: ${describe(p)}`, arc: arcOf(p) }; } },
    { id: "last_flight", group: "Calendar", label: "Last flight", desc: "Most recent flight up to today",
      compute: (fl, c) => { const p = past(fl, c.today).sort((a, b) => (b.date + b.dep_local).localeCompare(a.date + a.dep_local))[0];
        return p ? { value: null, text: p.route_dir.replace("→", " → "), sub: describe(p), arc: arcOf(p) } : none(); } },
    { id: "first_flight", group: "Calendar", label: "First flight", desc: "Earliest flight in the log",
      compute: (fl) => { const p = [...fl].sort((a, b) => (a.date + a.dep_local).localeCompare(b.date + b.dep_local))[0];
        return p ? { value: null, text: p.route_dir.replace("→", " → "), sub: describe(p), arc: arcOf(p) } : none(); } },
    { id: "upcoming", group: "Calendar", label: "Upcoming flights", desc: "Flights logged with a date after today",
      compute: (fl, c) => { const u = fl.filter((f) => f.date > c.today).sort((a, b) => a.date.localeCompare(b.date));
        return { value: u.length, text: int(u.length), sub: u.length ? `next: ${describe(u[0])}` : "nothing booked in the log", arc: u.length ? arcOf(u[0]) : undefined }; } },
  ];


  // ───────── runners-up: #1, #2 and #3 for ranked metrics ─────────
  function topN(items, key, n = 3) {
    const m = new Map();
    for (const it of items) { const k = key(it); if (k) m.set(k, (m.get(k) || 0) + 1); }
    return [...m].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, n);
  }
  const countRanks = (key, label = (k) => k, more = () => ({})) => (fl) =>
    topN(fl, key).map(([k, n]) => ({ label: label(k), text: plural(n, "flight"), ...more(fl, k) }));
  // Best three flights by a score, one per airport pair, so #2 isn't just #1's return leg.
  function flightRanks(fl, score, show, asc) {
    const sorted = fl.filter((f) => score(f) > 0).sort((a, b) => (asc ? score(a) - score(b) : score(b) - score(a)));
    const out = [], seen = new Set();
    for (const f of sorted) {
      if (seen.has(f.route_both)) continue;
      seen.add(f.route_both);
      out.push({ label: `${f.flight_number || "Private"} ${f.from_iata} → ${f.to_iata}`, text: show(f), arc: arcOf(f) });
      if (out.length === 3) break;
    }
    return out;
  }
  const arcFor = (key) => (fl, k) => ({ arc: arcOf(fl.find((f) => key(f) === k)) });
  const airportRanks = (sorter) => (fl) => airportsOf(fl).sort(sorter).slice(0, 3)
    .map((a) => ({ label: a.code, text: `${a.city || ""}${a.country ? ", " + a.country : ""}`, focus: [a.lon, a.lat] }));
  const RANKERS = {
    top_route: countRanks((f) => f.route_both, (k) => k.replace("⇄", " ⇄ "), arcFor((f) => f.route_both)),
    top_segment: (fl) => topN(fl, (f) => f.segment_both).map(([k, n]) => {
      const f = fl.find((x) => x.segment_both === k);
      return { label: `${f.route_both.replace("⇄", " ⇄ ")}, ${f.airline_label} ${f.aircraft_label}`, text: plural(n, "flight"), arc: arcOf(f) };
    }),
    top_airline: countRanks((f) => f.airline_label),
    top_aircraft: countRanks((f) => f.aircraft_label),
    top_airport: (fl) => {
      const visits = fl.flatMap((f) => [f.from_iata, f.to_iata]), aps = airportsOf(fl);
      return topN(visits, (x) => x).map(([k, n]) => { const a = aps.find((x) => x.code === k) || {};
        return { label: k, text: `${a.city || ""}: ${plural(n, "visit")}`, focus: a.lon != null ? [a.lon, a.lat] : undefined }; });
    },
    busiest_year: countRanks((f) => String(f.year)),
    busiest_month: countRanks((f) => MONTHS[f.month - 1]),
    busiest_weekday: countRanks((f) => WEEKDAYS[f.weekday]),
    longest_flight: (fl, c) => flightRanks(fl, (f) => distOf(f, c.unit), (f) => `${int(distOf(f, c.unit))} ${c.unit}`),
    shortest_flight: (fl, c) => flightRanks(fl, (f) => distOf(f, c.unit), (f) => `${int(distOf(f, c.unit))} ${c.unit}`, true),
    longest_duration: (fl) => flightRanks(fl, (f) => f.duration_min || 0, (f) => dur(f.duration_min)),
    repeat_tails: (fl) => topN(fl, (f) => f.registration).filter(([, n]) => n > 1).map(([k, n]) => ({ label: k, text: `${int(n)} flights` })),
    northernmost: airportRanks((a, b) => b.lat - a.lat),
    southernmost: airportRanks((a, b) => a.lat - b.lat),
    easternmost: airportRanks((a, b) => b.lon - a.lon),
    westernmost: airportRanks((a, b) => a.lon - b.lon),
  };

  const BY_ID = Object.fromEntries(METRICS.map((m) => [m.id, m]));
  function compute(id, flights, ctx) {
    const m = BY_ID[id];
    if (!m) return null;
    if (!flights.length && !["flights_this_year", "upcoming"].includes(id)) return none();
    const r = m.compute(flights, ctx);
    if (RANKERS[id]) { const ranks = RANKERS[id](flights, ctx); if (ranks.length > 1) r.ranks = ranks; }
    return r;
  }
  const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

  const api = { METRICS, BY_ID, LENGTHS, prepare, compute, todayISO, fmtDate, unitWord, distOf };
  root.FlightMetrics = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
