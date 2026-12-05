import fc from "fast-check"
import { describe, expect, it } from "vitest"
import type { Point } from "./model.ts"
import { decodeNetwork, decodePath, encodeNetwork, encodePath } from "./wire.ts"

const manila = (): fc.Arbitrary<ReadonlyArray<Point>> =>
  fc.array(
    fc.tuple(
      fc.double({ min: 14.35, max: 14.78, noNaN: true }),
      fc.double({ min: 120.9, max: 121.12, noNaN: true })
    ),
    { minLength: 2, maxLength: 40 }
  )

describe("path encoding", () => {
  it("keeps every vertex within a metre of where it started", () => {
    fc.assert(
      fc.property(manila(), (input) => {
        const grid = (value: number) => Math.round(value * 1e5)
        const path = input.filter(
          (point, index) =>
            index === 0 ||
            grid(point[0]) !== grid(input[index - 1][0]) ||
            grid(point[1]) !== grid(input[index - 1][1])
        )
        const decoded = decodePath(encodePath(path))
        expect(decoded).toHaveLength(path.length)
        for (let index = 0; index < path.length; index++) {
          expect(Math.abs(decoded[index][0] - path[index][0])).toBeLessThan(1e-5)
          expect(Math.abs(decoded[index][1] - path[index][1])).toBeLessThan(1e-5)
        }
      })
    )
  })

  it("never repeats a vertex it just wrote", () => {
    const path: ReadonlyArray<Point> = [
      [14.6, 121.0],
      [14.6, 121.0],
      [14.6, 121.0],
      [14.61, 121.01]
    ]
    expect(encodePath(path)).toHaveLength(4)
    expect(decodePath(encodePath(path))).toHaveLength(2)
  })

  it("survives a path that is a single repeated point", () => {
    const flat = encodePath([
      [14.6, 121.0],
      [14.6, 121.0]
    ])
    expect(decodePath(flat)).toHaveLength(1)
  })
})

const sample = () =>
  encodeNetwork({
    generatedAt: "2026-01-01T00:00:00.000Z",
    stops: [
      { name: "Alpha", lat: 14.6, lng: 121.0, facts: [] },
      { name: "Bravo", lat: 14.601, lng: 121.01, facts: [{ label: "Opened", value: "1999" }] },
      { name: "Charlie", lat: 14.602, lng: 121.02, facts: [] }
    ],
    routes: [
      {
        id: "bus:1",
        mode: "bus",
        name: "Route 1",
        ref: "1",
        operator: null,
        colour: "#c2410c",
        bidirectional: false,
        stops: [
          { stop: 0, at: 0 },
          { stop: 1, at: 1 },
          { stop: 2, at: 2 }
        ],
        path: [
          [14.6, 121.0],
          [14.601, 121.01],
          [14.602, 121.02]
        ]
      }
    ]
  })

describe("network encoding", () => {
  it("round-trips stops, facts and route order", () => {
    const decoded = decodeNetwork(sample())
    expect(decoded.stops.map((stop) => stop.name)).toEqual(["Alpha", "Bravo", "Charlie"])
    expect(decoded.stops[1].facts).toEqual([{ label: "Opened", value: "1999" }])
    expect(decoded.stops[0].facts).toEqual([])
    expect(decoded.routes[0].stops.map((stop) => stop.stopId)).toEqual(["0", "1", "2"])
    expect(decoded.routes[0].stops.map((stop) => stop.at)).toEqual([0, 1, 2])
  })

  it("derives which modes serve a stop from the routes", () => {
    const decoded = decodeNetwork(sample())
    expect(decoded.stops[0].modes).toEqual(["bus"])
    expect(decoded.stops[0].modes).not.toContain("rail")
  })

  it("treats a rail route as bidirectional by default", () => {
    const encoded = sample()
    const decoded = decodeNetwork({
      ...encoded,
      routes: [{ ...encoded.routes[0], mode: "rail", bidirectional: undefined }]
    })
    expect(decoded.routes[0].bidirectional).toBe(true)
  })

  it("rejects a route whose stop and position arrays disagree", () => {
    const encoded = sample()
    expect(() =>
      decodeNetwork({ ...encoded, routes: [{ ...encoded.routes[0], at: [0, 1] }] })
    ).toThrow(/positions/)
  })

  it("rejects a position past the end of the path", () => {
    const encoded = sample()
    expect(() =>
      decodeNetwork({ ...encoded, routes: [{ ...encoded.routes[0], at: [0, 1, -5] }] })
    ).toThrow(/out of range/)
  })

  it("rejects an unknown mode rather than guessing", () => {
    const encoded = sample()
    expect(() =>
      decodeNetwork({ ...encoded, routes: [{ ...encoded.routes[0], mode: "tricycle" }] })
    ).toThrow(/unknown mode/)
  })
})
