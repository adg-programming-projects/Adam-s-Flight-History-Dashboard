#!/usr/bin/env python3
"""
fr24_sync.py: keep a database in sync with a public myFlightradar24 flight log.

It reads the same JSON endpoint the "fetch more" button on
https://my.flightradar24.com/<user>/flights uses, so no FR24 password is needed
(the profile has to stay public). Each run:

  1. downloads every flight (newest-first and oldest-first passes, merged by
     FR24's own flight id, because the endpoint never returns the first two rows of an ordering),
  2. upserts them into SQLite (local) or Postgres (DATABASE_URL, e.g. on Render),
  3. records new / changed / removed flights in an `events` table,
  4. adds airport details (name, country, lat/lon, timezone) from OurAirports,
  5. optionally exports flights.csv / flights.json and pings a webhook.

Commands
  python fr24_sync.py sync                    # one sync (what a Render cron job runs)
  python fr24_sync.py watch --interval 3600   # keep syncing locally every hour
  python fr24_sync.py export --out-dir out    # write enriched flights.csv + flights.json
  python fr24_sync.py import-fills fill_log.csv   # load hand-filled gaps (applied on export)

Configuration (flags override env vars)
  FR24_USER            myFlightradar24 username          (default AlphaDeltaGolf)
  DATABASE_URL         postgresql://... or sqlite:///path (default sqlite:///fr24.sqlite3)
  NOTIFY_WEBHOOK_URL   Slack / Discord / ntfy URL to ping when flights change (optional)
  FR24_EXPORT_DIR      also export CSV/JSON after each sync (optional)
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import html
import io
import json
import logging
import math
import os
import re
import sys
import time
from dataclasses import dataclass, asdict, fields as dc_fields
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Callable, Iterable
from zoneinfo import ZoneInfo

log = logging.getLogger("fr24_sync")

BASE = "https://my.flightradar24.com"
PAGE_SIZE = 50
MI_TO_KM = 1.609344
OURAIRPORTS = "https://davidmegginson.github.io/ourairports-data/"
CONTINENTS = {"NA": "North America", "SA": "South America", "EU": "Europe", "AF": "Africa",
              "AS": "Asia", "OC": "Oceania", "AN": "Antarctica"}
USER_AGENT = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/131.0 Safari/537.36")


class FetchError(RuntimeError):
    pass


# ───────────────────────────── HTTP ─────────────────────────────

def make_session(user: str):
    """curl_cffi (browser-like TLS, gets past Cloudflare more often) if installed, else requests."""
    try:
        from curl_cffi import requests as creq  # type: ignore
        s = creq.Session(impersonate="chrome")
        log.debug("HTTP client: curl_cffi")
    except ImportError:
        import requests
        s = requests.Session()
        log.debug("HTTP client: requests")
    s.headers.update({
        "User-Agent": USER_AGENT,
        "Accept": "application/json, text/javascript, */*; q=0.01",
        "X-Requested-With": "XMLHttpRequest",
        "Referer": f"{BASE}/{user}/flights",
    })
    return s


def get_json(session, url: str, retries: int = 4):
    for attempt in range(retries):
        try:
            r = session.get(url, timeout=30)
            body = r.text
            if r.status_code == 200 and body.lstrip()[:1] in "[{":
                return json.loads(body)
            if r.status_code == 200 or r.status_code in (403, 503):
                reason = ("FR24 answered with an HTML page instead of JSON; this is usually a Cloudflare "
                          "bot check or the profile being set to private")
            else:
                reason = f"HTTP {r.status_code}"
        except Exception as e:  # network errors
            reason = f"{type(e).__name__}: {e}"
        wait = 2 ** attempt * 3
        log.warning("GET %s failed (%s), retry %d/%d in %ds", url, reason, attempt + 1, retries, wait)
        time.sleep(wait)
    raise FetchError(f"Giving up on {url}: {reason}")


def fetch_raw_rows(user: str, session=None, delay: float = 1.0) -> dict[str, dict[str, list]]:
    """Return {"desc": {row_no: cells}, "asc": {...}} straight from the endpoint."""
    session = session or make_session(user)
    out = {}
    for name, order in (("desc", "/"), ("asc", "date/asc")):
        rows: dict[str, list] = {}
        offset = 1  # endpoint returns rows offset+1 .. offset+50; offset 0 returns nothing
        while True:
            data = get_json(session, f"{BASE}/public-scripts/flight-list/{user}/{offset}/{order}")
            if not data:
                break
            rows.update(data)
            offset = max(int(k) for k in data)
            if len(data) < PAGE_SIZE:
                break
            time.sleep(delay)
        out[name] = rows
        log.info("fetched %d rows (%s pass)", len(rows), name)
    return out


# ───────────────────────────── parsing ─────────────────────────────

@dataclass
class Flight:
    fr24_id: str
    date: str
    flight_number: str
    airline_icao: str
    airline_name: str
    from_iata: str
    from_icao: str
    from_fr24_name: str
    to_iata: str
    to_icao: str
    to_fr24_name: str
    distance_mi: int | None
    distance_km: int | None
    dep_local: str
    arr_local: str
    aircraft_type: str
    aircraft_name: str
    registration: str
    seat_type: str
    seat_number: str
    travel_class: str
    reason: str
    note: str

    def content_hash(self) -> str:
        d = asdict(self)
        return hashlib.sha1(json.dumps(d, sort_keys=True).encode()).hexdigest()


TAG_RE = re.compile(r"<[^>]+>")
LINK_RE = re.compile(r'<a\s+href="([^"]*)"[^>]*?data-hovercard-content="([^"]*)"[^>]*>(.*?)</a>', re.S)
TOOLTIP_RE = re.compile(r"""<span[^>]*class=['"]([^'"]*)['"][^>]*data-tooltip-value=['"]([^'"]*)['"][^>]*>""")


def _text(cell: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(TAG_RE.sub(" ", cell or "")).replace("​", "")).strip()


def _link(cell: str) -> tuple[str, str, str]:
    """(code shown, hover-card name, url) for a linked cell, else (plain text, '', '')."""
    m = LINK_RE.search(cell or "")
    if not m:
        return _text(cell), "", ""
    return _text(m.group(3)), html.unescape(m.group(2)).strip(), m.group(1)


def _airport(cell: str) -> tuple[str, str, str]:
    code, name, url = _link(cell)
    icao = ""
    if "/airport/" in url:
        tail = url.rstrip("/").rsplit("-", 1)[-1]
        if re.fullmatch(r"[a-z0-9]{4}", tail):
            icao = tail.upper()
    return code, icao, name


def parse_row(cells: list) -> Flight:
    c = [x if isinstance(x, str) else "" for x in cells] + [""] * 13
    m = re.search(r"/edit-flight/([0-9a-f]{16,})", c[0])
    date = (re.search(r"\d{4}-\d{2}-\d{2}", c[0]) or [""])[0]
    frm, frm_icao, frm_name = _airport(c[2])
    to, to_icao, to_name = _airport(c[3])
    al_code, al_name, _ = _link(c[7])
    ac_code, ac_name, _ = _link(c[8])
    dist = _text(c[4]).replace(",", "")
    mi = int(dist) if dist.isdigit() else None

    seat_type = ""
    classes = {"class": "", "reason": ""}
    for cls, val in TOOLTIP_RE.findall(c[10]):
        seat_type = html.unescape(val)
    seat_number = _text(re.sub(r"<span.*?</span>", "", c[10], flags=re.S))
    for cls, val in TOOLTIP_RE.findall(c[12]):
        for key in classes:
            if re.search(rf"\b{key}-", cls):
                classes[key] = html.unescape(val)

    flight_no = _text(c[1])
    fid = m.group(1) if m else "nk-" + hashlib.sha1(
        f"{date}|{frm}|{to}|{c[5]}|{flight_no}".encode()).hexdigest()[:24]
    return Flight(
        fr24_id=fid, date=date, flight_number=flight_no,
        airline_icao=al_code, airline_name=al_name,
        from_iata=frm, from_icao=frm_icao, from_fr24_name=frm_name,
        to_iata=to, to_icao=to_icao, to_fr24_name=to_name,
        distance_mi=mi, distance_km=round(mi * MI_TO_KM) if mi is not None else None,
        dep_local=_text(c[5]), arr_local=_text(c[6]),
        aircraft_type=ac_code, aircraft_name=ac_name, registration=_text(c[9]),
        seat_type=seat_type, seat_number=seat_number,
        travel_class=classes["class"], reason=classes["reason"], note=_text(c[11]),
    )


def merge_passes(raw: dict[str, dict[str, list]]) -> list[Flight]:
    """Merge the two orderings and verify nothing is missing."""
    flights: dict[str, Flight] = {}
    for rows in raw.values():
        for cells in rows.values():
            f = parse_row(cells)
            flights[f.fr24_id] = f
    expected = max((int(k) + 1 for rows in raw.values() for k in rows), default=0)
    if expected and len(flights) != expected:
        raise FetchError(f"expected {expected} flights from row numbering but got {len(flights)}; "
                         "not saving a partial sync")
    if expected and expected < 5:
        log.warning("very short log (%d flights): the endpoint can't return the first 2 rows of an "
                    "ordering, so check the result", expected)
    return sorted(flights.values(), key=lambda f: (f.date, f.dep_local), reverse=True)


# ───────────────────────────── database ─────────────────────────────

class DB:
    """Tiny SQLite/Postgres wrapper. Write SQL with `?` placeholders."""

    def __init__(self, url: str):
        self.url = url
        if url.startswith(("postgres://", "postgresql://")):
            import psycopg  # type: ignore
            self.conn = psycopg.connect(url.replace("postgres://", "postgresql://", 1))
            self.pg = True
        else:
            import sqlite3
            path = url.split("sqlite:///", 1)[-1] if url.startswith("sqlite:") else url
            self.conn = sqlite3.connect(path)
            self.pg = False
        self.migrate()

    def q(self, sql: str, params: Iterable = ()):
        cur = self.conn.cursor()
        cur.execute(sql.replace("?", "%s") if self.pg else sql, tuple(params))
        return cur

    def rows(self, sql: str, params: Iterable = ()) -> list[dict]:
        cur = self.q(sql, params)
        cols = [d[0] for d in cur.description]
        return [dict(zip(cols, r)) for r in cur.fetchall()]

    def commit(self):
        self.conn.commit()

    def migrate(self):
        fcols = ",\n".join(f"  {f.name} {'INTEGER' if f.name.startswith('distance') else 'TEXT'}"
                           for f in dc_fields(Flight) if f.name != "fr24_id")
        for stmt in [
            f"""CREATE TABLE IF NOT EXISTS flights (
  fr24_id TEXT PRIMARY KEY,
{fcols},
  content_hash TEXT, first_seen TEXT, last_seen TEXT, updated_at TEXT, removed_at TEXT)""",
            """CREATE TABLE IF NOT EXISTS airports (
  code TEXT PRIMARY KEY, iata TEXT, icao TEXT, name TEXT, city TEXT, country TEXT,
  country_code TEXT, continent TEXT, lat REAL, lon REAL, tz TEXT, source TEXT)""",
            """CREATE TABLE IF NOT EXISTS events (
  at TEXT, fr24_id TEXT, kind TEXT, summary TEXT, detail TEXT)""",
            """CREATE TABLE IF NOT EXISTS fills (
  fr24_id TEXT, field TEXT, value TEXT, confidence TEXT, basis TEXT,
  PRIMARY KEY (fr24_id, field))""",
            """CREATE TABLE IF NOT EXISTS sync_runs (
  started_at TEXT PRIMARY KEY, finished_at TEXT, status TEXT, total INTEGER,
  new INTEGER, changed INTEGER, removed INTEGER, message TEXT)""",
        ]:
            self.q(stmt)
        self.commit()


# ───────────────────────────── airports ─────────────────────────────

def load_ourairports(session=None) -> tuple[list[dict], dict[str, str]]:
    import requests
    get = (session or requests).get
    airports = list(csv.DictReader(io.StringIO(get(OURAIRPORTS + "airports.csv", timeout=60).text)))
    countries = {r["code"]: r["name"] for r in
                 csv.DictReader(io.StringIO(get(OURAIRPORTS + "countries.csv", timeout=60).text))}
    return airports, countries


def _timezone_at(lat: float, lon: float) -> str:
    try:
        from timezonefinder import TimezoneFinder  # type: ignore
    except ImportError:
        return ""
    global _TF
    if "_TF" not in globals():
        _TF = TimezoneFinder()
    return _TF.timezone_at(lat=lat, lng=lon) or ""


def ensure_airports(db: DB, flights: list[Flight], source: Callable = load_ourairports):
    known = {r["code"] for r in db.rows("SELECT code FROM airports")}
    wanted = {}
    for f in flights:
        for iata, icao, name in ((f.from_iata, f.from_icao, f.from_fr24_name),
                                 (f.to_iata, f.to_icao, f.to_fr24_name)):
            code = iata or icao
            if code and code not in known:
                wanted[code] = (iata, icao, name)
    if not wanted:
        return
    log.info("looking up %d new airport(s): %s", len(wanted), ", ".join(sorted(wanted)))
    try:
        rows, countries = source()
    except Exception as e:
        log.warning("OurAirports download failed (%s); airports stay without coordinates", e)
        rows, countries = [], {}
    by_icao, by_iata = {}, {}
    for r in rows:
        for k in (r.get("icao_code"), r.get("gps_code"), r.get("ident")):
            if k:
                by_icao.setdefault(k.upper(), r)
        if r.get("iata_code"):
            # prefer the airport with scheduled service when IATA codes collide
            if r["iata_code"] not in by_iata or r.get("scheduled_service") == "yes":
                by_iata[r["iata_code"].upper()] = r
    for code, (iata, icao, fr24_name) in wanted.items():
        r = by_icao.get(icao) or by_iata.get(iata)
        city, _, nm = fr24_name.partition(" / ")
        if r:
            lat, lon = float(r["latitude_deg"]), float(r["longitude_deg"])
            vals = (code, iata, icao or r.get("icao_code") or r.get("ident"), r["name"],
                    r.get("municipality") or city, countries.get(r["iso_country"], r["iso_country"]),
                    r["iso_country"], CONTINENTS.get(r["continent"], r["continent"]),
                    lat, lon, _timezone_at(lat, lon), "ourairports")
        else:
            vals = (code, iata, icao, nm or fr24_name, city, "", "", "", None, None, "", "fr24")
        db.q("""INSERT INTO airports (code, iata, icao, name, city, country, country_code, continent,
                lat, lon, tz, source) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT (code) DO NOTHING""", vals)
    db.commit()


# ───────────────────────────── sync ─────────────────────────────

def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _describe(f: Flight | dict) -> str:
    g = f if isinstance(f, dict) else asdict(f)
    return f"{g['date']} {g['flight_number'] or '(no flight no.)'} {g['from_iata']}→{g['to_iata']}"


def sync(db: DB, user: str, fetch: Callable = fetch_raw_rows, airport_source: Callable = load_ourairports,
         allow_mass_removal: bool = False) -> dict:
    started = datetime.now(timezone.utc).isoformat(timespec="microseconds")
    db.q("INSERT INTO sync_runs (started_at, status) VALUES (?, 'running')", (started,))
    db.commit()
    try:
        flights = merge_passes(fetch(user))
        existing = {r["fr24_id"]: r for r in db.rows("SELECT * FROM flights")}
        active = {k for k, r in existing.items() if not r["removed_at"]}
        seen = {f.fr24_id for f in flights}
        gone = active - seen
        if active and len(gone) > max(5, len(active) // 4) and not allow_mass_removal:
            raise FetchError(f"{len(gone)} of {len(active)} known flights are missing from FR24; refusing "
                             "to mark them removed (rerun with --allow-mass-removal if that's real)")

        now = _now()
        bootstrap = not existing
        events = []
        cols = [f.name for f in dc_fields(Flight)]
        for f in flights:
            h = f.content_hash()
            old = existing.get(f.fr24_id)
            if old is None:
                kind, detail = "new", {}
            elif old["content_hash"] != h:
                kind = "changed"
                detail = {k: [old[k], v] for k, v in asdict(f).items() if str(old.get(k) or "") != str(v or "")}
            elif old["removed_at"]:
                kind, detail = "restored", {}
            else:
                kind = None
            vals = [getattr(f, c) for c in cols]
            db.q(f"""INSERT INTO flights ({", ".join(cols)}, content_hash, first_seen, last_seen, updated_at, removed_at)
                     VALUES ({", ".join("?" * (len(cols) + 4))}, NULL)
                     ON CONFLICT (fr24_id) DO UPDATE SET
                     {", ".join(f"{c}=excluded.{c}" for c in cols[1:])},
                     content_hash=excluded.content_hash, last_seen=excluded.last_seen,
                     updated_at=CASE WHEN flights.content_hash = excluded.content_hash
                                     THEN flights.updated_at ELSE excluded.updated_at END,
                     removed_at=NULL""", vals + [h, now, now, now])
            if kind:
                events.append((now, f.fr24_id, kind, _describe(f), json.dumps(detail)))
        for fid in gone:
            db.q("UPDATE flights SET removed_at=? WHERE fr24_id=?", (now, fid))
            events.append((now, fid, "removed", _describe(existing[fid]), "{}"))
        for e in events:
            db.q("INSERT INTO events (at, fr24_id, kind, summary, detail) VALUES (?,?,?,?,?)", e)
        db.commit()

        ensure_airports(db, flights, airport_source)
        counts = {k: sum(e[2] == k for e in events) for k in ("new", "changed", "removed", "restored")}
        msg = ("initial import" if bootstrap else
               ", ".join(f"{v} {k}" for k, v in counts.items() if v) or "no changes")
        db.q("""UPDATE sync_runs SET finished_at=?, status='ok', total=?, new=?, changed=?, removed=?, message=?
                WHERE started_at=?""",
             (_now(), len(flights), counts["new"], counts["changed"], counts["removed"], msg, started))
        db.commit()
        log.info("sync ok: %d flights, %s", len(flights), msg)
        return {"total": len(flights), "bootstrap": bootstrap, "events": events, **counts}
    except Exception as e:
        db.conn.rollback()
        db.q("UPDATE sync_runs SET finished_at=?, status='error', message=? WHERE started_at=?",
             (_now(), str(e)[:1000], started))
        db.commit()
        raise


# ───────────────────────────── enriched view / export ─────────────────────────────

def load_flights(db: DB, apply_fills: bool = True) -> list[dict]:
    """Flights joined with airport data and derived fields: the shape a dashboard wants.
    Import this from your Render web app: `from fr24_sync import DB, load_flights`."""
    ap = {r["code"]: r for r in db.rows("SELECT * FROM airports")}
    fills: dict[str, dict[str, dict]] = {}
    if apply_fills:
        for r in db.rows("SELECT * FROM fills"):
            fills.setdefault(r["fr24_id"], {})[r["field"]] = r
    out = []
    for r in db.rows("SELECT * FROM flights WHERE removed_at IS NULL ORDER BY date DESC, dep_local DESC"):
        filled = []
        for field, fr in fills.get(r["fr24_id"], {}).items():
            if field in r and not r[field]:
                r[field] = fr["value"]
                filled.append(f"{field} [{fr['confidence']}]")
        a, b = ap.get(r["from_iata"] or r["from_icao"], {}), ap.get(r["to_iata"] or r["to_icao"], {})
        d = datetime.fromisoformat(r["date"]) if r["date"] else None
        dep_utc = arr_utc = ""
        dur = None
        if r["dep_local"] and r["arr_local"] and a.get("tz") and b.get("tz") and d:
            t0 = datetime.fromisoformat(f"{r['date']}T{r['dep_local']}").replace(tzinfo=ZoneInfo(a["tz"]))
            t1 = datetime.fromisoformat(f"{r['date']}T{r['arr_local']}").replace(tzinfo=ZoneInfo(b["tz"]))
            while t1 <= t0:
                t1 += timedelta(days=1)
            if t1 - t0 < timedelta(hours=24):
                dur = int((t1 - t0).total_seconds() // 60)
                dep_utc = t0.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%MZ")
                arr_utc = t1.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%MZ")
        frm, to = r["from_iata"] or r["from_icao"], r["to_iata"] or r["to_icao"]
        out.append({
            "fr24_id": r["fr24_id"], "date": r["date"],
            "year": d.year if d else None, "month": d.month if d else None,
            "weekday": d.strftime("%a") if d else "",
            "flight_number": r["flight_number"], "airline_icao": r["airline_icao"], "airline_name": r["airline_name"],
            "registration": r["registration"], "aircraft_type": r["aircraft_type"], "aircraft_name": r["aircraft_name"],
            **{f"from_{k}": a.get(k) for k in ("name", "city", "country", "country_code", "continent", "lat", "lon")},
            "from_iata": r["from_iata"], "from_icao": r["from_icao"] or a.get("icao"),
            **{f"to_{k}": b.get(k) for k in ("name", "city", "country", "country_code", "continent", "lat", "lon")},
            "to_iata": r["to_iata"], "to_icao": r["to_icao"] or b.get("icao"),
            "route": f"{frm}-{to}", "route_pair": "-".join(sorted([frm, to])),
            "domestic_or_intl": ("" if not (a.get("country_code") and b.get("country_code")) else
                                 "Domestic" if a["country_code"] == b["country_code"] else "International"),
            "distance_km": r["distance_km"], "distance_mi": r["distance_mi"],
            "dep_local": r["dep_local"], "arr_local": r["arr_local"],
            "dep_utc": dep_utc, "arr_utc": arr_utc, "duration_min": dur,
            "seat_type": r["seat_type"], "seat_number": r["seat_number"],
            "class": r["travel_class"], "reason": r["reason"], "note": r["note"],
            "filled_fields": "; ".join(filled),
            "first_seen": r["first_seen"], "updated_at": r["updated_at"],
        })
    return out


def export(db: DB, out_dir: str, user: str = "") -> list[Path]:
    """Write flights.csv, flights.json, events.json and meta.json (what the dashboard reads)."""
    rows = load_flights(db)
    p = Path(out_dir)
    p.mkdir(parents=True, exist_ok=True)
    csv_path, json_path = p / "flights.csv", p / "flights.json"
    events_path, meta_path = p / "events.json", p / "meta.json"
    if rows:
        with open(csv_path, "w", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=list(rows[0]))
            w.writeheader()
            w.writerows(rows)
    json_path.write_text(json.dumps({"flights": rows}, separators=(",", ":"), default=str))
    events = db.rows("SELECT at, fr24_id, kind, summary, detail FROM events "
                     "WHERE kind != 'new' OR at > (SELECT MIN(at) FROM events) "
                     "ORDER BY at DESC LIMIT 200")
    for e in events:
        e["detail"] = json.loads(e["detail"] or "{}")
    events_path.write_text(json.dumps({"events": events}, separators=(",", ":"), default=str))
    runs = db.rows("SELECT * FROM sync_runs ORDER BY started_at DESC LIMIT 20")
    last_ok = next((r for r in runs if r["status"] == "ok"), None)
    meta = {
        "user": user,
        "profile_url": f"{BASE}/{user}" if user else "",
        "generated_at": _now(),
        "last_sync_ok_at": last_ok["finished_at"] if last_ok else None,
        "last_sync": runs[0] if runs else None,
        "flight_count": len(rows),
    }
    meta_path.write_text(json.dumps(meta, indent=1, default=str))
    log.info("exported %d flights, %d events to %s", len(rows), len(events), p)
    return [csv_path, json_path, events_path, meta_path]


FILL_FIELD_MAP = {"class": "travel_class"}


def import_fills(db: DB, path: str) -> int:
    """Load a fill log (date,route,field,value,confidence,basis) into the `fills` table.
    Fills only ever show up where FR24 itself has a blank, and never overwrite your log."""
    idx: dict[tuple[str, str], list[str]] = {}
    for r in db.rows("SELECT fr24_id, date, from_iata, to_iata FROM flights WHERE removed_at IS NULL"):
        idx.setdefault((r["date"], f"{r['from_iata']}-{r['to_iata']}"), []).append(r["fr24_id"])
    current = {(r["fr24_id"], r["field"]): (r["value"], r["confidence"], r["basis"])
               for r in db.rows("SELECT * FROM fills")}
    n = changed = skipped = 0
    for r in csv.DictReader(open(path, newline="")):
        ids = idx.get((r["date"], r["route"]), [])
        if len(ids) != 1:
            skipped += 1
            log.warning("fill for %s %s %s matches %d flights; skipped", r["date"], r["route"], r["field"], len(ids))
            continue
        field = FILL_FIELD_MAP.get(r["field"], r["field"])
        vals = (r["value"], r.get("confidence", ""), r.get("basis", ""))
        n += 1
        if current.get((ids[0], field)) == vals:
            continue
        db.q("""INSERT INTO fills (fr24_id, field, value, confidence, basis) VALUES (?,?,?,?,?)
                ON CONFLICT (fr24_id, field) DO UPDATE SET value=excluded.value,
                confidence=excluded.confidence, basis=excluded.basis""", (ids[0], field, *vals))
        changed += 1
    db.commit()
    log.info("fills: %d matched, %d new or updated, %d skipped", n, changed, skipped)
    return changed


# ───────────────────────────── notifications ─────────────────────────────

def notify(url: str, result: dict, user: str):
    if not url or result["bootstrap"] or not result["events"]:
        return
    lines = [f"myFlightradar24 ({user}): " + ", ".join(
        f"{result[k]} {k}" for k in ("new", "changed", "removed", "restored") if result[k])]
    lines += [f"• {kind}: {summary}" for _, _, kind, summary, _ in result["events"][:15]]
    text = "\n".join(lines)
    import requests
    try:
        if "ntfy" in url:
            requests.post(url, data=text.encode(), timeout=15)
        else:  # Slack reads "text", Discord reads "content"
            requests.post(url, json={"text": text, "content": text}, timeout=15)
    except Exception as e:
        log.warning("notification failed: %s", e)


# ───────────────────────────── CLI ─────────────────────────────

def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", nargs="?", default="sync", choices=["sync", "watch", "export", "import-fills"])
    ap.add_argument("path", nargs="?", help="CSV file for import-fills")
    ap.add_argument("--user", default=os.getenv("FR24_USER", "AlphaDeltaGolf"))
    ap.add_argument("--db", default=os.getenv("DATABASE_URL", "sqlite:///fr24.sqlite3"))
    ap.add_argument("--out-dir", default=os.getenv("FR24_EXPORT_DIR"))
    ap.add_argument("--notify-url", default=os.getenv("NOTIFY_WEBHOOK_URL", ""))
    ap.add_argument("--interval", type=int, default=3600, help="seconds between syncs for `watch`")
    ap.add_argument("--fills", default=os.getenv("FR24_FILLS"),
                    help="fill-log CSV to (re)apply after every sync; only changes counted")
    ap.add_argument("--allow-mass-removal", action="store_true")
    ap.add_argument("-v", "--verbose", action="store_true")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if a.verbose else logging.INFO,
                        format="%(asctime)s %(levelname)s %(message)s")
    db = DB(a.db)

    if a.command == "export":
        export(db, a.out_dir or "export", a.user)
        return 0
    if a.command == "import-fills":
        if not a.path:
            ap.error("import-fills needs a CSV path")
        import_fills(db, a.path)
        return 0

    while True:
        try:
            result = sync(db, a.user, allow_mass_removal=a.allow_mass_removal)
            fills_changed = import_fills(db, a.fills) if a.fills and Path(a.fills).exists() else 0
            notify(a.notify_url, result, a.user)
            if a.out_dir:
                export(db, a.out_dir, a.user)
            changed = bool(result["events"]) or result["bootstrap"] or fills_changed
            if os.getenv("GITHUB_OUTPUT"):  # lets the workflow commit the DB only when data changed
                with open(os.environ["GITHUB_OUTPUT"], "a") as fh:
                    fh.write(f"data_changed={'true' if changed else 'false'}\n")
        except FetchError as e:
            log.error("%s", e)
            if a.command == "sync":
                return 1
        if a.command == "sync":
            return 0
        time.sleep(a.interval)


if __name__ == "__main__":
    sys.exit(main())
