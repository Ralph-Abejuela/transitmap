import { mkdir, readFile, writeFile } from "node:fs/promises"
import { adapterFor, discoveryQuery, isGeometryRelation, isOsmRelation, STOP_ROLES } from "./adapters.ts"
import type { DraftRoute, DraftStop, OsmRelation } from "./adapters.ts"
import { joinWays, simplifyPath, cumulativeMetres, projectOntoPath } from "./geometry.ts"
import { ask, bboxClause, METRO } from "./osm.ts"
import { MODES } from "../src/domain/modes.ts"
import type { RideMode } from "../src/domain/modes.ts"
import { encodeNetwork } from "../src/domain/wire.ts"
import type { Fact, Point } from "../src/domain/model.ts"
import { metresBetween } from "../src/domain/geo.ts"

const SIMPLIFY_METRES = 20
const STOP_GAP_METRES = 300
const MAX_GAP_METRES = 3000
const CLUSTER_METRES = 40
const MIN_STOPS = 3
const MIN_METRO_SHARE = 0.6
const WALK_LINK_METRES = 600
const CHUNK = 40

const RAIL: Record<string, { readonly name: string; readonly ref: string; readonly colour: string }> = {
  lrt1: { name: "LRT-1", ref: "LRT-1", colour: "#00843d" },
  lrt2: { name: "LRT-2", ref: "LRT-2", colour: "#7a2a8f" },
  mrt3: { name: "MRT-3", ref: "MRT-3", colour: "#0057b8" }
}

const STRUCTURE_LABELS: Record<string, string> = {
  elevated: "Elevated",
  underground: "Underground",
  "at-grade": "At grade"
}

type BuildState =
  | { readonly stage: "discovering" }
  | { readonly stage: "collecting"; readonly done: number; readonly total: number }
  | { readonly stage: "naming"; readonly done: number; readonly total: number }
  | { readonly stage: "assembling" }
  | { readonly stage: "verifying" }
  | { readonly stage: "writing" }
  | { readonly stage: "failed"; readonly reason: string }
  | {
      readonly stage: "done"
      readonly stops: number
      readonly routes: number
      readonly bytes: number
    }

const announce = (state: BuildState): void => {
  switch (state.stage) {
    case "collecting":
      console.log(`[collect] chunk ${state.done}/${state.total}`)
      return
    case "naming":
      console.log(`[naming] ${state.done}/${state.total} stop nodes`)
      return
    case "done":
      console.log(`[done] ${state.routes} routes, ${state.stops} stops, ${(state.bytes / 1024).toFixed(0)} kB`)
      return
    case "failed":
      console.error(`[failed] ${state.reason}`)
      return
    default:
      console.log(`[${state.stage}]`)
  }
}

interface RailLine {
  readonly id: string
  readonly path: ReadonlyArray<Point>
  readonly stations: ReadonlyArray<{ readonly name: string; readonly lat: number; readonly lng: number }>
}

interface RailMeta {
  readonly line: string
  readonly name: string
  readonly opened: number | null
  readonly structure: string | null
}

const readRail = async (): Promise<{ lines: ReadonlyArray<RailLine>; meta: ReadonlyArray<RailMeta> }> => {
  const network = JSON.parse(await readFile("src/data/osm-network.json", "utf8")) as {
    lines: ReadonlyArray<RailLine>
  }
  const meta = JSON.parse(await readFile("src/data/station-meta.json", "utf8")) as {
    stations: ReadonlyArray<RailMeta>
  }
  return { lines: network.lines, meta: meta.stations }
}

const railFacts = (meta: ReadonlyArray<RailMeta>): Map<string, ReadonlyArray<Fact>> => {
  const facts = new Map<string, ReadonlyArray<Fact>>()
  for (const station of meta) {
    const rows: Array<Fact> = []
    if (station.opened !== null) rows.push({ label: "Opened", value: String(station.opened) })
    if (station.structure !== null) {
      rows.push({ label: "Structure", value: STRUCTURE_LABELS[station.structure] ?? station.structure })
    }
    if (rows.length === 0) continue
    facts.set(`${station.line}|${station.name}`, rows)
  }
  return facts
}

