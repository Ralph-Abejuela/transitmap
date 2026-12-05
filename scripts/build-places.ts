import { writeFile } from "node:fs/promises"
import { ask, bboxClause, METRO } from "./osm.ts"

const KIND_ORDER = ["district", "station", "landmark"] as const
type PlaceKind = (typeof KIND_ORDER)[number]

interface OverpassElement {
  readonly type?: string
  readonly lat?: number
  readonly lon?: number
  readonly center?: { readonly lat?: number; readonly lon?: number }
  readonly tags?: Record<string, string>
}

const box = bboxClause(METRO)

const QUERY = `[out:json][timeout:180];
(
  node["place"~"^(suburb|quarter|town|village|city_district|borough)$"](${box});
  way["place"~"^(suburb|quarter|town|village|city_district|borough)$"](${box});
  node["shop"="mall"](${box});
  way["shop"="mall"](${box});
  node["amenity"~"^(marketplace|university|college|hospital|bus_station|ferry_terminal)$"](${box});
  way["amenity"~"^(marketplace|university|college|hospital|bus_station|ferry_terminal)$"](${box});
  node["public_transport"="station"](${box});
  node["railway"="station"](${box});
);
out center tags;`

const fold = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, " ")

const kindOf = (tags: Record<string, string>): PlaceKind | null => {
  if (tags["place"] !== undefined) return "district"
  if (tags["public_transport"] === "station" || tags["railway"] === "station") return "station"
  if (tags["amenity"] === "bus_station" || tags["amenity"] === "ferry_terminal") return "station"
  const amenity = tags["amenity"]
  if (
    tags["shop"] === "mall" ||
    amenity === "marketplace" ||
    amenity === "university" ||
    amenity === "college" ||
    amenity === "hospital"
  ) {
    return "landmark"
  }
  return null
}

const elementName = (tags: Record<string, string>): string | null => {
  const name = (tags["name:en"] ?? tags["name"] ?? "").trim()
  if (name.length < 3) return null
  if (!/[A-Za-z]{2}/.test(name)) return null
  return name
}

const announced = (message: string): void => console.log(message)

const main = async (): Promise<void> => {
  const { state, elements } = await ask(QUERY, { label: "places" })
  announced(`places: ${state.status}, ${elements.length} elements`)
  if (state.status !== "ok") throw new Error(`places query failed: ${JSON.stringify(state)}`)

  interface Picked {
    readonly name: string
    readonly lat: number
    readonly lng: number
    readonly kind: PlaceKind
    readonly rank: number
  }

  const byName = new Map<string, Picked>()
  for (const raw of elements) {
    const element = raw as OverpassElement
    const tags = element.tags
    if (tags === undefined) continue
    const kind = kindOf(tags)
    const name = elementName(tags)
    if (kind === null || name === null) continue
    const lat = element.lat ?? element.center?.lat
    const lng = element.lon ?? element.center?.lon
    if (lat === undefined || lng === undefined) continue
    if (lat < METRO.south || lat > METRO.north || lng < METRO.west || lng > METRO.east) continue
    const rank = KIND_ORDER.indexOf(kind)
    const key = fold(name)
    const previous = byName.get(key)
    if (previous !== undefined && previous.rank <= rank) continue
    byName.set(key, {
      name,
      lat: Math.round(lat * 1e5) / 1e5,
      lng: Math.round(lng * 1e5) / 1e5,
      kind,
      rank
    })
  }

  const places = [...byName.values()]
    .sort((a, b) => a.rank - b.rank || a.name.length - b.name.length || a.name.localeCompare(b.name))
    .map((entry) => ({ name: entry.name, lat: entry.lat, lng: entry.lng, kind: entry.kind }))

  const counts = KIND_ORDER.map(
    (kind) => `${kind} ${places.filter((place) => place.kind === kind).length}`
  ).join(", ")
  announced(`places: kept ${places.length} (${counts})`)

  const json = `${JSON.stringify({ version: 1, generatedAt: new Date().toISOString(), places })}\n`
  await writeFile("public/places.json", json, "utf8")
  announced(`wrote public/places.json, ${(json.length / 1024).toFixed(0)} kB`)
}

try {
  await main()
} catch (error) {
  announced(`places: failed, ${String(error)}`)
  throw error
}
