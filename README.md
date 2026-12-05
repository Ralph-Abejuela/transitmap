# Metro Manila rail map

A map of the three rail lines in Metro Manila that carry passengers today: LRT-1, LRT-2, and MRT-3. The map shows 51 stations. You can filter lines, search for a station, and read station details.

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

- `pnpm test` runs the data tests.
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
- `src/Network.ts` decodes both data files with Effect Schema. It builds the line list, the station index, and the three interchange pairs.
- `src/main.ts` mounts the component into `#app`.

Leaflet is imperative, so it runs inside a mount. `Mount.makeStream("DrawRailMap", ...)` gives Leaflet the map node. The mount redraws on each args change. It sends a station click back to the app as a message. Effect UI owns the state, and Leaflet owns the drawing.

The map has three interchange pairs. Each pair is two separate stations with a walkway:

- Doroteo Jose (LRT-1) and Recto (LRT-2)
- EDSA (LRT-1) and Taft Avenue (MRT-3)
- Araneta Center–Cubao (LRT-2) and Araneta Center–Cubao (MRT-3)

## Deploy

`.github/workflows/deploy.yml` builds the app and publishes it to GitHub Pages on each push to `main`. To enable it, create the repository and push. Then set the Pages source to "GitHub Actions". `vite.config.ts` sets a relative base, so the build works under any path.

## Known limits

- The map is a static reference. It has no live train positions and no arrival times.
- A station dot on the map is not reachable with the keyboard. The search box gives a keyboard path to every station.
- Walkway distances are straight-line distances, not walking distance.
- Opening years come from Wikipedia. A missing value shows as "Not recorded".