interface Cluster {
  readonly key: number
  readonly anchorLat: number
  readonly anchorLng: number
  readonly names: Map<string, number>
  lat: number
  lng: number
  count: number
  facts: ReadonlyArray<Fact>
}

const clusterCell = (lat: number, lng: number): string =>
  `${Math.floor(lat / 0.001)}:${Math.floor(lng / 0.001)}`

class StopClusters {
  private readonly cells = new Map<string, Array<number>>()
  readonly items: Array<Cluster> = []

  add(lat: number, lng: number, name: string | null, facts: ReadonlyArray<Fact>): number {
    const row = Math.floor(lat / 0.001)
    const column = Math.floor(lng / 0.001)
    for (let dRow = -1; dRow <= 1; dRow++) {
      for (let dColumn = -1; dColumn <= 1; dColumn++) {
        const cell = this.cells.get(`${row + dRow}:${column + dColumn}`)
        if (cell === undefined) continue
        for (const index of cell) {
          const cluster = this.items[index]
          if (metresBetween(lat, lng, cluster.anchorLat, cluster.anchorLng) > CLUSTER_METRES) continue
          cluster.count++
          cluster.lat += (lat - cluster.lat) / cluster.count
          cluster.lng += (lng - cluster.lng) / cluster.count
          if (name !== null) cluster.names.set(name, (cluster.names.get(name) ?? 0) + 1)
          if (cluster.facts.length === 0 && facts.length > 0) cluster.facts = facts
          return index
        }
      }
    }
    const index = this.items.length
    const names = new Map<string, number>()
    if (name !== null) names.set(name, 1)
    this.items.push({
      key: index,
      anchorLat: lat,
      anchorLng: lng,
      names,
      lat,
      lng,
      count: 1,
      facts
    })
    const key = clusterCell(lat, lng)
    const bucket = this.cells.get(key)
    if (bucket === undefined) this.cells.set(key, [index])
    else bucket.push(index)
    return index
  }
}

const bestName = (cluster: Cluster): string => {
  let best = ""
  let count = -1
  for (const [name, seen] of cluster.names) {
    if (seen > count || (seen === count && name.length < best.length)) {
      best = name
      count = seen
    }
  }
  return best.length > 0 ? best : "Unnamed stop"
}

const insideShare = (stops: ReadonlyArray<DraftStop>): number => {
  if (stops.length === 0) return 0
  const inside = stops.filter(
    (stop) =>
      stop.lat >= METRO.south && stop.lat <= METRO.north && stop.lng >= METRO.west && stop.lng <= METRO.east
  ).length
  return inside / stops.length
}

const draftFromRelation = (
  relation: OsmRelation,
  mode: RideMode,
  label: { name: string; ref: string | null; operator: string | null },
  colour: string
): { draft: DraftRoute | null; reason: string | null } => {
  const ways: Array<ReadonlyArray<Point>> = []
  const stops: Array<DraftStop> = []
  const seenStop = new Set<number>()

  for (const member of relation.members) {
    if (member.type === "way" && member.geometry !== undefined) {
      if ((member.role ?? "").includes("platform")) continue
      ways.push(member.geometry.map((node) => [node.lat, node.lon] as Point))
      continue
    }
    if (member.type !== "node") continue
    if (!STOP_ROLES.test(member.role ?? "")) continue
    if (member.ref === undefined) continue
    const lat = member.lat
    const lng = member.lon
    if (lat === undefined || lng === undefined) continue
    if (seenStop.has(member.ref)) continue
    seenStop.add(member.ref)
    stops.push({ ref: member.ref, lat, lng, named: true })
  }

  if (stops.length < MIN_STOPS) return { draft: null, reason: `only ${stops.length} stops` }
  if (insideShare(stops) < MIN_METRO_SHARE) return { draft: null, reason: "mostly outside the metro box" }

  const joined = joinWays(ways)
  if (joined.path.length < 2) return { draft: null, reason: "no usable geometry" }

  const flags: Array<string> = []
  if (joined.gaps > 0) flags.push(`${joined.gaps} geometry gap(s)`)
  if (label.name.length === 0 && (label.ref ?? "").length === 0) {
    return { draft: null, reason: "no name and no ref" }
  }

  return {
    draft: {
      mode,
      relationId: relation.id,
      name: label.name.length > 0 ? label.name : `Route ${label.ref}`,
      ref: label.ref,
      operator: label.operator,
      colour,
      path: joined.path,
      stops,
      flags
    },
    reason: null
  }
}

