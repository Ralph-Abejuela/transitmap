import { lines, stationByKey, stations } from "./Network.ts"
import type { Line, LineId, Station } from "./Network.ts"

export const lineById = (id: LineId): Line | null => lines.find((line) => line.id === id) ?? null

export const stationIndex = (line: Line, key: string | null): number =>
  key === null ? -1 : line.stations.findIndex((station) => station.key === key)

export const lineOfStation = (key: string | null): Line | null => {
  if (key === null) return null
  const station = stationByKey.get(key)
  return station === undefined ? null : lineById(station.line)
}

export interface Position {
  readonly line: Line
  readonly index: number
  readonly total: number
}

export const positionOf = (key: string | null): Position | null => {
  const line = lineOfStation(key)
  const index = line === null ? -1 : stationIndex(line, key)
  return line === null || index < 0 ? null : { line, index, total: line.stations.length }
}

export const visibleLines = (hidden: ReadonlyArray<LineId>): ReadonlyArray<Line> =>
  lines.filter((line) => !hidden.includes(line.id))

export const firstVisibleStation = (hidden: ReadonlyArray<LineId>): Station | null => {
  for (const line of visibleLines(hidden)) {
    const [first] = line.stations
    if (first !== undefined) return first
  }
  return null
}

export const lastVisibleStation = (hidden: ReadonlyArray<LineId>): Station | null => {
  const visible = visibleLines(hidden)
  for (let index = visible.length - 1; index >= 0; index -= 1) {
    const line = visible[index]
    const last = line === undefined ? undefined : line.stations[line.stations.length - 1]
    if (last !== undefined) return last
  }
  return null
}

export const steppedKey = (line: Line, key: string, delta: number): string | null => {
  const index = stationIndex(line, key)
  if (index < 0) return null
  const last = line.stations.length - 1
  const target = Math.min(Math.max(index + delta, 0), last)
  return line.stations[target]?.key ?? null
}

export const stepStation = (
  key: string | null,
  delta: number,
  hidden: ReadonlyArray<LineId> = []
): string | null => {
  const line = key === null ? null : lineOfStation(key)
  if (line === null || key === null) {
    return delta < 0
      ? (lastVisibleStation(hidden)?.key ?? null)
      : (firstVisibleStation(hidden)?.key ?? null)
  }
  return steppedKey(line, key, delta) ?? key
}

export const toggleLine = (
  hidden: ReadonlyArray<LineId>,
  id: LineId
): ReadonlyArray<LineId> =>
  hidden.includes(id) ? hidden.filter((line) => line !== id) : [...hidden, id]

export const selectionAfterToggle = (
  selected: string | null,
  hidden: ReadonlyArray<LineId>,
  id: LineId
): string | null => {
  const station = selected === null ? undefined : stationByKey.get(selected)
  if (station === undefined) return null
  return toggleLine(hidden, id).includes(station.line) ? null : selected
}

export const revealLine = (
  hidden: ReadonlyArray<LineId>,
  key: string | null
): ReadonlyArray<LineId> => {
  const station = key === null ? undefined : stationByKey.get(key)
  return station === undefined ? hidden : hidden.filter((id) => id !== station.line)
}

export const shownStationCount = (hidden: ReadonlyArray<LineId>): number =>
  visibleLines(hidden).reduce((total, line) => total + line.stations.length, 0)

export const searchMatches = (query: string, limit = 6): ReadonlyArray<Station> => {
  const trimmed = query.trim().toLowerCase()
  if (trimmed.length < 2) return []
  return stations
    .filter((station) => station.name.toLowerCase().includes(trimmed))
    .slice(0, limit)
}
