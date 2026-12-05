import { metresBetween } from "./geo.ts"
import { MODES, travelSeconds } from "./modes.ts"
import type { ModeId, RideMode } from "./modes.ts"
import type { Itinerary, Leg, Place, Route, TripRequest } from "./model.ts"
import { alongOf, nearestStops, slicePath, SNAP_METRES } from "./network.ts"
import type { NetworkIndex, StopLink } from "./network.ts"

export const MAX_ALTERNATIVES = 3
export const MAX_WAYPOINTS = 5
export const WALK_ONLY_LIMIT_METRES = 3000
export const PENALTY_SHARE = 0.6

class MinHeap {
  private readonly keys: Array<string> = []
  private readonly costs: Array<number> = []

  get size(): number {
    return this.keys.length
  }

  push(key: string, cost: number): void {
    this.keys.push(key)
    this.costs.push(cost)
    let child = this.keys.length - 1
    while (child > 0) {
      const parent = (child - 1) >> 1
      if (this.costs[parent] <= this.costs[child]) break
      this.swap(parent, child)
      child = parent
    }
  }

  pop(): { key: string; cost: number } | null {
    if (this.keys.length === 0) return null
    const key = this.keys[0]
    const cost = this.costs[0]
    const lastKey = this.keys.pop() as string
    const lastCost = this.costs.pop() as number
    if (this.keys.length > 0) {
      this.keys[0] = lastKey
      this.costs[0] = lastCost
      let parent = 0
      for (;;) {
        const left = parent * 2 + 1
        const right = left + 1
        let smallest = parent
        if (left < this.keys.length && this.costs[left] < this.costs[smallest]) smallest = left
        if (right < this.keys.length && this.costs[right] < this.costs[smallest]) smallest = right
        if (smallest === parent) break
        this.swap(parent, smallest)
        parent = smallest
      }
    }
    return { key, cost }
  }

  private swap(a: number, b: number): void {
    const key = this.keys[a]
    this.keys[a] = this.keys[b]
    this.keys[b] = key
    const cost = this.costs[a]
    this.costs[a] = this.costs[b]
    this.costs[b] = cost
  }
}

type StepKind = "board" | "hop" | "walk"

interface Step {
  readonly kind: StepKind
  readonly routeId: string | null
  readonly fromStopId: string
  readonly toStopId: string
  readonly metres: number
  readonly seconds: number
}

interface Predecessor {
  readonly previous: string
  readonly step: Step
}

const stateKey = (stopId: string, routeId: string | null): string => `${stopId}|${routeId ?? ""}`

const parseState = (key: string): { stopId: string; routeId: string | null } => {
  const split = key.indexOf("|")
  const routeId = key.slice(split + 1)
  return { stopId: key.slice(0, split), routeId: routeId.length === 0 ? null : routeId }
}

const walkSeconds = (metres: number): number => travelSeconds("walk", metres)

interface Distances {
  readonly origin: ReadonlyArray<StopLink>
  readonly dist: ReadonlyMap<string, number>
  readonly parents: ReadonlyMap<string, Predecessor>
  readonly best: ReadonlyMap<string, { readonly key: string; readonly seconds: number }>
}

const bestByStop = (
  dist: ReadonlyMap<string, number>
): ReadonlyMap<string, { readonly key: string; readonly seconds: number }> => {
  const best = new Map<string, { key: string; seconds: number }>()
  for (const [key, seconds] of dist) {
    const { stopId } = parseState(key)
    const current = best.get(stopId)
    if (current === undefined || seconds < current.seconds) best.set(stopId, { key, seconds })
  }
  return best
}

const rideTo = (
  index: NetworkIndex,
  route: Route,
  fromStopId: string,
  allowBackwards: boolean
): Array<{ stopId: string; metres: number; seconds: number }> => {
  const position = route.stops.findIndex((entry) => entry.stopId === fromStopId)
  if (position === -1) return []
  const along = alongOf(index, route, route.stops[position].at)
  const out: Array<{ stopId: string; metres: number; seconds: number }> = []
  const candidates = allowBackwards ? [position - 1, position + 1] : [position + 1]
  for (const next of candidates) {
    if (next < 0 || next >= route.stops.length) continue
    const target = route.stops[next]
    const metres = Math.abs(alongOf(index, route, target.at) - along)
    out.push({
      stopId: target.stopId,
      metres,
      seconds: travelSeconds(route.mode, metres) + MODES[route.mode].dwellSeconds
    })
  }
  return out
}

