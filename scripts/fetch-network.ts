import { readFile, writeFile } from "node:fs/promises"

const ENDPOINT = "https://overpass-api.de/api/interpreter"
const RELATIONS = { lrt1: 110418, lrt2: 8000264, mrt3: 109159 } as const
const TRACK_ROLES = new Set(["", "forward", "backward"])
const EXPECTED: Record<keyof typeof RELATIONS, { stations: number; minKm: number; maxKm: number }> = {
  lrt1: { stations: 25, minKm: 22, maxKm: 27 },
  lrt2: { stations: 13, minKm: 15.5, maxKm: 19 },
  mrt3: { stations: 13, minKm: 16, maxKm: 18 }
}
const STATION_ALIASES: Record<string, string> = {
  "Yamaha Monumento": "Monumento",
  "Southbound - LRT-1 Central Terminal Station": "Central Terminal",
  "/": "United Nations"
}

type LineId = keyof typeof RELATIONS
type Point = [number, number]

interface Member {
  readonly type: string
  readonly ref?: number
  readonly role?: string
  readonly geometry?: ReadonlyArray<{ lat: number; lon: number }>
}

interface Relation {
  readonly type: string
  readonly id: number
  readonly members: ReadonlyArray<Member>
}

interface Node {
  readonly type: string
  readonly id: number
  readonly lat: number
  readonly lon: number
  readonly tags?: Record<string, string>
}

const normalise = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "")

const query = async (data: string): Promise<ReadonlyArray<unknown>> => {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const response = await fetch(ENDPOINT, {
        method: "POST",
        headers: {
          "User-Agent": "manila-rail-map/0.1 (build-time geometry fetch)",
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: new URLSearchParams({ data }).toString(),
        signal: AbortSignal.timeout(180_000)
      })
      if (response.status !== 200) throw new Error(`HTTP ${response.status}`)
      const json = (await response.json()) as { elements: ReadonlyArray<unknown> }
      return json.elements
    } catch (error) {
      if (attempt === 4) throw error
      console.warn(`overpass attempt ${attempt} failed: ${String(error)}`)
      await new Promise((resolve) => setTimeout(resolve, attempt * 8000))
    }
  }
  throw new Error("unreachable")
}

const round = (value: number): number => Math.round(value * 1e6) / 1e6

const metres = (a: Point, b: Point): number => {
  const toRadians = (degrees: number) => (degrees * Math.PI) / 180
  const dLat = toRadians(b[0] - a[0])
  const dLng = toRadians(b[1] - a[1])
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(a[0])) * Math.cos(toRadians(b[0])) * Math.sin(dLng / 2) ** 2
  return 2 * 6371000 * Math.asin(Math.sqrt(h))
}

const joinTrack = (
  ways: ReadonlyArray<ReadonlyArray<Point>>
): { path: Array<Point>; used: number; skipped: number } => {
  const path: Array<Point> = []
  let used = 0
  let skipped = 0
  for (const way of ways) {
    if (way.length < 2) {
      skipped++
      continue
    }
    if (path.length === 0) {
      path.push(...way)
      used++
      continue
    }
    const last = path[path.length - 1]
    const head = way[0]
    const tail = way[way.length - 1]
    const toHead = metres(last, head)
    const toTail = metres(last, tail)
    if (Math.min(toHead, toTail) > 400) {
      skipped++
      continue
    }
    const ordered = toHead <= toTail ? way : [...way].reverse()
    const joined = metres(ordered[0], last) < 1
    for (const point of joined ? ordered.slice(1) : ordered) {
      const previous = path[path.length - 1]
      if (metres(previous, point) < 0.5) continue
      path.push(point)
    }
    used++
  }
  return { path, used, skipped }
}

const cumulative = (path: ReadonlyArray<Point>): Array<number> => {
  const along: Array<number> = [0]
  for (let index = 1; index < path.length; index++) {
    along.push(along[index - 1] + metres(path[index - 1], path[index]))
  }
  return along
}

