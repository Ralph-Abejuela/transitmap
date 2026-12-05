import fc from "fast-check"
import { describe, expect, it } from "vitest"
import {
  coordinateLabel,
  nearestPlace,
  placeOfEntry,
  placeOfStop,
  searchPlaces
} from "./places.ts"
import type { GazetteerEntry } from "./places.ts"

const entry = (name: string, lat: number, lng: number): GazetteerEntry => ({
  name,
  lat,
  lng,
  kind: "district"
})

const gazetteer: ReadonlyArray<GazetteerEntry> = [
  entry("Makati", 14.5547, 121.0244),
  entry("Cubao", 14.6195, 121.053),
  entry("Bonifacio Global City", 14.5507, 121.0507),
  entry("Alabang", 14.4267, 121.0374)
]

describe("searchPlaces", () => {
  it("returns nothing below two characters", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z]{0,1}$/), (query) => {
        expect(searchPlaces(gazetteer, query)).toHaveLength(0)
      })
    )
  })

  it("ignores case, accents and spacing", () => {
    expect(searchPlaces(gazetteer, "makati").map((place) => place.name)).toEqual(["Makati"])
    expect(searchPlaces(gazetteer, "GLOBAL city").map((place) => place.name)).toEqual([
      "Bonifacio Global City"
    ])
  })

  it("ranks a name that starts with the query ahead of one that contains it", () => {
    const places = [entry("New Cubao", 14.6, 121.0), entry("Cubao", 14.6195, 121.053)]
    expect(searchPlaces(places, "cubao").map((place) => place.name)).toEqual([
      "Cubao",
      "New Cubao"
    ])
  })

  it("respects the limit", () => {
    expect(searchPlaces(gazetteer, "a", 2)).toHaveLength(0)
    expect(searchPlaces(gazetteer, "a ", 2).length).toBeLessThanOrEqual(2)
  })
})

describe("nearestPlace", () => {
  it("finds the closest place inside the radius", () => {
    const found = nearestPlace(gazetteer, 14.5549, 121.0246, 5000)
    expect(found?.entry.name).toBe("Makati")
    expect(found?.metres).toBeLessThan(100)
  })

  it("returns null when nothing is inside the radius", () => {
    expect(nearestPlace(gazetteer, 15.5, 121.9, 1000)).toBeNull()
  })

  it("never returns a place farther than the radius", () => {
    fc.assert(
      fc.property(fc.double({ min: 14.3, max: 14.8, noNaN: true }), fc.double({ min: 120.8, max: 121.2, noNaN: true }), (lat, lng) => {
        const found = nearestPlace(gazetteer, lat, lng, 1200)
        if (found === null) return
        expect(found.metres).toBeLessThanOrEqual(1200)
      })
    )
  })
})

describe("place builders", () => {
  it("keeps the stop id for a stop and leaves it null for a gazetteer entry", () => {
    const place = placeOfStop({
      id: "stop-1",
      name: "Recto",
      lat: 14.6034,
      lng: 120.9822,
      modes: ["rail"],
      facts: []
    })
    expect(place.stopId).toBe("stop-1")
    expect(placeOfEntry(entry("Cubao", 14.6195, 121.053)).stopId).toBeNull()
  })

  it("labels a bare coordinate with five decimals", () => {
    expect(coordinateLabel(14.6195123, 121.0530654)).toBe("14.61951, 121.05307")
  })
})