const dijkstra = (
  index: NetworkIndex,
  origin: ReadonlyArray<StopLink>,
  allowed: ReadonlySet<RideMode>,
  penalties: ReadonlyMap<string, number>
): Distances => {
  const dist = new Map<string, number>()
  const parents = new Map<string, Predecessor>()
  const heap = new MinHeap()

  for (const link of origin) {
    const key = stateKey(link.stopId, null)
    const cost = walkSeconds(link.metres)
    if (cost >= (dist.get(key) ?? Number.POSITIVE_INFINITY)) continue
    dist.set(key, cost)
    heap.push(key, cost)
  }

  while (heap.size > 0) {
    const popped = heap.pop()
    if (popped === null) break
    const known = dist.get(popped.key) ?? Number.POSITIVE_INFINITY
    if (popped.cost > known) continue
    const state = parseState(popped.key)
    const routes = index.routesByStopId.get(state.stopId) ?? []

    const relax = (
      nextKey: string,
      cost: number,
      step: Step
    ): void => {
      if (cost >= (dist.get(nextKey) ?? Number.POSITIVE_INFINITY)) return
      dist.set(nextKey, cost)
      parents.set(nextKey, { previous: popped.key, step })
      heap.push(nextKey, cost)
    }

    if (state.routeId === null) {
      for (const route of routes) {
        if (!allowed.has(route.mode)) continue
        const wait = MODES[route.mode].boardWaitSeconds + (penalties.get(route.id) ?? 0)
        relax(stateKey(state.stopId, route.id), popped.cost + wait, {
          kind: "board",
          routeId: route.id,
          fromStopId: state.stopId,
          toStopId: state.stopId,
          metres: 0,
          seconds: wait
        })
      }
    } else {
      const current = index.routeById.get(state.routeId)
      if (current !== undefined) {
        for (const hop of rideTo(index, current, state.stopId, current.bidirectional)) {
          relax(stateKey(hop.stopId, current.id), popped.cost + hop.seconds, {
            kind: "hop",
            routeId: current.id,
            fromStopId: state.stopId,
            toStopId: hop.stopId,
            metres: hop.metres,
            seconds: hop.seconds
          })
        }
      }
      for (const route of routes) {
        if (!allowed.has(route.mode)) continue
        if (route.id === state.routeId) continue
        const wait = MODES[route.mode].boardWaitSeconds + (penalties.get(route.id) ?? 0)
        relax(stateKey(state.stopId, route.id), popped.cost + wait, {
          kind: "board",
          routeId: route.id,
          fromStopId: state.stopId,
          toStopId: state.stopId,
          metres: 0,
          seconds: wait
        })
      }
    }

    for (const link of index.walkLinks.get(state.stopId) ?? []) {
      const seconds = walkSeconds(link.metres)
      relax(stateKey(link.stopId, null), popped.cost + seconds, {
        kind: "walk",
        routeId: null,
        fromStopId: state.stopId,
        toStopId: link.stopId,
        metres: link.metres,
        seconds
      })
    }
  }

  return { origin, dist, parents, best: bestByStop(dist) }
}

const bestArrival = (
  distances: Distances,
  candidates: ReadonlyArray<StopLink>
): { key: string; seconds: number } | null => {
  let best: { key: string; seconds: number } | null = null
  for (const candidate of candidates) {
    const reached = distances.best.get(candidate.stopId)
    if (reached === undefined) continue
    const total = reached.seconds + walkSeconds(candidate.metres)
    if (best === null || total < best.seconds) best = { key: reached.key, seconds: total }
  }
  return best
}

const placeAtStop = (index: NetworkIndex, stopId: string): Place => {
  const stop = index.stopById.get(stopId)
  if (stop === undefined) return { label: "Unknown stop", lat: 0, lng: 0, stopId }
  return { label: stop.name, lat: stop.lat, lng: stop.lng, stopId }
}

const straightLeg = (mode: ModeId, from: Place, to: Place, label: string): Leg => {
  const metres = metresBetween(from.lat, from.lng, to.lat, to.lng)
  return {
    mode,
    routeId: null,
    name: label,
    from,
    to,
    path: [
      [from.lat, from.lng],
      [to.lat, to.lng]
    ],
    metres,
    seconds: travelSeconds(mode, metres)
  }
}

const trailOf = (parents: ReadonlyMap<string, Predecessor>, goalKey: string): Array<Step> => {
  const steps: Array<Step> = []
  let cursor = goalKey
  const guard = new Set<string>()
  for (;;) {
    const entry = parents.get(cursor)
    if (entry === undefined) break
    if (guard.has(cursor)) break
    guard.add(cursor)
    steps.push(entry.step)
    cursor = entry.previous
  }
  return steps.reverse()
}

