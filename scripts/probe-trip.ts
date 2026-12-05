import { readFile } from "node:fs/promises"
import { buildIndex } from "../src/domain/network.ts"
import { planTrip } from "../src/domain/planner.ts"
import { decodeNetwork } from "../src/domain/wire.ts"
import type { EncodedNetwork } from "../src/domain/wire.ts"
import type { ModeId } from "../src/domain/modes.ts"
import type { Itinerary, Place, Route } from "../src/domain/model.ts"
import type { GazetteerEntry } from "../src/domain/places.ts"

const argv = process.argv.slice(2)

const raw = JSON.parse(await readFile("./public/network.json", "utf8")) as EncodedNetwork
const { stops, routes } = decodeNetwork(raw)
const index = buildIndex(stops, routes)

const minutes = (seconds: number): string => `${Math.round(seconds / 60)} min`

const look = (text: string): string => text.toLowerCase()

const matching = (needle: string): ReadonlyArray<Place> => {
  const hits = stops
    .filter((stop) => look(stop.name).includes(look(needle)))
    .slice(0, 12)
    .map((stop) => ({ label: `${stop.name} [${stop.modes.join("/")}]`, lat: stop.lat, lng: stop.lng, stopId: stop.id }))
  return hits
}

const point = (text: string): Place | null => {
  const parts = text.split(",").map((part) => Number(part.trim()))
  if (parts.length !== 2 || parts.some((value) => !Number.isFinite(value))) return null
  return { label: text, lat: parts[0], lng: parts[1], stopId: null }
}

const describe = (itinerary: Itinerary, position: number): Array<string> => {
  const lines = [
    `  ${position + 1}. ${minutes(itinerary.seconds)}, ${itinerary.boardings} boarding(s), ${(itinerary.metres / 1000).toFixed(1)} km`
  ]
  for (const leg of itinerary.legs) {
    const name = leg.mode === "walk" ? leg.name : `${leg.mode} · ${leg.name}`
    lines.push(`     ${name}: ${leg.from.label} → ${leg.to.label}, ${Math.round(leg.metres)} m, ${minutes(leg.seconds)}`)
  }
  return lines
}

const dumpRoute = (route: Route): void => {
  console.log(`${route.mode} | ${route.ref ?? "-"} | ${route.name} | ${route.operator ?? "-"}`)
  console.log(`  id ${route.id} | ${route.stops.length} stops | ${(route.path.length / 1).toFixed(0)} path points`)
  for (const stop of route.stops) {
    const known = index.stops.find((entry) => entry.id === stop.stopId)
    console.log(`    ${Math.round(stop.at)} m  ${known?.name ?? stop.stopId}  (${known?.lat}, ${known?.lng})`)
  }
}

if (argv[0] === "--route") {
  const needle = look(argv[1] ?? "")
  const hits = routes.filter((route) => look(route.ref ?? "").includes(needle) || look(route.name).includes(needle))
  console.log(`${hits.length} routes match "${argv[1]}"`)
  for (const route of hits.slice(0, 4)) dumpRoute(route)
} else if (argv[0] === "--stop") {
  for (const hit of matching(argv[1] ?? "")) console.log(`${hit.label}\t${hit.lat},${hit.lng}\t${hit.stopId}`)
} else if (argv[0] === "--place") {
  const gazetteer = JSON.parse(await readFile("./public/places.json", "utf8")) as {
    places: ReadonlyArray<GazetteerEntry>
  }
  const needle = look(argv[1] ?? "")
  for (const entry of gazetteer.places.filter((place) => look(place.name).includes(needle)).slice(0, 20)) {
    console.log(`${entry.kind}\t${entry.name}\t${entry.lat},${entry.lng}`)
  }
} else {
  const modes: ReadonlyArray<ModeId> = ["rail", "bus", "jeepney", "ferry", "walk"]
  const pairs: Array<readonly [string, string]> =
    argv.length >= 2
      ? [[argv[0]!, argv[1]!]]
      : [
          ["14.5735,121.048", "14.5533,121.0553"],
          ["14.6195,121.0531", "14.5507,121.0507"],
          ["14.4187,121.043", "14.6195,121.0531"]
        ]
  for (const [fromText, toText] of pairs) {
    const from = point(fromText)
    const to = point(toText)
    if (from === null || to === null) {
      console.log(`bad pair ${fromText} → ${toText}`)
      continue
    }
    const result = planTrip(index, { from, to, waypoints: [], modes })
    console.log(`\n=== ${from.label} → ${to.label} ===`)
    for (const note of result.notes) console.log(`  note: ${note}`)
    if (result.itineraries.length === 0) console.log("  no itinerary")
    result.itineraries.forEach((itinerary, position) => {
      for (const line of describe(itinerary, position)) console.log(line)
    })
  }
}

export {}
