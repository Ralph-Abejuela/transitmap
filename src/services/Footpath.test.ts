import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { decodeFootpath, withFootpaths } from "./Footpath.ts"
import type { FootpathShape, Walk } from "./Footpath.ts"
import type { Itinerary, Leg, Place } from "../domain/model.ts"

const place = (label: string, lat: number, lng: number): Place => ({
  label,
  lat,
  lng,
  stopId: label
})

const walk = (from: Place, to: Place, metres: number, seconds: number): Leg => ({
  mode: "walk",
  routeId: null,
  name: `Walk to ${to.label}`,
  from,
  to,
  path: [
    [from.lat, from.lng],
    [to.lat, to.lng]
  ],
  metres,
  seconds
})

const ride = (from: Place, to: Place): Leg => ({
  mode: "rail",
  routeId: "rail:mrt3",
  name: "MRT-3",
  from,
  to,
  path: [
    [from.lat, from.lng],
    [to.lat, to.lng]
  ],
  metres: 3000,
  seconds: 600
})

const itinerary = (legs: ReadonlyArray<Leg>): Itinerary => ({
  legs,
  metres: legs.reduce((total, leg) => total + leg.metres, 0),
  seconds: legs.reduce((total, leg) => total + leg.seconds, 0),
  boardings: legs.filter((leg) => leg.routeId !== null).length
})

const stub = (answer: Walk | null): FootpathShape => ({ route: () => Effect.succeed(answer) })

describe("decodeFootpath", () => {
  it("reads distance, duration and the geometry from an OSRM answer", () => {
    const decoded = decodeFootpath({
      routes: [
        {
          distance: 412.8,
          duration: 297.3,
          geometry: {
            coordinates: [
              [121.04544, 14.56672],
              [121.0479, 14.56811]
            ]
          }
        }
      ]
    })
    expect(decoded).not.toBeNull()
    expect(decoded?.metres).toBeCloseTo(412.8, 3)
    expect(decoded?.seconds).toBeCloseTo(297.3, 3)
    expect(decoded?.path).toEqual([
      [14.56672, 121.04544],
      [14.56811, 121.0479]
    ])
  })

  it("gives up when the answer carries no route", () => {
    expect(decodeFootpath({ code: "NoRoute" })).toBeNull()
    expect(decodeFootpath({ routes: [] })).toBeNull()
    expect(decodeFootpath(null)).toBeNull()
  })

  it("gives up on a path with fewer than two points", () => {
    expect(decodeFootpath({ routes: [{ distance: 1, duration: 1, geometry: { coordinates: [] } }] })).toBeNull()
  })
})

describe("withFootpaths", () => {
  const start = place("Cubao", 14.6195, 121.0531)
  const stationA = place("Araneta Center–Cubao", 14.6193, 121.0528)
  const stationB = place("Ayala", 14.5547, 121.0244)
  const finish = place("BGC", 14.5507, 121.0507)

  it("replaces every walk with the routed path and re-adds the totals", () => {
    const trip = itinerary([walk(start, stationA, 120, 90), ride(stationA, stationB), walk(stationB, finish, 2400, 1800)])
    const routed = Effect.runSync(
      withFootpaths(stub({ path: [[14.55, 121.02], [14.551, 121.03]], metres: 900, seconds: 700 }), trip)
    )
    expect(routed.legs).toHaveLength(3)
    expect(routed.legs[0]?.metres).toBe(900)
    expect(routed.legs[0]?.seconds).toBe(700)
    expect(routed.legs[0]?.path).toHaveLength(2)
    expect(routed.legs[1]?.metres).toBe(3000)
    expect(routed.legs[2]?.metres).toBe(900)
    expect(routed.metres).toBe(900 + 3000 + 900)
    expect(routed.seconds).toBe(700 + 600 + 700)
    expect(routed.boardings).toBe(1)
  })

  it("keeps the straight walk when the router has no answer", () => {
    const trip = itinerary([walk(start, stationA, 120, 90), ride(stationA, stationB)])
    const routed = Effect.runSync(withFootpaths(stub(null), trip))
    expect(routed.legs[0]?.metres).toBe(120)
    expect(routed.metres).toBe(trip.metres)
    expect(routed.seconds).toBe(trip.seconds)
  })

  it("leaves an empty walk alone", () => {
    const trip = itinerary([walk(start, stationA, 0, 0), ride(stationA, stationB)])
    const routed = Effect.runSync(
      withFootpaths(stub({ path: [[14.55, 121.02], [14.551, 121.03]], metres: 900, seconds: 700 }), trip)
    )
    expect(routed.legs[0]?.metres).toBe(0)
  })
})
