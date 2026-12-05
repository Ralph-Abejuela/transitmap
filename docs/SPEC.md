# Metro Manila transit: five modes and trip planning

This file records the decisions taken in the interview, the model that follows from
them, and the plan to build it. Read it before changing the domain.

## What changes

The app is a rail map. It becomes a transit map with five modes and a trip planner.
Rail stops being special. Everything is a route with stops and a mode.

## Decisions

| Question | Decision |
| --- | --- |
| Modes | All five: rail, bus, jeepney, ferry, walk. One adapter each. |
| Network data | Everything in service from OSM, filtered by script, then audited by hand. |
| Verification | Generate an audit table, read every survivor, report outliers. |
| Code shape | Effect services and Layers. Pure domain, I/O behind services. |
| Route UI | Trip mode and Explore mode in the sidebar. Trip card shows 3 itineraries. |
| Endpoints | Search a place, then fine-tune with a centre pin by moving the map. |
| Waypoints | Up to 5 optional stops, reordered to minimise total time. |
| Best route | Estimated time. Distances are measured, times are estimates. |
| Alternatives | Three genuinely different trips, not three versions of one. |
| Map default | Faint network, planned trip on top. |
| Place names | Committed OSM gazetteer, no runtime geocoding. |
| Data loading | One network file, fetched after first paint. |

## Domain

Pure data and pure functions. No fetch, no Leaflet, no Effect.

```ts
type ModeId = "rail" | "bus" | "jeepney" | "ferry" | "walk"
type RideMode = Exclude<ModeId, "walk">

interface Stop {
  readonly id: string
  readonly name: string
  readonly lat: number
  readonly lng: number
  readonly modes: ReadonlyArray<RideMode>
}

interface Route {
  readonly id: string
  readonly mode: RideMode
  readonly name: string
  readonly ref: string | null
  readonly operator: string | null
  readonly colour: string
  readonly path: ReadonlyArray<readonly [number, number]>
  readonly stops: ReadonlyArray<{ readonly stopId: string; readonly along: number }>
  readonly facts: RouteFacts | null
}

interface RouteFacts {
  readonly opened: number | null
  readonly structure: "elevated" | "underground" | "at-grade" | null
}

interface Point { readonly lat: number; readonly lng: number; readonly label: string }

interface Leg {
  readonly mode: ModeId
  readonly routeId: string | null
  readonly name: string
  readonly from: Point
  readonly to: Point
  readonly path: ReadonlyArray<readonly [number, number]>
  readonly metres: number
  readonly seconds: number
}

interface Itinerary {
  readonly legs: ReadonlyArray<Leg>
  readonly metres: number
  readonly seconds: number
  readonly boardings: number
  readonly order: ReadonlyArray<Point>
}
```

`facts` is rail metadata and stays optional. A bus stop has none and the UI shows no
facts rows for it. A second rail line is a route, not a new field on `Stop`.

## The adapter seam

A sixth mode is one file plus one line in the registry. Nothing else changes.

```ts
interface ModeAdapter {
  readonly id: RideMode
  readonly label: string
  readonly colour: string
  readonly speedKmh: number
  readonly boardWaitSeconds: number
  readonly dwellSeconds: number
  readonly wants: (relation: OsmRelation) => boolean
  readonly toRoute: (relation: OsmRelation, stops: StopIndex) => Route | null
}
```

| Mode | OSM source | Colour | Speed | Dwell | Board wait |
| --- | --- | --- | --- | --- | --- |
| rail | relations 110418, 8000264, 109159 | per line, unchanged | 30 km/h | 30 s | 4 min |
| bus | `route=bus` | `#c2410c` | 18 km/h | 25 s | 6 min |
| jeepney | `route=share_taxi`, plus `route=bus` named "jeepney" | `#ca8a04` | 15 km/h | 20 s | 3 min |
| ferry | `route=ferry`, operator Pasig River Ferry Service | `#0f766e` | 20 km/h | 90 s | 20 min |
| walk | none, computed | `#8a8f98` dashed | 4.5 km/h | 0 | 0 |

Every number in that table is an estimate. They live in one place so they can be
corrected without touching the planner.

## Services

| Service | Provides | Layer |
| --- | --- | --- |
| `Network` | routes, stops, stops on a route, routes at a stop, nearest stops to a point | `NetworkLive`: fetch `network.json` once, decode with Schema, build indices, cache in a Ref |
| `Gazetteer` | `search(query, limit)` over committed place names | `GazetteerLive`: fetch `places.json` once, cache |
| `Planner` | `plan(request)` returning up to three itineraries | `PlannerLive`: depends on `Network` |
| `Location` | one position fix, with a reason on failure | `LocationLive`: wraps the browser port already in `src/Locate.ts` |

