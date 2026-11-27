"""Offline tests built from real responses of the FR24 flight-list endpoint (captured 2026-11-27).
Run: python -m pytest tests  (or: python tests/test_sync.py)"""
import copy
import json
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parent))
import fr24_sync as s  # noqa: E402

PAGES = [json.loads((HERE / "fixtures" / f"page_{k}_249.json").read_text()) for k in ("asc", "desc")]
ROWS = [cells for page in PAGES for cells in page.values()]  # 6 real rows, 3 newest + 3 oldest


def fake_fetch_factory(rows):
    """Simulate the endpoint: each ordering omits its first two rows."""
    def fetch(user):
        desc = sorted(rows, key=lambda c: s.parse_row(c).date, reverse=True)
        asc = list(reversed(desc))
        return {"desc": {str(i): c for i, c in enumerate(desc) if i >= 2},
                "asc": {str(i): c for i, c in enumerate(asc) if i >= 2}}
    return fetch


AIRPORT_CSV = [
    {"ident": "KDCA", "gps_code": "KDCA", "iata_code": "DCA", "name": "Ronald Reagan Washington National Airport",
     "latitude_deg": "38.8521", "longitude_deg": "-77.0377", "iso_country": "US", "continent": "NA",
     "municipality": "Washington", "scheduled_service": "yes"},
    {"ident": "KBOS", "gps_code": "KBOS", "iata_code": "BOS", "name": "General Edward Lawrence Logan International Airport",
     "latitude_deg": "42.3643", "longitude_deg": "-71.0052", "iso_country": "US", "continent": "NA",
     "municipality": "Boston", "scheduled_service": "yes"},
    {"ident": "FAOR", "gps_code": "FAOR", "iata_code": "JNB", "name": "O.R. Tambo International Airport",
     "latitude_deg": "-26.1392", "longitude_deg": "28.246", "iso_country": "ZA", "continent": "AF",
     "municipality": "Johannesburg", "scheduled_service": "yes"},
    {"ident": "FAPE", "gps_code": "FAPE", "iata_code": "PLZ", "name": "Chief Dawid Stuurman International Airport",
     "latitude_deg": "-33.9849", "longitude_deg": "25.6173", "iso_country": "ZA", "continent": "AF",
     "municipality": "Gqeberha", "scheduled_service": "yes"},
]  # ATL left out on purpose: should fall back to FR24's own name
TZ = {(38.8521, -77.0377): "America/New_York", (42.3643, -71.0052): "America/New_York",
      (-26.1392, 28.246): "Africa/Johannesburg", (-33.9849, 25.6173): "Africa/Johannesburg"}


def airport_source():
    return AIRPORT_CSV, {"US": "United States", "ZA": "South Africa"}


def test_parse_real_rows():
    f = s.parse_row(PAGES[0]["252"])
    assert f.fr24_id == "902ab1b16aaba9e204e9d32ab88665daa76b501dc2ccbbbf"
    assert (f.date, f.flight_number, f.from_iata, f.to_iata) == ("2026-11-23", "B6654", "DCA", "BOS")
    assert (f.from_icao, f.to_icao, f.from_fr24_name) == ("KDCA", "KBOS", "Washington / Washington National")
    assert (f.airline_icao, f.airline_name, f.aircraft_type, f.aircraft_name) == \
           ("JBU", "JetBlue Airways", "BCS3", "Bombardier CS300")
    assert (f.distance_mi, f.distance_km, f.dep_local, f.arr_local) == (399, 642, "09:50", "11:18")
    assert (f.registration, f.seat_type, f.seat_number, f.travel_class, f.reason) == \
           ("N3142J", "Window", "18F", "Economy", "Leisure")
    old = s.parse_row(PAGES[1]["251"])  # 2005 SAA flight: comma distance, blank seat
    assert (old.distance_mi, old.from_icao, old.to_icao, old.seat_type, old.seat_number) == (8449, "KATL", "FAJS", "", "")


