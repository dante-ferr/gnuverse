type Point = { x: number; y: number }

/** Keep the world point under the previous midpoint under the fingers as they move. */
export function pinchStep(previous: Point, next: Point, other: Point) {
  const distance = Math.hypot(previous.x - other.x, previous.y - other.y)
  const nextDistance = Math.hypot(next.x - other.x, next.y - other.y)
  return {
    x: (previous.x + other.x) / 2,
    y: (previous.y + other.y) / 2,
    dx: (next.x - previous.x) / 2,
    dy: (next.y - previous.y) / 2,
    scale: distance > 0 && nextDistance > 0 ? nextDistance / distance : 1,
  }
}
