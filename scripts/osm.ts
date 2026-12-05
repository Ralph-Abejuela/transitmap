import { createHash } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

const ENDPOINTS: ReadonlyArray<string> = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter"
]

const RAW = "scripts/raw"

export interface Bbox {
  readonly south: number
  readonly west: number
  readonly north: number
  readonly east: number
}

export const METRO: Bbox = { south: 14.35, west: 120.9, north: 14.78, east: 121.12 }

export const bboxClause = (box: Bbox): string => `${box.south},${box.west},${box.north},${box.east}`

export type AskState =
  | { readonly status: "queued" }
  | { readonly status: "replaying"; readonly bytes: number }
  | { readonly status: "requesting"; readonly endpoint: string; readonly attempt: number }
  | { readonly status: "backing-off"; readonly attempt: number; readonly waitMs: number }
  | { readonly status: "ok"; readonly elements: ReadonlyArray<unknown>; readonly bytes: number }
  | { readonly status: "failed"; readonly attempts: number; readonly reason: string }

export interface AskResult {
  readonly state: AskState
  readonly elements: ReadonlyArray<unknown>
}

const sleep = async (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

const cachePath = (query: string): string =>
  join(RAW, `${createHash("sha1").update(query).digest("hex")}.json`)

const readCache = async (query: string): Promise<string | null> => {
  try {
    return await readFile(cachePath(query), "utf8")
  } catch {
    return null
  }
}

export const ask = async (
  query: string,
  options: { readonly attempts?: number; readonly label?: string } = {}
): Promise<AskResult> => {
  const attempts = options.attempts ?? 8
  const label = options.label ?? "query"
  let state: AskState = { status: "queued" }

  const cached = await readCache(query)
  if (cached !== null) {
    const parsed = JSON.parse(cached) as { elements?: ReadonlyArray<unknown> }
    if (Array.isArray(parsed.elements)) {
      state = { status: "replaying", bytes: cached.length }
      console.log(`  ${label}: replaying ${(cached.length / 1024).toFixed(0)} kB from cache`)
      return { state: { status: "ok", elements: parsed.elements, bytes: cached.length }, elements: parsed.elements }
    }
  }

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const endpoint = ENDPOINTS[(attempt - 1) % ENDPOINTS.length]
    state = { status: "requesting", endpoint, attempt }
    try {
      console.log(`  ${label}: attempt ${attempt} on ${new URL(endpoint).host}`)
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "manila-rail-map/0.1 (network build)"
        },
        body: new URLSearchParams({ data: query }),
        signal: AbortSignal.timeout(300_000)
      })
      const text = await response.text()
      if (!response.ok) {
        state = { status: "failed", attempts: attempt, reason: `HTTP ${response.status}` }
        throw new Error(`HTTP ${response.status}: ${text.replace(/\s+/g, " ").slice(0, 240)}`)
      }
      let parsed: { elements?: ReadonlyArray<unknown>; remark?: string }
      try {
        parsed = JSON.parse(text) as { elements?: ReadonlyArray<unknown>; remark?: string }
      } catch {
        throw new Error(`not JSON: ${text.replace(/\s+/g, " ").slice(0, 240)}`)
      }
      if (!Array.isArray(parsed.elements)) throw new Error("response has no elements array")
      await mkdir(RAW, { recursive: true })
      await writeFile(cachePath(query), text, "utf8")
      if (parsed.remark !== undefined) console.log(`  ${label}: server remark "${parsed.remark}"`)
      const ok: AskState = { status: "ok", elements: parsed.elements, bytes: text.length }
      console.log(`  ${label}: ${parsed.elements.length} elements, ${(text.length / 1024).toFixed(0)} kB`)
      return { state: ok, elements: parsed.elements }
    } catch (error) {
      const waitMs = Math.min(90_000, attempt * 10_000)
      state = { status: "backing-off", attempt, waitMs }
      console.warn(`  ${label}: attempt ${attempt} failed (${String(error).slice(0, 100)})`)
      if (attempt < attempts) await sleep(waitMs)
    }
  }

  return {
    state: { status: "failed", attempts, reason: JSON.stringify(state) },
    elements: []
  }
}

export const boundsOf = (elements: ReadonlyArray<unknown>): Bbox | null => {
  let south = Number.POSITIVE_INFINITY
  let west = Number.POSITIVE_INFINITY
  let north = Number.NEGATIVE_INFINITY
  let east = Number.NEGATIVE_INFINITY
  for (const element of elements) {
    const bounds = (element as { bounds?: { minlat?: number; minlon?: number; maxlat?: number; maxlon?: number } }).bounds
    if (bounds?.minlat === undefined || bounds.minlon === undefined) continue
    if (bounds.maxlat === undefined || bounds.maxlon === undefined) continue
    south = Math.min(south, bounds.minlat)
    west = Math.min(west, bounds.minlon)
    north = Math.max(north, bounds.maxlat)
    east = Math.max(east, bounds.maxlon)
  }
  return Number.isFinite(south) ? { south, west, north, east } : null
}