The component holds view state only: tab, endpoints, waypoints, chosen itinerary,
enabled modes, theme, search text, located point.

## Planner

1. Snap each endpoint and waypoint to its 4 nearest stops within 1200 m. The walk
   leg from the exact point is part of the cost.
2. One Dijkstra per distinct point over states `(stop, route)`. Walking between
   stops counts when the walk is at most 600 m. Every boarding costs the mode's
   wait, every intermediate stop costs the mode's dwell.
3. Cost matrix between From, waypoints and To. Try every order that keeps From
   first and To last. Five waypoints is 120 permutations.
4. For the winning order, rerun Dijkstra three times, each time penalising routes
   already used, so the three itineraries ride different routes. Drop any itinerary
   whose ride sequence repeats one already shown.
5. A walk-only itinerary is offered only when the straight-line walk is 3 km or
   less, so it can win on time when it honestly would.

Estimated seconds come from the table above. Metres are measured along the drawn
path. The trip card labels the time as an estimate.

## Data pipeline

`scripts/fetch-network.ts` becomes a per-mode collector with retries and chunked
Overpass requests, raw responses cached under `scripts/raw/` (gitignored).

Filter, in this order:

1. Drop a relation that carries `construction`, `proposed`, `disused`, `abandoned`,
   `planned` or `razed`.
2. Drop a relation with fewer than 5 stop members.
3. Drop a relation with neither name nor ref.
4. Drop a ferry that is not operated by the Pasig River Ferry Service. This removes
   Manila to Coron and the 2GO multi port routes.
5. Drop a route with fewer than 60 percent of its stops inside the metro box
   `14.35,120.90,14.78,121.12`. That removes PITX to Lucena and similar.
6. Keep both directions as separate routes, because a northbound bus does not carry
   a southbound trip. Dedupe only for display and for alternatives, by family key.

Stop handling:

- A stop member is a node with role `stop`, `platform`, `stop_entry_only` or
  `stop_exit_only`.
- Name order: the node's own name, then the nearest named platform or station node
  within 60 m, then the route's `from` or `to` tag at a terminal, then
  "Unnamed stop".
- Cluster stops within 40 m into one `Stop`. Union find over the members.

Geometry:

- Join the relation's ways in order by shared node ids. Where the chain breaks,
  connect the ends with a straight segment and flag the route in the audit.
- Simplify with Douglas-Peucker at 20 m for the stored path only. On a 28 route
  sample, 20 m at 5 decimals keeps 16 percent of points (0.50 MB projected for 400
  routes); 30 m saves another 10 kB and was not worth the corner cutting.
- Project every stop onto the unsimplified path and store metres along it, not a
  vertex index. Two stops 40 m apart can share a simplified vertex, and the ride
  between them then measures zero metres. This was a real defect: 3485 of 8135 stop
  positions shared a vertex with another stop before the fix, 1 does now.
- Drop a stop whose projection sits more than 300 m off its route's alignment, and
  drop the route when fewer than two stops remain. Broken OSM way chains produce
  routes with 34 stops on a 6 point path.
- Round coordinates to 5 decimals, about 1.1 m.

Output `public/network.json`, with stops referenced by array index to keep it small,
plus `counts` so the app can report what it loaded. `scripts/build-places.ts` writes
`public/places.json` from OSM place nodes, malls, terminals, universities and
hospitals: 2061 named places in 161 kB, that is 679 districts, 304 stations and
terminals, and 1078 landmarks. A name shorter than three letters, or with fewer
than two letters in it, is dropped, because OSM carries district nodes named `386`
and `508`.

`docs/network-audit.md` is generated too: one row per kept route with mode, ref,
name, operator, stop count, kilometres, and flags for long routes, missing names
and geometry gaps. That file is what gets read to check the surviving routes.

## UI

Explore mode keeps what exists: mode chips with counts, search, stop card with
routes serving it, facts when known, and the Previous/Next stepper scoped to the
selected stop's route.

Trip mode adds: From and To fields fed by the gazetteer, up to five waypoint chips,
a centre pin for fine tuning (drag the map, the pin marks the point, the nearest
place and nearest stop update live), three itinerary rows with time, mode summary,
distance and boarding count, and expandable legs.