def test_sync_lifecycle(monkeypatch=None):
    s._timezone_at = lambda lat, lon: TZ.get((lat, lon), "")
    with tempfile.TemporaryDirectory() as tmp:
        db = s.DB(f"sqlite:///{tmp}/t.sqlite3")

        r1 = s.sync(db, "x", fetch=fake_fetch_factory(ROWS), airport_source=airport_source)
        assert r1["bootstrap"] and r1["total"] == 6 and r1["new"] == 6

        r2 = s.sync(db, "x", fetch=fake_fetch_factory(ROWS), airport_source=airport_source)
        assert not r2["bootstrap"] and r2["events"] == []

        rows = copy.deepcopy(ROWS)
        rows[2][10] = rows[2][10].replace("18F", "19A")   # edit the newest flight's seat
        del rows[3]                                       # delete a 2005 flight
        r3 = s.sync(db, "x", fetch=fake_fetch_factory(rows), airport_source=airport_source)
        assert (r3["changed"], r3["removed"], r3["new"]) == (1, 1, 0)
        ev = db.rows("SELECT kind, summary, detail FROM events WHERE kind='changed'")[0]
        assert json.loads(ev["detail"])["seat_number"] == ["18F", "19A"]

        r4 = s.sync(db, "x", fetch=fake_fetch_factory(ROWS), airport_source=airport_source)
        assert r4["restored"] == 1 and r4["changed"] == 1

        ap = {r["code"]: r for r in db.rows("SELECT * FROM airports")}
        assert ap["JNB"]["country"] == "South Africa" and ap["JNB"]["tz"] == "Africa/Johannesburg"
        assert ap["ATL"]["source"] == "fr24" and ap["ATL"]["name"] == "Hartsfield-Jackson"

        flights = {f["fr24_id"]: f for f in s.load_flights(db)}
        nov = flights["902ab1b16aaba9e204e9d32ab88665daa76b501dc2ccbbbf"]
        assert (nov["duration_min"], nov["dep_utc"], nov["domestic_or_intl"]) == (88, "2026-11-23T14:50Z", "Domestic")
        plz = next(f for f in flights.values() if f["route"] == "JNB-PLZ")
        assert plz["duration_min"] == 155 and plz["from_lat"] == -26.1392

        fill_csv = Path(tmp) / "fills.csv"
        fill_csv.write_text("date,route,field,value,confidence,basis\n"
                            "2005-02-05,JNB-PLZ,seat_type,Window,low,test\n"
                            "2005-02-05,JNB-PLZ,class,Business,low,should not overwrite logged Economy\n")
        assert s.import_fills(db, str(fill_csv)) == 2
        assert s.import_fills(db, str(fill_csv)) == 0   # re-applying unchanged fills is a no-op
        plz = next(f for f in s.load_flights(db) if f["route"] == "JNB-PLZ")
        assert plz["seat_type"] == "Window" and plz["class"] == "Economy"
        assert plz["filled_fields"] == "seat_type [low]"

        paths = s.export(db, str(Path(tmp) / "out"), "x")
        assert all(p.exists() for p in paths)
        assert len(json.loads(paths[1].read_text())["flights"]) == 6
        events = json.loads(paths[2].read_text())["events"]
        assert {e["kind"] for e in events} == {"changed", "removed", "restored"}  # bootstrap imports hidden
        meta = json.loads(paths[3].read_text())
        assert meta["flight_count"] == 6 and meta["last_sync_ok_at"]


def test_partial_fetch_is_rejected():
    def broken(user):
        raw = fake_fetch_factory(ROWS)(user)
        raw["asc"].pop(next(iter(raw["asc"])))
        raw["desc"].pop(max(raw["desc"], key=int))
        return raw
    with tempfile.TemporaryDirectory() as tmp:
        db = s.DB(f"sqlite:///{tmp}/t.sqlite3")
        try:
            s.sync(db, "x", fetch=broken, airport_source=airport_source)
            raise AssertionError("partial fetch should fail")
        except s.FetchError:
            pass
        assert db.rows("SELECT status FROM sync_runs")[0]["status"] == "error"
        assert db.rows("SELECT COUNT(*) AS n FROM flights")[0]["n"] == 0


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
