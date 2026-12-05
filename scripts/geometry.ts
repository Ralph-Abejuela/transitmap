import { metresBetween, segmentMetres } from "../src/domain/geo.ts"
import type { Point } from "../src/domain/model.ts"

export interface Joined {
  readonly path: ReadonlyArray<Point>
  readonly used: number
  readonly skipped: number
  readonly gaps: number
}

const SAME_POINT_METRES = 1
const MAX_JOIN_JUMP_METRES = 400

export const joinWays = (ways: ReadonlyArray<ReadonlyArray<Point>>): Joined => {
  const path: Array<Point> = []
  let used = 0
  let skipped = 0
  let gaps = 0

  for (const way of ways) {
    if (way.length < 2) {
      skipped++
      continue
    }
    if (path.length === 0) {
      path.push(...way)
      used++
      continue
    }
    const last = path[path.length - 1]
    const head = way[0]
    const tail = way[way.length - 1]
    const toHead = metresBetween(last[0], last[1], head[0], head[1])
    const toTail = metresBetween(last[0], last[1], tail[0], tail[1])
    if (Math.min(toHead, toTail) > MAX_JOIN_JUMP_METRES) {
      skipped++
      gaps++
      continue
    }
    if (Math.min(toHead, toTail) > SAME_POINT_METRES) gaps++
    const ordered = toHead <= toTail ? way : [...way].reverse()
    for (const point of ordered) {
      const previous = path[path.length - 1]
      if (metresBetween(previous[0], previous[1], point[0], point[1]) < SAME_POINT_METRES) continue
      path.push(point)
    }
    used++
  }

  return { path, used, skipped, gaps }
}

export const cumulativeMetres = (path: ReadonlyArray<Point>): Array<number> => {
  const along: Array<number> = [0]
  for (let index = 1; index < path.length; index++) {
    along.push(
      along[index - 1] + metresBetween(path[index - 1][0], path[index - 1][1], path[index][0], path[index][1])
    )
  }
  return along
}

export interface Projection {
  readonly along: number
  readonly gap: number
}

export const projectOntoPath = (
  path: ReadonlyArray<Point>,
  along: ReadonlyArray<number>,
  point: Point
): Projection => {
  let best: Projection = { along: 0, gap: Number.POSITIVE_INFINITY }
  for (let index = 1; index < path.length; index++) {
    const a = path[index - 1]
    const b = path[index]
    const gap = segmentMetres(point, a, b)
    if (gap >= best.gap) continue
    const scale = Math.cos((((a[0] + b[0]) / 2) * Math.PI) / 180)
    const dx = (b[1] - a[1]) * scale
    const dy = b[0] - a[0]
    const lengthSquared = dx * dx + dy * dy
    const t =
      lengthSquared === 0
        ? 0
        : Math.max(
            0,
            Math.min(1, ((((point[1] - a[1]) * scale) * dx) + (point[0] - a[0]) * dy) / lengthSquared)
          )
    best = { along: along[index - 1] + (along[index] - along[index - 1]) * t, gap }
  }
  return best
}

export const simplifyPath = (
  points: ReadonlyArray<Point>,
  tolerance: number
): Array<Point> => {
  if (points.length <= 2) return [...points]
  const keep = new Uint8Array(points.length)
  keep[0] = 1
  keep[points.length - 1] = 1
  const stack: Array<readonly [number, number]> = [[0, points.length - 1]]
  while (stack.length > 0) {
    const [first, last] = stack.pop() as readonly [number, number]
    let worst = 0
    let index = -1
    for (let cursor = first + 1; cursor < last; cursor++) {
      const gap = segmentMetres(points[cursor], points[first], points[last])
      if (gap > worst) {
        worst = gap
        index = cursor
      }
    }
    if (index !== -1 && worst > tolerance) {
      keep[index] = 1
      stack.push([first, index], [index, last])
    }
  }
  const kept: Array<Point> = []
  for (let index = 0; index < points.length; index++) if (keep[index] === 1) kept.push(points[index])
  return kept
}

export const indexNearest = (
  path: ReadonlyArray<Point>,
  point: Point
): { index: number; gap: number } => {
  let best = { index: 0, gap: Number.POSITIVE_INFINITY }
  for (let index = 0; index < path.length; index++) {
    const gap = metresBetween(path[index][0], path[index][1], point[0], point[1])
    if (gap >= best.gap) continue
    best = { index, gap }
  }
  return best
}
