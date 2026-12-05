export type RideMode = "rail" | "bus" | "jeepney" | "ferry"

export type ModeId = RideMode | "walk"

export interface Mode {
  readonly id: ModeId
  readonly label: string
  readonly colour: string
  readonly speedKmh: number
  readonly boardWaitSeconds: number
  readonly dwellSeconds: number
}

export const MODES: Readonly<Record<ModeId, Mode>> = {
  rail: {
    id: "rail",
    label: "Rail",
    colour: "#2563eb",
    speedKmh: 30,
    boardWaitSeconds: 240,
    dwellSeconds: 30
  },
  bus: {
    id: "bus",
    label: "Bus",
    colour: "#c2410c",
    speedKmh: 18,
    boardWaitSeconds: 360,
    dwellSeconds: 25
  },
  jeepney: {
    id: "jeepney",
    label: "Jeepney",
    colour: "#ca8a04",
    speedKmh: 15,
    boardWaitSeconds: 180,
    dwellSeconds: 20
  },
  ferry: {
    id: "ferry",
    label: "Ferry",
    colour: "#0f766e",
    speedKmh: 20,
    boardWaitSeconds: 1200,
    dwellSeconds: 90
  },
  walk: {
    id: "walk",
    label: "Walk",
    colour: "#8a8f98",
    speedKmh: 4.5,
    boardWaitSeconds: 0,
    dwellSeconds: 0
  }
}

export const RIDE_MODES: ReadonlyArray<RideMode> = ["rail", "bus", "jeepney", "ferry"]

export const MODE_IDS: ReadonlyArray<ModeId> = [...RIDE_MODES, "walk"]

export const isRideMode = (value: string): value is RideMode =>
  (RIDE_MODES as ReadonlyArray<string>).includes(value)

export const metresPerSecond = (mode: ModeId): number => MODES[mode].speedKmh / 3.6

export const travelSeconds = (mode: ModeId, metres: number): number =>
  metres / metresPerSecond(mode)

export const transferSeconds = (from: ModeId, to: ModeId, metres: number): number => {
  if (from === "walk" && to === "walk") return travelSeconds("walk", metres)
  const walk = from === to ? 0 : travelSeconds("walk", metres)
  return walk + MODES[to].boardWaitSeconds
}
