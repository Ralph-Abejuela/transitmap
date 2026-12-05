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
  stationByKey,
  stations
} from "./Network.ts"
import type { Station } from "./Network.ts"

export const RailMapMessage = UiSchema.TaggedEnum({
  ToggledLine: { id: LineId },
  ToggledTheme: {},
  ClickedStation: { key: Schema.String },
  RequestedClearSelection: {},
  UpdatedSearch: { value: Schema.String },
  RequestedLocate: {},
  SucceededLocate: { lat: Schema.Number, lng: Schema.Number },
  FailedLocate: { reason: Schema.String }
})

const RailMapModel = Schema.Struct({
  hiddenLines: Schema.Array(LineId),
  theme: Theme,
  selected: Schema.NullOr(Schema.String),
  search: Schema.String,
  view: Schema.NullOr(
    Schema.Struct({ lat: Schema.Number, lng: Schema.Number, zoom: Schema.Number })
  ),
  notice: Schema.NullOr(Schema.String)
})

const MountStation = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  lat: Schema.Number,
  lng: Schema.Number,
  interchange: Schema.Boolean
})

const MountLine = Schema.Struct({
  id: LineId,
  path: Schema.Array(Schema.Tuple([Schema.Number, Schema.Number])),
  stations: Schema.Array(MountStation)
})

const MountArgs = Schema.Struct({
  lines: Schema.Array(MountLine),
  theme: Theme,
  selected: Schema.NullOr(Schema.Struct({ lat: Schema.Number, lng: Schema.Number })),
  view: Schema.NullOr(
    Schema.Struct({ lat: Schema.Number, lng: Schema.Number, zoom: Schema.Number })
  )
})

type MountArgs = typeof MountArgs.Type

const aria = (value: boolean): "true" | "false" => (value ? "true" : "false")

const TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png"

const ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'

const START: L.LatLngTuple = [14.6, 121.02]
const START_ZOOM = 11

const drawLines = (
  map: L.Map,
  group: L.LayerGroup,
  args: MountArgs,
  emit: (message: typeof RailMapMessage.Type) => void
) => {
  group.clearLayers()
  const labelled = map.getZoom() >= 14
  for (const line of args.lines) {
    const colour = LINE_COLOURS[line.id]
    const halo = args.theme === "dark" ? "#0b0f14" : "#ffffff"
    const points = line.path.map(([lat, lng]) => L.latLng(lat, lng))
    L.polyline(points, { color: halo, weight: 9, opacity: 1, lineCap: "round" }).addTo(group)
    L.polyline(points, { color: colour, weight: 5, opacity: 1, lineCap: "round" }).addTo(group)
    for (const station of line.stations) {
      const marker = L.circleMarker([station.lat, station.lng], {
        radius: station.interchange ? 7 : 4.5,
        color: halo,
        weight: station.interchange ? 3 : 2,
        fillColor: colour,
        fillOpacity: 1
      })
      marker.on("click", () => {
        emit(RailMapMessage.ClickedStation({ key: station.key }))
      })
      marker.bindTooltip(station.name, {
        permanent: labelled || station.interchange,
        direction: "top",
        offset: [0, -6],
        className: "station-label"
      })
      marker.addTo(group)
    }
  }
}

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
        const emit = (message: typeof RailMapMessage.Type) => {
          Queue.offerUnsafe(queue, message)
        }
        const group = L.layerGroup().addTo(map)
        let tiles: L.TileLayer | null = null
        let previous: MountArgs | null = null

        map.on("zoomend", () => {
          if (previous !== null) drawLines(map, group, previous, emit)
        })

        const moved = (
          a: { lat: number; lng: number } | null,
          b: { lat: number; lng: number } | null
        ) => (a === null ? b !== null : b === null || a.lat !== b.lat || a.lng !== b.lng)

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
          drawLines(map, group, args, emit)
          if (args.view !== null && moved(args.view, previous?.view ?? null)) {
            map.flyTo([args.view.lat, args.view.lng], args.view.zoom, { duration: 0.8 })
          } else if (
            args.selected !== null &&
            moved(args.selected, previous?.selected ?? null)
          ) {
            map.flyTo(
              [args.selected.lat, args.selected.lng],
              Math.max(map.getZoom(), 14),
              { duration: 0.8 }
            )
          }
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
      Effect.tryPromise({
        try: () =>
          new Promise<GeolocationPosition>((resolve, reject) => {
            navigator.geolocation.getCurrentPosition(
              resolve,
              (failure) =>
                reject(new Error(failure.message || `Location error ${failure.code}`)),
              {
                enableHighAccuracy: false,
                timeout: 10_000,
                maximumAge: 60_000
              }
            )
          }),
        catch: (cause) => (cause instanceof Error ? cause.message : String(cause))
      }).pipe(
        Effect.match({
          onSuccess: (position) =>
            RailMapMessage.SucceededLocate({
              lat: position.coords.latitude,
              lng: position.coords.longitude
            }),
          onFailure: (reason) => RailMapMessage.FailedLocate({ reason })
        })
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

const StationDetail = (h: Html.H<typeof RailMapMessage.Type>, station: Station) => {
  const partners = station.interchangeOf.flatMap((key) => {
    const partner = stationByKey.get(key)
    return partner === undefined ? [] : [partner]
  })
  return h.section
    .class("detail")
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
            h.dd.children(station.opened === null ? "Not recorded" : String(station.opened))
          ),
          h.div.children(
            h.dt.children("Structure"),
            h.dd.children(
              station.structure === null ? "Not recorded" : STRUCTURE_LABELS[station.structure]
            )
          )
        ),
      partners.length > 0 &&
        h.div
          .class("interchange")
          .children(
            h.h3.children("Interchange"),
            h.ul.children(
              partners.map((partner) =>
                h.li.children(
                  h.button
                    .class("partner")
                    .on("click", RailMapMessage.ClickedStation({ key: partner.key }))
                    .children(
                      h.span.class("partner-name").children(partner.name),
                      h.span
                        .class("partner-meta")
                        .children(
                          `${LINE_NAMES[partner.line]} · ${distanceMetres(station, partner)} m apart`
                        )
                    )
                )
              )
            ),
            h.p
              .class("hint")
              .children("Separate stations joined by a walkway, not a shared platform.")
          )
    )
}