const legsOf = (
  index: NetworkIndex,
  distances: Distances,
  goalKey: string,
  from: Place,
  to: Place
): Array<Leg> => {
  const steps = trailOf(distances.parents, goalKey)
  const legs: Array<Leg> = []
  const startStopId = steps.length > 0 ? steps[0].fromStopId : parseState(goalKey).stopId
  const startStop = placeAtStop(index, startStopId)
  if (metresBetween(from.lat, from.lng, startStop.lat, startStop.lng) > 1) {
    legs.push(straightLeg("walk", from, startStop, `Walk to ${startStop.label}`))
  }

  let cursor = 0
  while (cursor < steps.length) {
    const step = steps[cursor]
    if (step.kind === "board") {
      const route = step.routeId === null ? undefined : index.routeById.get(step.routeId)
      if (route === undefined) {
        cursor++
        continue
      }
      let last = cursor
      let metres = 0
      let hops = 0
      while (
        last + 1 < steps.length &&
        steps[last + 1].kind === "hop" &&
        steps[last + 1].routeId === route.id
      ) {
        last++
        metres += steps[last].metres
        hops++
      }
      const fromStop = placeAtStop(index, step.fromStopId)
      const toStop = placeAtStop(index, steps[last].toStopId)
      const fromPosition = route.stops.findIndex((entry) => entry.stopId === step.fromStopId)
      const toPosition = route.stops.findIndex((entry) => entry.stopId === steps[last].toStopId)
      const path =
        fromPosition === -1 || toPosition === -1
          ? [[fromStop.lat, fromStop.lng] as const, [toStop.lat, toStop.lng] as const]
          : slicePath(index, route, route.stops[fromPosition].at, route.stops[toPosition].at)
      const wait = MODES[route.mode].boardWaitSeconds
      legs.push({
        mode: route.mode,
        routeId: route.id,
        name: route.ref !== null && route.ref.length > 0 ? `${route.ref} ${route.name}` : route.name,
        from: fromStop,
        to: toStop,
        path,
        metres,
        seconds: wait + travelSeconds(route.mode, metres) + hops * MODES[route.mode].dwellSeconds
      })
      cursor = last + 1
      continue
    }
    if (step.kind === "walk") {
      const fromStop = placeAtStop(index, step.fromStopId)
      let last = cursor
      let metres = 0
      while (last + 1 < steps.length && steps[last + 1].kind === "walk") {
        last++
        metres += steps[last].metres
      }
      const toStop = placeAtStop(index, steps[last].toStopId)
      legs.push({
        mode: "walk",
        routeId: null,
        name: `Walk to ${toStop.label}`,
        from: fromStop,
        to: toStop,
        path: [
          [fromStop.lat, fromStop.lng],
          [toStop.lat, toStop.lng]
        ],
        metres,
        seconds: walkSeconds(metres)
      })
      cursor = last + 1
      continue
    }
    cursor++
  }

  const endStop = placeAtStop(index, parseState(goalKey).stopId)
  if (metresBetween(endStop.lat, endStop.lng, to.lat, to.lng) > 1) {
    legs.push(straightLeg("walk", endStop, to, `Walk to ${to.label}`))
  }
  return legs
}

const mergeWalks = (legs: ReadonlyArray<Leg>): ReadonlyArray<Leg> => {
  const merged: Array<Leg> = []
  for (const leg of legs) {
    const previous = merged[merged.length - 1]
    if (leg.mode === "walk" && leg.metres < 1) continue
    if (previous !== undefined && previous.mode === "walk" && leg.mode === "walk") {
      merged[merged.length - 1] = straightLeg("walk", previous.from, leg.to, `Walk to ${leg.to.label}`)
      continue
    }
    merged.push(leg)
  }
  return merged
}

const summarise = (legs: ReadonlyArray<Leg>): Itinerary => {
  const merged = mergeWalks(legs)
  const metres = merged.reduce((total, leg) => total + leg.metres, 0)
  const seconds = merged.reduce((total, leg) => total + leg.seconds, 0)
  const boardings = merged.filter((leg) => leg.routeId !== null).length
  return { legs: merged, metres, seconds, boardings }
}

const rideKey = (itinerary: Itinerary): string =>
  itinerary.legs
    .filter((leg) => leg.routeId !== null)
    .map((leg) => leg.routeId)
    .join(">")

const permutations = <T>(items: ReadonlyArray<T>): Array<ReadonlyArray<T>> => {
  if (items.length <= 1) return [items]
  const out: Array<ReadonlyArray<T>> = []
  items.forEach((item, index) => {
    const rest = [...items.slice(0, index), ...items.slice(index + 1)]
    for (const tail of permutations(rest)) out.push([item, ...tail])
  })
  return out
}

