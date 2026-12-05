import { describe, expect, it } from "vitest"
import type { ModeId } from "./modes.ts"
import type { Place, Route, Stop, TripRequest } from "./model.ts"
import { buildIndex } from "./network.ts"
import { planTrip } from "./planner.ts"

const stop = (id: string, name: string, lat: number, lng: number): Stop => ({
  id,
  name,
  lat,
  lng,
  modes: [],
  facts: []
})

const stops: ReadonlyArray<Stop> = [
  stop("0", "Alpha", 14.6, 121.0),
  stop("1", "Bravo", 14.6, 121.01),
  stop("2", "Charlie", 14.6, 121.02),
  stop("3", "Delta", 14.6, 121.03),
  stop("4", "Echo", 14.6, 121.04)
]

const bus: Route = {
  id: "bus:1",
  mode: "bus",
  name: "Route 1",
  ref: "1",
  operator: null,
  colour: "#c2410c",
  bidirectional: false,
  path: [
    [14.6, 121.0],
    [14.6, 121.01],
    [14.6, 121.02]
  ],
  stops: [
    { stopId: "0", at: 0 },
    { stopId: "1", at: 1000 },
    { stopId: "2", at: 2000 }
  ]
}

const rail: Route = {
  id: "rail:1",
  mode: "rail",
  name: "Rail 1",
  ref: "R1",
  operator: null,
  colour: "#00843d",
  bidirectional: true,
  path: [
    [14.6, 121.02],
    [14.6, 121.03],
    [14.6, 121.04]
  ],
  stops: [
    { stopId: "2", at: 0 },
    { stopId: "3", at: 1000 },
    { stopId: "4", at: 2000 }
  ]
}

const index = buildIndex(stops, [bus, rail])

const place = (name: string, lat: number, lng: number): Place => ({
  label: name,
  lat,
  lng,
  stopId: null
})

const request = (modes: ReadonlyArray<ModeId>, from = place("Alpha", 14.6, 121.0), to = place("Echo", 14.6, 121.04)): TripRequest => ({
  from,
  to,
  waypoints: [],
  modes
})

describe("planTrip", () => {
  it("chains a bus and a rail leg through a shared stop", () => {
    const result = planTrip(index, request(["bus", "rail", "walk"]))
    expect(result.itineraries.length).toBeGreaterThan(0)
    const first = result.itineraries[0]
    const rides = first.legs.filter((leg) => leg.routeId !== null)
    expect(rides).toHaveLength(2)
    expect(rides.map((leg) => leg.mode)).toEqual(["bus", "rail"])
    expect(rides[0].to.stopId).toBe(rides[1].from.stopId)
  })

  it("keeps every leg joined to the next", () => {
    for (const itinerary of planTrip(index, request(["bus", "rail", "walk"])).itineraries) {
      for (let position = 1; position < itinerary.legs.length; position++) {
        const previous = itinerary.legs[position - 1]
        const current = itinerary.legs[position]
        expect(
          Math.abs(previous.to.lat - current.from.lat) + Math.abs(previous.to.lng - current.from.lng)
        ).toBeLessThan(1e-6)
      }
    }
  })

  it("never puts two walks in a row or a walk of nothing", () => {
    const pairs: ReadonlyArray<readonly [Place, Place]> = [
      [place("Alpha", 14.6, 121.0), place("Echo", 14.6, 121.04)],
      [place("Bravo", 14.6, 121.01), place("Delta", 14.6, 121.03)]
    ]
    for (const [from, to] of pairs) {
      const result = planTrip(index, { from, to, waypoints: [], modes: ["bus", "rail", "walk"] })
      for (const itinerary of result.itineraries) {
        for (let position = 1; position < itinerary.legs.length; position++) {
          const previous = itinerary.legs[position - 1]
          const current = itinerary.legs[position]
          expect(previous.mode === "walk" && current.mode === "walk").toBe(false)
        }
        for (const leg of itinerary.legs) {
          if (leg.mode === "walk") expect(leg.metres).toBeGreaterThanOrEqual(1)
        }
      }
    }
  })

  it("sums the leg metres into the total", () => {
    for (const itinerary of planTrip(index, request(["bus", "rail", "walk"])).itineraries) {
      const metres = itinerary.legs.reduce((total, leg) => total + leg.metres, 0)
      const seconds = itinerary.legs.reduce((total, leg) => total + leg.seconds, 0)
      expect(itinerary.metres).toBeCloseTo(metres, 6)
      expect(itinerary.seconds).toBeCloseTo(seconds, 6)
    }
  })

  it("never uses a mode that was switched off", () => {
    for (const mode of ["bus", "rail"] as const) {
      const result = planTrip(index, request([mode, "walk"]))
      for (const itinerary of result.itineraries) {
        expect(itinerary.legs.every((leg) => leg.mode === "walk" || leg.mode === mode)).toBe(true)
      }
    }
  })

  it("refuses to invent a ride when the link is switched off", () => {
    const result = planTrip(index, request(["bus", "walk"]))
    const rides = result.itineraries.flatMap((itinerary) =>
      itinerary.legs.filter((leg) => leg.routeId !== null)
    )
    expect(rides.every((leg) => leg.mode === "bus")).toBe(true)
    expect(result.itineraries).toHaveLength(0)
    expect(result.notes.join(" ")).toMatch(/No route connects/)
  })

  it("does not repeat a ride sequence across alternatives", () => {
    const result = planTrip(index, request(["bus", "rail", "walk"]))
    const sequences = result.itineraries.map((itinerary) =>
      itinerary.legs
        .filter((leg) => leg.routeId !== null)
        .map((leg) => leg.routeId)
        .join(">")
    )
    expect(new Set(sequences).size).toBe(sequences.length)
  })

  it("gives up honestly when an endpoint is far from every stop", () => {
    const result = planTrip(index, request(["bus", "rail", "walk"], place("Far", 15.5, 122.5)))
    expect(result.itineraries).toHaveLength(0)
    expect(result.notes.join(" ")).toMatch(/No stop within/)
  })

  it("offers a ride rather than a walk when a single hop beats walking", () => {
    const result = planTrip(
      index,
      request(["bus", "rail", "walk"], place("Alpha", 14.6, 121.0), place("Bravo", 14.6, 121.01))
    )
    expect(result.itineraries.length).toBeGreaterThan(0)
    expect(result.itineraries[0].legs.some((leg) => leg.mode === "bus")).toBe(true)
  })

  it("walks only when no ride mode is enabled and the walk is short", () => {
    const result = planTrip(
      index,
      request([], place("Alpha", 14.6, 121.0), place("Bravo", 14.6, 121.01))
    )
    expect(result.itineraries[0].legs.every((leg) => leg.mode === "walk")).toBe(true)
  })
})
