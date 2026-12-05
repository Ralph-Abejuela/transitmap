import type { RideMode } from "../src/domain/modes.ts"
import type { Point } from "../src/domain/model.ts"

export interface OsmMember {
  readonly type: "node" | "way" | "relation"
  readonly ref: number
  readonly role: string
  readonly lat?: number
  readonly lon?: number
  readonly geometry?: ReadonlyArray<{ lat: number; lon: number }>
}

export interface OsmRelation {
  readonly type: "relation"
  readonly id: number
  readonly tags: Record<string, string>
  readonly members: ReadonlyArray<OsmMember>
}

export interface DraftStop {
  readonly ref: number
  readonly lat: number
  readonly lng: number
  readonly named: boolean
}

export interface DraftRoute {
  readonly mode: RideMode
  readonly relationId: number
  readonly name: string
  readonly ref: string | null
  readonly operator: string | null
  readonly colour: string
  readonly path: ReadonlyArray<Point>
  readonly stops: ReadonlyArray<DraftStop>
  readonly flags: Array<string>
}

export type Exclusion = string | null

export interface Adapter {
  readonly mode: RideMode
  readonly colour: string
  readonly summary: string
  readonly claims: (relation: OsmRelation) => boolean
  readonly exclude: (relation: OsmRelation) => Exclusion
  readonly label: (relation: OsmRelation) => {
    readonly name: string
    readonly ref: string | null
    readonly operator: string | null
  }
}

const ROUTE_VALUES = "^(bus|share_taxi|minibus|jeepney|ferry)$"

export const discoveryQuery = (box: string): string =>
  `[out:json][timeout:300];relation["type"="route"]["route"~"${ROUTE_VALUES}"](${box});out tags;`

const tag = (relation: OsmRelation, key: string): string | null => {
  const value = relation.tags[key]
  return value === undefined || value.trim().length === 0 ? null : value.trim()
}

const has = (relation: OsmRelation, key: string): boolean => relation.tags[key] !== undefined

const OUT_OF_SERVICE = ["construction", "proposed", "disused", "abandoned", "planned", "razed"]

const statusExclusion = (relation: OsmRelation): Exclusion => {
  for (const key of OUT_OF_SERVICE) {
    if (has(relation, key)) return `tagged ${key}`
  }
  const route = tag(relation, "route")
  if (route !== null && OUT_OF_SERVICE.some((value) => route.includes(value))) {
    return `route=${route}`
  }
  return null
}

const labelled = (relation: OsmRelation): { name: string; ref: string | null; operator: string | null } => ({
  name: tag(relation, "name") ?? "",
  ref: tag(relation, "ref"),
  operator: tag(relation, "operator")
})

const JEEPNEY_WORDS = /jeep|e-?jeep|dyip|tricycle|e-?trike/i

const saysJeepney = (relation: OsmRelation): boolean => {
  if (JEEPNEY_WORDS.test(tag(relation, "name") ?? "")) return true
  if (JEEPNEY_WORDS.test(tag(relation, "operator") ?? "")) return true
  return tag(relation, "bus") === "share_taxi" || tag(relation, "vehicle") === "share_taxi"
}

export const bus: Adapter = {
  mode: "bus",
  colour: "#c2410c",
  summary: "route=bus",
  claims: (relation) => tag(relation, "route") === "bus",
  exclude: statusExclusion,
  label: labelled
}

export const jeepney: Adapter = {
  mode: "jeepney",
  colour: "#ca8a04",
  summary: "route=share_taxi, route=minibus, or a route=bus marked as a shared taxi or run by a jeepney operator",
  claims: (relation) => {
    const route = tag(relation, "route")
    if (route === "share_taxi" || route === "minibus" || route === "jeepney") return true
    return route === "bus" && saysJeepney(relation)
  },
  exclude: statusExclusion,
  label: labelled
}

export const ferry: Adapter = {
  mode: "ferry",
  colour: "#0f766e",
  summary: "route=ferry operated by the Pasig River Ferry Service",
  claims: (relation) => tag(relation, "route") === "ferry",
  exclude: (relation) => {
    const status = statusExclusion(relation)
    if (status !== null) return status
    const operator = tag(relation, "operator") ?? ""
    if (/pasig river ferry/i.test(operator)) return null
    const name = tag(relation, "name") ?? ""
    if (/pasig river ferry|\bprfs\b/i.test(name)) return null
    return `operator "${operator}" is not the Pasig River Ferry Service`
  },
  label: labelled
}

export const SEA_ADAPTERS: ReadonlyArray<Adapter> = [jeepney, ferry, bus]

export const adapterFor = (relation: OsmRelation): Adapter | null => {
  for (const adapter of SEA_ADAPTERS) {
    if (!adapter.claims(relation)) continue
    return adapter
  }
  return null
}

export const STOP_ROLES = /^(stop|platform)(_(entry|exit)_only)?$/

export const isOsmRelation = (element: unknown): element is OsmRelation =>
  (element as Partial<OsmRelation>).type === "relation"

export const isGeometryRelation = (element: unknown): element is OsmRelation =>
  isOsmRelation(element) && Array.isArray(element.members)