const project = (
  path: ReadonlyArray<Point>,
  along: ReadonlyArray<number>,
  point: Point
): { along: number; gap: number } => {
  let best = { along: 0, gap: Number.POSITIVE_INFINITY }
  for (let index = 1; index < path.length; index++) {
    const [latA, lngA] = path[index - 1]
    const [latB, lngB] = path[index]
    const scale = Math.cos((((latA + latB) / 2) * Math.PI) / 180)
    const dx = (lngB - lngA) * scale
    const dy = latB - latA
    const lengthSquared = dx * dx + dy * dy
    const t =
      lengthSquared === 0
        ? 0
        : Math.max(
            0,
            Math.min(1, (((point[1] - lngA) * scale) * dx + (point[0] - latA) * dy) / lengthSquared)
          )
    const closest: Point = [latA + (latB - latA) * t, lngA + (lngB - lngA) * t]
    const gap = metres(closest, point)
    if (gap < best.gap) {
      best = { along: along[index - 1] + (along[index] - along[index - 1]) * t, gap }
    }
  }
  return best
}

const metaNames = async (): Promise<Map<LineId, Map<string, string>>> => {
  const raw = JSON.parse(await readFile("src/data/station-meta.json", "utf8")) as {
    stations: ReadonlyArray<{ line: LineId; name: string }>
  }
  const byLine = new Map<LineId, Map<string, string>>()
  for (const station of raw.stations) {
    const entry = byLine.get(station.line) ?? new Map<string, string>()
    entry.set(normalise(station.name), station.name)
    byLine.set(station.line, entry)
  }
  return byLine
}

const build = async () => {
  const ids = Object.values(RELATIONS).join(",")
  const geometry = (await query(`[out:json][timeout:180];rel(id:${ids});out geom;`)) as ReadonlyArray<Relation>

  const stationsByRelation = new Map<number, Set<number>>()
  const waysByRelation = new Map<number, Array<ReadonlyArray<Point>>>()
  const skippedRoles = new Map<string, number>()

  for (const relation of geometry) {
    if (relation.type !== "relation") continue
    const ways: Array<ReadonlyArray<Point>> = []
    const stops = stationsByRelation.get(relation.id) ?? new Set<number>()
    for (const member of relation.members) {
      const role = member.role ?? ""
      if (member.type === "way" && member.geometry !== undefined) {
        if (!TRACK_ROLES.has(role)) {
          skippedRoles.set(role, (skippedRoles.get(role) ?? 0) + 1)
          continue
        }
        ways.push(member.geometry.map((node) => [round(node.lat), round(node.lon)] as Point))
      } else if (member.type === "node" && role.startsWith("stop") && member.ref !== undefined) {
        stops.add(member.ref)
      }
    }
    waysByRelation.set(relation.id, ways)
    stationsByRelation.set(relation.id, stops)
  }

  const allStopIds = [...new Set([...stationsByRelation.values()].flatMap((stops) => [...stops]))]
  const stationNodes = (await query(
    `[out:json][timeout:120];node(id:${allStopIds.join(",")});out body;`
  )) as ReadonlyArray<Node>
  const nodesById = new Map(
    stationNodes.filter((node) => node.type === "node").map((node) => [node.id, node])
  )
  const meta = await metaNames()

  const lines = Object.entries(RELATIONS).map(([id, relationId]) => {
    const relation = geometry.find((candidate) => candidate.id === relationId)
    if (relation === undefined) throw new Error(`relation ${relationId} missing`)
    const { path: rawPath, used, skipped } = joinTrack(waysByRelation.get(relationId) ?? [])
    const rawAlong = cumulative(rawPath)
    const wanted = meta.get(id as LineId) ?? new Map<string, string>()
    const unmatched: Array<string> = []
    const seen = new Set<string>()

    const placed = [...(stationsByRelation.get(relationId) ?? new Set<number>())]
      .flatMap((stationId) => {
        const node = nodesById.get(stationId)
        if (node === undefined) return []
        const tagged = node.tags?.name
        if (tagged === undefined) return []
        const canonical = meta.get(id as LineId)?.get(normalise(STATION_ALIASES[tagged] ?? tagged))
        if (canonical === undefined) {
          unmatched.push(tagged)
          return []
        }
        if (seen.has(canonical)) return []
        seen.add(canonical)
        const near = project(rawPath, rawAlong, [node.lat, node.lon])
        return [{ name: canonical, lat: round(node.lat), lng: round(node.lon), ...near }]
      })
      .sort((a, b) => a.along - b.along)

    if (placed.length === 0) throw new Error(`${id}: no stations landed on the track`)

    const path: Array<Point> = []
    let cursor = 0
    for (let index = 0; index < placed.length; index++) {
      const station = placed[index]
      const push = (point: Point) => {
        const previous = path[path.length - 1]
        if (previous === undefined || metres(previous, point) > 0.5) path.push(point)
      }
      push([station.lat, station.lng])
      const end = index + 1 < placed.length ? placed[index + 1].along : Number.POSITIVE_INFINITY
      while (cursor < rawPath.length && rawAlong[cursor] <= station.along) cursor++
      while (cursor < rawPath.length && rawAlong[cursor] < end) {
        push(rawPath[cursor])
        cursor++
      }
    }

    const missing = [...wanted.values()].filter((name) => !seen.has(name))

    return {
      id: id as LineId,
      relationId,
      used,
      skipped,
      path,
      stations: placed.map(({ name, lat, lng }) => ({ name, lat, lng })),
      worstGap: Math.max(...placed.map((station) => station.gap)),
      unmatched,
      missing
    }
  })

  return { lines, skippedRoles }
}