The map draws the enabled network faint, the chosen itinerary solid with its mode
colours, the trip's boarding and alighting stops as labelled dots, and the centre
pin while a point is being chosen. A rail stop gets a larger dot and a permanent
label when another rail line has a stop within 500 m, which marks the three
walkway links (206, 298 and 435 m) and leaves out Carriedo and Recto at 571 m and
Baclaran and Taft Avenue at 866 m. Bus stops are not drawn, because 355 bus routes
carry thousands of stops; the search reaches them.

## Honesty limits

- Walking legs are straight lines. There is no footpath network, so a walk through a
  building is possible. The README must say so.
- Times are estimates from one table.
- OSM stop names are often missing, so some stops will read "Unnamed stop".
- Ferry covers the Pasig River Ferry Service only.
- A route is assumed in service because nothing in OSM says it stopped.

## What the first full build showed

Built from 35 cached Overpass responses: 367 routes, 2592 stops, 359 kB.

| mode | routes | stop positions |
| --- | --- | --- |
| bus | 355 | 7819 |
| jeepney | 6 | 37 |
| ferry | 3 | 24 |
| rail | 3 | 51 |

2550 of 2561 used stops sit in one connected component, 99.6 percent. 489 relations
were dropped: 371 with fewer than 5 stops, 86 mostly outside the metro box, and 32
for the rest. 13 kept routes carry stops off their alignment, 92 carry geometry gaps
and 143 carry a gap over 2000 m.

Cubao to BGC is 52 minutes over 13.2 km: walk 220 m, MRT-3 Cubao to Ayala 9252 m,
BGC Bus NR Ayala Terminal to The Fort 3305 m, walk 410 m. Its two alternatives ride
the EDSA Carousel or a C-5 bus, and take 63 and 73 minutes.

Three things the data does not carry:

- Service hours. OSM names one BGC route "Night Route" and the planner cannot know
  it should not be offered at noon.
- Jeepney coverage. Six routes, two of them e-tricycles tagged as jeepneys, and some
  in Cavite rather than the metro core.
- Fares. Nothing in the model prices a trip, so every result is time and distance.

## Tests

Property tests with fast-check:

- Every leg's start matches the previous leg's end within 50 m.
- Metres is the sum of leg metres. Seconds follows the mode table.
- A disabled mode never appears in an itinerary.
- The From point is first and the To point is last in every order tried.
- Reordering never returns a slower total than the order as typed.
- No two itineraries share the same ride sequence.
- Search returns nothing for fewer than two characters.

Fixture test: Cubao `14.6195,121.0530` to BGC `14.5507,121.0507` returns at least
one itinerary with at least one ride leg, starting and ending within 1200 m of the
two points.

Browser check: 390x844 and 1440x900, light and dark, plan that same trip, open the
legs, confirm the route is drawn and the console is clean.

## Staged commits

1. Domain and adapters, rail only. Existing data reshaped, planner and services in
   place, tests green. The abstraction is proven by moving rail into an adapter.
2. Five modes from OSM: fetch script, network.json, places.json, audit table.
3. Trip mode: search, centre pin, waypoints, three itineraries, map drawing.
4. README and SPEC updated with measured numbers.

Stages 1 to 3 are done. What the app is wired to, as of the commit that follows:

- One data path. `src/RailMap.ts`, `src/Network.ts`, `src/Navigation.ts` and their
  tests are gone. `src/TransitMap.ts` and `src/MapView.ts` read `public/network.json`
  through the `Network` service and `public/places.json` through `Gazetteer`.
- Four commands, each a `Command.Service` with its own message: `LoadNetwork`,
  `PlanTrip`, `ResolvePin`, `Locate`. The component provides their Layers itself.
- The browser check proves the flow: Cubao to Bonifacio Global City returns 53, 67
  and 73 minutes; the legs read walk 255 m, MRT-3 9.3 km, BGC bus 3.3 km, walk
  442 m; the map frames the chosen itinerary; the console is clean at 1440x900 and
  390x844, in both themes. The map pin resolved "Santa Mesa" with the nearest stop
  316 m away.
- Two defects were found and fixed in this pass. Stop positions stored a vertex
  index, so 3485 of 8135 stop positions measured zero or a wrong distance between
  neighbouring stops; positions are metres along the path now, and 1 duplicate
  remains. Rail labels were permanent for every station that shared a name with a
  bus stop, so the map showed about 50 labels at zoom 11; the rule is another rail
  line within 500 m, which shows 6.

## Risks

- Network size. If `network.json` passes 2.5 MB, cut geometry precision first, then
  come back about splitting the file per mode.
- Overpass has returned 502, 406 and non-JSON bodies during this project. Raw
  responses are cached so a rerun does not start from zero.
- OSM bus data in Manila is uneven. The audit is the check, not a guarantee.
