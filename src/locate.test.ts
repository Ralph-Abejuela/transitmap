import { Effect } from "effect"
import fc from "fast-check"
import { describe, expect, it } from "vitest"
import { locate, locateFailureMessage, zoomForAccuracy } from "./Locate.ts"
import type { GeolocationPort, PositionFault, PositionFix, PositionOptions } from "./Locate.ts"

const fix = (lat: number, lng: number, accuracy: number): PositionFix => ({
  coords: { latitude: lat, longitude: lng, accuracy }
})

const fault = (code: number, message = "raw"): PositionFault => ({ code, message })

interface Scripted {
  readonly port: GeolocationPort
  readonly calls: Array<PositionOptions>
}

const scripted = (outcomes: ReadonlyArray<PositionFix | PositionFault>): Scripted => {
  const calls: Array<PositionOptions> = []
  return {
    calls,
    port: {
      getCurrentPosition: (onFix, onFault, options) => {
        calls.push(options)
        const outcome = outcomes[Math.min(calls.length - 1, outcomes.length - 1)]
        if (outcome !== undefined && "coords" in outcome) onFix(outcome)
        else if (outcome !== undefined) onFault(outcome)
      }
    }
  }
}

const run = (scriptedPort: Scripted) => Effect.runPromise(locate(scriptedPort.port))

describe("locate", () => {
  it("reports the first fix, its accuracy and a narrow first timeout", async () => {
    const scriptedPort = scripted([fix(14.55, 121.0, 25)])
    expect(await run(scriptedPort)).toEqual({ ok: true, lat: 14.55, lng: 121.0, accuracy: 25 })
    expect(scriptedPort.calls.map((options) => options.timeout)).toEqual([12_000])
    expect(scriptedPort.calls[0]?.enableHighAccuracy).toBe(false)
  })

  it("retries once when the browser times out, then reports the fix", async () => {
    const scriptedPort = scripted([fault(3, "Timeout expired"), fix(14.5, 121.0, 60)])
    expect(await run(scriptedPort)).toEqual({ ok: true, lat: 14.5, lng: 121.0, accuracy: 60 })
    expect(scriptedPort.calls.map((options) => options.timeout)).toEqual([12_000, 20_000])
  })

  it("explains a timeout after the retry is spent", async () => {
    const scriptedPort = scripted([fault(3, "Timeout expired")])
    expect(await run(scriptedPort)).toEqual({
      ok: false,
      message: locateFailureMessage(3, "Timeout expired")
    })
    expect(scriptedPort.calls).toHaveLength(2)
  })

  it("retries a timeout and nothing else", () => {
    fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 4 }), async (code) => {
        const scriptedPort = scripted([fault(code)])
        const outcome = await run(scriptedPort)
        expect(outcome.ok).toBe(false)
        expect(scriptedPort.calls).toHaveLength(code === 3 ? 2 : 1)
      })
    )
  })
})

describe("locateFailureMessage", () => {
  it("explains each browser error code differently", () => {
    const messages = [1, 2, 3].map((code) => locateFailureMessage(code, "raw"))
    expect(new Set(messages).size).toBe(3)
    for (const message of messages) expect(message.length).toBeGreaterThan(20)
  })

  it("passes an unknown reason through, or says there is none", () => {
    expect(locateFailureMessage(0, "  odd failure  ")).toBe("odd failure")
    expect(locateFailureMessage(0, "   ")).toBe("The browser gave no reason for the failure.")
  })
})

describe("zoomForAccuracy", () => {
  it("zooms in as the fix improves, within the map's limits", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5000 }),
        fc.integer({ min: 1, max: 5000 }),
        (a, b) => {
          const [tight, loose] = a <= b ? [a, b] : [b, a]
          expect(zoomForAccuracy(tight)).toBeGreaterThanOrEqual(zoomForAccuracy(loose))
          for (const zoom of [zoomForAccuracy(tight), zoomForAccuracy(loose)]) {
            expect(zoom).toBeGreaterThanOrEqual(12)
            expect(zoom).toBeLessThanOrEqual(15)
          }
        }
      )
    )
  })

  it("falls back when the browser reports no usable accuracy", () => {
    expect(zoomForAccuracy(Number.NaN)).toBe(12)
    expect(zoomForAccuracy(Number.POSITIVE_INFINITY)).toBe(12)
  })
})
