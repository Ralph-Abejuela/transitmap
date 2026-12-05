import fc from "fast-check"
import { describe, expect, it } from "vitest"
import {
  TRANSFER_RADIUS_M,
  distanceMetres,
  lines,
  nearestStation,
  stationByKey,
  stations,
  transfersOf
} from "./Network.ts"
import type { LineId, Station, TransferKind } from "./Network.ts"

const stationArb = fc.constantFrom(...stations)
const pointArb = fc.record({
  lat: fc.integer({ min: 14_300_000, max: 14_900_000 }).map((n) => n / 1_000_000),
  lng: fc.integer({ min: 120_900_000, max: 121_300_000 }).map((n) => n / 1_000_000)
})

const find = (line: LineId, fragment: string): Station => {
  const needle = fragment.toLowerCase()
  const station = stations.find(
    (candidate) => candidate.line === line && candidate.name.toLowerCase().includes(needle)
  )
  if (station === undefined) throw new Error(`no ${line} station matching ${fragment}`)
  return station
}

describe("network data", () => {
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

  it("gives every station its details", () => {
    const missing = stations.filter((station) => station.opened === null)
    expect(missing.map((station) => station.name)).toEqual([])
  })

  it("keeps station arrays in route order", () => {
    for (const line of lines) {
      for (let index = 1; index < line.stations.length; index += 1) {
        const gap = distanceMetres(line.stations[index - 1], line.stations[index])
        expect(gap).toBeGreaterThan(200)
        expect(gap).toBeLessThan(2500)
      }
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
})

describe("distanceMetres", () => {
  it("is symmetric", () => {
    fc.assert(
      fc.property(stationArb, stationArb, (a, b) => {
        expect(distanceMetres(a, b)).toBe(distanceMetres(b, a))
      })
    )
  })

  it("is zero on the same point", () => {
    fc.assert(
      fc.property(stationArb, (station) => {
        expect(distanceMetres(station, station)).toBe(0)
      })
    )
  })

  it("obeys the triangle inequality up to rounding", () => {
    fc.assert(
      fc.property(stationArb, stationArb, stationArb, (a, b, c) => {
        expect(distanceMetres(a, c)).toBeLessThanOrEqual(
          distanceMetres(a, b) + distanceMetres(b, c) + 2
        )
      })
    )
  })

  it("never exceeds half the earth's circumference", () => {
    fc.assert(
      fc.property(pointArb, pointArb, (a, b) => {
        expect(distanceMetres(a, b)).toBeLessThanOrEqual(20_015_087)
      })
    )
  })
})

describe("nearestStation", () => {
  it("finds the closest station to any point", () => {
    fc.assert(
      fc.property(pointArb, (point) => {
        const nearest = nearestStation(point)
        if (nearest === null) throw new Error("no nearest station")
        const closest = Math.min(...stations.map((station) => distanceMetres(point, station)))
        expect(distanceMetres(point, nearest)).toBe(closest)
      })
    )
  })

  it("puts a station at zero distance from itself", () => {
    fc.assert(
      fc.property(stationArb, (station) => {
        expect(nearestStation(station)?.key).toBe(station.key)
      })
    )
  })
})

describe("transfersOf", () => {
  it("is symmetric, crosses a line and stays inside the radius", () => {
    fc.assert(
      fc.property(stationArb, (station) => {
        for (const transfer of transfersOf(station)) {
          expect(transfer.station.line).not.toBe(station.line)
          expect(transfer.metres).toBeLessThanOrEqual(TRANSFER_RADIUS_M)
          const back = transfersOf(transfer.station).find(
            (other) => other.station.key === station.key
          )
          expect(back?.metres).toBe(transfer.metres)
          expect(back?.kind).toBe(transfer.kind)
        }
      })
    )
  })

  it("orders partners by walking distance", () => {
    fc.assert(
      fc.property(stationArb, (station) => {
        const metres = transfersOf(station).map((transfer) => transfer.metres)
        expect([...metres].sort((a, b) => a - b)).toEqual(metres)
      })
    )
  })

  it("only gains partners as the radius grows", () => {
    fc.assert(
      fc.property(stationArb, (station) => {
        let count = -1
        for (const radius of [0, 150, 206, 300, 435, 571, 582, 600, 866, 1200, 5000]) {
          const next = transfersOf(station, radius).length
          expect(next).toBeGreaterThanOrEqual(count)
          count = next
        }
      })
    )
  })

  it("names the joined pairs and the walked ones", () => {
    const expected: ReadonlyArray<readonly [LineId, string, LineId, string, TransferKind]> = [
      ["lrt1", "EDSA", "mrt3", "Taft Avenue", "interchange"],
      ["lrt1", "Doroteo Jose", "lrt2", "Recto", "interchange"],
      ["lrt2", "Araneta Center", "mrt3", "Araneta Center", "interchange"],
      ["lrt1", "Carriedo", "lrt2", "Recto", "nearby"],
      ["lrt1", "Baclaran", "mrt3", "Taft Avenue", "nearby"]
    ]
    for (const [aLine, aName, bLine, bName, kind] of expected) {
      const a = find(aLine, aName)
      const b = find(bLine, bName)
      expect(transfersOf(a).find((transfer) => transfer.station.key === b.key)?.kind).toBe(kind)
      expect(transfersOf(b).find((transfer) => transfer.station.key === a.key)?.kind).toBe(kind)
    }
    expect(stations.flatMap((station) => transfersOf(station))).toHaveLength(expected.length * 2)
  })
})
