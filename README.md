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

## Everyday use

| To… | Do this |
|---|---|
| Sync right now | Actions tab → *Sync flights and publish dashboard* → **Run workflow** |
| Get pinged about new flights | Settings → Secrets and variables → Actions → new secret `NOTIFY_WEBHOOK_URL` (Slack, Discord or ntfy URL) |
| Correct an inferred value | Edit `data/fill_log.csv`; the next run applies it |
| Change the schedule | Edit `cron` in `.github/workflows/sync.yml` |
| Tweak the dashboard | Edit `site/index.html`, `site/style.css` or `site/app.js`; pushing redeploys |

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
