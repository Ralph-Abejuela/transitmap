import { Context, Effect, Layer, Ref } from "effect"
import type { Itinerary, Leg, Point } from "../domain/model.ts"

export interface Walk {
  readonly path: ReadonlyArray<Point>
  readonly metres: number
  readonly seconds: number
}

export interface FootpathShape {
  readonly route: (from: Point, to: Point) => Effect.Effect<Walk | null>
}

const keyOf = (from: Point, to: Point): string =>
  `${from[0].toFixed(5)},${from[1].toFixed(5)}|${to[0].toFixed(5)},${to[1].toFixed(5)}`

interface OsrmRoute {
  readonly distance?: number
  readonly duration?: number
  readonly geometry?: { readonly coordinates?: ReadonlyArray<ReadonlyArray<number>> }
}

export const decodeFootpath = (body: unknown): Walk | null => {
  if (body === null || typeof body !== "object") return null
  const routes = (body as { routes?: ReadonlyArray<OsrmRoute> }).routes
  const route = routes?.[0]
  if (route === undefined || route === null) return null
  if (typeof route.distance !== "number" || typeof route.duration !== "number") return null
  const path: Array<Point> = []
  for (const pair of route.geometry?.coordinates ?? []) {
    const lng = pair[0]
    const lat = pair[1]
    if (lng === undefined || lat === undefined) return null
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
    path.push([lat, lng])
  }
  if (path.length < 2) return null
  return { path, metres: route.distance, seconds: route.duration }
}

export const withFootpaths = (
  footpath: FootpathShape,
  itinerary: Itinerary
): Effect.Effect<Itinerary> =>
  Effect.gen(function* () {
    const legs = yield* Effect.forEach(itinerary.legs, (leg): Effect.Effect<Leg> => {
      if (leg.mode !== "walk" || leg.metres < 1) return Effect.succeed(leg)
      return footpath
        .route([leg.from.lat, leg.from.lng], [leg.to.lat, leg.to.lng])
        .pipe(
          Effect.map((walk) =>
            walk === null
              ? leg
              : { ...leg, path: walk.path, metres: walk.metres, seconds: walk.seconds }
          )
        )
    })
    return {
      legs,
      metres: legs.reduce((total, leg) => total + leg.metres, 0),
      seconds: legs.reduce((total, leg) => total + leg.seconds, 0),
      boardings: itinerary.boardings
    }
  })

export class Footpath extends Context.Service<Footpath, FootpathShape>()("rail/Footpath") {
  static readonly fromUrl = (base: string): Layer.Layer<Footpath> =>
    Layer.effect(
      Footpath,
      Effect.gen(function* () {
        const cache = yield* Ref.make<ReadonlyMap<string, Walk | null>>(new Map())
        const route = (from: Point, to: Point): Effect.Effect<Walk | null> =>
          Effect.gen(function* () {
            const key = keyOf(from, to)
            const known = (yield* Ref.get(cache)).get(key)
            if (known !== undefined) return known
            const url = `${base}/${from[1]},${from[0]};${to[1]},${to[0]}?overview=full&geometries=geojson`
            const body = yield* Effect.tryPromise({
              try: async () => {
                const response = await fetch(url)
                if (!response.ok) throw new Error(`${response.status} ${response.statusText}`.trim())
                return (await response.json()) as unknown
              },
              catch: (error) => new Error(String(error))
            }).pipe(Effect.catch(() => Effect.succeed<unknown>(null)))
            const walk = body === null ? null : decodeFootpath(body)
            yield* Ref.update(cache, (current) => new Map(current).set(key, walk))
            return walk
          })
        return { route }
      })
    )

  static readonly none: Layer.Layer<Footpath> = Layer.succeed(Footpath, {
    route: () => Effect.succeed(null)
  })
}
