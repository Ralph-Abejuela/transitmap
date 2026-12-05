import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import { encodeNetwork } from "../domain/wire.ts"
import { Network, NetworkSource } from "./Network.ts"

const body = encodeNetwork({
  generatedAt: "2026-01-01T00:00:00.000Z",
  stops: [
    { name: "Alpha", lat: 14.6, lng: 121.0, facts: [] },
    { name: "Bravo", lat: 14.601, lng: 121.01, facts: [] }
  ],
  routes: [
    {
      id: "bus:1",
      mode: "bus",
      name: "Route 1",
      ref: "1",
      operator: null,
      colour: "#c2410c",
      bidirectional: false,
      stops: [
        { stop: 0, at: 0 },
        { stop: 1, at: 1 }
      ],
      path: [
        [14.6, 121.0],
        [14.601, 121.01]
      ]
    }
  ]
})

const withFixture = (content: unknown) =>
  Network.layer.pipe(Layer.provide(NetworkSource.fixture(content)))

const run = async <A>(program: Effect.Effect<A, never, Network>, content: unknown): Promise<A> =>
  Effect.runPromise(program.pipe(Effect.provide(withFixture(content))))

const sequence = Effect.gen(function* () {
  const network = yield* Network
  const before = yield* network.current
  const loaded = yield* network.load
  const after = yield* network.current
  const again = yield* network.load
  return { before, loaded, after, again }
})

describe("Network service", () => {
  it("starts idle and reaches ready", async () => {
    const result = await run(sequence, body)
    expect(result.before.status).toBe("idle")
    expect(result.loaded.ok).toBe(true)
    expect(result.after.status).toBe("ready")
  })

  it("indexes the routes it loaded", async () => {
    const result = await run(sequence, body)
    if (!result.loaded.ok) throw new Error("expected a loaded network")
    expect(result.loaded.index.stops).toHaveLength(2)
    expect(result.loaded.index.counts.get("bus")).toBe(1)
    expect(result.loaded.index.routesByStopId.get("0")).toHaveLength(1)
  })

  it("reuses the index instead of refetching", async () => {
    const result = await run(sequence, body)
    if (!result.loaded.ok || !result.again.ok) throw new Error("expected a loaded network")
    expect(result.again.index).toBe(result.loaded.index)
  })

  it("reports a schema failure as a failed state with a reason", async () => {
    const result = await run(sequence, { stops: "not an array" })
    expect(result.loaded.ok).toBe(false)
    expect(result.after.status).toBe("failed")
    if (result.after.status !== "failed") throw new Error("expected failed")
    expect(result.after.reason.length).toBeGreaterThan(0)
  })

  it("never reports ready after a failure", async () => {
    const result = await run(sequence, { routes: [] })
    expect(result.after.status).toBe("failed")
  })
})