const railDrafts = async (clusters: StopClusters): Promise<{ drafts: Array<DraftRoute>; dropped: Array<string> }> => {
  const { lines, meta } = await readRail()
  const facts = railFacts(meta)
  const drafts: Array<DraftRoute> = []
  for (const line of lines) {
    const spec = RAIL[line.id]
    if (spec === undefined) continue
    const draft: DraftRoute = {
      mode: "rail",
      relationId: 0,
      name: spec.name,
      ref: spec.ref,
      operator: "Rail",
      colour: spec.colour,
      path: line.path,
      stops: line.stations.map((station) => {
        clusters.add(station.lat, station.lng, station.name, facts.get(`${line.id}|${station.name}`) ?? [])
        return { ref: 0, lat: station.lat, lng: station.lng, named: true }
      }),
      flags: []
    }
    drafts.push(draft)
  }
  return { drafts, dropped: [] }
}

const REVERSE_TOLERANCE_METRES = 200
const BOTH_WAYS_METRES = 400

const gapBetween = (left: DraftStop, right: DraftStop): number =>
  metresBetween(left.lat, left.lng, right.lat, right.lng)

const isReversePair = (left: DraftRoute, right: DraftRoute): boolean => {
  if (left.stops.length === 0 || left.stops.length !== right.stops.length) return false
  const leftFirst = left.stops[0]
  const leftLast = left.stops[left.stops.length - 1]
  const rightFirst = right.stops[0]
  const rightLast = right.stops[right.stops.length - 1]
  if (leftFirst === undefined || leftLast === undefined) return false
  if (rightFirst === undefined || rightLast === undefined) return false
  if (gapBetween(leftFirst, rightLast) > REVERSE_TOLERANCE_METRES) return false
  if (gapBetween(leftLast, rightFirst) > REVERSE_TOLERANCE_METRES) return false
  for (let index = 0; index < left.stops.length; index++) {
    const a = left.stops[index]
    const b = right.stops[right.stops.length - 1 - index]
    if (a === undefined || b === undefined) return false
    if (gapBetween(a, b) > REVERSE_TOLERANCE_METRES) return false
  }
  return true
}

const returnsOnItself = (draft: DraftRoute): boolean => {
  const first = draft.stops[0]
  const last = draft.stops[draft.stops.length - 1]
  if (first === undefined || last === undefined) return true
  return gapBetween(first, last) < BOTH_WAYS_METRES
}

const DIRECTION_WORD = /(north|south|east|west)bound|inbound|outbound/i

const foldReverseDirections = (drafts: ReadonlyArray<DraftRoute>): ReadonlyArray<DraftRoute> => {
  const folded = new Set<DraftRoute>()
  for (const draft of drafts) {
    if (draft.mode === "rail" || folded.has(draft) || returnsOnItself(draft)) continue
    const twin = drafts.find(
      (other) =>
        other !== draft &&
        other.mode === draft.mode &&
        !folded.has(other) &&
        !returnsOnItself(other) &&
        isReversePair(draft, other)
    )
    if (twin === undefined) continue
    if (DIRECTION_WORD.test(draft.name) && !DIRECTION_WORD.test(twin.name)) {
      folded.add(draft)
      continue
    }
    draft.flags.push(`reverse of ${twin.relationId} folded`)
    folded.add(twin)
  }
  return drafts.filter((draft) => !folded.has(draft))
}

interface AuditRow {
  readonly mode: string
  readonly ref: string
  readonly name: string
  readonly operator: string
  readonly stops: number
  readonly km: number
  readonly maxGap: number
  readonly flags: string
}

class UnionFind {
  private readonly parent: Array<number>

  constructor(size: number) {
    this.parent = Array.from({ length: size }, (_, index) => index)
  }

  find(value: number): number {
    let current = value
    while (this.parent[current] !== current) {
      this.parent[current] = this.parent[this.parent[current]]
      current = this.parent[current]
    }
    return current
  }

  union(a: number, b: number): void {
    const rootA = this.find(a)
    const rootB = this.find(b)
    if (rootA !== rootB) this.parent[rootB] = rootA
  }
}

