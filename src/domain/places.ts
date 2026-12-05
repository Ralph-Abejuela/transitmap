import { metresBetween } from "./geo.ts"
import type { Place, Stop } from "./model.ts"

export type PlaceKind = "district" | "station" | "landmark"

export interface GazetteerEntry {
  readonly name: string
  readonly lat: number
  readonly lng: number
  readonly kind: PlaceKind
}

export const MIN_PLACE_CHARS = 2

const fold = (value: string): string =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()

const foldName = (value: string): string => fold(value).replace(/ /g, "")

export const searchPlaces = (
  places: ReadonlyArray<GazetteerEntry>,
  query: string,
  limit = 6
): ReadonlyArray<GazetteerEntry> => {
  const needle = foldName(query)
  if (needle.length < MIN_PLACE_CHARS) return []
  const scored: Array<{ entry: GazetteerEntry; rank: number }> = []
  for (const entry of places) {
    const name = foldName(entry.name)
    const position = name.indexOf(needle)
    if (position === -1) continue
    scored.push({ entry, rank: position })
  }
  scored.sort(
    (a, b) => a.rank - b.rank || a.entry.name.length - b.entry.name.length || a.entry.name.localeCompare(b.entry.name)
  )
  return scored.slice(0, limit).map((scored_) => scored_.entry)
}

export interface NearestPlace {
  readonly entry: GazetteerEntry
  readonly metres: number
}

export const nearestPlace = (
  places: ReadonlyArray<GazetteerEntry>,
  lat: number,
  lng: number,
  radiusMetres: number
): NearestPlace | null => {
  let best: NearestPlace | null = null
  for (const entry of places) {
    const metres = metresBetween(lat, lng, entry.lat, entry.lng)
    if (metres > radiusMetres) continue
    if (best === null || metres < best.metres) best = { entry, metres }
  }
  return best
}

export const coordinateLabel = (lat: number, lng: number): string =>
  `${lat.toFixed(5)}, ${lng.toFixed(5)}`

export const placeOfEntry = (entry: GazetteerEntry): Place => ({
  label: entry.name,
  lat: entry.lat,
  lng: entry.lng,
  stopId: null
})

export const placeOfStop = (stop: Stop): Place => ({
  label: stop.name,
  lat: stop.lat,
  lng: stop.lng,
  stopId: stop.id
})
