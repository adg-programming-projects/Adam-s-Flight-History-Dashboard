# Adam's flight history dashboard

A self-updating dashboard of every flight logged on
[myFlightradar24](https://my.flightradar24.com/AlphaDeltaGolf), hosted free on GitHub Pages.

**Live site:** https://adg-programming-projects.github.io/Adam-s-Flight-History-Dashboard/

## How it works

```
myFlightradar24 (public profile)
        │  every 6 hours, GitHub Actions runs fr24_sync.py
        ▼
data/fr24.sqlite3        ← flights, airports, change history (committed only when something changes)
        │  export
        ▼
site/data/*.json         ← built fresh on every run, never committed
        │
        ▼
GitHub Pages             ← site/index.html draws the map and charts in your browser
```

- **No password involved.** The sync reads the same public endpoint as the flight list's
  "fetch more" button, so the profile has to stay public.
- **Nothing is lost.** Edits are recorded field by field. Flights deleted on FR24 are only
  marked as removed. A run that fetches an incomplete list saves nothing.
- **Inferred values.** `data/fill_log.csv` holds gaps filled in from patterns in your log
  (aircraft types, flight numbers and so on). They show in italics on the dashboard, only
  where FR24 has a blank, and are never written back to FR24.
- **Quiet repo.** The database is committed only when flights change, plus once a month,
  because GitHub pauses scheduled workflows after 60 days with no repo activity.

## Dashboard features

- **Cross-filtering.** Click any bar, stacked segment, map route, airport, heatmap cell or
  "How you fly" block to filter the whole page. Filters show as chips under the toolbar; click
  a chip, or the same mark again, to clear it. Filters are saved in the URL, so a filtered view
  can be bookmarked.
- **Color by**: nothing, domestic/international, airline, aircraft, manufacturer, cabin, seat,
  reason, flight length or year. Each value keeps the same color as you filter. The 7 biggest
  values get their own color and the rest show as "Other". The map colors only the top 3,
  because more colors can't be told apart where routes overlap. Flight length and year use
  light-to-dark blue.
- **Charts:** route map, flights per year, distance over time, a year × month heatmap, routes
  and segments (each with an *either direction* / *each direction* switch), airlines,
  aircraft, airports, countries, month, weekday, departure hour, flight length, and
  domestic/cabin/seat/reason/manufacturer breakdowns. Every chart has a "Show data" table.
- **All metrics**: every metric below for the current filters. Click one to open it in
  SUPER METRIC MODE.

## SUPER METRIC MODE

`super.html` shows one huge metric at a time over a slowly spinning globe of your routes.
When a metric is about a specific flight or airport, the globe turns to it and a light
travels along that route. It's built to run all day on a wall tablet or smart display:
- The text drifts slightly with each metric, to prevent burn-in.
- The cursor hides after a few seconds.
- It asks the browser to keep the screen awake.
- It reloads your data every 30 minutes.

Open **https://adg-programming-projects.github.io/Adam-s-Flight-History-Dashboard/super.html** and add any of these options:

| Option | Example | Effect |
|---|---|---|
| `metric` | `?metric=distance` | Show one metric only |
| `metrics` | `?metrics=flights,airports,segments_combined` or `?metrics=all` | Your own playlist |
| `interval` | `?interval=20` | Seconds per metric (default 14, minimum 5) |
| `unit` | `?unit=km` | Kilometers |
| `year` | `?year=2025` | Count one year only |
| `theme` | `?theme=light` | Light background for bright rooms |
| `motion` | `?motion=off` | No spinning or count-up |

Tap the screen or press → to go to the next metric, ← to go back, and space to pause.
**Home Assistant:** add a *Webpage* card (or use the dashboard as a browser-mod/Fully Kiosk
screensaver URL) pointing at the `super.html` link above.

## Metrics

All 54 metrics come from `site/metrics.js`, which both pages share. Each one respects the
current filters and the miles/kilometers switch.

- A **route** is an origin and destination.
- A **segment** is a route plus an airline plus an aircraft type.
- The *each direction* versions treat origin and destination as distinct, so BOS→DCA and
  DCA→BOS count twice.
- The *either direction* versions count each airport pair once.
- Flights with no logged airline or aircraft can't form a segment and are left out of the
  segment counts.

| Volume | id | What it counts |
|---|---|---|
| Flights | `flights` | Flights logged |
| Domestic flights | `domestic` | Both airports in the same country |
| International flights | `international` | Airports in different countries |
| Flight numbers | `flight_numbers` | Distinct flight numbers flown |
| Flights per active year | `flights_per_year` | Average over years with at least one flight |

| Distance | id | What it counts |
|---|---|---|
| Distance flown | `distance` | Great-circle distance, as FR24 logs it |
| Average flight | `avg_distance` | Mean distance per flight |
| Longest flight | `longest_flight` | By distance |
| Shortest flight | `shortest_flight` | By distance, ignoring 0-distance returns |
| Times around the Earth | `around_earth` | Distance ÷ equatorial circumference |
| Of the way to the Moon | `to_moon` | Distance ÷ average Earth–Moon distance |
| Equator crossings | `equator_crossings` | Flights between the northern and southern hemispheres |

| Time | id | What it counts |
|---|---|---|
| Time in the air | `time_aloft` | Sum of gate-to-gate times; flights without times are skipped |
| Days in the air | `days_aloft` | Time in the air ÷ 24 hours |
| Average flight time | `avg_duration` | Mean of flights with logged times |
| Longest time aloft | `longest_duration` | Longest single flight by logged time |
| Average speed | `avg_speed` | Total distance ÷ total time, timed flights only |
| Overnight flights | `overnight` | Arrived on a later local date than departure |

| Places | id | What it counts |
|---|---|---|
| Airports | `airports` | Distinct airports visited |
| Countries | `countries` | Distinct countries of departure or arrival |
| Continents | `continents` | Distinct continents |
| Home airport | `top_airport` | Most departures plus arrivals |
| Farthest north | `northernmost` | Highest-latitude airport |
| Farthest south | `southernmost` | Lowest-latitude airport |
| Farthest east | `easternmost` | Highest-longitude airport |
| Farthest west | `westernmost` | Lowest-longitude airport |

| Routes & segments | id | What it counts |
|---|---|---|
| Routes, each direction | `routes_directional` | Distinct origin → destination pairs; BOS→DCA and DCA→BOS count separately |
| Routes, either direction | `routes_combined` | Distinct airport pairs; BOS→DCA and DCA→BOS count once |
| Segments, each direction | `segments_directional` | Distinct route + airline + aircraft type, with direction |
| Segments, either direction | `segments_combined` | Distinct airport pair + airline + aircraft type |
| Most-flown route | `top_route` | Airport pair, both directions |
| Most-flown segment | `top_segment` | Route + airline + aircraft, either direction |
| Routes flown 5+ times | `repeat_routes` | Airport pairs with at least five flights |

| Airlines & aircraft | id | What it counts |
|---|---|---|
| Airlines | `airlines` | Distinct airlines |
| Favorite airline | `top_airline` | Most flights |
| Aircraft types | `aircraft_types` | Distinct ICAO type codes |
| Most-flown aircraft | `top_aircraft` | Most flights by type |
| Manufacturers | `manufacturers` | Distinct aircraft makers |
| Individual planes | `tails` | Distinct registrations (tail numbers) logged |
| Planes flown twice or more | `repeat_tails` | Registrations seen on more than one flight |

| Seats & cabins | id | What it counts |
|---|---|---|
| Window seats | `window_share` | Share of flights with a logged seat type |
| Aisle seats | `aisle_share` | Share of flights with a logged seat type |
| Middle seats | `middle_seats` | Flights in a middle seat |
| Premium cabins | `premium_share` | Economy extra, Business or First |
| Business trips | `business_trips` | Flights with reason Business |

| Calendar | id | What it counts |
|---|---|---|
| Years flying | `years_flying` | From first to last flight year |
| Busiest year | `busiest_year` | Year with the most flights |
| Busiest month | `busiest_month` | Calendar month with the most flights, all years together |
| Busiest weekday | `busiest_weekday` | Day of the week with the most departures |
| Flights this year | `flights_this_year` | Flights dated in the current calendar year |
| Days since last flight | `days_since_last` | Days since the most recent flight up to today |
| Last flight | `last_flight` | Most recent flight up to today |
| First flight | `first_flight` | Earliest flight in the log |
| Upcoming flights | `upcoming` | Flights logged with a date after today |

## Everyday use

| To… | Do this |
|---|---|
| Sync right now | Actions tab → *Sync flights and publish dashboard* → **Run workflow** |
| Get pinged about new flights | Settings → Secrets and variables → Actions → new secret `NOTIFY_WEBHOOK_URL` (Slack, Discord or ntfy URL) |
| Correct an inferred value | Edit `data/fill_log.csv`; the next run applies it |
| Change the schedule | Edit `cron` in `.github/workflows/sync.yml` |
| Tweak the dashboard | Edit `site/index.html`, `site/style.css` or `site/app.js`; pushing redeploys |
| Add a metric | Add an entry to `METRICS` in `site/metrics.js`; it appears in the dashboard and SUPER METRIC MODE |

## Run it on your computer

```bash
pip install -r requirements.txt
python fr24_sync.py sync --db sqlite:///data/fr24.sqlite3 --fills data/fill_log.csv --out-dir site/data
python -m http.server --directory site 8000      # open http://localhost:8000
python -m pytest tests                           # offline tests (pip install pytest)
```

## If a run fails

- **"HTML page instead of JSON"**: either Flightradar24's Cloudflare protection blocked
  GitHub's servers, or the profile went private. The script already mimics a browser, and
  a later run often gets through. If failures continue, run the sync from your own computer
  (`python fr24_sync.py watch`) and push `data/fr24.sqlite3`, or set up a
  [self-hosted runner](https://docs.github.com/actions/hosting-your-own-runners) at home.
- **"expected N flights … got M"**: FR24 changed something mid-fetch. Nothing was saved,
  and the next run retries.
- **Mass-removal refusal**: if you really deleted lots of flights, run
  `python fr24_sync.py sync --allow-mass-removal` once.

Credits: airport data from [OurAirports](https://ourairports.com/data/), coastlines from
[Natural Earth](https://www.naturalearthdata.com/) via world-atlas, charts by
[d3](https://d3js.org) (bundled in `site/vendor`, ISC license).