export interface PlanResult {
  readonly itineraries: ReadonlyArray<Itinerary>
  readonly notes: ReadonlyArray<string>
}

export const planTrip = (index: NetworkIndex, request: TripRequest): PlanResult => {
  const notes: Array<string> = []
  const allowed = new Set<RideMode>()
  for (const mode of request.modes) {
    if (mode === "walk") continue
    allowed.add(mode)
  }

  const walkOnly = (): ReadonlyArray<Itinerary> => {
    const metres = metresBetween(request.from.lat, request.from.lng, request.to.lat, request.to.lng)
    if (metres > WALK_ONLY_LIMIT_METRES) return []
    return [summarise([straightLeg("walk", request.from, request.to, `Walk to ${request.to.label}`)])]
  }

  if (allowed.size === 0) {
    notes.push("No ride mode is enabled, so only walking is possible.")
    return { itineraries: walkOnly(), notes }
  }

  const waypoints = request.waypoints.slice(0, MAX_WAYPOINTS)
  const points: ReadonlyArray<Place> = [request.from, ...waypoints, request.to]
  const snapped: Array<ReadonlyArray<StopLink>> = points.map((point) =>
    nearestStops(index, point.lat, point.lng, SNAP_METRES, 6)
  )
  snapped.forEach((candidates, position) => {
    if (candidates.length === 0) {
      notes.push(`No stop within ${SNAP_METRES} m of ${points[position].label}.`)
    }
  })
  if (snapped.some((candidates) => candidates.length === 0)) {
    return { itineraries: walkOnly(), notes }
  }

  const runs: Array<Distances> = snapped.map((candidates) =>
    dijkstra(index, candidates, allowed, new Map())
  )

  const cost = (fromIndex: number, toIndex: number): number | null =>
    bestArrival(runs[fromIndex], snapped[toIndex])?.seconds ?? null

  const middle = waypoints.map((_, position) => position + 1)
  const orders =
    middle.length === 0
      ? [[0, points.length - 1]]
      : permutations(middle).map((order) => [0, ...order, points.length - 1])

  let bestOrder: ReadonlyArray<number> | null = null
  let bestSeconds = Number.POSITIVE_INFINITY
  for (const order of orders) {
    let total = 0
    let viable = true
    for (let position = 0; position + 1 < order.length; position++) {
      const leg = cost(order[position], order[position + 1])
      if (leg === null) {
        viable = false
        break
      }
      total += leg
    }
    if (!viable) continue
    if (total < bestSeconds) {
      bestSeconds = total
      bestOrder = order
    }
  }

  if (bestOrder === null) {
    notes.push("No route connects those points with the enabled modes.")
    return { itineraries: walkOnly(), notes }
  }

  const itineraries: Array<Itinerary> = []
  const seen = new Set<string>()
  let penalties = new Map<string, number>()

  for (let attempt = 0; attempt < MAX_ALTERNATIVES + 2 && itineraries.length < MAX_ALTERNATIVES; attempt++) {
    const legs: Array<Leg> = []
    let viable = true
    const usedRoutes = new Set<string>()

    for (let position = 0; position + 1 < bestOrder.length; position++) {
      const fromIndex = bestOrder[position]
      const toIndex = bestOrder[position + 1]
      const distances =
        attempt === 0
          ? runs[fromIndex]
          : dijkstra(index, snapped[fromIndex], allowed, penalties)
      const arrival = bestArrival(distances, snapped[toIndex])
      if (arrival === null) {
        viable = false
        break
      }
      const segment = legsOf(index, distances, arrival.key, points[fromIndex], points[toIndex])
      for (const leg of segment) {
        if (leg.routeId !== null) usedRoutes.add(leg.routeId)
      }
      legs.push(...segment)
    }

    if (!viable || legs.length === 0) break
    const itinerary = summarise(legs)
    const key = rideKey(itinerary)
    if (key.length === 0 || seen.has(key)) {
      for (const routeId of usedRoutes) {
        penalties = new Map(penalties).set(routeId, (penalties.get(routeId) ?? 0) + bestSeconds * PENALTY_SHARE)
      }
      continue
    }
    seen.add(key)
    itineraries.push(itinerary)
    for (const routeId of usedRoutes) {
      penalties = new Map(penalties).set(routeId, (penalties.get(routeId) ?? 0) + bestSeconds * PENALTY_SHARE)
    }
  }

  if (waypoints.length > 0 && itineraries.length > 0) {
    notes.push("Alternatives are not generated for trips with waypoints.")
  }
  return { itineraries: itineraries.length > 0 ? itineraries : walkOnly(), notes }
}
