import { Effect } from "effect"

export interface PositionFix {
  readonly coords: {
    readonly latitude: number
    readonly longitude: number
    readonly accuracy: number
  }
}

export interface PositionFault {
  readonly code: number
  readonly message: string
}

export interface PositionOptions {
  readonly enableHighAccuracy: boolean
  readonly timeout: number
  readonly maximumAge: number
}

export interface GeolocationPort {
  readonly getCurrentPosition: (
    onFix: (fix: PositionFix) => void,
    onFault: (fault: PositionFault) => void,
    options: PositionOptions
  ) => void
}

export const browserPort: GeolocationPort = {
  getCurrentPosition: (onFix, onFault, options) => {
    navigator.geolocation.getCurrentPosition(onFix, onFault, options)
  }
}

export type LocateOutcome =
  | { readonly ok: true; readonly lat: number; readonly lng: number; readonly accuracy: number }
  | { readonly ok: false; readonly message: string }

const TIMEOUT_CODE = 3

export const locateFailureMessage = (code: number, message: string): string => {
  switch (code) {
    case 1:
      return "Location is blocked for this site. Allow it in your browser settings, then try again."
    case 2:
      return "Your device could not find a position. Check that location access is on, then try again."
    case TIMEOUT_CODE:
      return "Finding you took too long. Try again."
    default: {
      const trimmed = message.trim()
      return trimmed.length === 0 ? "The browser gave no reason for the failure." : trimmed
    }
  }
}

export const zoomForAccuracy = (accuracyMetres: number): number => {
  if (!Number.isFinite(accuracyMetres)) return 12
  if (accuracyMetres <= 120) return 15
  if (accuracyMetres <= 400) return 14
  if (accuracyMetres <= 1200) return 13
  return 12
}

const asFault = (cause: unknown): PositionFault => {
  if (typeof cause === "object" && cause !== null && "code" in cause) {
    const fault = cause as { code: unknown; message?: unknown }
    if (typeof fault.code === "number") {
      return {
        code: fault.code,
        message: typeof fault.message === "string" ? fault.message : ""
      }
    }
  }
  return { code: 0, message: String(cause) }
}

const once = (port: GeolocationPort, timeoutMs: number) =>
  Effect.tryPromise({
    try: () =>
      new Promise<PositionFix>((resolve, reject) => {
        port.getCurrentPosition(resolve, (fault) => reject(fault), {
          enableHighAccuracy: false,
          timeout: timeoutMs,
          maximumAge: 30_000
        })
      }),
    catch: asFault
  })

export interface Timeouts {
  readonly first: number
  readonly retry: number
}

const DEFAULT_TIMEOUTS: Timeouts = { first: 12_000, retry: 20_000 }

export const locate = (
  port: GeolocationPort,
  timeouts: Timeouts = DEFAULT_TIMEOUTS
): Effect.Effect<LocateOutcome> =>
  once(port, timeouts.first).pipe(
    Effect.catchIf(
      (fault) => fault.code === TIMEOUT_CODE,
      () => once(port, timeouts.retry)
    ),
    Effect.match({
      onSuccess: (fix): LocateOutcome => ({
        ok: true,
        lat: fix.coords.latitude,
        lng: fix.coords.longitude,
        accuracy: fix.coords.accuracy
      }),
      onFailure: (fault): LocateOutcome => ({
        ok: false,
        message: locateFailureMessage(fault.code, fault.message)
      })
    })
  )
