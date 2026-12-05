import { Mount } from "@effect/ui"
import { Effect, Queue, Schema, Stream } from "effect"
import * as L from "leaflet"
import "leaflet/dist/leaflet.css"
import type { RideMode } from "./domain/modes.ts"
import { ThemeSchema, TransitMessage } from "./messages.ts"
import type { Theme } from "./domain/schema.ts"

const DrawnStop = Schema.Struct({
  id: Schema.NullOr(Schema.String),
  name: Schema.String,
  lat: Schema.Number,
  lng: Schema.Number,
  colour: Schema.String,
  interchange: Schema.Boolean
})

const DrawnRoute = Schema.Struct({
  id: Schema.String,
  mode: Schema.Literals(["rail", "bus", "jeepney", "ferry"]),
  colour: Schema.String,
  path: Schema.Array(Schema.Number)
})

const DrawnLeg = Schema.Struct({
  key: Schema.String,
  colour: Schema.String,
  walk: Schema.Boolean,
  path: Schema.Array(Schema.Number),
  stops: Schema.Array(DrawnStop)
})

const Viewpoint = Schema.Struct({
  lat: Schema.Number,
  lng: Schema.Number,
  zoom: Schema.Number
})

const Located = Schema.Struct({
  lat: Schema.Number,
  lng: Schema.Number,
  accuracy: Schema.Number
})

const PinPoint = Schema.Struct({
  lat: Schema.Number,
  lng: Schema.Number,
  label: Schema.String
})

const MapArgs = Schema.Struct({
  theme: ThemeSchema,
  routes: Schema.Array(DrawnRoute),
  stops: Schema.Array(DrawnStop),
  legs: Schema.Array(DrawnLeg),
  selected: Schema.NullOr(DrawnStop),
  located: Schema.NullOr(Located),
  pin: Schema.NullOr(PinPoint),
  picking: Schema.Boolean,
  view: Schema.NullOr(Viewpoint)
})

type MapArgs = typeof MapArgs.Type

const TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png"

const ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'

const START: L.LatLngTuple = [14.6, 121.02]
const START_ZOOM = 11
const LABEL_ZOOM = 14
const FOCUS_ZOOM = 14
const SELECTION_PANE = "selection"
const LOCATE_COLOUR = "#d97706"

const STYLE: Record<RideMode, { readonly weight: number; readonly opacity: number }> = {
  rail: { weight: 3, opacity: 0.95 },
  ferry: { weight: 2.5, opacity: 0.75 },
  jeepney: { weight: 2, opacity: 0.55 },
  bus: { weight: 1.2, opacity: 0.32 }
}

const haloFor = (theme: Theme): string => (theme === "dark" ? "#0b0f14" : "#ffffff")

const inkFor = (theme: Theme): string => (theme === "dark" ? "#e9ecef" : "#14161a")

const pointsOf = (flat: ReadonlyArray<number>): Array<L.LatLngTuple> => {
  const points: Array<L.LatLngTuple> = []
  for (let position = 0; position + 1 < flat.length; position += 2) {
    points.push([flat[position], flat[position + 1]])
  }
  return points
}

const drawNetwork = (
  map: L.Map,
  group: L.LayerGroup,
  args: MapArgs,
  emit: (message: typeof TransitMessage.Type) => void
) => {
  group.clearLayers()
  const halo = haloFor(args.theme)
  const labelled = map.getZoom() >= LABEL_ZOOM
  for (const route of args.routes) {
    const points = pointsOf(route.path)
    if (points.length < 2) continue
    const style = STYLE[route.mode]
    if (route.mode === "rail") {
      L.polyline(points, { color: halo, weight: style.weight + 3, opacity: 1, lineCap: "round" })
        .addTo(group)
    }
    L.polyline(points, {
      color: route.colour,
      weight: style.weight,
      opacity: style.opacity,
      lineCap: "round"
    }).addTo(group)
  }
  for (const stop of args.stops) {
    const marker = L.circleMarker([stop.lat, stop.lng], {
      radius: stop.interchange ? 6 : 4,
      color: halo,
      weight: stop.interchange ? 3 : 2,
      fillColor: stop.colour,
      fillOpacity: 1,
      className: "stop-dot"
    })
    if (stop.id !== null) {
      const id = stop.id
      marker.on("click", () => {
        emit(TransitMessage.ClickedStop({ id }))
      })
    }
    marker.bindTooltip(stop.name, {
      permanent: labelled || stop.interchange,
      direction: "top",
      offset: [0, -6],
      className: "stop-label"
    })
    marker.addTo(group)
  }
}

