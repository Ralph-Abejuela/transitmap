import { Command, Component } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Layer, Schema } from "effect"
import {
  coordinateLabel,
  nearestPlace,
  placeOfEntry,
  placeOfStop,
  searchPlaces
} from "./domain/places.ts"
import type { GazetteerEntry } from "./domain/places.ts"
import { metresBetween } from "./domain/geo.ts"
import { riderModes, routeLabel } from "./domain/model.ts"
import { MODES, RIDE_MODES } from "./domain/modes.ts"
import type { ModeId, RideMode } from "./domain/modes.ts"
import { MAX_WAYPOINTS, planTrip } from "./domain/planner.ts"
import {
  nearestStopAt,
  nearestStops,
  routesAtStop,
  searchStops,
  SNAP_METRES,
  stepAlong,
  stopPosition,
  walkLinksOf
} from "./domain/network.ts"
import {
  GazetteerEntrySchema,
  ItinerarySchema,
  LegSchema,
  ModeIdSchema,
  PlaceSchema,
  RideModeSchema,
  RouteSchema,
  StopSchema,
  ThemeSchema
} from "./domain/schema.ts"
import type { Theme } from "./domain/schema.ts"
import { browserPort, locate, zoomForAccuracy } from "./Locate.ts"
import { DrawTransitMap } from "./MapView.ts"
import { PinSchema, RoleSchema, TabSchema, TransitMessage } from "./messages.ts"
import type { Pin } from "./messages.ts"
import { Footpath, withFootpaths } from "./services/Footpath.ts"
import { Network, NetworkSource } from "./services/Network.ts"
import { Gazetteer } from "./services/Places.ts"

type Stop = typeof StopSchema.Type
type Route = typeof RouteSchema.Type
type Place = typeof PlaceSchema.Type
type Itinerary = typeof ItinerarySchema.Type
type Leg = typeof LegSchema.Type

const NETWORK_URL = new URL("network.json", document.baseURI).href
const PLACES_URL = new URL("places.json", document.baseURI).href
const FOOT_ROUTER = "https://routing.openstreetmap.de/routed-foot/route/v1/foot"

const Located = Schema.Struct({
  lat: Schema.Number,
  lng: Schema.Number,
  accuracy: Schema.Number
})

const Viewpoint = Schema.Struct({
  lat: Schema.Number,
  lng: Schema.Number,
  zoom: Schema.Number
})

const Model = Schema.Struct({
  stops: Schema.Array(StopSchema),
  routes: Schema.Array(RouteSchema),
  places: Schema.Array(GazetteerEntrySchema),
  loaded: Schema.Literals(["loading", "ready", "failed"]),
  failure: Schema.NullOr(Schema.String),
  hiddenModes: Schema.Array(RideModeSchema),
  theme: ThemeSchema,
  tab: TabSchema,
  selected: Schema.NullOr(Schema.String),
  stepRoute: Schema.NullOr(Schema.String),
  search: Schema.String,
  editing: Schema.NullOr(RoleSchema),
  from: Schema.NullOr(PlaceSchema),
  to: Schema.NullOr(PlaceSchema),
  waypoints: Schema.Array(PlaceSchema),
  picking: Schema.NullOr(RoleSchema),
  pin: Schema.NullOr(PinSchema),
  itineraries: Schema.Array(ItinerarySchema),
  notes: Schema.Array(Schema.String),
  chosen: Schema.NullOr(Schema.Number),
  openLegs: Schema.NullOr(Schema.Number),
  planFailure: Schema.NullOr(Schema.String),
  view: Schema.NullOr(Viewpoint),
  located: Schema.NullOr(Located),
  locating: Schema.Boolean,
  notice: Schema.NullOr(Schema.String),
  routeLimit: Schema.Number
})

type Model = typeof Model.Type

interface PlanArgs {
  readonly from: Place
  readonly to: Place
  readonly waypoints: ReadonlyArray<Place>
  readonly modes: ReadonlyArray<ModeId>
}

interface PinArgs {
  readonly lat: number
  readonly lng: number
}

export class LoadNetwork extends Command.Service<LoadNetwork>()("rail/LoadNetwork", {
  success: TransitMessage
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const network = yield* Network
      const gazetteer = yield* Gazetteer
      return () =>
        Effect.gen(function* () {
          const places = yield* gazetteer.load
          const loaded = yield* network.load
          if (!loaded.ok) return TransitMessage.FailedLoad({ reason: loaded.reason })
          return TransitMessage.LoadedNetwork({
            stops: loaded.index.stops,
            routes: loaded.index.routes,
            places
          })
        })
    })
  )
}

export class PlanTrip extends Command.Service<PlanTrip>()("rail/PlanTrip", {
  args: {
    from: PlaceSchema,
    to: PlaceSchema,
    waypoints: Schema.Array(PlaceSchema),
    modes: Schema.Array(ModeIdSchema)
  },
  success: TransitMessage
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const network = yield* Network
      const footpath = yield* Footpath
      return (request: PlanArgs) =>
        Effect.gen(function* () {
          const loaded = yield* network.load
          if (!loaded.ok) return TransitMessage.FailedPlan({ reason: loaded.reason })
          const result = planTrip(loaded.index, request)
          const itineraries = yield* Effect.forEach(
            result.itineraries,
            (itinerary) => withFootpaths(footpath, itinerary),
            { concurrency: 2 }
          )
          return TransitMessage.SucceededPlan({
            itineraries,
            notes: result.notes
          })
        })
    })
  )
}

