import { Schema } from "effect"
import networkJson from "./data/osm-network.json"
import stationMetaJson from "./data/station-meta.json"

export const LineId = Schema.Literals(["lrt1", "lrt2", "mrt3"])
export type LineId = typeof LineId.Type

export const Theme = Schema.Literals(["light", "dark"])
export type Theme = typeof Theme.Type

const Structure = Schema.Literals(["elevated", "underground", "at-grade"])
export type Structure = typeof Structure.Type

const RawStation = Schema.Struct({
  name: Schema.String,
  lat: Schema.Number,
  lng: Schema.Number
})

const RawLine = Schema.Struct({
  id: LineId,
  path: Schema.Array(Schema.Tuple([Schema.Number, Schema.Number])),
  stations: Schema.Array(RawStation)
})

const RawNetwork = Schema.Struct({
  fetchedAt: Schema.String,
  source: Schema.String,
  lines: Schema.Array(RawLine)
})

const MetaStation = Schema.Struct({
  line: LineId,
  name: Schema.String,
  opened: Schema.NullOr(Schema.Number),
  structure: Schema.NullOr(Structure)
})

const MetaFile = Schema.Struct({
  stations: Schema.Array(MetaStation)
})

export const LINE_NAMES: Record<LineId, string> = {
  lrt1: "LRT-1",
  lrt2: "LRT-2",
  mrt3: "MRT-3"
}

export const LINE_COLOURS: Record<LineId, string> = {
  lrt1: "#00843d",
  lrt2: "#7a2a8f",
  mrt3: "#0057b8"
}

export const STRUCTURE_LABELS: Record<Structure, string> = {
  elevated: "Elevated",
  underground: "Underground",
  "at-grade": "At grade"
}

export interface Station {
  readonly key: string
  readonly name: string
  readonly lat: number
  readonly lng: number
  readonly line: LineId
  readonly opened: number | null
  readonly structure: Structure | null
  readonly interchangeOf: ReadonlyArray<string>
}

export interface Line {
  readonly id: LineId
  readonly name: string
  readonly colour: string
  readonly path: ReadonlyArray<readonly [number, number]>
  readonly stations: ReadonlyArray<Station>
}

const normalise = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "")

const keyOf = (line: LineId, name: string): string => `${line}:${normalise(name)}`

const INTERCHANGE_PAIRS: ReadonlyArray<readonly [LineId, string, LineId, string]> = [
  ["lrt1", "Doroteo Jose", "lrt2", "Recto"],
  ["lrt1", "EDSA", "mrt3", "Taft Avenue"],
  ["lrt2", "Araneta Center-Cubao", "mrt3", "Araneta Center-Cubao"]
]

const partners = new Map<string, Array<string>>()
for (const [lineA, nameA, lineB, nameB] of INTERCHANGE_PAIRS) {
  const a = keyOf(lineA, nameA)
  const b = keyOf(lineB, nameB)
  partners.set(a, [...(partners.get(a) ?? []), b])
  partners.set(b, [...(partners.get(b) ?? []), a])
}

const network = Schema.decodeUnknownSync(RawNetwork)(networkJson)
const meta = Schema.decodeUnknownSync(MetaFile)(stationMetaJson)

export const lines: ReadonlyArray<Line> = network.lines.map((raw) => {
  const byName = new Map(
    meta.stations
      .filter((station) => station.line === raw.id)
      .map((station) => [normalise(station.name), station] as const)
  )
  const stations: ReadonlyArray<Station> = raw.stations.map((station) => {
    const key = keyOf(raw.id, station.name)
    const info = byName.get(normalise(station.name))
    return {
      key,
      name: station.name,
      lat: station.lat,
      lng: station.lng,
      line: raw.id,
      opened: info?.opened ?? null,
      structure: info?.structure ?? null,
      interchangeOf: partners.get(key) ?? []
    }
  })
  return {
    id: raw.id,
    name: LINE_NAMES[raw.id],
    colour: LINE_COLOURS[raw.id],
    path: raw.path,
    stations
  }
})

export const stations: ReadonlyArray<Station> = lines.flatMap((line) => line.stations)

export const stationByKey: ReadonlyMap<string, Station> = new Map(
  stations.map((station) => [station.key, station])
)

export const fetchedAt: string = network.fetchedAt

export const distanceMetres = (
  a: { readonly lat: number; readonly lng: number },
  b: { readonly lat: number; readonly lng: number }
): number => {
  const radius = 6371000
  const toRadians = (degrees: number) => (degrees * Math.PI) / 180
  const dLat = toRadians(b.lat - a.lat)
  const dLng = toRadians(b.lng - a.lng)
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * Math.sin(dLng / 2) ** 2
  return Math.round(2 * radius * Math.asin(Math.sqrt(h)))
}
