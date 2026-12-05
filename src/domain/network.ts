import { cumulativeMetres, metresBetween, PointGrid } from "./geo.ts"
import type { RideMode } from "./modes.ts"
import type { Point, Route, Stop } from "./model.ts"

export const WALK_LINK_METRES = 600
export const SNAP_METRES = 1200
export const MIN_SEARCH_CHARS = 2

export interface StopLink {
  readonly stopId: string
  readonly metres: number
}

export interface NetworkIndex {
  readonly stops: ReadonlyArray<Stop>
  readonly routes: ReadonlyArray<Route>
  readonly stopById: ReadonlyMap<string, Stop>
  readonly routeById: ReadonlyMap<string, Route>
  readonly routesByStopId: ReadonlyMap<string, ReadonlyArray<Route>>
  readonly alongByRouteId: ReadonlyMap<string, ReadonlyArray<number>>
  readonly walkLinks: ReadonlyMap<string, ReadonlyArray<StopLink>>
  readonly grid: PointGrid
  readonly counts: ReadonlyMap<RideMode, number>
}

const linkStops = (stops: ReadonlyArray<Stop>): Map<string, ReadonlyArray<StopLink>> => {
  const grid = new PointGrid(stops.map((stop) => [stop.lat, stop.lng] as const))
  const links = new Map<string, Array<StopLink>>()
  stops.forEach((stop, index) => {
    const near = grid.near(stop.lat, stop.lng, WALK_LINK_METRES)
    const bucket: Array<StopLink> = []
    for (const other of near) {
      if (other === index) continue
      const metres = metresBetween(stop.lat, stop.lng, stops[other].lat, stops[other].lng)
      if (metres > WALK_LINK_METRES) continue
      bucket.push({ stopId: stops[other].id, metres })
    }
    links.set(stop.id, bucket)
  })
  return links
}

export const buildIndex = (stops: ReadonlyArray<Stop>, routes: ReadonlyArray<Route>): NetworkIndex => {
  const stopById = new Map(stops.map((stop) => [stop.id, stop]))
  const routeById = new Map(routes.map((route) => [route.id, route]))
  const routesByStopId = new Map<string, Array<Route>>()
  const alongByRouteId = new Map<string, Array<number>>()
  const counts = new Map<RideMode, number>()

  for (const route of routes) {
    if (route.stops.length < 2) continue
    alongByRouteId.set(route.id, cumulativeMetres(route.path))
    counts.set(route.mode, (counts.get(route.mode) ?? 0) + 1)
    for (const routeStop of route.stops) {
      const bucket = routesByStopId.get(routeStop.stopId)
      if (bucket === undefined) routesByStopId.set(routeStop.stopId, [route])
      else if (!bucket.includes(route)) bucket.push(route)
    }
  }

  return {
    stops,
    routes,
    stopById,
    routeById,
    routesByStopId,
    alongByRouteId,
    walkLinks: linkStops(stops),
    grid: new PointGrid(stops.map((stop) => [stop.lat, stop.lng] as const)),
    counts
  }
}

export const alongOf = (index: NetworkIndex, route: Route, at: number): number => {
  const along = index.alongByRouteId.get(route.id)
  if (along === undefined || along.length === 0) return 0
  return Math.max(0, Math.min(along[along.length - 1], at))
}

export const slicePath = (
  index: NetworkIndex,
  route: Route,
  fromAt: number,
  toAt: number
): ReadonlyArray<Point> => {
  const along = index.alongByRouteId.get(route.id)
  if (along === undefined || along.length < 2) return []
  const total = along[along.length - 1]
  const low = Math.max(0, Math.min(fromAt, toAt))
  const high = Math.min(total, Math.max(fromAt, toAt))

  const pointAt = (target: number): Point => {
    for (let position = 1; position < along.length; position++) {
      if (along[position] < target) continue
      const span = along[position] - along[position - 1]
      const fraction = span === 0 ? 0 : (target - along[position - 1]) / span
      const a = route.path[position - 1]
      const b = route.path[position]
      return [a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction]
    }
    return route.path[route.path.length - 1]
  }

  const slice: Array<Point> = [pointAt(low)]
  for (let position = 0; position < along.length; position++) {
    if (along[position] > low && along[position] < high) slice.push(route.path[position])
  }
  slice.push(pointAt(high))
  return fromAt <= toAt ? slice : [...slice].reverse()
}

export const nearestStops = (
  index: NetworkIndex,
  lat: number,
  lng: number,
  radiusMetres: number,
  limit: number
): ReadonlyArray<StopLink> => {
  const found = index.grid
    .near(lat, lng, radiusMetres)
    .map((position) => ({
      stopId: index.stops[position].id,
      metres: metresBetween(lat, lng, index.stops[position].lat, index.stops[position].lng)
    }))
    .sort((a, b) => a.metres - b.metres)
  return found.slice(0, limit)
}

export const nearestStopAt = (
  stops: ReadonlyArray<Stop>,
  lat: number,
  lng: number
): { readonly stop: Stop; readonly metres: number } | null => {
  let best: { stop: Stop; metres: number } | null = null
  for (const stop of stops) {
    const metres = metresBetween(lat, lng, stop.lat, stop.lng)
    if (best === null || metres < best.metres) best = { stop, metres }
  }
  return best
}

const fold = (value: string): string =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()

export const searchStops = (
  stops: ReadonlyArray<Stop>,
  query: string,
  limit = 8
): ReadonlyArray<Stop> => {
  const trimmed = fold(query.trim())
  if (trimmed.length < MIN_SEARCH_CHARS) return []
  const scored: Array<{ readonly stop: Stop; readonly rank: number }> = []
  for (const stop of stops) {
    const name = fold(stop.name)
    const position = name.indexOf(trimmed)
    if (position === -1) continue
    scored.push({ stop, rank: position === 0 ? 0 : position })
  }
  scored.sort((a, b) => a.rank - b.rank || a.stop.name.length - b.stop.name.length)
  return scored.slice(0, limit).map((entry) => entry.stop)
}

export const routesAtStop = (
  routes: ReadonlyArray<Route>,
  stopId: string
): ReadonlyArray<Route> => routes.filter((route) => route.stops.some((stop) => stop.stopId === stopId))

export const stopPosition = (route: Route, stopId: string): number | null => {
  const position = route.stops.findIndex((stop) => stop.stopId === stopId)
  return position === -1 ? null : position
}

export const stepAlong = (route: Route, stopId: string, delta: number): string | null => {
  const position = stopPosition(route, stopId)
  if (position === null) return null
  const target = Math.min(Math.max(position + delta, 0), route.stops.length - 1)
  return route.stops[target]?.stopId ?? null
}

export const walkLinksOf = (
  stops: ReadonlyArray<Stop>,
  stop: Stop,
  radiusMetres = WALK_LINK_METRES
): ReadonlyArray<StopLink> => {
  const grid = new PointGrid(stops.map((entry) => [entry.lat, entry.lng] as const))
  return grid
    .near(stop.lat, stop.lng, radiusMetres)
    .map((position) => ({
      stopId: stops[position].id,
      metres: metresBetween(stop.lat, stop.lng, stops[position].lat, stops[position].lng)
    }))
    .filter((link) => link.stopId !== stop.id)
    .sort((a, b) => a.metres - b.metres)
}
