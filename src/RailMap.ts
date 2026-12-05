import { Command, Component, Mount, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import * as L from "leaflet"
import "leaflet/dist/leaflet.css"
import {
  LINE_COLOURS,
  LINE_NAMES,
  LineId,
  STRUCTURE_LABELS,
  Theme,
  distanceMetres,
  lines as allLines,
  nearestStation,
  stationByKey,
  stations,
  transfersOf
} from "./Network.ts"
import type { Station } from "./Network.ts"
import {
  positionOf,
  revealLine,
  searchMatches,
  selectionAfterToggle,
  shownStationCount,
  stepStation,
  toggleLine,
  visibleLines
} from "./Navigation.ts"
import type { Position } from "./Navigation.ts"
import { browserPort, locate, zoomForAccuracy } from "./Locate.ts"

export const RailMapMessage = UiSchema.TaggedEnum({
  ToggledLine: { id: LineId },
  ToggledTheme: {},
  ClickedStation: { key: Schema.String },
  SteppedStation: { delta: Schema.Number },
  RequestedClearSelection: {},
  UpdatedSearch: { value: Schema.String },
  RequestedLocate: {},
  SucceededLocate: { lat: Schema.Number, lng: Schema.Number, accuracy: Schema.Number },
  FailedLocate: { message: Schema.String }
})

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

const RailMapModel = Schema.Struct({
  hiddenLines: Schema.Array(LineId),
  theme: Theme,
  selected: Schema.NullOr(Schema.String),
  search: Schema.String,
  view: Schema.NullOr(Viewpoint),
  located: Schema.NullOr(Located),
  locating: Schema.Boolean,
  notice: Schema.NullOr(Schema.String)
})

const MountStation = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  lat: Schema.Number,
  lng: Schema.Number,
  transfer: Schema.Boolean
})

const MountLine = Schema.Struct({
  id: LineId,
  path: Schema.Array(Schema.Tuple([Schema.Number, Schema.Number])),
  stations: Schema.Array(MountStation)
})

const MountSelection = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  lat: Schema.Number,
  lng: Schema.Number,
  colour: Schema.String
})

const MountArgs = Schema.Struct({
  lines: Schema.Array(MountLine),
  theme: Theme,
  selected: Schema.NullOr(MountSelection),
  located: Schema.NullOr(Located),
  view: Schema.NullOr(Viewpoint)
})

type MountArgs = typeof MountArgs.Type

const aria = (value: boolean): "true" | "false" => (value ? "true" : "false")

const TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png"

const ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'

const START: L.LatLngTuple = [14.6, 121.02]
const START_ZOOM = 11
const LABEL_ZOOM = 14
const FOCUS_ZOOM = 14
const SELECTION_PANE = "selection"
const LOCATE_COLOUR = "#d97706"

const TRANSFERRING: ReadonlySet<string> = new Set(
  stations.filter((station) => transfersOf(station).length > 0).map((station) => station.key)
)

const haloFor = (theme: Theme): string => (theme === "dark" ? "#0b0f14" : "#ffffff")

const inkFor = (theme: Theme): string => (theme === "dark" ? "#e9ecef" : "#14161a")

const drawLines = (
  map: L.Map,
  group: L.LayerGroup,
  args: MountArgs,
  emit: (message: typeof RailMapMessage.Type) => void
) => {
  group.clearLayers()
  const halo = haloFor(args.theme)
  const labelled = map.getZoom() >= LABEL_ZOOM
  for (const line of args.lines) {
    const colour = LINE_COLOURS[line.id]
    const points = line.path.map(([lat, lng]) => L.latLng(lat, lng))
    L.polyline(points, { color: halo, weight: 9, opacity: 1, lineCap: "round" }).addTo(group)
    L.polyline(points, { color: colour, weight: 5, opacity: 1, lineCap: "round" }).addTo(group)
    for (const station of line.stations) {
      const marker = L.circleMarker([station.lat, station.lng], {
        radius: station.transfer ? 7 : 5,
        color: halo,
        weight: station.transfer ? 3 : 2,
        fillColor: colour,
        fillOpacity: 1,
        className: "station-dot"
      })
      marker.on("click", () => {
        emit(RailMapMessage.ClickedStation({ key: station.key }))
      })
      marker.bindTooltip(station.name, {
        permanent: labelled || station.transfer,
        direction: "top",
        offset: [0, -6],
        className: "station-label"
      })
      marker.addTo(group)
    }
  }
}

const drawSelection = (layer: L.LayerGroup, args: MountArgs) => {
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
      className: "station-label is-selected"
    })
    .addTo(layer)
}

