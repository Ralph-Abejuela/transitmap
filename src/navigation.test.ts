import fc from "fast-check"
import { describe, expect, it } from "vitest"
import { lines, stationByKey, stations } from "./Network.ts"
import type { LineId } from "./Network.ts"
import {
  firstVisibleStation,
  lastVisibleStation,
  positionOf,
  revealLine,
  searchMatches,
  selectionAfterToggle,
  shownStationCount,
  stepStation,
  toggleLine,
  visibleLines
} from "./Navigation.ts"

const LINE_IDS: ReadonlyArray<LineId> = ["lrt1", "lrt2", "mrt3"]
const stationArb = fc.constantFrom(...stations)
const hiddenArb = fc.subarray([...LINE_IDS])

describe("stepping through stations", () => {
  it("stays on its own line and clamps at both ends", () => {
    fc.assert(
      fc.property(stationArb, fc.integer({ min: -4, max: 4 }), (station, delta) => {
        const before = positionOf(station.key)
        if (before === null) throw new Error(`unpositioned station ${station.name}`)
        const next = stepStation(station.key, delta, [])
        if (next === null) throw new Error("stepping dropped the selection")
        const after = positionOf(next)
        if (after === null) throw new Error(`stepped onto unknown station ${next}`)
        expect(after.line.id).toBe(before.line.id)
        expect(after.index).toBe(Math.min(Math.max(before.index + delta, 0), before.total - 1))
      })
    )
  })

  it("walks every station of every line in order and back", () => {
    for (const line of lines) {
      const forward: Array<string> = []
      let key: string | null = line.stations[0].key
      for (let index = 0; index < line.stations.length; index += 1) {
        if (key === null) throw new Error(`${line.id} lost its place at ${index}`)
        forward.push(key)
        key = stepStation(key, 1, [])
      }
      expect(forward).toEqual(line.stations.map((station) => station.key))

      const back: Array<string> = []
      key = line.stations[line.stations.length - 1].key
      for (let index = 0; index < line.stations.length; index += 1) {
        if (key === null) throw new Error(`${line.id} lost its place at ${index}`)
        back.push(key)
        key = stepStation(key, -1, [])
      }
      expect(back).toEqual([...line.stations].reverse().map((station) => station.key))
    }
  })

  it("starts from an end when nothing is selected", () => {
    expect(stepStation(null, 1, [])).toBe(firstVisibleStation([])?.key)
    expect(stepStation(null, -1, [])).toBe(lastVisibleStation([])?.key)
    expect(firstVisibleStation([])).toBe(lines[0].stations[0])
    expect(lastVisibleStation([])).toBe(lines[2].stations[12])
  })

  it("follows the first line that is still visible", () => {
    expect(stepStation(null, 1, ["lrt1"])).toBe(lines[1].stations[0].key)
    expect(stepStation(null, 1, ["lrt1", "lrt2"])).toBe(lines[2].stations[0].key)
    expect(stepStation(null, 1, [...LINE_IDS])).toBeNull()
    expect(stepStation(null, -1, [...LINE_IDS])).toBeNull()
  })
})

interface Shell {
  readonly hidden: ReadonlyArray<LineId>
  readonly selected: string | null
}

type Op =
  | { readonly kind: "step"; readonly delta: number }
  | { readonly kind: "click"; readonly key: string }
  | { readonly kind: "toggle"; readonly id: LineId }
  | { readonly kind: "clear" }

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant("step" as const), delta: fc.integer({ min: -2, max: 2 }) }),
  fc.record({
    kind: fc.constant("click" as const),
    key: fc.constantFrom(...stations.map((station) => station.key))
  }),
  fc.record({ kind: fc.constant("toggle" as const), id: fc.constantFrom(...LINE_IDS) }),
  fc.record({ kind: fc.constant("clear" as const) })
)

const apply = (shell: Shell, op: Op): Shell => {
  switch (op.kind) {
    case "step":
      return { ...shell, selected: stepStation(shell.selected, op.delta, shell.hidden) }
    case "click":
      return { hidden: revealLine(shell.hidden, op.key), selected: op.key }
    case "toggle":
      return {
        hidden: toggleLine(shell.hidden, op.id),
        selected: selectionAfterToggle(shell.selected, shell.hidden, op.id)
      }
    case "clear":
      return { ...shell, selected: null }
  }
}

describe("selection", () => {
  it("stays on a visible line through any sequence of actions", () => {
    fc.assert(
      fc.property(fc.array(opArb, { maxLength: 40 }), (ops) => {
        let shell: Shell = { hidden: [], selected: null }
        for (const op of ops) {
          shell = apply(shell, op)
          if (shell.selected === null) continue
          const station = stationByKey.get(shell.selected)
          if (station === undefined) throw new Error(`unknown station ${shell.selected}`)
          expect(shell.hidden).not.toContain(station.line)
          if (positionOf(shell.selected) === null) {
            throw new Error("selected station is not on any line")
          }
        }
      })
    )
  })

  it("is cleared when its own line is hidden", () => {
    const station = stations[0]
    expect(selectionAfterToggle(station.key, [], station.line)).toBeNull()
    expect(selectionAfterToggle(station.key, [], "mrt3")).toBe(station.key)
  })

  it("comes back with its line when it is revealed again", () => {
    fc.assert(
      fc.property(stationArb, (station) => {
        expect(revealLine([...LINE_IDS], station.key)).not.toContain(station.line)
        expect(revealLine([...LINE_IDS], station.key)).toHaveLength(2)
      })
    )
  })
})

describe("visible lines", () => {
  it("count and list exactly the lines that are not hidden", () => {
    fc.assert(
      fc.property(hiddenArb, (hidden) => {
        expect(shownStationCount(hidden)).toBe(
          lines
            .filter((line) => !hidden.includes(line.id))
            .reduce((total, line) => total + line.stations.length, 0)
        )
        expect(visibleLines(hidden).map((line) => line.id)).toEqual(
          lines.filter((line) => !hidden.includes(line.id)).map((line) => line.id)
        )
      })
    )
  })

  it("changes the count by exactly the toggled line's size", () => {
    fc.assert(
      fc.property(hiddenArb, fc.constantFrom(...LINE_IDS), (hidden, id) => {
        const size = lines.find((line) => line.id === id)?.stations.length ?? 0
        const change = shownStationCount(toggleLine(hidden, id)) - shownStationCount(hidden)
        expect(change).toBe(hidden.includes(id) ? size : -size)
      })
    )
  })
})

describe("search", () => {
  it("finds a station by its own name", () => {
    fc.assert(
      fc.property(stationArb, (station) => {
        expect(searchMatches(station.name).some((hit) => hit.key === station.key)).toBe(true)
      })
    )
  })

  it("returns at most six matches, each containing the query", () => {
    fc.assert(
      fc.property(fc.string({ minLength: 2, maxLength: 8 }), (query) => {
        const hits = searchMatches(query)
        expect(hits.length).toBeLessThanOrEqual(6)
        for (const hit of hits) {
          expect(hit.name.toLowerCase()).toContain(query.trim().toLowerCase())
        }
      })
    )
  })

  it("ignores queries shorter than two characters", () => {
    expect(searchMatches("")).toEqual([])
    expect(searchMatches(" a ")).toEqual([])
    expect(searchMatches("   ")).toEqual([])
  })
})
