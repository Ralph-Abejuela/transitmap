# Metro Manila transit map and trip planner

A map of the transit that carries passengers in Metro Manila today. It shows 367 routes and 2592 stops from OpenStreetMap: rail, bus, jeepney, and ferry. Walk legs are computed. A trip planner returns up to three ways to travel between two points.

Explore mode has what the rail map had: mode filters with route counts, a stop search, a stop card with the routes that serve it, and Previous and Next to step along a route. Trip mode adds From and To points, up to five stops, a map pin for fine tuning, and three itineraries.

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

- `pnpm test` runs the property tests. They use fast-check and cover the wire format, the stop positions along a path, the planner, the place search, and the location retry.
- `pnpm build` type-checks the code and writes `dist/`.

## Refresh the data

The app reads two files that the repository stores. Both scripts cache their Overpass responses under `scripts/raw/`, so a second run makes no network call.

| File | What it holds | Script |
| --- | --- | --- |
| `public/network.json` | routes, stops, stop positions, rail facts | `node scripts/build-network.ts` |
| `public/places.json` | named places for the From and To search | `node scripts/build-places.ts` |

`node scripts/fetch-network.ts` writes the rail geometry to `src/data/osm-network.json` first. It takes the track ways only, trims each line to its terminals, and checks the station count, the length, and the distance of each station from the track. If a check fails, it writes no file. The rail metadata is in `src/data/station-meta.json`: the opening year and the structure of each station, from Wikipedia.

`scripts/build-network.ts` then collects every route in the metro box: `route=train`, `route=bus`, `route=share_taxi`, and `route=ferry`. It drops a relation that is under construction, has fewer than five stops, has no name and no ref, or keeps less than 60 percent of its stops in the box. It also drops a ferry that is not operated by the Pasig River Ferry Service. It clusters stops within 40 m, stores the distance of each stop along the unsimplified path in metres, and drops a stop more than 300 m off its alignment. The run prints an audit table to `docs/network-audit.md`.

The last full build made 367 routes and 2592 stops in 359 kB, from 35 cached Overpass responses. It dropped 489 relations, mostly for having fewer than five stops.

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
- `src/services/Network.ts` fetches and decodes the network once, builds the index, and caches it. `src/services/Places.ts` does the same for the gazetteer.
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

Cubao to Bonifacio Global City is 53 minutes over 13.3 km: walk 255 m, MRT-3 from Araneta Center–Cubao to Ayala (9.3 km), the BGC bus from Ayala Terminal to The Fort (3.3 km), walk 442 m. The other two itineraries ride the EDSA Carousel or a C-5 bus and take 67 and 73 minutes.

## Explore mode

A stop card lists the routes that serve the stop, its facts when OpenStreetMap or Wikipedia has them, and the stops within a 600 m walk. Press a route to make it the route that Previous and Next step along. Press a walk link to select that stop.

The map draws stops for rail, jeepney, and ferry, and draws every route of a mode that is switched on. Bus stops are found through the search, not by tapping the map, because 355 bus routes carry thousands of stops.

Rail stops that sit within 500 m of a stop on another rail line get a larger dot and a label that stays on screen. That marks the three walkway links: Doroteo Jose and Recto at 206 m, Araneta Center–Cubao at 298 m, and EDSA and Taft Avenue at 435 m.

## Trip mode

- Press **Choose from** or **Choose to** and search a place or a stop. Press **Map** to pick the point on the map instead.
- **Drag the map** with the crosshair on screen. The panel names the nearest place and the nearest stop with its distance. Press **Use this point** to take it.
- Press **Add a stop** to add up to five stops. Press the small cross on a chip to remove one.
- Press **Plan trip**. Three rows give the time, the distance, the boarding count, and the modes. Press a row to draw it on the map, and **Show legs** to open the legs.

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
- Walking legs are straight lines. There is no footpath network, so a walk through a building is possible.
- Nothing in the data says when a route runs. OpenStreetMap names one BGC route "Night Route" and the planner cannot know it should not be offered at noon.
- Jeepney coverage is thin: six routes, two of them electric tricycles tagged as jeepneys, and some in Cavite rather than the metro core.
- Fares are not modelled, so a trip has time and distance only.
- OpenStreetMap stop names are often missing, so some stops read "Unnamed stop". Some names repeat, because the same stop is mapped twice.
- Bus stops are not drawn as dots. Use the search.
- A stop dot on the map is not reachable with the keyboard. The search box and Previous and Next give a keyboard path to any stop on a route.
- A stop dot is about 10 px wide, which is small for a thumb.
- The app reads the reduced-motion setting once, when the map starts.