const main = async () => {
  const clusters = new StopClusters()
  const dropped: Array<string> = []

  console.log(`[discovering] public transport routes inside the coverage box`)
  const candidates = new Map<number, { relation: OsmRelation; mode: RideMode; colour: string }>()
  const { elements } = await ask(discoveryQuery(bboxClause(METRO)), { label: "routes" })
  let rejected = 0
  for (const element of elements) {
    if (!isOsmRelation(element)) continue
    const adapter = adapterFor(element)
    if (adapter === null) continue
    const reason = adapter.exclude(element)
    if (reason !== null) {
      rejected++
      dropped.push(`${adapter.mode} ${element.id}: ${reason}`)
      continue
    }
    candidates.set(element.id, { relation: element, mode: adapter.mode, colour: adapter.colour })
  }
  const perMode = new Map<RideMode, number>()
  for (const candidate of candidates.values()) {
    perMode.set(candidate.mode, (perMode.get(candidate.mode) ?? 0) + 1)
  }
  const split = [...perMode].map(([mode, count]) => `${mode} ${count}`).join(", ")
  console.log(`  ${candidates.size} route relations (${split}), ${rejected} excluded before geometry`)

  const ids = [...candidates.keys()].sort((a, b) => a - b)
  const chunks: Array<ReadonlyArray<number>> = []
  for (let start = 0; start < ids.length; start += CHUNK) chunks.push(ids.slice(start, start + CHUNK))
  announce({ stage: "collecting", done: 0, total: chunks.length })

  const geometries = new Map<number, OsmRelation>()
  for (let index = 0; index < chunks.length; index++) {
    const { elements } = await ask(
      `[out:json][timeout:240];rel(id:${chunks[index].join(",")});out geom;`,
      { label: `geometry ${index + 1}` }
    )
    for (const element of elements) {
      if (!isGeometryRelation(element)) continue
      geometries.set(element.id, element)
    }
    announce({ stage: "collecting", done: index + 1, total: chunks.length })
  }

  console.log(`[naming] fetching stop node names`)
  const stopRefs = new Set<number>()
  for (const relation of geometries.values()) {
    for (const member of relation.members) {
      if (member.type !== "node") continue
      if (!STOP_ROLES.test(member.role ?? "")) continue
      if (member.ref !== undefined) stopRefs.add(member.ref)
    }
  }
  const names = new Map<number, string>()
  const namedIds = [...stopRefs].sort((a, b) => a - b)
  const nameChunks: Array<ReadonlyArray<number>> = []
  for (let start = 0; start < namedIds.length; start += 400) {
    nameChunks.push(namedIds.slice(start, start + 400))
  }
  announce({ stage: "naming", done: 0, total: nameChunks.length })
  for (let index = 0; index < nameChunks.length; index++) {
    const { elements } = await ask(
      `[out:json][timeout:180];node(id:${nameChunks[index].join(",")});out body;`,
      { label: `names ${index + 1}` }
    )
    for (const element of elements) {
      const node = element as { type?: string; id?: number; tags?: Record<string, string> }
      if (node.type !== "node" || node.id === undefined) continue
      const name = node.tags?.name?.trim()
      if (name !== undefined && name.length > 0) names.set(node.id, name)
    }
    announce({ stage: "naming", done: index + 1, total: nameChunks.length })
  }
  console.log(`  ${names.size} of ${stopRefs.size} stop nodes carry a name`)

  announce({ stage: "assembling" })
  const rail = await railDrafts(clusters)

  const drafts: Array<DraftRoute> = [...rail.drafts]
  const seenDirection = new Set<string>()
  for (const [relationId, candidate] of candidates) {
    const relation = geometries.get(relationId)
    if (relation === undefined) {
      dropped.push(`${candidate.mode} ${relationId}: geometry missing`)
      continue
    }
    const adapter = adapterFor(relation)
    if (adapter === null) {
      dropped.push(`${candidate.mode} ${relationId}: no adapter claims it`)
      continue
    }
    const result = draftFromRelation(relation, candidate.mode, adapter.label(relation), candidate.colour)
    if (result.draft === null) {
      dropped.push(`${candidate.mode} ${relationId}: ${String(result.reason)}`)
      continue
    }
    const direction = `${candidate.mode}|${result.draft.ref ?? ""}|${result.draft.name}`
    if (seenDirection.has(direction)) result.draft.flags.push("duplicate direction")
    seenDirection.add(direction)
    drafts.push(result.draft)
  }

  const liveDrafts = foldReverseDirections(drafts)
  console.log(`[directions] ${drafts.length - liveDrafts.length} reverse direction(s) folded into both-way routes`)

  const stopWords = new Map<number, number>()
  const encodedRoutes: Array<{
    id: string
    mode: RideMode
    name: string
    ref: string | null
    operator: string | null
    colour: string
    bidirectional: boolean
    stops: Array<{ stop: number; at: number }>
    path: ReadonlyArray<Point>
  }> = []
  const audit: Array<AuditRow> = []
  const links: Array<readonly [number, number]> = []

  for (const draft of liveDrafts) {
    const path = simplifyPath(draft.path, SIMPLIFY_METRES)
    if (path.length < 2) {
      dropped.push(`${draft.mode} ${draft.relationId}: vanished under simplification`)
      continue
    }
    const along = cumulativeMetres(path)
    const fullAlong = cumulativeMetres(draft.path)
    let previous = -1
    let offAlignment = 0
    const placed: Array<{ cluster: number; along: number }> = []
    for (const stop of draft.stops) {
      const name = names.get(stop.ref) ?? null
      const cluster = clusters.add(stop.lat, stop.lng, name, [])
      if (cluster === previous) continue
      previous = cluster
      const projection = projectOntoPath(draft.path, fullAlong, [stop.lat, stop.lng])
      if (projection.gap > STOP_GAP_METRES) {
        offAlignment++
        continue
      }
      placed.push({ cluster, along: projection.along })
    }
    if (placed.length < 2) {
      dropped.push(`${draft.mode} ${draft.relationId}: fewer than 2 stops on the alignment`)
      continue
    }
    placed.sort((a, b) => a.along - b.along)
    const positions = placed.map((item) => ({ stop: item.cluster, at: Math.round(item.along * 10) / 10 }))
    for (let index = 1; index < positions.length; index++) {
      links.push([positions[index - 1].stop, positions[index].stop] as const)
    }
    let maxGap = 0
    for (let index = 1; index < draft.path.length; index++) {
      maxGap = Math.max(
        maxGap,
        metresBetween(
          draft.path[index - 1][0],
          draft.path[index - 1][1],
          draft.path[index][0],
          draft.path[index][1]
        )
      )
    }
    if (maxGap > MAX_GAP_METRES) {
      dropped.push(`${draft.mode} ${draft.relationId}: a ${Math.round(maxGap)} m hole in the geometry`)
      continue
    }
    const routeId = draft.mode === "rail" ? `rail:${draft.ref}` : `${draft.mode}:${draft.relationId}`
    encodedRoutes.push({
      id: routeId,
      mode: draft.mode,
      name: draft.name,
      ref: draft.ref,
      operator: draft.operator,
      colour: draft.colour,
      bidirectional: draft.mode === "rail" || !returnsOnItself(draft),
      stops: positions,
      path
    })
    const km = along[along.length - 1] / 1000
    const flags = [...draft.flags]
    if (offAlignment > 0) flags.push(`${offAlignment} stops off the alignment`)
    if (km > 40) flags.push("very long")
    if (maxGap > 2000) flags.push(`max gap ${Math.round(maxGap)} m`)
    audit.push({
      mode: draft.mode,
      ref: draft.ref ?? "",
      name: draft.name,
      operator: draft.operator ?? "",
      stops: positions.length,
      km: Math.round(km * 10) / 10,
      maxGap: Math.round(maxGap),
      flags: flags.join("; ")
    })
    stopWords.set(draft.relationId, positions.length)
  }

  announce({ stage: "verifying" })
  const stops = clusters.items.map((cluster) => ({
    name: bestName(cluster),
    lat: Math.round(cluster.lat * 1e6) / 1e6,
    lng: Math.round(cluster.lng * 1e6) / 1e6,
    facts: cluster.facts
  }))
  const used = new Set<number>()
  for (const route of encodedRoutes) for (const position of route.stops) used.add(position.stop)

  const union = new UnionFind(stops.length)
  for (const [a, b] of links) union.union(a, b)
  const grid = new Map<string, Array<number>>()
  for (const index of used) {
    const stop = stops[index]
    const key = clusterCell(stop.lat, stop.lng)
    const bucket = grid.get(key)
    if (bucket === undefined) grid.set(key, [index])
    else bucket.push(index)
  }
  let walkLinks = 0
  for (const index of used) {
    const stop = stops[index]
    const row = Math.floor(stop.lat / 0.001)
    const column = Math.floor(stop.lng / 0.001)
    for (let dRow = -1; dRow <= 1; dRow++) {
      for (let dColumn = -1; dColumn <= 1; dColumn++) {
        const bucket = grid.get(`${row + dRow}:${column + dColumn}`)
        if (bucket === undefined) continue
        for (const other of bucket) {
          if (other <= index) continue
          if (metresBetween(stop.lat, stop.lng, stops[other].lat, stops[other].lng) > WALK_LINK_METRES) continue
          union.union(index, other)
          walkLinks++
        }
      }
    }
  }
  const componentSizes = new Map<number, number>()
  for (const index of used) {
    const root = union.find(index)
    componentSizes.set(root, (componentSizes.get(root) ?? 0) + 1)
  }
  const largest = componentSizes.size === 0 ? 0 : Math.max(...componentSizes.values())
  const share = used.size === 0 ? 0 : (largest / used.size) * 100

  const unnamedStops = stops.filter((stop) => stop.name === "Unnamed stop").length
  const byMode = new Map<string, number>()
  for (const route of encodedRoutes) byMode.set(route.mode, (byMode.get(route.mode) ?? 0) + 1)

  console.log(`  routes: ${encodedRoutes.length} (${[...byMode].map(([mode, count]) => `${mode} ${count}`).join(", ")})`)
  console.log(`  stops: ${used.size} used of ${stops.length} clustered, ${unnamedStops} unnamed`)
  console.log(`  walk links under ${WALK_LINK_METRES} m: ${walkLinks}`)
  console.log(
    `  components: ${componentSizes.size}, largest ${largest} of ${used.size} stops ` +
      `(${share.toFixed(1)}%)`
  )

  announce({ stage: "writing" })
  const generatedAt = new Date().toISOString()
  const encoded = encodeNetwork({
    stops,
    routes: encodedRoutes.map((route) => ({
      id: route.id,
      mode: route.mode,
      name: route.name,
      ref: route.ref,
      operator: route.operator,
      colour: route.colour,
      bidirectional: route.bidirectional,
      stops: route.stops,
      path: route.path
    })),
    generatedAt
  })

  await mkdir("public", { recursive: true })
  await mkdir("docs", { recursive: true })
  const json = `${JSON.stringify(encoded)}\n`
  await writeFile("public/network.json", json, "utf8")

  const auditLines = [
    "# Network audit",
    "",
    `Generated ${generatedAt} from OpenStreetMap route relations.`,
    "",
    `${encodedRoutes.length} routes, ${used.size} stops, ${componentSizes.size} components.`,
    `Largest component holds ${largest} of ${used.size} stops (${share.toFixed(1)}%).`,
    "",
    "| mode | ref | name | operator | stops | km | max gap | flags |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |"
  ]
  for (const row of [...audit].sort((a, b) => a.mode.localeCompare(b.mode) || a.name.localeCompare(b.name))) {
    auditLines.push(
      `| ${row.mode} | ${row.ref} | ${row.name.replace(/\|/g, "/")} | ${row.operator.replace(/\|/g, "/")} | ` +
        `${row.stops} | ${row.km} | ${row.maxGap} | ${row.flags} |`
    )
  }
  auditLines.push("", "## Dropped", "")
  for (const reason of dropped.sort()) auditLines.push(`- ${reason}`)
  await writeFile("docs/network-audit.md", `${auditLines.join("\n")}\n`, "utf8")

  announce({ stage: "done", stops: stops.length, routes: encodedRoutes.length, bytes: json.length })
  console.log(`  modes known to the app: ${Object.keys(MODES).join(", ")}`)
}

try {
  await main()
} catch (error) {
  announce({ stage: "failed", reason: String(error) })
  throw error
}
