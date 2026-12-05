# Metro Manila transit map and trip planner

A map of the transit that carries passengers in and around Metro Manila. It shows 354 routes and 3195 stops from OpenStreetMap: rail, bus, jeepney, and ferry. Walking legs follow OpenStreetMap footpaths. A trip planner returns up to three ways to travel between two points.

Explore mode has what the rail map had: mode filters with route counts, a stop search, a stop card with the routes that serve it, and Previous and Next to step along a route. Trip mode adds From and To points, up to five stops, a map pin for fine tuning, and three itineraries. Routes mode lists every route in the network and draws the one you press.

PNR Metro Commuter is not on this map. It stopped on 28 March 2024 for NSCR construction. Routes under construction are also not on this map.

## Requirements

- Node 24 or later
- pnpm 12 or later

## Run the app

1. Install the dependencies.

   ```sh
   pnpm install
   ```

2. Start the development server.

   ```sh
   pnpm dev
   ```

3. Open <http://localhost:5173>.

## Test and build

- `pnpm test` runs the property tests. They use fast-check and cover the wire format, the stop positions along a path, the planner, the place search, the walking router decoder, and the location retry.
- `pnpm build` type-checks the code and writes `dist/`.

## Refresh the data

The app reads two files that the repository stores. Both scripts cache their Overpass responses under `scripts/raw/`, so a second run makes no network call.

| File | What it holds | Script |
| --- | --- | --- |
| `public/network.json` | routes, stops, stop positions, rail facts | `node scripts/build-network.ts` |
| `public/places.json` | named places for the From and To search | `node scripts/build-places.ts` |

`node scripts/fetch-network.ts` writes the rail geometry to `src/data/osm-network.json` first. It takes the track ways only, trims each line to its terminals, and checks the station count, the length, and the distance of each station from the track. If a check fails, it writes no file. The rail metadata is in `src/data/station-meta.json`: the opening year and the structure of each station, from Wikipedia.

`scripts/build-network.ts` then collects every public transport route in the coverage box, which reaches from Malolos and San Jose del Monte in the north to Calamba and Los Baños in the south, and from Naic and Ternate in the west to Tanay in the east. It reads `route=bus`, `route=share_taxi`, and `route=ferry`. A relation comes in when it is not under construction, carries at least three stops, and keeps at least 60 percent of those stops in the box. A ferry must be run by the Pasig River Ferry Service. A route whose geometry jumps more than 3 km between two nodes is dropped, because the distance across that hole would be fiction.

A route relation tagged `route=bus` counts as a jeepney when it carries `bus=share_taxi` or names a jeepney operator. That is how OpenStreetMap mappers in the Philippines tag most jeepneys, and it is why the app lists 181 jeepney routes where the first build found six.

Two relations that run the same stops in opposite directions fold into one route that runs both ways. Every other route whose two ends are more than 400 m apart is offered in both directions too, even when only one relation exists, because a route that starts at one terminal and ends at another runs back again. A loop that returns to its own first stop stays one-way.

The build clusters stops within 40 m, stores the distance of each stop along the unsimplified path in metres, and drops a stop more than 300 m off its alignment. The run prints an audit table to `docs/network-audit.md`.

The last full build made 521 route relations and 3195 stops in 522 kB. The app shows 354 routes, because a route and its twin direction share a name and a ref. It dropped 434 relations: 339 for having fewer than three stops, 67 for sitting mostly outside the box, 22 for having fewer than two stops on their own alignment, 4 ferries for the wrong operator, and 2 for a hole in the geometry.

## Data sources

- Routes, stops, and place names: OpenStreetMap contributors, under the ODbL. The map shows the credit.
- Rail station details: the English Wikipedia articles for LRT Line 1, LRT Line 2, and MRT Line 3.
- Tiles: the standard OpenStreetMap tiles.

## How the app works

The app uses Effect UI, not React. A component holds a Model. Messages change the Model through `update`. The `view` draws the Model. The domain is pure TypeScript. I/O sits behind Effect services.

- `src/TransitMap.ts` holds the component: the model, the commands that load the network, plan a trip, and resolve a map pin, the update handlers, and the panel.
- `src/MapView.ts` holds the Leaflet mount. It draws the network, the trip, the selected stop, the map pin, and the location dot. It sends stop clicks and map moves back as messages.
- `src/messages.ts` holds the message Schema that the component and the mount share.
- `src/domain/schema.ts` holds the Schemas for every value that crosses the Model: stops, routes, places, legs, itineraries.
- `src/domain/network.ts` holds the index and the functions over it: routes at a stop, the position of a stop in a route, stepping, walk links, nearest stop, and search.
- `src/domain/planner.ts` holds the trip planner.
- `src/domain/places.ts` holds the place search and the nearest place.
- `src/domain/modes.ts` holds one entry per mode: label, colour, speed, dwell, and boarding wait. A new mode is one entry here plus one adapter in `scripts/adapters.ts`.
- `src/services/Network.ts` fetches and decodes the network once, builds the index, and caches it. `src/services/Places.ts` does the same for the gazetteer. `src/services/Footpath.ts` asks the walking router for one leg at a time and caches each answer by rounded coordinates.
- `src/Locate.ts` holds the browser location request, its retry, and the message for each error code.
- `src/main.ts` mounts the component into `#app`.

There are three explicit state machines, each a named union:

- The load: `loading`, `ready`, `failed`.
- The trip point: the role being edited, `from`, `to`, or `waypoint`, and whether the map pin is picking.
- The location request: pending, succeeded, failed, with a reason for each failure.

## Modes and estimates

