import fc from "fast-check"
import { describe, expect, it } from "vitest"
import { pathMetres } from "./geo.ts"
import type { Route, Stop } from "./model.ts"
import { alongOf, buildIndex, slicePath } from "./network.ts"

const stop = (id: string, lat: number, lng: number): Stop => ({
  id,
  name: `Stop ${id}`,
  lat,
  lng,
  modes: ["bus"],
  facts: []
})

const stops: ReadonlyArray<Stop> = [
  stop("0", 14.6, 121.0),
  stop("1", 14.6, 121.01),
  stop("2", 14.6, 121.02)
]

const route: Route = {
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
    { stopId: "1", at: 1078 },
    { stopId: "2", at: 2156 }
  ]
}

const index = buildIndex(stops, [route])
const total = pathMetres(route.path)

describe("alongOf", () => {
  it("keeps a position that sits between two vertices", () => {
    expect(alongOf(index, route, 543.2)).toBeCloseTo(543.2, 6)
  })

  it("clamps a position past the end of the route", () => {
    expect(alongOf(index, route, 99_999)).toBeCloseTo(total, 6)
  })

  it("clamps a negative position to the start", () => {
    expect(alongOf(index, route, -50)).toBe(0)
  })
})

describe("slicePath", () => {
  it("starts and ends exactly at the requested positions", () => {
    const slice = slicePath(index, route, 500, 1500)
    expect(slice.length).toBe(3)
    expect(pathMetres(slice)).toBeCloseTo(1000, 0)
    expect(slice[0][0]).toBeCloseTo(14.6, 9)
    expect(slice[0][1]).toBeGreaterThan(121.0)
    expect(slice[0][1]).toBeLessThan(121.01)
  })

  it("reverses the slice when riding backwards", () => {
    const forwards = slicePath(index, route, 500, 1500)
    const backwards = slicePath(index, route, 1500, 500)
    expect(backwards[0]).toEqual(forwards[forwards.length - 1])
    expect(backwards[backwards.length - 1]).toEqual(forwards[0])
  })

  it("measures as much ground as the difference between the positions", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: total, noNaN: true }),
        fc.double({ min: 0, max: total, noNaN: true }),
        (a, b) => {
          const slice = slicePath(index, route, a, b)
          expect(Math.abs(pathMetres(slice) - Math.abs(b - a))).toBeLessThan(1)
        }
      )
    )
  })
})