const drawTrip = (layer: L.LayerGroup, args: MapArgs, emit: (message: typeof TransitMessage.Type) => void) => {
  layer.clearLayers()
  const halo = haloFor(args.theme)
  for (const leg of args.legs) {
    const points = pointsOf(leg.path)
    if (points.length >= 2) {
      L.polyline(points, {
        color: halo,
        weight: leg.walk ? 6 : 10,
        opacity: 0.9,
        lineCap: "round"
      }).addTo(layer)
      L.polyline(points, {
        color: leg.colour,
        weight: leg.walk ? 3 : 6,
        opacity: 1,
        lineCap: "round",
        dashArray: leg.walk ? "1 6" : undefined
      }).addTo(layer)
    }
    for (const stop of leg.stops) {
      const marker = L.circleMarker([stop.lat, stop.lng], {
        pane: SELECTION_PANE,
        radius: 7,
        color: halo,
        weight: 3,
        fillColor: stop.colour,
        fillOpacity: 1,
        className: "trip-dot"
      })
      if (stop.id !== null) {
        const id = stop.id
        marker.on("click", () => {
          emit(TransitMessage.ClickedStop({ id }))
        })
      }
      marker
        .bindTooltip(stop.name, {
          permanent: true,
          direction: "top",
          offset: [0, -10],
          className: "stop-label is-trip"
        })
        .addTo(layer)
    }
  }
}

const drawSelection = (layer: L.LayerGroup, args: MapArgs) => {
  layer.clearLayers()
  const selected = args.selected
  if (selected === null) return
  L.circleMarker([selected.lat, selected.lng], {
    pane: SELECTION_PANE,
    radius: 11,
    color: haloFor(args.theme),
    weight: 5,
    fillColor: selected.colour,
    fillOpacity: 1,
    className: "selection-ring"
  })
    .bindTooltip(selected.name, {
      permanent: true,
      direction: "top",
      offset: [0, -14],
      className: "stop-label is-selected"
    })
    .addTo(layer)
}

const drawLocated = (layer: L.LayerGroup, args: MapArgs) => {
  layer.clearLayers()
  const located = args.located
  if (located === null) return
  const ink = inkFor(args.theme)
  if (Number.isFinite(located.accuracy) && located.accuracy > 0) {
    L.circle([located.lat, located.lng], {
      pane: SELECTION_PANE,
      radius: Math.max(located.accuracy, 40),
      color: ink,
      weight: 1,
      opacity: 0.4,
      fillColor: ink,
      fillOpacity: 0.07,
      className: "locate-accuracy"
    }).addTo(layer)
  }
  L.circleMarker([located.lat, located.lng], {
    pane: SELECTION_PANE,
    radius: 7,
    color: haloFor(args.theme),
    weight: 3,
    fillColor: LOCATE_COLOUR,
    fillOpacity: 1,
    className: "locate-dot"
  })
    .bindTooltip("You are here", {
      permanent: true,
      direction: "top",
      offset: [0, -10],
      className: "stop-label is-locate"
    })
    .addTo(layer)
}

const drawPin = (layer: L.LayerGroup, args: MapArgs) => {
  layer.clearLayers()
  const pin = args.pin
  if (pin === null) return
  L.circleMarker([pin.lat, pin.lng], {
    pane: SELECTION_PANE,
    radius: 6,
    color: haloFor(args.theme),
    weight: 3,
    fillColor: LOCATE_COLOUR,
    fillOpacity: 1,
    className: "pin-dot"
  })
    .bindTooltip(pin.label, {
      permanent: true,
      direction: "top",
      offset: [0, -10],
      className: "stop-label is-pin"
    })
    .addTo(layer)
}

const networkKey = (map: L.Map, args: MapArgs): string =>
  [
    args.theme,
    map.getZoom() >= LABEL_ZOOM ? "labels" : "bare",
    args.routes.map((route) => route.id).join(","),
    args.stops.map((stop) => stop.id ?? stop.name).join(",")
  ].join("|")

const tripKey = (args: MapArgs): string =>
  [
    args.theme,
    args.legs.map((leg) => leg.key).join(","),
    args.selected?.id ?? args.selected?.name ?? "",
    args.located?.lat ?? "",
    args.located?.lng ?? "",
    args.located?.accuracy ?? "",
    args.pin?.lat ?? "",
    args.pin?.lng ?? "",
    args.pin?.label ?? ""
  ].join("|")