| Mode | Colour | Speed | Boarding wait |
| --- | --- | --- | --- |
| Rail | per line | 30 km/h | 4 min |
| Bus | `#c2410c` | 18 km/h | 6 min |
| Jeepney | `#ca8a04` | 15 km/h | 3 min |
| Ferry | `#0f766e` | 20 km/h | 20 min |
| Walk | grey | 4.5 km/h | none |

Every number in that table is an estimate. They live in `src/domain/modes.ts` so they can be corrected without touching the planner. Distances are measured along the drawn path; times come from this table.

## The planner

1. It snaps each point to its four nearest stops within 1200 m. The walk from the exact point counts towards the total.
2. It runs Dijkstra over states of stop and route. Walking between stops counts when the walk is at most 600 m. Each boarding costs the mode's wait, and each stop costs its dwell.
3. With stops in the trip, it tries every order that keeps From first and To last.
4. It runs again three times, each time penalising the routes already used, so the three itineraries ride different routes. It drops any itinerary that repeats a ride sequence.
5. It offers a walk-only trip only when the straight-line walk is 3 km or less.
6. Once it has the itineraries, it asks the walking router for the path of every walking leg and re-times that leg with the router's distance and duration. The order of the three options still comes from straight-line walks, because that is the only version every option can be compared on without a hundred requests.

Boni to Market! Market! is 31 minutes over 5.2 km: MRT-3 from Boni to Guadalupe (751 m), jeepney 280 from Guadalupe Jeepney Terminal to Market Market (4.1 km), then a 342 m walk through Bonifacio Global City. The walk follows the streets, which a straight line from the stop would not.

## Explore mode

A stop card lists the routes that serve the stop, its facts when OpenStreetMap or Wikipedia has them, and the stops within a 600 m walk. Press a route to make it the route that Previous and Next step along. Press a walk link to select that stop.

The map draws stops for rail, jeepney, and ferry, and draws every route of a mode that is switched on. Bus stops are found through the search, not by tapping the map, because 355 bus routes carry thousands of stops.

Rail stops that sit within 500 m of a stop on another rail line get a larger dot and a label that stays on screen. That marks the three walkway links: Doroteo Jose and Recto at 206 m, Araneta Center–Cubao at 298 m, and EDSA and Taft Avenue at 435 m.

## Trip mode

- Press **Choose from** or **Choose to** and search a place or a stop. Press **Map** to pick the point on the map instead.
- **Drag the map** with the crosshair on screen. The panel names the nearest place and the nearest stop with its distance. Press **Use this point** to take it.
- Press **Add a stop** to add up to five stops. Press the small cross on a chip to remove one.
- Press **Plan trip**. Three rows give the time, the distance, the boarding count, and the modes. Press a row to draw it on the map, and **Show legs** to open the legs.

## Routes mode

Press **Routes** to list every route the mode filters leave on: rail first, then bus, jeepney, and ferry, with the names in order inside each mode. The box above the list searches a ref, a name, or an operator. Press a row to select the route and to move the map to the middle of the line. Forty rows show at a time, and **Show more** adds forty.

The list holds 354 routes: 3 rail, 168 bus, 181 jeepney, and 2 ferry. A route that runs both ways appears once. Two relations that carry the same ref and name in opposite directions are one entry, and so are the two directions of a route that shares its stops.

## Locate me

The button asks the browser for a position. While the request runs, the button reads "Locating…" and cannot be pressed again. When the position arrives, the map draws an amber dot with the accuracy circle, and the panel names the nearest stop and the distance to it.

When the request fails, the app reads the browser permission and names the cause:

- **Blocked.** The app says so at once and does not ask the browser for a position.
- **Waiting for permission.** The browser prompt has no answer yet. The app stops after 12 s and asks you to choose Allow.
- **Allowed, but no position.** The app asks you to check that location services are on.

A timeout is retried once with a longer limit. A pending permission is not retried, because a second request cannot make you answer the prompt.

## Deploy

`.github/workflows/deploy.yml` builds the app and publishes it to GitHub Pages on each push to `main`. `vite.config.ts` sets a relative base, so the build works under any path.

## Known limits

- Times are estimates from one table. Nothing here knows a timetable.
- Walking legs come from the foot router run by FOSSGIS at `routing.openstreetmap.de`. When that service is down, slow, or rate-limits the page, the leg falls back to a straight line and the app keeps the flat estimate.
- The nearby-stop distances in a stop card are still straight lines, capped at 600 m. Only the walking legs of a trip go through the router.
- A route with only one relation in OpenStreetMap is offered in both directions. Where the real service runs one way, the reverse ride is a guess.
- Nothing in the data says when a route runs. OpenStreetMap names one BGC route "Night Route" and the planner cannot know it should not be offered at noon.
- Jeepney coverage is as good as the mapping. 181 jeepney routes beats the six this app showed before, but a barangay route that nobody has mapped stays invisible, and OpenStreetMap still tags some jeepneys as plain buses.
- A few long-distance coaches reach the edges of the box, so a route can be 100 km long with three stops on it.
- Fares are not modelled, so a trip has time and distance only.
- OpenStreetMap stop names are often missing, so some stops read "Unnamed stop". Some names repeat, because the same stop is mapped twice.
- Bus and jeepney stops are not drawn as dots. Use the search, or pick the route in Routes mode. A dot on the map is a rail or ferry stop.
- A stop dot on the map is not reachable with the keyboard. The search box and Previous and Next give a keyboard path to any stop on a route.
- A stop dot is about 10 px wide, which is small for a thumb.
- The app reads the reduced-motion setting once, when the map starts.
