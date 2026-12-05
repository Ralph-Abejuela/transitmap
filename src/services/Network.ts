import { Context, Effect, Layer, Ref, Schema } from "effect"
import { buildIndex } from "../domain/network.ts"
import type { NetworkIndex } from "../domain/network.ts"
import { decodeNetwork, EncodedNetwork } from "../domain/wire.ts"

export type NetworkState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly index: NetworkIndex }
  | { readonly status: "failed"; readonly reason: string }

export type NetworkLoad =
  | { readonly ok: true; readonly index: NetworkIndex }
  | { readonly ok: false; readonly reason: string }

export type SourceResult =
  | { readonly ok: true; readonly body: unknown }
  | { readonly ok: false; readonly reason: string }

export interface NetworkSourceShape {
  readonly read: Effect.Effect<SourceResult>
}

export class NetworkSource extends Context.Service<NetworkSource, NetworkSourceShape>()(
  "rail/NetworkSource"
) {
  static readonly fromUrl = (url: string): Layer.Layer<NetworkSource> =>
    Layer.succeed(NetworkSource, {
      read: Effect.tryPromise({
        try: async () => {
          const response = await fetch(url)
          if (!response.ok) throw new Error(`${response.status} ${response.statusText}`.trim())
          return (await response.json()) as unknown
        },
        catch: (error) => new Error(String(error))
      }).pipe(
        Effect.map((body): SourceResult => ({ ok: true, body })),
        Effect.catch((error) => Effect.succeed<SourceResult>({ ok: false, reason: String(error) }))
      )
    })

  static readonly fixture = (body: unknown): Layer.Layer<NetworkSource> =>
    Layer.succeed(NetworkSource, { read: Effect.succeed<SourceResult>({ ok: true, body }) })
}

export interface NetworkShape {
  readonly current: Effect.Effect<NetworkState>
  readonly load: Effect.Effect<NetworkLoad>
}

export class Network extends Context.Service<Network, NetworkShape>()("rail/Network") {
  static readonly layer: Layer.Layer<Network, never, NetworkSource> = Layer.effect(
    Network,
    Effect.gen(function* () {
      const source = yield* NetworkSource
      const cell = yield* Ref.make<NetworkState>({ status: "idle" })

      const current = Effect.gen(function* () {
        return yield* Ref.get(cell)
      })

      const load = Effect.gen(function* () {
        const before = yield* Ref.get(cell)
        if (before.status === "ready") {
          return { ok: true as const, index: before.index }
        }
        yield* Ref.set(cell, { status: "loading" })
        const source_ = yield* source.read
        if (!source_.ok) {
          yield* Ref.set(cell, { status: "failed", reason: source_.reason })
          return { ok: false as const, reason: source_.reason }
        }
        try {
          const encoded = Schema.decodeUnknownSync(EncodedNetwork)(source_.body)
          const decoded = decodeNetwork(encoded)
          const index = buildIndex(decoded.stops, decoded.routes)
          yield* Ref.set(cell, { status: "ready", index })
          return { ok: true as const, index }
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          yield* Ref.set(cell, { status: "failed", reason })
          return { ok: false as const, reason }
        }
      })

      return { current, load }
    })
  )
}
