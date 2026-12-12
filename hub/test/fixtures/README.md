# Test fixtures

- `map-88.json`: the key API's map of server 88 (`GET https://api.lastasylumtracker.com/v1/map/88?layers=cities,thieves,caravans`), trimmed and
  anonymized (made-up names, ids and tags, except the alliance tag `AP3X` of the mock's own alliance), 73 KB. What is real and what is not:
  - **Real, taken on 2026-12-12:** the envelope (`server`, `bounds`, `layers`), `cities` (the first 250 of 14'990 and every visitor: players whose
    `home_server` is not 88) and `alliances`. The `quota` is left out.
  - **Real numbers, assumed shape:** `thieves` (44) and `caravans` (the 13 of the highest tier and 20 others) were EMPTY on every server of the key API
    when this was made (their events were off), so they are the places, powers, levels and times of the old website map of 2026-12-10 (`GET
    https://lastasylumtracker.com/api/map?kid=88`, which answers 403 since), written in the fields the docs name (`leaves_at`, `found_by`,
    `quality_name`, `owner`, `from`, `to` ...). The shape of `found_by`, `owner`, `from` and `to` is an assumption (`_mock` in the file says so, and
    the readers in `src/tools/caravans/map.js` accept the plausible ones). Replace them with a real answer as soon as an event runs again.
  - Its clock is `scanned_at + age_sec`: nothing here depends on today's date. The thieves "disappear" in the 4 hours after it.
  - `test/thieves/fixture.test.js` runs the real format through `findThieves`, the three-hour rule and the Worker's route; `dev/mock-map.js` moves
    the whole file to the present for `npm run dev:mock`.
  - To take a new one: ask the key API for the layers (a Pro key; one request each, `X-API-Key` and a normal `User-Agent` header), trim `cities` the
    same way, make the names, ids and tags up, and replace the file; the numbers in `fixture.test.js` then change with it.
