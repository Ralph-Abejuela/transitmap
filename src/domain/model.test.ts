import { describe, expect, it } from "vitest"
import { riderModes, routeLabel } from "./model.ts"
import type { Itinerary, Route } from "./model.ts"

const route = (ref: string | null, name: string): Route => ({
  id: "bus:1",
  mode: "bus",
  name,
  ref,
  operator: null,
  colour: "#c2410c",
  bidirectional: false,
  path: [
    [14.6, 121.0],
    [14.61, 121.01]
  ],
  stops: [
    { stopId: "a", at: 0 },
    { stopId: "b", at: 1000 }
  ]
})

describe("routeLabel", () => {
  it("uses the name alone when there is no ref", () => {
    expect(routeLabel(route(null, "Alabang–Zapote"))).toBe("Alabang–Zapote")
  })

  it("puts the ref in front of a name that does not repeat it", () => {
    expect(routeLabel(route("40", "Fairview–Alabang via Ayala Avenue"))).toBe(
      "40 Fairview–Alabang via Ayala Avenue"
    )
  })

  it("does not repeat a ref the name already starts with", () => {
    expect(routeLabel(route("NR", "NR BGC Bus: Night Route"))).toBe("NR BGC Bus: Night Route")
    expect(routeLabel(route("MRT-3", "MRT-3"))).toBe("MRT-3")
  })

  it("does not repeat a ref the name already carries mid-word", () => {
    expect(routeLabel(route("NR", "BGC Bus NR: Night Route"))).toBe("BGC Bus NR: Night Route")
    expect(routeLabel(route("40", "Route 40: Fairview"))).toBe("Route 40: Fairview")
  })

  it("falls back to the ref, then to a placeholder", () => {
    expect(routeLabel(route("NR", "  "))).toBe("NR")
    expect(routeLabel(route(null, ""))).toBe("Unnamed route")
  })
})

describe("riderModes", () => {
  it("lists each ride mode once, in journey order", () => {
    const itinerary: Itinerary = {
      legs: [
        { mode: "walk", routeId: null, name: "Walk", from: { label: "a", lat: 0, lng: 0, stopId: null }, to: { label: "b", lat: 0, lng: 0, stopId: null }, path: [], metres: 100, seconds: 60 },
        { mode: "rail", routeId: "rail:MRT-3", name: "MRT-3", from: { label: "b", lat: 0, lng: 0, stopId: null }, to: { label: "c", lat: 0, lng: 0, stopId: null }, path: [], metres: 9000, seconds: 1500 },
        { mode: "bus", routeId: "bus:1", name: "Bus", from: { label: "c", lat: 0, lng: 0, stopId: null }, to: { label: "d", lat: 0, lng: 0, stopId: null }, path: [], metres: 3000, seconds: 900 },
        { mode: "rail", routeId: "rail:LRT-1", name: "LRT-1", from: { label: "d", lat: 0, lng: 0, stopId: null }, to: { label: "e", lat: 0, lng: 0, stopId: null }, path: [], metres: 1000, seconds: 200 }
      ],
      metres: 13100,
      seconds: 2660,
      boardings: 3
    }
    expect(riderModes(itinerary)).toEqual(["rail", "bus"])
  })
})
