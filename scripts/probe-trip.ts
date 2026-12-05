import { readFile } from "node:fs/promises"
import { buildIndex } from "../src/domain/network.ts"
import { planTrip } from "../src/domain/planner.ts"
import type { ModeId } from "../src/domain/modes.ts"
import type { EncodedNetwork } from "../src/domain/wire.ts"
import type { Itinerary, Place } from "../src/domain/model.ts"
import { decodeNetwork } from "../src/domain/wire.ts"

const GAZETTEER: Readonly<Record<string, readonly [number, number]>> = {
  Cubao: [14.6195, 121.0531],
  BGC: [14.5507, 121.0507],
  "Makati CBD": [14.5547, 121.0244],
  Ortigas: [14.5854, 121.057],
  Alabang: [14.4187, 121.043],
  Monumento: [14.6573, 120.9838],
  PITX: [14.5104, 120.9893],
  Antipolo: [14.5862, 121.176]
}

const place = (name: string): Place => {
  const [lat, lng] = GAZETTEER[name]
  return { label: name, lat, lng, stopId: null }
}

const minutes = (seconds: number): string => `${Math.round(seconds / 60)} min`

const describe = (itinerary: Itinerary, position: number): Array<string> => {
  const lines = [
    `  ${position + 1}. ${minutes(itinerary.seconds)}, ${itinerary.boardings} boarding(s), ${(itinerary.metres / 1000).toFixed(1)} km`
  ]
  for (const leg of itinerary.legs) {
    const name = leg.mode === "walk" ? leg.name : `${leg.mode} · ${leg.name}`
    lines.push(
      `     ${name}: ${leg.from.label} → ${leg.to.label}, ${Math.round(leg.metres)} m, ${minutes(leg.seconds)}`
    )
  }
  return lines
}

const raw = JSON.parse(await readFile("./public/network.json", "utf8")) as EncodedNetwork
const { stops, routes } = decodeNetwork(raw)
const index = buildIndex(stops, routes)
const modes: ReadonlyArray<ModeId> = ["rail", "bus", "jeepney", "ferry", "walk"]

console.log(`network: ${routes.length} routes, ${stops.length} stops`)

const pairs: ReadonlyArray<readonly [string, string]> = [
  ["Cubao", "BGC"],
  ["Alabang", "Cubao"],
  ["Ortigas", "Makati CBD"],
  ["Antipolo", "PITX"],
  ["Monumento", "Alabang"]
]

for (const [from, to] of pairs) {
  const result = planTrip(index, { from: place(from), to: place(to), waypoints: [], modes })
  console.log(`\n=== ${from} → ${to} ===`)
  for (const note of result.notes) console.log(`  note: ${note}`)
  if (result.itineraries.length === 0) {
    console.log("  no itinerary")
    continue
  }
  result.itineraries.forEach((itinerary, position) => {
    for (const line of describe(itinerary, position)) console.log(line)
  })
}

export {}