export class ResolvePin extends Command.Service<ResolvePin>()("rail/ResolvePin", {
  args: { lat: Schema.Number, lng: Schema.Number },
  success: TransitMessage
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const network = yield* Network
      const gazetteer = yield* Gazetteer
      return ({ lat, lng }: PinArgs) =>
        Effect.gen(function* () {
          const places = yield* gazetteer.load
          const loaded = yield* network.load
          const place = nearestPlace(places, lat, lng, 2500)
          const nearest = loaded.ok ? nearestStops(loaded.index, lat, lng, SNAP_METRES, 1)[0] : undefined
          const stop =
            nearest === undefined || !loaded.ok
              ? null
              : loaded.index.stopById.get(nearest.stopId) ?? null
          return TransitMessage.ResolvedPin({
            lat,
            lng,
            label: place === null ? coordinateLabel(lat, lng) : place.entry.name,
            stopId: stop === null ? null : stop.id,
            stopName: stop === null ? null : stop.name,
            stopMetres: nearest === undefined ? null : nearest.metres
          })
        })
    })
  )
}

export class Locate extends Command.Service<Locate>()("rail/Locate", {
  success: TransitMessage
}) {
  static readonly layer = this.toLayer(
    Effect.sync(() => () =>
      locate(browserPort).pipe(
        Effect.map((outcome) =>
          outcome.ok
            ? TransitMessage.SucceededLocate({
                lat: outcome.lat,
                lng: outcome.lng,
                accuracy: outcome.accuracy
              })
            : TransitMessage.FailedLocate({ message: outcome.message })
        )
      )
    )
  )
}

const aria = (value: boolean): "true" | "false" => (value ? "true" : "false")

const minutes = (seconds: number): string => `${Math.max(1, Math.round(seconds / 60))} min`

const km = (metres: number): string =>
  metres >= 1000 ? `${(metres / 1000).toFixed(1)} km` : `${Math.round(metres)} m`

const plural = (count_: number, one: string, many: string): string =>
  `${count(count_)} ${count_ === 1 ? one : many}`

const count = (value: number): string => value.toLocaleString("en-US")

const RAIL_LINK_METRES = 500
const ROUTE_PAGE = 40

const railInterchanges = (
  stops: ReadonlyMap<string, Stop>,
  lines: ReadonlyArray<ReadonlyArray<string>>
): ReadonlySet<string> => {
  const points = lines.map((line) =>
    line.flatMap((id) => {
      const stop = stops.get(id)
      return stop === undefined ? [] : [{ id, lat: stop.lat, lng: stop.lng }]
    })
  )
  const found = new Set<string>()
  for (let a = 0; a < points.length; a++) {
    for (let b = a + 1; b < points.length; b++) {
      for (const one of points[a]) {
        for (const other of points[b]) {
          if (metresBetween(one.lat, one.lng, other.lat, other.lng) > RAIL_LINK_METRES) continue
          found.add(one.id)
          found.add(other.id)
        }
      }
    }
  }
  return found
}

const nextTheme = (theme: Theme): Theme => (theme === "light" ? "dark" : "light")

const subtitleFor = (model: Model, visibleCount: number): string => {
  if (model.loaded === "ready") {
    return `${plural(visibleCount, "route", "routes")} · ${plural(
      model.stops.length,
      "stop",
      "stops"
    )} on the map`
  }
  if (model.loaded === "loading") return "Loading the network…"
  return "The network did not load."
}

const flatPath = (path: ReadonlyArray<readonly [number, number]>): ReadonlyArray<number> => {
  const flat: Array<number> = []
  for (const point of path) flat.push(point[0], point[1])
  return flat
}

const legColour = (leg: Leg, routes: ReadonlyMap<string, Route>): string => {
  if (leg.routeId === null) return MODES.walk.colour
  return routes.get(leg.routeId)?.colour ?? MODES[leg.mode].colour
}

const modeSummary = (itinerary: Itinerary): string => {
  const labels = riderModes(itinerary).map((mode) => MODES[mode].label)
  return labels.length === 0 ? "Walk" : labels.join(" · ")
}

interface Derived {
  readonly stopById: ReadonlyMap<string, Stop>
  readonly routeById: ReadonlyMap<string, Route>
}

const derive = (model: Model): Derived => {
  const stopById = new Map(model.stops.map((stop) => [stop.id, stop]))
  const routeById = new Map(model.routes.map((route) => [route.id, route]))
  return { stopById, routeById }
}

const railRank = (
  derived: Derived,
  link: { readonly stopId: string }
): number => {
  const other = derived.stopById.get(link.stopId)
  return other !== undefined && other.modes.includes("rail") ? 0 : 1
}

const counts = (routes: ReadonlyArray<Route>): ReadonlyMap<RideMode, number> => {
  const table = new Map<RideMode, number>()
  for (const route of routes) table.set(route.mode, (table.get(route.mode) ?? 0) + 1)
  return table
}