const drawLocated = (layer: L.LayerGroup, args: MountArgs) => {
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
      className: "station-label is-locate"
    })
    .addTo(layer)
}

const overlayShape = (args: MountArgs): string =>
  [
    args.theme,
    args.selected?.key ?? "",
    args.selected?.colour ?? "",
    args.selected?.lat ?? "",
    args.selected?.lng ?? "",
    args.located?.lat ?? "",
    args.located?.lng ?? "",
    args.located?.accuracy ?? ""
  ].join("|")

const pointsShape = (map: L.Map, args: MountArgs): string =>
  [map.getZoom(), args.theme, args.lines.map((line) => line.id).join(",")].join("|")

export const DrawRailMap = Mount.makeStream(
  "DrawRailMap",
  { args: MountArgs },
  (node: HTMLDivElement, _args, changes) =>
    Stream.callback<typeof RailMapMessage.Type>(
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
        const emit = (message: typeof RailMapMessage.Type) => {
          Queue.offerUnsafe(queue, message)
        }
        const group = L.layerGroup().addTo(map)
        const selectionLayer = L.layerGroup().addTo(map)
        const locateLayer = L.layerGroup().addTo(map)
        let tiles: L.TileLayer | null = null
        let previous: MountArgs | null = null
        let drawnPoints = ""
        let drawnOverlays = ""

        const moved = (
          a: { lat: number; lng: number } | null,
          b: { lat: number; lng: number } | null
        ) => (a === null ? b !== null : b === null || a.lat !== b.lat || a.lng !== b.lng)

        const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches

        const goTo = (point: L.LatLng, zoom: number, duration: number) => {
          map.stop()
          if (reduceMotion) map.setView(point, zoom, { animate: false })
          else map.flyTo(point, zoom, { duration })
        }

        const focus = (args: MountArgs, before: MountArgs | null) => {
          if (args.view !== null && moved(args.view, before?.view ?? null)) {
            goTo(L.latLng(args.view.lat, args.view.lng), args.view.zoom, 0.9)
            return
          }
          const selected = args.selected
          if (selected === null || selected.key === (before?.selected?.key ?? null)) return
          const point = L.latLng(selected.lat, selected.lng)
          if (map.getZoom() >= 13 && map.getBounds().pad(-0.15).contains(point)) return
          goTo(point, Math.max(map.getZoom(), FOCUS_ZOOM), 0.45)
        }

        const render = (args: MountArgs) => {
          if (tiles === null) {
            tiles = L.tileLayer(TILE_URL, { attribution: ATTRIBUTION, maxZoom: 19 }).addTo(map)
          }
          if (previous === null) {
            const bounds = L.latLngBounds(
              args.lines.flatMap((line) => line.path.map(([lat, lng]) => L.latLng(lat, lng)))
            )
            if (bounds.isValid()) map.fitBounds(bounds, { padding: [28, 28] })
          }
          const points = pointsShape(map, args)
          if (points !== drawnPoints) {
            drawLines(map, group, args, emit)
            drawnPoints = points
          }
          const overlays = overlayShape(args)
          if (overlays !== drawnOverlays) {
            drawSelection(selectionLayer, args)
            drawLocated(locateLayer, args)
            drawnOverlays = overlays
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

export class Locate extends Command.Service<Locate>()("rail/Locate", {
  success: RailMapMessage
}) {
  static readonly layer = this.toLayer(
    Effect.sync(() => () =>
      locate(browserPort).pipe(
        Effect.map((outcome) =>
          outcome.ok
            ? RailMapMessage.SucceededLocate({
                lat: outcome.lat,
                lng: outcome.lng,
                accuracy: outcome.accuracy
              })
            : RailMapMessage.FailedLocate({ message: outcome.message })
        )
      )
    )
  )
}

const LineKey = (h: Html.H<typeof RailMapMessage.Type>, hidden: ReadonlyArray<LineId>) =>
  h.ul
    .class("lines")
    .children(
      allLines.map((line) =>
        h.li.children(
          h.button
            .class("line-button")
            .attr("aria-pressed", aria(!hidden.includes(line.id)))
            .on("click", RailMapMessage.ToggledLine({ id: line.id }))
            .children(
              h.span
                .class("line-swatch")
                .style({ backgroundColor: line.colour })
                .children(""),
              h.span.class("line-name").children(LINE_NAMES[line.id]),
              h.span.class("line-count").children(`${line.stations.length} stations`)
            )
        )
      )
    )

const Stepper = (h: Html.H<typeof RailMapMessage.Type>, position: Position | null) =>
  h.div
    .class("stepper")
    .children(
      h.button
        .class("step")
        .disabled(position !== null && position.index === 0)
        .on("click", RailMapMessage.SteppedStation({ delta: -1 }))
        .children("Previous"),
      h.p
        .class("step-count")
        .children(
          position === null
            ? "No station selected"
            : `${position.index + 1} of ${position.total} · ${LINE_NAMES[position.line.id]}`
        ),
      h.button
        .class("step")
        .disabled(position !== null && position.index === position.total - 1)
        .on("click", RailMapMessage.SteppedStation({ delta: 1 }))
        .children("Next")
    )

const Transfers = (h: Html.H<typeof RailMapMessage.Type>, station: Station) => {
  const transfers = transfersOf(station)
  if (transfers.length === 0) return []
  const joined = transfers.some((transfer) => transfer.kind === "interchange")
  return h.section
    .class("transfers")
    .children(
      h.h3.children(joined ? "Transfers" : "Nearby stations"),
      h.ul.children(
        transfers.map((transfer) =>
          h.li.children(
            h.button
              .class("transfer")
              .on("click", RailMapMessage.ClickedStation({ key: transfer.station.key }))
              .children(
                h.span
                  .class("transfer-head")
                  .children(
                    h.span
                      .class("line-swatch")
                      .style({ backgroundColor: LINE_COLOURS[transfer.station.line] })
                      .children(""),
                    h.span.class("transfer-name").children(transfer.station.name)
                  ),
                h.span
                  .class("transfer-meta")
                  .children(
                    `${LINE_NAMES[transfer.station.line]} · ${transfer.metres} m · ${
                      transfer.kind === "interchange" ? "walkway link" : "short walk, not joined"
                    }`
                  )
              )
          )
        )
      )
    )
}

const StationDetail = (
  h: Html.H<typeof RailMapMessage.Type>,
  station: Station,
  position: Position | null
) =>
  h.section
    .class("detail")
    .children(
      Stepper(h, position),
      h.div
        .class("detail-body")
        .attr("aria-live", "polite")
        .children(
          h.div
            .class("detail-head")
            .children(
              h.h2.children(station.name),
              h.button
                .class("icon-button")
                .attr("aria-label", "Close station details")
                .on("click", RailMapMessage.RequestedClearSelection())
                .children("Close")
            ),
          h.p
            .class("detail-line")
            .children(
              h.span
                .class("line-swatch")
                .style({ backgroundColor: LINE_COLOURS[station.line] })
                .children(""),
              LINE_NAMES[station.line]
            ),
          h.dl
            .class("facts")
            .children(
              h.div.children(
                h.dt.children("Opened"),
                h.dd.children(
                  station.opened === null ? "Not recorded" : String(station.opened)
                )
              ),
              h.div.children(
                h.dt.children("Structure"),
                h.dd.children(
                  station.structure === null
                    ? "Not recorded"
                    : STRUCTURE_LABELS[station.structure]
                )
              )
            ),
          Transfers(h, station)
        )
    )

const SearchResults = (
  h: Html.H<typeof RailMapMessage.Type>,
  query: string,
  selected: string | null
) => {
  const trimmed = query.trim()
  const matches = searchMatches(query)
  const body =
    trimmed.length === 0
      ? []
      : matches.length === 0
        ? [
            h.p
              .class("hint")
              .children(
                trimmed.length < 2
                  ? "Keep typing to search."
                  : `No station matches “${trimmed}”.`
              )
          ]
        : [
            h.ul.children(
              matches.map((station) =>
                h.li.children(
                  h.button
                    .class("result")
                    .attr("aria-current", aria(station.key === selected))
                    .on("click", RailMapMessage.ClickedStation({ key: station.key }))
                    .children(
                      h.span.class("result-name").children(station.name),
                      h.span
                        .class("result-line")
                        .style({ color: LINE_COLOURS[station.line] })
                        .children(LINE_NAMES[station.line])
                    )
                )
              )
            )
          ]
  return h.div.class("results").children(body)
}

const LocationStatus = (
  h: Html.H<typeof RailMapMessage.Type>,
  located: { lat: number; lng: number; accuracy: number } | null,
  notice: string | null
) => {
  const nearest = located === null ? null : nearestStation(located)
  return h.div
    .class("status")
    .attr("aria-live", "polite")
    .children(
      notice !== null && h.p.class("notice").children(notice),
      located !== null &&
        nearest !== null &&
        h.p
          .class("located")
          .children(
            "You are here. ",
            h.button
              .class("inline-button")
              .on("click", RailMapMessage.ClickedStation({ key: nearest.key }))
              .children(nearest.name),
            ` is ${distanceMetres(located, nearest)} m away.`
          )
    )
}

export const RailMap = Html.component({
  name: "RailMap",
  model: RailMapModel,
  message: RailMapMessage
})
  .make({
    init: () => ({
      hiddenLines: [] as ReadonlyArray<LineId>,
      theme: "light" as Theme,
      selected: null,
      search: "",
      view: null,
      located: null,
      locating: false,
      notice: null
    }),
    update: {
      ToggledLine: ($, { id }) =>
        $.evolve({
          hiddenLines: toggleLine($.model.hiddenLines, id),
          selected: selectionAfterToggle($.model.selected, $.model.hiddenLines, id)
        }),
      ToggledTheme: ($) =>
        $.evolve({ theme: $.model.theme === "light" ? "dark" : "light" }),
      ClickedStation: ($, { key }) =>
        $.evolve({
          selected: key,
          hiddenLines: revealLine($.model.hiddenLines, key)
        }),
      SteppedStation: ($, { delta }) =>
        $.evolve({
          selected: stepStation(
            $.model.selected,
            delta < 0 ? -1 : 1,
            $.model.hiddenLines
          )
        }),
      RequestedClearSelection: ($) => $.evolve({ selected: null }),
      UpdatedSearch: ($, { value }) => $.evolve({ search: value }),
      RequestedLocate: ($) =>
        $.evolve({ locating: true, notice: null }).run(Locate.make()),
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
      const visible = visibleLines(model.hiddenLines)
      const position = positionOf(model.selected)
      const selected = model.selected === null ? null : stationByKey.get(model.selected) ?? null
      return h.div
        .class("shell")
        .attr("data-theme", model.theme)
        .children(
          h.div.class("map").onMount(
            DrawRailMap({
              lines: visible.map((line) => ({
                id: line.id,
                path: line.path,
                stations: line.stations.map((station) => ({
                  key: station.key,
                  name: station.name,
                  lat: station.lat,
                  lng: station.lng,
                  transfer: TRANSFERRING.has(station.key)
                }))
              })),
              theme: model.theme,
              selected:
                selected === null
                  ? null
                  : {
                      key: selected.key,
                      name: selected.name,
                      lat: selected.lat,
                      lng: selected.lng,
                      colour: LINE_COLOURS[selected.line]
                    },
              located: model.located,
              view: model.view
            })
          ),
          h.aside
            .class("panel")
            .children(
              h.header
                .class("brand")
                .children(
                  h.h1.children("Metro Manila rail"),
                  h.p
                    .class("subtitle")
                    .children(
                      `${visible.length} lines · ${shownStationCount(
                        model.hiddenLines
                      )} stations on the map · LRT and MRT in service`
                    )
                ),
              h.div
                .class("search")
                .children(
                  h.label
                    .class("field-label")
                    .attr("for", "station-search")
                    .children("Find a station"),
                  h.input
                    .class("search-input")
                    .attr("id", "station-search")
                    .attr("type", "search")
                    .attr("placeholder", "Recto, Cubao, Taft…")
                    .attr("autocomplete", "off")
                    .value(model.search)
                    .on("input", ({ value }) => RailMapMessage.UpdatedSearch({ value }))
                ),
              SearchResults(h, model.search, model.selected),
              h.section
                .class("stations")
                .children(
                  h.h2.class("section-title").children("Stations"),
                  selected === null
                    ? h.div
                        .class("empty")
                        .children(
                          Stepper(h, null),
                          h.p
                            .class("hint")
                            .children(
                              "Pick a station on the map, in the search or with Previous and Next to see its details."
                            )
                        )
                    : StationDetail(h, selected, position)
                ),
              h.section
                .class("controls")
                .children(
                  h.h2.class("section-title").children("Lines"),
                  LineKey(h, model.hiddenLines),
                  h.div
                    .class("actions")
                    .children(
                      h.button
                        .class("action")
                        .on("click", RailMapMessage.ToggledTheme())
                        .children(model.theme === "light" ? "Dark map" : "Light map"),
                      h.button
                        .class("action")
                        .disabled(model.locating)
                        .attr("aria-busy", aria(model.locating))
                        .on("click", RailMapMessage.RequestedLocate())
                        .children(model.locating ? "Locating…" : "Locate me")
                    )
                ),
              LocationStatus(h, model.located, model.notice),
              h.footer
                .class("sources")
                .children(
                  "Geometry from OpenStreetMap. Station details from Wikipedia. Walkway distances are straight-line."
                )
            )
        )
    }
  })
  .pipe(Component.provide(Locate.layer))
