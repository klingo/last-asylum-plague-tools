# Test fixtures

- `map-88.json`: a real answer of the tracker's map, `GET https://lastasylumtracker.com/api/map?kid=88`, taken on 2026-12-10 (server 88 had
  44 thieves then; the event doesn't run on our own server all the time, so this is the data to test the Thieves Watch with).
  Trimmed to 64 KB from 1.4 MB: `cities` keeps its first 200 rows (`stats.cities` still has the real count) and `resources` is empty;
  the thieves, the caravans (`escorts`), the Mecha Cities, the alliances and the clock (`server_ms`) are complete. `_mock` says so
  in the file. It is used with the map's own clock (`findThieves(MAP)`), so no test depends on today's date: its thieves
  "disappear" in the 4 hours after `server_ms`.
  - `test/thieves/fixture.test.js` runs the real format through `findThieves`, the three-hour rule and the Worker's route.
  - To look at it in a test of your own: `JSON.parse(readFileSync(new URL('../fixtures/map-88.json', import.meta.url)))`, and let a
    mocked `fetch` answer `https://lastasylumtracker.com/api/map?kid=88` with it (see `fixture.test.js`).
  - To take a new one (the thieves change every few hours): fetch the URL above with a `User-Agent` header (a bare client gets a
    Cloudflare 403), trim it the same way and replace the file; the numbers in `fixture.test.js` then change with it.