const SearchResults = (
  h: Html.H<typeof RailMapMessage.Type>,
  query: string,
  selected: string | null
) => {
  const trimmed = query.trim().toLowerCase()
  const matches =
    trimmed.length < 2
      ? []
      : stations
          .filter((station) => station.name.toLowerCase().includes(trimmed))
          .slice(0, 6)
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
                  : `No station matches “${query.trim()}”.`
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
      notice: null
    }),
    update: {
      ToggledLine: ($, { id }) =>
        $.evolve({
          hiddenLines: $.model.hiddenLines.includes(id)
            ? $.model.hiddenLines.filter((visible) => visible !== id)
            : [...$.model.hiddenLines, id]
        }),
      ToggledTheme: ($) =>
        $.evolve({ theme: $.model.theme === "light" ? "dark" : "light" }),
      ClickedStation: ($, { key }) => $.evolve({ selected: key }),
      RequestedClearSelection: ($) => $.evolve({ selected: null }),
      UpdatedSearch: ($, { value }) => $.evolve({ search: value }),
      RequestedLocate: ($) => $.run(Locate.make()),
      SucceededLocate: ($, { lat, lng }) =>
        $.evolve({ view: { lat, lng, zoom: 14 }, notice: null }),
      FailedLocate: ($, { reason }) =>
        $.evolve({ notice: `Could not read your location: ${reason}` })
    },
    view: (h, model) => {
      const visible = allLines.filter((line) => !model.hiddenLines.includes(line.id))
      const selected = model.selected === null ? null : stationByKey.get(model.selected) ?? null
      const shown = visible.reduce((total, line) => total + line.stations.length, 0)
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
                  interchange: station.interchangeOf.length > 0
                }))
              })),
              theme: model.theme,
              selected: selected === null ? null : { lat: selected.lat, lng: selected.lng },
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
                      `${visible.length} lines · ${shown} stations on the map · LRT and MRT in service`
                    )
                ),
              h.div
                .class("search")
                .children(
                  h.label.class("field-label").attr("for", "station-search").children("Find a station"),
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
                        .on("click", RailMapMessage.RequestedLocate())
                        .children("Locate me")
                    )
                ),
              model.notice !== null && h.p.class("notice").children(model.notice),
              selected !== null
                ? StationDetail(h, selected)
                : h.p
                    .class("hint")
                    .children("Pick a station on the map or from the search to see its details."),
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
