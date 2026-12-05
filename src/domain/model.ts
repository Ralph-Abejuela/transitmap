import type { ModeId, RideMode } from "./modes.ts"

export type Point = readonly [lat: number, lng: number]

export interface Fact {
  readonly label: string
  readonly value: string
}

export interface Stop {
  readonly id: string
  readonly name: string
  readonly lat: number
  readonly lng: number
  readonly modes: ReadonlyArray<RideMode>
  readonly facts: ReadonlyArray<Fact>
}

export interface RouteStop {
  readonly stopId: string
  readonly at: number
}

export interface Route {
  readonly id: string
  readonly mode: RideMode
  readonly name: string
  readonly ref: string | null
  readonly operator: string | null
  readonly colour: string
  readonly bidirectional: boolean
  readonly path: ReadonlyArray<Point>
  readonly stops: ReadonlyArray<RouteStop>
}

export interface Place {
  readonly label: string
  readonly lat: number
  readonly lng: number
  readonly stopId: string | null
}

export interface Leg {
  readonly mode: ModeId
  readonly routeId: string | null
  readonly name: string
  readonly from: Place
  readonly to: Place
  readonly path: ReadonlyArray<Point>
  readonly metres: number
  readonly seconds: number
}

export interface Itinerary {
  readonly legs: ReadonlyArray<Leg>
  readonly metres: number
  readonly seconds: number
  readonly boardings: number
}

export interface TripRequest {
  readonly from: Place
  readonly to: Place
  readonly waypoints: ReadonlyArray<Place>
  readonly modes: ReadonlyArray<ModeId>
}

export const pointOf = (place: Place): Point => [place.lat, place.lng]

export const riderModes = (itinerary: Itinerary): ReadonlyArray<RideMode> => {
  const seen: Array<RideMode> = []
  for (const leg of itinerary.legs) {
    if (leg.mode === "walk") continue
    if (seen.includes(leg.mode)) continue
    seen.push(leg.mode)
  }
  return seen
}

export const rideSequence = (itinerary: Itinerary): string =>
  itinerary.legs
    .filter((leg) => leg.routeId !== null)
    .map((leg) => leg.routeId)
    .join(">")

export const routeLabel = (route: Route): string => {
  const name = route.name.trim()
  const ref = route.ref === null ? "" : route.ref.trim()
  if (name.length === 0) return ref.length === 0 ? "Unnamed route" : ref
  if (ref.length === 0) return name
  const pattern = new RegExp(`\\b${ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i")
  return pattern.test(name) ? name : `${ref} ${name}`
}
