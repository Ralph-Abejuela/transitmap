import { Schema } from "effect"
import type { Fact, Point, Route, RouteStop, Stop } from "./model.ts"
import { isRideMode, RIDE_MODES } from "./modes.ts"

export const GRID = 100000

export const EncodedFact = Schema.Tuple([Schema.String, Schema.String])

export const EncodedStop = Schema.Union([
  Schema.Tuple([Schema.String, Schema.Number, Schema.Number]),
  Schema.Tuple([Schema.String, Schema.Number, Schema.Number, Schema.Array(EncodedFact)])
])

export const EncodedRoute = Schema.Struct({
  id: Schema.String,
  mode: Schema.String,
  name: Schema.String,
  ref: Schema.Union([Schema.String, Schema.Null]),
  operator: Schema.Union([Schema.String, Schema.Null]),
  colour: Schema.String,
  bidirectional: Schema.Union([Schema.Boolean, Schema.Undefined]),
  stops: Schema.Array(Schema.Number),
  at: Schema.Array(Schema.Number),
  path: Schema.Array(Schema.Number)
})

export const EncodedNetwork = Schema.Struct({
  version: Schema.Number,
  grid: Schema.Number,
  generatedAt: Schema.String,
  stops: Schema.Array(EncodedStop),
  routes: Schema.Array(EncodedRoute)
})

export type EncodedStop = typeof EncodedStop.Type
export type EncodedRoute = typeof EncodedRoute.Type
export type EncodedNetwork = typeof EncodedNetwork.Type

export const encodePath = (path: ReadonlyArray<Point>, grid = GRID): Array<number> => {
  const flat: Array<number> = []
  let previous: Point | null = null
  for (const point of path) {
    const lat = Math.round(point[0] * grid)
    const lng = Math.round(point[1] * grid)
    if (previous === null) flat.push(lat, lng)
    else {
      const dLat = lat - Math.round(previous[0] * grid)
      const dLng = lng - Math.round(previous[1] * grid)
      if (dLat !== 0 || dLng !== 0) flat.push(dLat, dLng)
    }
    previous = point
  }
  return flat
}

export const decodePath = (flat: ReadonlyArray<number>, grid = GRID): Array<Point> => {
  const path: Array<Point> = []
  let lat = 0
  let lng = 0
  for (let index = 0; index + 1 < flat.length; index += 2) {
    if (index === 0) {
      lat = flat[0]
      lng = flat[1]
    } else {
      lat += flat[index]
      lng += flat[index + 1]
    }
    path.push([lat / grid, lng / grid])
  }
  return path
}

export interface DecodedNetwork {
  readonly stops: ReadonlyArray<Stop>
  readonly routes: ReadonlyArray<Route>
}

export const decodeNetwork = (encoded: EncodedNetwork): DecodedNetwork => {
  const modesByStop: Array<Array<Route["mode"]>> = encoded.stops.map(() => [])
  const routes: Array<Route> = []

  for (const route of encoded.routes) {
    if (!isRideMode(route.mode)) {
      throw new Error(`route ${route.id}: unknown mode "${route.mode}"`)
    }
    const path = decodePath(route.path, encoded.grid)
    if (path.length < 2) throw new Error(`route ${route.id}: path has ${path.length} points`)
    if (route.stops.length !== route.at.length) {
      throw new Error(`route ${route.id}: ${route.stops.length} stops but ${route.at.length} positions`)
    }
    const stops: Array<RouteStop> = []
    for (let index = 0; index < route.stops.length; index++) {
      const stopIndex = route.stops[index]
      const at = route.at[index]
      const stop = encoded.stops[stopIndex]
      if (stop === undefined) throw new Error(`route ${route.id}: stop index ${stopIndex} out of range`)
      if (!Number.isFinite(at) || at < 0) throw new Error(`route ${route.id}: position ${at} out of range`)
      const modes = modesByStop[stopIndex]
      if (!modes.includes(route.mode)) modes.push(route.mode)
      stops.push({ stopId: String(stopIndex), at })
    }
    routes.push({
      id: route.id,
      mode: route.mode,
      name: route.name,
      ref: route.ref,
      operator: route.operator,
      colour: route.colour,
      bidirectional: route.bidirectional ?? route.mode === "rail",
      path,
      stops
    })
  }

  const stops: Array<Stop> = encoded.stops.map((entry, index) => {
    const facts: Array<Fact> =
      entry.length === 4 ? entry[3].map(([label, value]) => ({ label, value })) : []
    return {
      id: String(index),
      name: entry[0],
      lat: entry[1] / encoded.grid,
      lng: entry[2] / encoded.grid,
      modes: modesByStop[index],
      facts
    }
  })

  return { stops, routes }
}

export const rideModeList = RIDE_MODES

export interface EncodeInput {
  readonly stops: ReadonlyArray<{
    readonly name: string
    readonly lat: number
    readonly lng: number
    readonly facts: ReadonlyArray<Fact>
  }>
  readonly routes: ReadonlyArray<{
    readonly id: string
    readonly mode: Route["mode"]
    readonly name: string
    readonly ref: string | null
    readonly operator: string | null
    readonly colour: string
    readonly bidirectional: boolean
    readonly stops: ReadonlyArray<{ readonly stop: number; readonly at: number }>
    readonly path: ReadonlyArray<Point>
  }>
  readonly generatedAt: string
}

export const encodeNetwork = (input: EncodeInput): EncodedNetwork => ({
  version: 1,
  grid: GRID,
  generatedAt: input.generatedAt,
  stops: input.stops.map((stop): EncodedStop => {
    const rounded: [string, number, number] = [
      stop.name,
      Math.round(stop.lat * GRID),
      Math.round(stop.lng * GRID)
    ]
    if (stop.facts.length === 0) return rounded
    return [...rounded, stop.facts.map((fact): [string, string] => [fact.label, fact.value])]
  }),
  routes: input.routes.map((route): EncodedRoute => ({
    id: route.id,
    mode: route.mode,
    name: route.name,
    ref: route.ref,
    operator: route.operator,
    colour: route.colour,
    bidirectional: route.bidirectional,
    stops: route.stops.map((stop) => stop.stop),
    at: route.stops.map((stop) => stop.at),
    path: encodePath(route.path)
  }))
})
