import { Effect } from "effect"
import fc from "fast-check"
import { describe, expect, it } from "vitest"
import { locate, locateFailureMessage, zoomForAccuracy } from "./Locate.ts"
import type {
  LocatePort,
  PermissionState,
  PositionFault,
  PositionFix,
  PositionOptions
} from "./Locate.ts"

const fix = (lat: number, lng: number, accuracy: number): PositionFix => ({
  coords: { latitude: lat, longitude: lng, accuracy }
})

const fault = (code: number, message = "raw"): PositionFault => ({ code, message })

const STATES: ReadonlyArray<PermissionState> = ["granted", "denied", "prompt", "unknown"]
const KNOWN_CODES = [1, 2, 3]

interface Scripted {
  readonly port: LocatePort
  readonly calls: Array<PositionOptions>
}

const scripted = (
  outcomes: ReadonlyArray<PositionFix | PositionFault>,
  states: ReadonlyArray<PermissionState> = ["granted"]
): Scripted => {
  const calls: Array<PositionOptions> = []
  let asked = 0
  return {
    calls,
    port: {
      getCurrentPosition: (onFix, onFault, options) => {
        calls.push(options)
        const outcome = outcomes[Math.min(calls.length - 1, outcomes.length - 1)]
        if (outcome !== undefined && "coords" in outcome) onFix(outcome)
        else if (outcome !== undefined) onFault(outcome)
      },
      permissionState: async () => {
        const state = states[Math.min(asked, states.length - 1)]
        asked += 1
        return state ?? "unknown"
      }
    }
  }
}

const run = (scriptedPort: Scripted) => Effect.runPromise(locate(scriptedPort.port))
const messageOf = async (scriptedPort: Scripted): Promise<string> => {
  const outcome = await run(scriptedPort)
  return outcome.ok ? `unexpected fix at ${outcome.lat},${outcome.lng}` : outcome.message
}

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

  it("does not even ask the browser when the site is blocked, and says why", async () => {
    const scriptedPort = scripted([fix(14.5, 121.0, 60)], ["denied"])
    expect(await messageOf(scriptedPort)).toMatch(/blocked/i)
    expect(scriptedPort.calls).toHaveLength(0)
  })

  it("asks you to answer the prompt when the wait ends with permission still pending", async () => {
    const stillPending = await messageOf(scripted([fault(3, "Timeout expired")], ["prompt"]))
    expect(stillPending).toMatch(/allow/i)
    expect(stillPending).not.toBe(locateFailureMessage(3, "Timeout expired", "granted"))
  })

  it("points at location services when permission was already granted", async () => {
    const granted = await messageOf(scripted([fault(3, "Timeout expired")], ["granted"]))
    expect(granted).toMatch(/location services/i)
    expect(granted).not.toMatch(/allow/i)
  })

  it("reports the fix unchanged for any coordinates the browser returns", () => {
    fc.assert(
      fc.asyncProperty(
        fc.record({
          lat: fc.double({ min: -90, max: 90, noNaN: true }),
          lng: fc.double({ min: -180, max: 180, noNaN: true }),
          accuracy: fc.double({ min: 0, max: 100_000, noNaN: true })
        }),
        async ({ lat, lng, accuracy }) => {
          const outcome = await run(scripted([fix(lat, lng, accuracy)]))
          expect(outcome).toEqual({ ok: true, lat, lng, accuracy })
        }
      )
    )
  })

  it("does not retry while permission is still unanswered, because a retry cannot help", async () => {
    const pending = scripted([fault(3, "Timeout expired")], ["prompt"])
    await run(pending)
    expect(pending.calls.map((options) => options.timeout)).toEqual([12_000])
  })

  it("spends two attempts only on a timeout it could recover from, none when blocked", () => {
    fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 9 }),
        fc.constantFrom(...STATES),
        async (code, state) => {
          const scriptedPort = scripted([fault(code)], [state])
          const outcome = await run(scriptedPort)
          expect(outcome.ok).toBe(false)
          const expected =
            state === "denied" ? 0 : code === 3 && state !== "prompt" ? 2 : 1
          expect(scriptedPort.calls).toHaveLength(expected)
        }
      )
    )
  })

  it("always explains a failure in words, never by echoing an object", () => {
    fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 9 }),
        fc.constantFrom(...STATES),
        fc.string({ maxLength: 60 }),
        async (code, state, raw) => {
          const message = await messageOf(scripted([fault(code, raw)], [state]))
          expect(message.length).toBeGreaterThan(0)
          expect(message).not.toContain("[object")
          if (state === "denied") {
            expect(message).toBe(locateFailureMessage(1, "", "denied"))
          } else if (KNOWN_CODES.includes(code)) {
            const curated = STATES.map((s) => locateFailureMessage(code, raw, s))
            expect(curated).toContain(message)
          }
        }
      )
    )
  })
})

describe("locateFailureMessage", () => {
  it("explains each browser error code differently", () => {
    const messages = KNOWN_CODES.map((code) => locateFailureMessage(code, "raw", "unknown"))
    expect(new Set(messages).size).toBe(KNOWN_CODES.length)
    for (const message of messages) expect(message.length).toBeGreaterThan(20)
  })

  it("changes the timeout advice with what the permission says", () => {
    const prompt = locateFailureMessage(3, "Timeout expired", "prompt")
    const granted = locateFailureMessage(3, "Timeout expired", "granted")
    const silent = locateFailureMessage(3, "Timeout expired", "unknown")
    expect(new Set([prompt, granted, silent]).size).toBe(3)
    expect(locateFailureMessage(3, "Timeout expired", "denied")).toBe(silent)
  })

  it("passes an unknown reason through, or says there is none", () => {
    expect(locateFailureMessage(0, "  odd failure  ", "unknown")).toBe("odd failure")
    expect(locateFailureMessage(0, "   ", "unknown")).toBe("The browser gave no reason for the failure.")
  })

  it("never shows a bare object for a failure with no usable message", () => {
    expect(locateFailureMessage(0, String({}), "unknown")).toBe(
      "The browser gave no reason for the failure."
    )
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
