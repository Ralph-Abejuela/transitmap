# Metro Manila rail map

A map of the three rail lines in Metro Manila that carry passengers today: LRT-1, LRT-2, and MRT-3. The map shows 51 stations. You can filter lines, search for a station, step from station to station with Previous and Next, and read station details. Each station lists the other lines within walking distance.

PNR Metro Commuter is not on this map. It stopped on 28 March 2024 for NSCR construction. Lines under construction are also not on this map.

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

- `pnpm test` runs the data tests and the property tests. The property tests use fast-check. They cover the stepping order, the transfer geometry, the search, and the retry of a location request.
- `pnpm build` type-checks the code and writes `dist/`.

## Refresh the line data

The repository stores the line geometry in `src/data/osm-network.json`. To fetch it again, run:

```sh
node scripts/fetch-network.ts
```

The script queries the Overpass API for three OpenStreetMap route relations.

| Line  | Relation id |
| ----- | ----------- |
| LRT-1 | 110418      |
| LRT-2 | 8000264     |
| MRT-3 | 109159      |

The script uses only the ways with a track role. It discards the ways with role `inactive`, `platform`, or `platform_exit_only`. It trims each line to its two terminal stations. Then it checks the result:

- The line has 25, 13, or 13 stations.
- The length is between the set limits.
- No straight jump is longer than 1200 m.
- No station is more than 250 m from the track.

If a check fails, the script stops. It writes no file, and the old file stays.

## Change the station details

`src/data/station-meta.json` holds the opening year and the structure of each station. It also records the source article for each line. Edit this file by hand. Use the station name from the line article. The map matches the OpenStreetMap name to this name. `scripts/fetch-network.ts` holds an alias table for three OpenStreetMap names that differ.

## Data sources

- Geometry: OpenStreetMap contributors, under the ODbL. The map shows the credit.
- Station details: the English Wikipedia articles for LRT Line 1, LRT Line 2, and MRT Line 3.
- Tiles: the standard OpenStreetMap tiles.

## How the app works

The app uses Effect UI, not React. A component holds a Model. Messages change the Model through `update`. The `view` draws the Model.

- `src/RailMap.ts` holds the component: the model, the messages, the update handlers, the view, the Leaflet mount, and the locate-me command.
- `src/Network.ts` decodes both data files with Effect Schema. It builds the line list, the station index and the transfers.
- `src/Navigation.ts` holds the decisions that need no browser: stepping, line visibility, search, and the selection rule.
- `src/Locate.ts` holds the browser location request, its retry, and the message for each error code.
- `src/main.ts` mounts the component into `#app`.

Leaflet is imperative, so it runs inside a mount. `Mount.makeStream("DrawRailMap", ...)` gives Leaflet the map node. The mount redraws on each args change. It sends a station click back to the app as a message. Effect UI owns the state, and Leaflet owns the drawing.

A selected station gets a larger circle, a white ring, and a label that stays on screen. The map moves to the station only when the station is off screen or the zoom is wide. A station that is already visible stays still.

## Transfers

A station lists another line when a station on that line is within 600 m. Each row gives the line, the straight-line distance, and one of two kinds:

- **Walkway link**: the two stations are joined by a walkway. There are three: Doroteo Jose and Recto, EDSA and Taft Avenue, and Araneta Center–Cubao on both lines.
- **Short walk, not joined**: the stations are separate, and passengers walk between them. There are two: Carriedo and Recto, and Baclaran and Taft Avenue.

Press a row to select that station. If its line is hidden, the map shows the line again.

600 m covers all five pairs and stops before the next one, Bambang and Recto, at 866 m.

## Locate me

The button asks the browser for a position. While the request runs, the button reads "Locating…" and cannot be pressed again. When the position arrives, the map draws an amber dot with the accuracy circle, and the panel names the nearest station and the distance to it.

When the request fails, the app reads the browser permission and names the cause:

- **Blocked.** The app says so at once and does not ask the browser for a position.
- **Waiting for permission.** The browser prompt has no answer yet. The app stops after 12 s and asks you to choose Allow.
- **Allowed, but no position.** The app asks you to check that location services are on.

A timeout is retried once with a longer limit. A pending permission is not retried, because a second request cannot make you answer the prompt.

## Deploy

`.github/workflows/deploy.yml` builds the app and publishes it to GitHub Pages on each push to `main`. To enable it, create the repository and push. Then set the Pages source to "GitHub Actions". `vite.config.ts` sets a relative base, so the build works under any path.

## Known limits

- The map is a static reference. It has no live train positions and no arrival times.
- A station dot on the map is not reachable with the keyboard. The search box and Previous and Next give a keyboard path to every station.
- A station dot is about 10 px wide, which is small for a thumb. On a phone, use the search box or Previous and Next.
- Walkway distances are straight-line distances, not walking distance.
- Opening years come from Wikipedia. A missing value shows as "Not recorded".
- The app reads the reduced-motion setting once, when the map starts.