const distinctRoutes = (routes: ReadonlyArray<Route>): ReadonlyArray<Route> => {
  const seen = new Set<string>()
  return routes.filter((route) => {
    const key = `${route.ref ?? ""}|${route.name}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

const TransitDef = Html.component({
  name: "TransitMap",
  model: Model,
  message: TransitMessage
})

const ModeChips = TransitDef.fragment((h, model: Model, table: ReadonlyMap<RideMode, number>) =>
  h.ul
    .class("modes")
    .children(
      RIDE_MODES.map((mode) => {
        const on = !model.hiddenModes.includes(mode)
        return h.li.children(
          h.button
            .class("mode-button")
            .attr("aria-pressed", aria(on))
            .on("click", TransitMessage.ToggledMode({ mode }))
            .children(
              h.span
                .class("mode-swatch")
                .style({ backgroundColor: MODES[mode].colour })
                .children(""),
              h.span.class("mode-name").children(MODES[mode].label),
              h.span.class("mode-count").children(plural(table.get(mode) ?? 0, "route", "routes"))
            )
        )
      })
    )
)

const Stepper = TransitDef.fragment(
  (h, route: Route | null, stopId: string | null) => {
    const position = route === null || stopId === null ? null : stopPosition(route, stopId)
    const total = route === null ? 0 : route.stops.length
    return h.div
      .class("stepper")
      .children(
        h.button
          .class("step")
          .disabled(position === null || position === 0)
          .on("click", TransitMessage.SteppedStop({ delta: -1 }))
          .children("Previous"),
        h.p
          .class("step-count")
          .children(
            position === null || route === null
              ? "No route to step along"
              : `${position + 1} of ${total} · ${routeLabel(route)}`
          ),
        h.button
          .class("step")
          .disabled(position === null || position >= total - 1)
          .on("click", TransitMessage.SteppedStop({ delta: 1 }))
          .children("Next")
      )
  }
)

const WalkLinks = TransitDef.fragment(
  (
    h,
    derived: Derived,
    links: ReadonlyArray<{ readonly stopId: string; readonly metres: number }>
  ) => {
    if (links.length === 0) return []
    return h.section
      .class("walk-links")
      .children(
        h.h3.children("Walk links"),
        h.ul.children(
          links.map((link) => {
            const other = derived.stopById.get(link.stopId)
            if (other === undefined) return null
            return h.li.children(
              h.button
                .class("walk-link")
                .on("click", TransitMessage.ClickedStop({ id: other.id }))
                .children(
                  h.span.class("walk-name").children(other.name),
                  h.span
                    .class("walk-meta")
                    .children(
                      `${Math.round(link.metres)} m · ${other.modes
                        .map((mode) => MODES[mode].label)
                        .join(" · ")}`
                    )
                )
            )
          })
        )
      )
  }
)

const StopCard = TransitDef.fragment(
  (
    h,
    model: Model,
    derived: Derived,
    stop: Stop,
    serving: ReadonlyArray<Route>,
    stepRoute: Route | null,
    links: ReadonlyArray<{ readonly stopId: string; readonly metres: number }>
  ) =>
    h.section
      .class("detail")
      .children(
        Stepper(h, stepRoute, stop.id),
        h.div
          .class("detail-body")
          .attr("aria-live", "polite")
          .children(
            h.div
              .class("detail-head")
              .children(
                h.h2.children(stop.name),
                h.button
                  .class("icon-button")
                  .attr("aria-label", "Close stop details")
                  .on("click", TransitMessage.RequestedClearSelection())
                  .children("Close")
              ),
            h.p
              .class("detail-modes")
              .children(stop.modes.map((mode) => MODES[mode].label).join(" · ")),
            stop.facts.length > 0 &&
              h.dl
                .class("facts")
                .children(
                  stop.facts.map((fact) =>
                    h.div.children(h.dt.children(fact.label), h.dd.children(fact.value))
                  )
                ),
            h.section
              .class("served")
              .children(
                h.h3.children(plural(serving.length, "Route", "Routes")),
                h.ul
                  .class("route-list")
                  .children(
                    serving.map((route) =>
                      h.li.children(
                        h.button
                          .class("route-row", route.id === model.stepRoute && "is-stepping")
                          .attr("aria-current", aria(route.id === model.stepRoute))
                          .on("click", TransitMessage.ChoseRoute({ routeId: route.id }))
                          .children(
                            h.span
                              .class("route-swatch")
                              .style({ backgroundColor: route.colour })
                              .children(""),
                            h.span.class("route-name").children(routeLabel(route)),
                            h.span.class("route-mode").children(MODES[route.mode].label),
                            h.span
                              .class("route-meta")
                              .children(plural(route.stops.length, "stop", "stops"))
                          )
                      )
                    )
                  )
              ),
            WalkLinks(h, derived, links)
          )
      )
)

const SearchResults = TransitDef.fragment((h, model: Model) => {
  const query = model.search.trim()
  if (query.length === 0) return []
  if (query.length < 2) return h.p.class("hint").children("Keep typing to search.")
  const matches = searchStops(model.stops, query, 8)
  if (matches.length === 0) return h.p.class("hint").children(`No stop matches “${query}”.`)
  return h.ul.class("results").children(
    matches.map((stop) =>
      h.li.children(
        h.button
          .class("result")
          .attr("aria-current", aria(stop.id === model.selected))
          .on("click", TransitMessage.ClickedStop({ id: stop.id }))
          .children(
            h.span.class("result-name").children(stop.name),
            h.span
              .class("result-modes")
              .children(stop.modes.map((mode) => MODES[mode].label).join(" · "))
          )
      )
    )
  )
})

const EndpointResults = TransitDef.fragment((h, model: Model, role: "from" | "to" | "waypoint") => {
  const query = model.search.trim()
  if (query.length === 0) {
    return h.p.class("hint").children("Search a place or a stop, or pick the point on the map.")
  }
  if (query.length < 2) return h.p.class("hint").children("Keep typing to search.")
  const places = searchPlaces(model.places, query, 4)
  const stops = searchStops(model.stops, query, 4)
  if (places.length === 0 && stops.length === 0) {
    return h.p.class("hint").children(`Nothing matches “${query}”.`)
  }
  return h.ul.class("results").children(
    places
      .map((entry: GazetteerEntry) =>
        h.li.children(
          h.button
            .class("result")
            .on("click", TransitMessage.ChosePlace({ role, place: placeOfEntry(entry) }))
            .children(
              h.span.class("result-name").children(entry.name),
              h.span.class("result-kind").children(entry.kind)
            )
        )
      )
      .concat(
        stops.map((stop) =>
          h.li.children(
            h.button
              .class("result")
              .on("click", TransitMessage.ChosePlace({ role, place: placeOfStop(stop) }))
              .children(
                h.span.class("result-name").children(stop.name),
                h.span
                  .class("result-kind")
                  .children(stop.modes.map((mode) => MODES[mode].label).join(" · "))
              )
          )
        )
      )
  )
})

const ENDPOINT_TITLE: Readonly<Record<"from" | "to" | "waypoint", string>> = {
  from: "From",
  to: "To",
  waypoint: "Stop"
}

const SEARCH_LABEL: Readonly<Record<"from" | "to" | "waypoint", string>> = {
  from: "Find a start point",
  to: "Find a destination",
  waypoint: "Find a stop"
}

const EndpointRow = TransitDef.fragment(
  (h, model: Model, role: "from" | "to" | "waypoint", place: Place | null) => {
    const title = ENDPOINT_TITLE[role]
    const lower = title.toLowerCase()
    const editing = model.editing === role
    const body =
      place === null
        ? h.div
            .class("endpoint-empty-row")
            .children(
              h.button
                .class("endpoint-empty")
                .on("click", TransitMessage.StartedEditing({ role }))
                .children(`Choose ${lower}`),
              h.button
                .class("icon-button")
                .attr("aria-label", `Pick the ${lower} on the map`)
                .on("click", TransitMessage.StartedPicking({ role }))
                .children("Map")
            )
        : h.div
            .class("endpoint-set")
            .children(
              h.span.class("endpoint-name").children(place.label),
              h.button
                .class("icon-button")
                .attr("aria-label", `Type another ${lower}`)
                .on("click", TransitMessage.StartedEditing({ role }))
                .children("Change"),
              h.button
                .class("icon-button")
                .attr("aria-label", `Pick the ${lower} on the map`)
                .on("click", TransitMessage.StartedPicking({ role }))
                .children("Map"),
              role !== "waypoint" &&
                h.button
                  .class("icon-button")
                  .attr("aria-label", `Clear ${lower}`)
                  .on("click", TransitMessage.ClearedPlace({ role }))
                  .children("Clear")
            )
    return h.div.class("endpoint", editing && "is-editing").children(
      h.p.class("field-label").children(title),
      body,
      editing && EndpointResults(h, model, role)
    )
  }
)

const WaypointChips = TransitDef.fragment((h, model: Model) =>
  model.waypoints.length === 0
    ? []
    : h.ul
        .class("chips")
        .children(
          model.waypoints.map((place, index) =>
            h.li.children(
              h.span.class("chip-name").children(place.label),
              h.button
                .class("chip-remove")
                .attr("aria-label", `Remove ${place.label}`)
                .on("click", TransitMessage.RemovedWaypoint({ index }))
                .children("×")
            )
          )
        )
)

const PinPanel = TransitDef.fragment((h, model: Model, pin: Pin | null) => {
  const role = model.picking
  if (role === null) return []
  const title = ENDPOINT_TITLE[role]
  return h.section
    .class("pin")
    .children(
      h.h3.children(`${title} on the map`),
      h.p.class("hint").children("Drag the map. The crosshair marks the point."),
      pin === null || pin.label.length === 0
        ? h.p.class("pin-waiting").children("Finding the nearest place…")
        : h.div
            .class("pin-body")
            .children(
              h.p.class("pin-place").children(pin.label),
              h.p
                .class("pin-stop")
                .children(
                  pin.stopName === null || pin.stopMetres === null
                    ? `No stop within ${SNAP_METRES} m.`
                    : `Nearest stop: ${pin.stopName} · ${Math.round(pin.stopMetres)} m`
                ),
              h.div
                .class("pin-actions")
                .children(
                  h.button
                    .class("action")
                    .on("click", TransitMessage.ConfirmedPin())
                    .children("Use this point"),
                  h.button
                    .class("action")
                    .on("click", TransitMessage.CancelledPicking())
                    .children("Cancel")
                )
            )
    )
})

const LegRow = TransitDef.fragment((h, leg: Leg, routes: ReadonlyMap<string, Route>) => {
  const route = leg.routeId === null ? null : routes.get(leg.routeId) ?? null
  const label = route === null ? "Walk" : routeLabel(route)
  const name =
    route === null || label.toLowerCase().includes(MODES[route.mode].label.toLowerCase())
      ? label
      : `${MODES[route.mode].label} · ${label}`
  return h.li
    .class("leg")
    .children(
      h.span
        .class("leg-swatch")
        .style({ backgroundColor: legColour(leg, routes) })
        .children(""),
      h.div
        .class("leg-body")
        .children(
          h.p.class("leg-name").children(name),
          h.p.class("leg-ends").children(`${leg.from.label} → ${leg.to.label}`),
          h.p
            .class("leg-meta")
            .children(`${km(leg.metres)} · ${minutes(leg.seconds)} · estimate`)
        )
    )
})

const ItineraryRow = TransitDef.fragment(
  (h, model: Model, itinerary: Itinerary, index: number, routes: ReadonlyMap<string, Route>) => {
    const chosen = model.chosen === index
    const open = model.openLegs === index
    return h.li
      .class("itinerary", chosen && "is-chosen")
      .children(
        h.button
          .class("itinerary-head")
          .attr("aria-pressed", aria(chosen))
          .on("click", TransitMessage.ChoseItinerary({ index }))
          .children(
            h.span.class("itinerary-time").children(minutes(itinerary.seconds)),
            h.span
              .class("itinerary-meta")
              .children(
                `${km(itinerary.metres)} · ${plural(itinerary.boardings, "boarding", "boardings")}`
              ),
            h.span.class("itinerary-modes").children(modeSummary(itinerary))
          ),
        h.button
          .class("legs-toggle")
          .attr("aria-expanded", aria(open))
          .on("click", TransitMessage.ToggledLegs({ index }))
          .children(open ? "Hide legs" : "Show legs"),
        open && h.ol.class("legs").children(itinerary.legs.map((leg) => LegRow(h, leg, routes)))
      )
  }
)

const TripPanel = TransitDef.fragment((h, model: Model, derived: Derived) => {
  const ready = model.from !== null && model.to !== null
  return h.section
    .class("trip")
    .children(
      EndpointRow(h, model, "from", model.from),
      EndpointRow(h, model, "to", model.to),
      WaypointChips(h, model),
      model.waypoints.length < MAX_WAYPOINTS &&
        h.button
          .class("action")
          .disabled(model.editing === "waypoint")
          .on("click", TransitMessage.StartedEditing({ role: "waypoint" }))
          .children(`Add a stop (up to ${MAX_WAYPOINTS})`),
      h.div
        .class("actions")
        .children(
          h.button
            .class("action primary")
            .disabled(!ready)
            .attr("aria-busy", aria(h.isRunning(PlanTrip)))
            .on("click", TransitMessage.RequestedPlan())
            .children(h.isRunning(PlanTrip) ? "Planning…" : "Plan trip")
        ),
      !ready && h.p.class("hint").children("Choose a From and a To point to plan a trip."),
      PinPanel(h, model, model.pin),
      model.planFailure !== null && h.p.class("notice").children(model.planFailure),
      model.notes.length > 0 &&
        h.ul.class("notes").children(model.notes.map((note) => h.li.children(note))),
      model.itineraries.length === 0
        ? []
        : h.ol
            .class("itineraries")
            .children(
              model.itineraries.map((itinerary, index) =>
                ItineraryRow(h, model, itinerary, index, derived.routeById)
              )
            ),
      h.p
        .class("hint")
        .children(
          "Times are estimates from a per-mode speed table. Walking legs follow OpenStreetMap footpaths when the walking router answers."
        )
    )
})

const LocationStatus = TransitDef.fragment(
  (h, model: Model, located: { lat: number; lng: number; accuracy: number } | null) => {
    if (located === null && model.notice === null) return []
    const nearest = located === null ? null : nearestStopAt(model.stops, located.lat, located.lng)
    return h.div
      .class("status")
      .attr("aria-live", "polite")
      .children(
        model.notice !== null && h.p.class("notice").children(model.notice),
        located !== null &&
          nearest !== null &&
          h.p
            .class("located")
            .children(
              "You are here. ",
              h.button
                .class("inline-button")
                .on("click", TransitMessage.ClickedStop({ id: nearest.stop.id }))
                .children(nearest.stop.name),
              ` is ${Math.round(nearest.metres)} m away.`
            )
      )
  }
)

const ExplorePanel = TransitDef.fragment((h, model: Model, derived: Derived) => {
  const selected = model.selected === null ? null : derived.stopById.get(model.selected) ?? null
  const serving = selected === null ? [] : distinctRoutes(routesAtStop(model.routes, selected.id))
  const stepRoute = model.stepRoute === null ? null : derived.routeById.get(model.stepRoute) ?? null
  const links =
    selected === null
      ? []
      : walkLinksOf(model.stops, selected)
          .slice()
          .sort((a, b) => railRank(derived, a) - railRank(derived, b) || a.metres - b.metres)
          .slice(0, 6)
  return h.section
    .class("stations")
    .children(
      h.div
        .class("search")
        .children(
          h.label
            .class("field-label")
            .attr("for", "stop-search")
            .children("Find a stop"),
          h.input
            .class("search-input")
            .attr("id", "stop-search")
            .attr("type", "search")
            .attr("placeholder", "Recto, Cubao, Taft…")
            .attr("autocomplete", "off")
            .value(model.search)
            .on("input", ({ value }) => TransitMessage.UpdatedSearch({ value }))
        ),
      SearchResults(h, model),
      h.h2.class("section-title").children("Stop"),
      selected === null
        ? h.div
            .class("empty")
            .children(
              Stepper(h, null, null),
              h.p
                .class("hint")
                .children(
                  "Pick a stop on the map, in the search or with Previous and Next to see its routes and walk links."
                )
            )
        : StopCard(h, model, derived, selected, serving, stepRoute, links)
    )
})

const TripTab = TransitDef.fragment((h, model: Model, derived: Derived) => {
  const editing = model.editing
  return h.section
    .class("trip-tab")
    .children(
      editing === null
        ? []
        : h.div
            .class("search")
            .children(
              h.label
                .class("field-label")
                .attr("for", "place-search")
                .children(SEARCH_LABEL[editing]),
              h.input
                .class("search-input")
                .attr("id", "place-search")
                .attr("type", "search")
                .attr("placeholder", "Cubao, BGC, Ayala…")
                .attr("autocomplete", "off")
                .value(model.search)
                .on("input", ({ value }) => TransitMessage.UpdatedSearch({ value }))
            ),
      TripPanel(h, model, derived)
    )
})

const RouteRow = TransitDef.fragment((h, route: Route) =>
  h.li.children(
    h.button
      .class("route-row")
      .on("click", TransitMessage.ChoseRoute({ routeId: route.id }))
      .children(
        h.span.class("route-swatch").style({ backgroundColor: route.colour }).children(""),
        h.span.class("route-row-name").children(routeLabel(route)),
        h.span
          .class("route-row-meta")
          .children(`${MODES[route.mode].label} · ${plural(route.stops.length, "stop", "stops")}`)
      )
  )
)

const routeSorts = (a: Route, b: Route): number =>
  RIDE_MODES.indexOf(a.mode) - RIDE_MODES.indexOf(b.mode) || routeLabel(a).localeCompare(routeLabel(b))

const routeMatches = (route: Route, needle: string): boolean => {
  if (needle.length === 0) return true
  const text = `${route.ref ?? ""} ${route.name} ${route.operator ?? ""}`.toLowerCase()
  return text.includes(needle)
}

const RoutesPanel = TransitDef.fragment((h, model: Model) => {
  const needle = model.search.trim().toLowerCase()
  const routes = distinctRoutes(
    model.routes
      .filter((route) => !model.hiddenModes.includes(route.mode))
      .filter((route) => routeMatches(route, needle))
  )
    .slice()
    .sort(routeSorts)
  const shown = routes.slice(0, model.routeLimit)
  const rest = routes.length - shown.length
  return h.section
    .class("stations")
    .children(
      h.div
        .class("search")
        .children(
          h.label.class("field-label").attr("for", "route-search").children("Find a route"),
          h.input
            .class("search-input")
            .attr("id", "route-search")
            .attr("type", "search")
            .attr("placeholder", "Carousel, Guadalupe, 280…")
            .attr("autocomplete", "off")
            .value(model.search)
            .on("input", ({ value }) => TransitMessage.UpdatedSearch({ value }))
        ),
      h.h2.class("section-title").children(`All routes (${count(routes.length)})`),
      routes.length === 0
        ? h.p.class("hint").children("No route matches that search with the modes you have on.")
        : h.ol.class("route-list").children(shown.map((route) => RouteRow(h, route))),
      rest > 0 &&
        h.button
          .class("action")
          .on("click", TransitMessage.ShowedMoreRoutes())
          .children(`Show ${count(Math.min(ROUTE_PAGE, rest))} more`)
    )
})

const PanelFor = TransitDef.fragment((h, model: Model, derived: Derived) => {
  if (model.tab === "trip") return TripTab(h, model, derived)
  if (model.tab === "routes") return RoutesPanel(h, model)
  return ExplorePanel(h, model, derived)
})

const Layers = Layer.mergeAll(
  LoadNetwork.layer,
  PlanTrip.layer,
  ResolvePin.layer,
  Locate.layer
).pipe(
  Layer.provide(
    Layer.mergeAll(
      Network.layer.pipe(Layer.provide(NetworkSource.fromUrl(NETWORK_URL))),
      Gazetteer.fromUrl(PLACES_URL),
      Footpath.fromUrl(FOOT_ROUTER)
    )
  )
)

export const TransitMap = TransitDef.make({
  init: ($) =>
    $.set({
      stops: [],
      routes: [],
      places: [],
      loaded: "loading",
      failure: null,
      hiddenModes: [],
      theme: "light",
      tab: "explore",
      selected: null,
      stepRoute: null,
      search: "",
      editing: null,
      from: null,
      to: null,
      waypoints: [],
      picking: null,
      pin: null,
      itineraries: [],
      notes: [],
      chosen: null,
      openLegs: null,
      planFailure: null,
      view: null,
      located: null,
      locating: false,
      notice: null,
      routeLimit: ROUTE_PAGE
    }).run(LoadNetwork.make()),
  update: {
    LoadedNetwork: ($, { stops, routes, places }) =>
      $.evolve({ stops, routes, places, loaded: "ready", failure: null }),
    FailedLoad: ($, { reason }) => $.evolve({ loaded: "failed", failure: reason }),
    RequestedLoad: ($) => $.evolve({ loaded: "loading", failure: null }).run(LoadNetwork.make()),
    ToggledMode: ($, { mode }) =>
      $.evolve({
        hiddenModes: $.model.hiddenModes.includes(mode)
          ? $.model.hiddenModes.filter((entry) => entry !== mode)
          : [...$.model.hiddenModes, mode],
        itineraries: [],
        notes: [],
        chosen: null,
        openLegs: null
      }),
    ToggledTheme: ($) => $.evolve({ theme: nextTheme($.model.theme) }),
    SwitchedTab: ($, { tab }) =>
      $.evolve({ tab, editing: null, search: "", routeLimit: ROUTE_PAGE }),
    ClickedStop: ($, { id }) => {
      const stop = $.model.stops.find((entry) => entry.id === id) ?? null
      const route = $.model.routes.find((entry) =>
        entry.stops.some((stop_) => stop_.stopId === id)
      )
      const hiddenModes =
        stop === null
          ? $.model.hiddenModes
          : $.model.hiddenModes.filter((mode) => !stop.modes.includes(mode))
      return $.evolve({
        selected: id,
        stepRoute: route?.id ?? null,
        hiddenModes
      })
    },
    SteppedStop: ($, { delta }) => {
      const selected = $.model.selected
      const route =
        $.model.stepRoute === null
          ? null
          : $.model.routes.find((entry) => entry.id === $.model.stepRoute) ?? null
      if (route === null || selected === null) return $.model
      const next = stepAlong(route, selected, delta < 0 ? -1 : 1)
      return next === null || next === selected ? $.model : $.evolve({ selected: next })
    },
    ChoseRoute: ($, { routeId }) => {
      const route = $.model.routes.find((entry) => entry.id === routeId)
      if (route === undefined) return $.model
      const onRoute =
        $.model.selected !== null &&
        route.stops.some((stop) => stop.stopId === $.model.selected)
      const first = route.stops[0]
      if (onRoute || first === undefined) return $.evolve({ stepRoute: routeId, tab: "explore" })
      const byId = new Map($.model.stops.map((stop) => [stop.id, stop]))
      const head = byId.get(first.stopId)
      const lastStop = route.stops[route.stops.length - 1]
      const tail = lastStop === undefined ? undefined : byId.get(lastStop.stopId)
      const view =
        head === undefined || tail === undefined
          ? undefined
          : { lat: (head.lat + tail.lat) / 2, lng: (head.lng + tail.lng) / 2, zoom: 13 }
      return $.evolve({
        stepRoute: routeId,
        selected: first.stopId,
        tab: "explore",
        ...(view === undefined ? {} : { view })
      })
    },
    ShowedMoreRoutes: ($) => $.evolve({ routeLimit: $.model.routeLimit + ROUTE_PAGE }),
    RequestedClearSelection: ($) => $.evolve({ selected: null, stepRoute: null }),
    UpdatedSearch: ($, { value }) => $.evolve({ search: value, routeLimit: ROUTE_PAGE }),
    StartedEditing: ($, { role }) => $.evolve({ editing: role, search: "", picking: null }),
    CancelledEditing: ($) => $.evolve({ editing: null, search: "" }),
    ChosePlace: ($, { role, place }) => {
      const cleared = {
        editing: null,
        search: "",
        itineraries: [] as Array<Itinerary>,
        notes: [] as Array<string>,
        chosen: null,
        openLegs: null,
        planFailure: null
      }
      if (role === "from") return $.evolve({ ...cleared, from: place })
      if (role === "to") return $.evolve({ ...cleared, to: place })
      if ($.model.waypoints.length >= MAX_WAYPOINTS) return $.evolve(cleared)
      return $.evolve({ ...cleared, waypoints: [...$.model.waypoints, place] })
    },
    ClearedPlace: ($, { role }) => {
      const cleared = {
        itineraries: [] as Array<Itinerary>,
        notes: [] as Array<string>,
        chosen: null,
        openLegs: null,
        planFailure: null
      }
      if (role === "waypoint") return $.evolve(cleared)
      return $.evolve({ ...cleared, ...(role === "from" ? { from: null } : { to: null }) })
    },
    RemovedWaypoint: ($, { index }) =>
      $.evolve({
        waypoints: $.model.waypoints.filter((_, position) => position !== index),
        itineraries: [],
        notes: [],
        chosen: null,
        openLegs: null
      }),
    StartedPicking: ($, { role }) =>
      $.evolve({ picking: role, pin: null, editing: null, search: "" }),
    CancelledPicking: ($) => $.evolve({ picking: null, pin: null }),
    MovedPin: ($, { lat, lng }) =>
      $.evolve({
        pin: { lat, lng, label: "", stopId: null, stopName: null, stopMetres: null }
      }).run(ResolvePin.make({ lat, lng })),
    ResolvedPin: ($, { lat, lng, label, stopId, stopName, stopMetres }) => {
      const pin = $.model.pin
      if (pin === null || pin.lat !== lat || pin.lng !== lng) return $.model
      return $.evolve({ pin: { lat, lng, label, stopId, stopName, stopMetres } })
    },
    ConfirmedPin: ($) => {
      const pin = $.model.pin
      const role = $.model.picking
      if (pin === null || role === null || pin.label.length === 0) return $.model
      const place: Place = {
        label: pin.label,
        lat: pin.lat,
        lng: pin.lng,
        stopId: pin.stopId
      }
      const cleared = {
        picking: null as null,
        pin: null as null,
        itineraries: [] as Array<Itinerary>,
        notes: [] as Array<string>,
        chosen: null,
        openLegs: null,
        planFailure: null
      }
      if (role === "from") return $.evolve({ ...cleared, from: place })
      if (role === "to") return $.evolve({ ...cleared, to: place })
      if ($.model.waypoints.length >= MAX_WAYPOINTS) return $.evolve(cleared)
      return $.evolve({ ...cleared, waypoints: [...$.model.waypoints, place] })
    },
    RequestedPlan: ($) => {
      const from = $.model.from
      const to = $.model.to
      if (from === null || to === null) return $.model
      const modes: Array<ModeId> = [
        ...RIDE_MODES.filter((mode) => !$.model.hiddenModes.includes(mode)),
        "walk"
      ]
      return $.evolve({
        itineraries: [],
        notes: [],
        chosen: null,
        openLegs: null,
        planFailure: null
      }).run(
        PlanTrip.make({ from, to, waypoints: $.model.waypoints, modes })
      )
    },
    SucceededPlan: ($, { itineraries, notes }) =>
      $.evolve({
        itineraries,
        notes,
        chosen: itineraries.length > 0 ? 0 : null,
        openLegs: null,
        planFailure: null
      }),
    FailedPlan: ($, { reason }) =>
      $.evolve({ planFailure: `Could not plan that trip: ${reason}`, itineraries: [], notes: [] }),
    ChoseItinerary: ($, { index }) => $.evolve({ chosen: index }),
    ToggledLegs: ($, { index }) =>
      $.evolve({ openLegs: $.model.openLegs === index ? null : index }),
    RequestedLocate: ($) => $.evolve({ locating: true, notice: null }).run(Locate.make()),
    SucceededLocate: ($, { lat, lng, accuracy }) =>
      $.evolve({
        located: { lat, lng, accuracy },
        locating: false,
        notice: null,
        view: { lat, lng, zoom: zoomForAccuracy(accuracy) }
      }),
    FailedLocate: ($, { message }) =>
      $.evolve({ locating: false, notice: `Could not read your location: ${message}` })
  },
  view: (h, model) => {
    const derived = derive(model)
    const allRoutes = distinctRoutes(model.routes)
    const table = counts(allRoutes)
    const visible = allRoutes.filter((route) => !model.hiddenModes.includes(route.mode))
    const selected = model.selected === null ? null : derived.stopById.get(model.selected) ?? null
    const selectedRoute = selected === null ? null : routesAtStop(model.routes, selected.id)[0] ?? null
    const itinerary = model.chosen === null ? null : model.itineraries[model.chosen] ?? null

    const interchange = railInterchanges(
      derived.stopById,
      visible
        .filter((route) => route.mode === "rail")
        .map((route) => route.stops.map((stop) => stop.stopId))
    )

    const dots = new Map<
      string,
      {
        id: string | null
        name: string
        lat: number
        lng: number
        colour: string
        interchange: boolean
      }
    >()
    for (const route of visible) {
      if (route.mode === "bus" || route.mode === "jeepney") continue
      for (const routeStop of route.stops) {
        if (dots.has(routeStop.stopId)) continue
        const stop = derived.stopById.get(routeStop.stopId)
        if (stop === undefined) continue
        dots.set(stop.id, {
          id: stop.id,
          name: stop.name,
          lat: stop.lat,
          lng: stop.lng,
          colour: route.colour,
          interchange: interchange.has(stop.id)
        })
      }
    }

    const seenStops = new Set<string>()
    const legs =
      itinerary === null
        ? []
        : itinerary.legs.map((leg, index) => {
            const colour = legColour(leg, derived.routeById)
            return {
              key: `${index}:${leg.routeId ?? "walk"}:${Math.round(leg.metres)}`,
              colour,
              walk: leg.mode === "walk",
              path: flatPath(leg.path),
              stops: [leg.from, leg.to].flatMap((place) => {
                if (place.stopId === null || seenStops.has(place.stopId)) return []
                seenStops.add(place.stopId)
                return [
                  {
                    id: place.stopId,
                    name: place.label,
                    lat: place.lat,
                    lng: place.lng,
                    colour,
                    interchange: false
                  }
                ]
              })
            }
          })

    const pin =
      model.pin === null
        ? null
        : {
            lat: model.pin.lat,
            lng: model.pin.lng,
            label: model.pin.label.length === 0 ? "Trip point" : model.pin.label
          }

    return h.div
      .class("shell")
      .attr("data-theme", model.theme)
      .children(
        h.div.class("map").onMount(
          DrawTransitMap({
            theme: model.theme,
            routes: visible.map((route) => ({
              id: route.id,
              mode: route.mode,
              colour: route.colour,
              path: flatPath(route.path)
            })),
            stops: [...dots.values()],
            legs,
            selected:
              selected === null
                ? null
                : {
                    id: selected.id,
                    name: selected.name,
                    lat: selected.lat,
                    lng: selected.lng,
                    colour: selectedRoute?.colour ?? "#14161a",
                    interchange: interchange.has(selected.id)
                  },
            located: model.located,
            pin,
            picking: model.picking !== null,
            view: model.view
          })
        ),
        h.aside
          .class("panel")
          .children(
            h.header
              .class("brand")
              .children(
                h.h1.children("Metro Manila transit"),
                h.p
                  .class("subtitle")
                  .children(
                    subtitleFor(model, visible.length)
                  )
              ),
            model.loaded === "failed" &&
              h.div
                .class("notice-block")
                .children(
                  h.p.class("notice").children(model.failure ?? "Unknown failure."),
                  h.button
                    .class("action")
                    .on("click", TransitMessage.RequestedLoad())
                    .children("Try again")
                ),
            h.div
              .class("tabs")
              .children(
                h.button
                  .class("tab")
                  .attr("aria-pressed", aria(model.tab === "explore"))
                  .on("click", TransitMessage.SwitchedTab({ tab: "explore" }))
                  .children("Explore"),
                h.button
                  .class("tab")
                  .attr("aria-pressed", aria(model.tab === "trip"))
                  .on("click", TransitMessage.SwitchedTab({ tab: "trip" }))
                  .children("Trip"),
                h.button
                  .class("tab")
                  .attr("aria-pressed", aria(model.tab === "routes"))
                  .on("click", TransitMessage.SwitchedTab({ tab: "routes" }))
                  .children("Routes")
              ),
            ModeChips(h, model, table),
            model.loaded === "ready" && PanelFor(h, model, derived),
            h.div
              .class("actions")
              .children(
                h.button
                  .class("action")
                  .on("click", TransitMessage.ToggledTheme())
                  .children(model.theme === "light" ? "Dark map" : "Light map"),
                h.button
                  .class("action")
                  .disabled(model.locating)
                  .attr("aria-busy", aria(model.locating))
                  .on("click", TransitMessage.RequestedLocate())
                  .children(model.locating ? "Locating…" : "Locate me")
              ),
            LocationStatus(h, model, model.located),
            h.footer
              .class("sources")
              .children(
                "Network from OpenStreetMap. Rail facts from Wikipedia. Walking legs come from OpenStreetMap's foot router; nearby-stop links stay straight-line and capped at 600 m."
              )
          )
      )
  }
}).pipe(Component.provide(Layers))