export const DrawTransitMap = Mount.makeStream(
  "DrawTransitMap",
  { args: MapArgs },
  (node: HTMLDivElement, _args, changes) =>
    Stream.callback<typeof TransitMessage.Type>(
      Effect.fnUntraced(function*(queue) {
        const map = yield* Effect.acquireRelease(
          Effect.sync(() =>
            L.map(node, {
              zoomControl: false,
              minZoom: 10,
              maxZoom: 18,
              attributionControl: true
            }).setView(START, START_ZOOM)
          ),
          (map) => Effect.sync(() => map.remove())
        )
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const observer = new ResizeObserver(() => map.invalidateSize())
            observer.observe(node)
            return observer
          }),
          (observer) => Effect.sync(() => observer.disconnect())
        )
        const pane = map.createPane(SELECTION_PANE)
        pane.style.zIndex = "640"
        const emit = (message: typeof TransitMessage.Type) => {
          Queue.offerUnsafe(queue, message)
        }
        const networkLayer = L.layerGroup().addTo(map)
        const tripLayer = L.layerGroup().addTo(map)
        const overlayLayer = L.layerGroup().addTo(map)
        const pinLayer = L.layerGroup().addTo(map)
        let tiles: L.TileLayer | null = null
        let previous: MapArgs | null = null
        let framed = false
        let drawnNetwork = ""
        let drawnTrip = ""

        const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches

        const goTo = (point: L.LatLng, zoom: number, duration: number) => {
          map.stop()
          if (reduceMotion) map.setView(point, zoom, { animate: false })
          else map.flyTo(point, zoom, { duration })
        }

        let latest: MapArgs | null = null

        map.on("moveend", () => {
          const args = latest
          if (args === null || !args.picking) return
          const centre = map.getCenter()
          emit(TransitMessage.MovedPin({ lat: centre.lat, lng: centre.lng }))
        })

        const focus = (args: MapArgs, before: MapArgs | null) => {
          const view = args.view
          const lastView = before?.view ?? null
          if (
            view !== null &&
            (lastView === null ||
              view.lat !== lastView.lat ||
              view.lng !== lastView.lng ||
              view.zoom !== lastView.zoom)
          ) {
            goTo(L.latLng(view.lat, view.lng), view.zoom, 0.9)
            return
          }
          const selected = args.selected
          if (selected === null || selected.id === (before?.selected?.id ?? null)) return
          const point = L.latLng(selected.lat, selected.lng)
          if (map.getZoom() >= 13 && map.getBounds().pad(-0.15).contains(point)) return
          goTo(point, Math.max(map.getZoom(), FOCUS_ZOOM), 0.45)
        }

        const boundsOf = (args: MapArgs): L.LatLngBounds => {
          const points = args.legs.flatMap((leg) => pointsOf(leg.path).map((point) => L.latLng(point)))
          return L.latLngBounds(points)
        }

        const legsKey = (args: MapArgs): string => args.legs.map((leg) => leg.key).join(",")

        const render = (args: MapArgs) => {
          latest = args
          if (tiles === null) {
            tiles = L.tileLayer(TILE_URL, { attribution: ATTRIBUTION, maxZoom: 19 }).addTo(map)
          }
          if (!framed && args.routes.length > 0) {
            const rail = args.routes.filter((route) => route.mode === "rail")
            const opening = rail.length > 0 ? rail : args.routes
            const bounds = L.latLngBounds(
              opening.flatMap((route) => pointsOf(route.path).map((point) => L.latLng(point)))
            )
            if (bounds.isValid()) {
              map.fitBounds(bounds, { padding: [28, 28] })
              framed = true
            }
          }
          if (previous !== null && args.legs.length > 0 && legsKey(args) !== legsKey(previous)) {
            const trip = boundsOf(args)
            if (trip.isValid())
              goTo(
                trip.getCenter(),
                Math.min(map.getBoundsZoom(trip, false, L.point(48, 48)), FOCUS_ZOOM),
                0.6
              )
          }
          const network = networkKey(map, args)
          if (network !== drawnNetwork) {
            drawNetwork(map, networkLayer, args, emit)
            drawnNetwork = network
          }
          const trip = tripKey(args)
          if (trip !== drawnTrip) {
            drawTrip(tripLayer, args, emit)
            drawSelection(overlayLayer, args)
            drawLocated(overlayLayer, args)
            drawPin(pinLayer, args)
            drawnTrip = trip
          }
          node.classList.toggle("is-picking", args.picking)
          if (args.picking && previous !== null && !previous.picking) {
            const centre = map.getCenter()
            emit(TransitMessage.MovedPin({ lat: centre.lat, lng: centre.lng }))
          }
          focus(args, previous)
          previous = args
        }

        yield* Stream.runForEach(changes, (args) => Effect.sync(() => render(args))).pipe(
          Effect.forkScoped
        )
      })
    )
)