const verify = (lines: Awaited<ReturnType<typeof build>>["lines"]) => {
  const problems: Array<string> = []
  if (lines.length !== 3) problems.push(`expected 3 lines, got ${lines.length}`)
  for (const line of lines) {
    const expected = EXPECTED[line.id]
    const along = cumulative(line.path)
    const totalKm = along[along.length - 1] / 1000
    let maxGap = 0
    for (let index = 1; index < line.path.length; index++) {
      maxGap = Math.max(maxGap, metres(line.path[index - 1], line.path[index]))
    }
    console.log(
      `${line.id}: relation ${line.relationId} ways=${line.used}/${line.used + line.skipped} ` +
        `points=${line.path.length} length=${totalKm.toFixed(2)}km maxGap=${Math.round(maxGap)}m ` +
        `worstStationOffset=${Math.round(line.worstGap)}m stations=${line.stations.length}`
    )
    console.log(`   ${line.stations.map((station) => station.name).join(" | ")}`)
    if (line.unmatched.length > 0) console.log(`   unmatched OSM names: ${line.unmatched.join(" | ")}`)
    if (line.missing.length > 0) {
      problems.push(`${line.id}: no OSM station matched ${line.missing.join(" | ")}`)
    }
    if (line.stations.length !== expected.stations) {
      problems.push(`${line.id}: ${line.stations.length} stations, expected ${expected.stations}`)
    }
    if (totalKm < expected.minKm || totalKm > expected.maxKm) {
      problems.push(`${line.id}: length ${totalKm.toFixed(2)} km outside ${expected.minKm}-${expected.maxKm} km`)
    }
    if (maxGap > 1200) problems.push(`${line.id}: a ${Math.round(maxGap)} m straight jump suggests a broken join`)
    if (line.worstGap > 250) problems.push(`${line.id}: a station sits ${Math.round(line.worstGap)} m off the track`)
  }
  return problems
}

const main = async () => {
  const { lines, skippedRoles } = await build()
  if (skippedRoles.size > 0) {
    console.log(`non-track way roles skipped: ${JSON.stringify(Object.fromEntries(skippedRoles))}`)
  }
  const problems = verify(lines)
  if (problems.length > 0) {
    console.error("VERIFICATION FAILED")
    for (const problem of problems) console.error(` - ${problem}`)
    process.exitCode = 1
    return
  }
  const payload = {
    fetchedAt: new Date().toISOString(),
    source: ENDPOINT,
    relations: RELATIONS,
    lines: lines.map(({ id, path, stations }) => ({ id, path, stations }))
  }
  await writeFile("src/data/osm-network.json", `${JSON.stringify(payload, null, 2)}\n`, "utf8")
  console.log("wrote src/data/osm-network.json")
}

await main()
