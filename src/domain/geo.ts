import type { Point } from "./model.ts"

const EARTH_RADIUS_METRES = 6371000

const toRadians = (degrees: number): number => (degrees * Math.PI) / 180

export const metresBetween = (
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number
): number => {
  const dLat = toRadians(bLat - aLat)
  const dLng = toRadians(bLng - aLng)
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(aLat)) * Math.cos(toRadians(bLat)) * Math.sin(dLng / 2) ** 2
  return 2 * EARTH_RADIUS_METRES * Math.asin(Math.sqrt(h))
}

export const metresToPoint = (lat: number, lng: number, point: Point): number =>
  metresBetween(lat, lng, point[0], point[1])

export const segmentMetres = (point: Point, a: Point, b: Point): number => {
  const scale = Math.cos((((a[0] + b[0]) / 2) * Math.PI) / 180)
  const dx = (b[1] - a[1]) * scale
  const dy = b[0] - a[0]
  const lengthSquared = dx * dx + dy * dy
  if (lengthSquared === 0) return metresToPoint(point[0], point[1], a)
  const t = Math.max(
    0,
    Math.min(
      1,
      ((((point[1] - a[1]) * scale) * dx) + (point[0] - a[0]) * dy) / lengthSquared
    )
  )
  return metresToPoint(point[0], point[1], [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])
}

export const pathMetres = (path: ReadonlyArray<Point>): number => {
  let total = 0
  for (let index = 1; index < path.length; index++) {
    total += metresToPoint(path[index][0], path[index][1], path[index - 1])
  }
  return total
}

export const cumulativeMetres = (path: ReadonlyArray<Point>): Array<number> => {
  const along: Array<number> = [0]
  for (let index = 1; index < path.length; index++) {
    along.push(along[index - 1] + metresToPoint(path[index][0], path[index][1], path[index - 1]))
  }
  return along
}

const CELL_DEGREES = 0.01

const cellKey = (row: number, column: number): string => `${row}:${column}`

export class PointGrid {
  private readonly rows = new Map<string, Array<number>>()
  private readonly points: ReadonlyArray<Point>

  constructor(points: ReadonlyArray<Point>) {
    this.points = points
    points.forEach((point, index) => {
      const row = Math.floor(point[0] / CELL_DEGREES)
      const column = Math.floor(point[1] / CELL_DEGREES)
      const key = cellKey(row, column)
      const cell = this.rows.get(key)
      if (cell === undefined) this.rows.set(key, [index])
      else cell.push(index)
    })
  }

  near(lat: number, lng: number, radiusMetres: number): ReadonlyArray<number> {
    const span = Math.max(1, Math.ceil(radiusMetres / (CELL_DEGREES * 111000)))
    const row = Math.floor(lat / CELL_DEGREES)
    const column = Math.floor(lng / CELL_DEGREES)
    const found: Array<number> = []
    for (let dRow = -span; dRow <= span; dRow++) {
      for (let dColumn = -span; dColumn <= span; dColumn++) {
        const cell = this.rows.get(cellKey(row + dRow, column + dColumn))
        if (cell === undefined) continue
        for (const index of cell) {
          const point = this.points[index]
          if (metresBetween(lat, lng, point[0], point[1]) <= radiusMetres) found.push(index)
        }
      }
    }
    return found
  }
}
