import { describe, expect, it } from "vitest"
import { lines, stationByKey, stations } from "./Network.ts"

describe("network", () => {
  it("has the three operating lines and their station counts", () => {
    expect(lines.map((line) => [line.id, line.stations.length])).toEqual([
      ["lrt1", 25],
      ["lrt2", 13],
      ["mrt3", 13]
    ])
  })

  it("keeps every station inside Metro Manila", () => {
    for (const station of stations) {
      expect(station.lat).toBeGreaterThan(14.3)
      expect(station.lat).toBeLessThan(14.9)
      expect(station.lng).toBeGreaterThan(120.9)
      expect(station.lng).toBeLessThan(121.3)
    }
  })

  it("gives every line a drawable path", () => {
    for (const line of lines) {
      expect(line.path.length).toBeGreaterThan(1)
      expect(line.path.every(([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng))).toBe(
        true
      )
    }
  })

  it("links all three interchange pairs to real partners", () => {
    const linked = stations.filter((station) => station.interchangeOf.length > 0)
    expect(linked).toHaveLength(6)
    for (const station of linked) {
      for (const key of station.interchangeOf) {
        expect(stationByKey.has(key)).toBe(true)
      }
    }
  })

  it("gives every station its details", () => {
    const missing = stations.filter((station) => station.opened === null)
    expect(missing.map((station) => station.name)).toEqual([])
  })
})
