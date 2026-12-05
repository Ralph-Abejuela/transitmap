import { Context, Effect, Layer, Ref, Schema } from "effect"
import type { GazetteerEntry } from "../domain/places.ts"
import { GazetteerFileSchema } from "../domain/schema.ts"

export interface GazetteerShape {
  readonly load: Effect.Effect<ReadonlyArray<GazetteerEntry>>
}

const decodePlaces = (body: unknown): ReadonlyArray<GazetteerEntry> => {
  try {
    return Schema.decodeUnknownSync(GazetteerFileSchema)(body).places
  } catch {
    return []
  }
}

export class Gazetteer extends Context.Service<Gazetteer, GazetteerShape>()("rail/Gazetteer") {
  static readonly fromUrl = (url: string): Layer.Layer<Gazetteer> =>
    Layer.effect(
      Gazetteer,
      Effect.gen(function* () {
        const cell = yield* Ref.make<ReadonlyArray<GazetteerEntry> | null>(null)
        const load = Effect.gen(function* () {
          const cached = yield* Ref.get(cell)
          if (cached !== null) return cached
          const body = yield* Effect.tryPromise({
            try: async () => {
              const response = await fetch(url)
              if (!response.ok) throw new Error(`${response.status} ${response.statusText}`.trim())
              return (await response.json()) as unknown
            },
            catch: (error) => new Error(String(error))
          }).pipe(Effect.catch(() => Effect.succeed<unknown>(null)))
          const places = body === null ? [] : decodePlaces(body)
          yield* Ref.set(cell, places)
          return places
        })
        return { load }
      })
    )

  static readonly empty: Layer.Layer<Gazetteer> = Layer.succeed(Gazetteer, {
    load: Effect.succeed([])
  })
}
