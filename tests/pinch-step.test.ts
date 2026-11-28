import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pinchStep } from '../src/components/game/pipeline/scene/pinch-step.ts'

test('a moving finger shifts the midpoint and scales by the new separation', () => {
  const step = pinchStep({ x: 100, y: 120 }, { x: 70, y: 160 }, { x: 200, y: 120 })
  assert.deepEqual({ x: step.x, y: step.y, dx: step.dx, dy: step.dy },
    { x: 150, y: 120, dx: -15, dy: 20 })
  assert.equal(step.scale, Math.hypot(130, 40) / 100)
})

test('coincident fingers pan without producing invalid zoom', () => {
  assert.deepEqual(pinchStep({ x: 10, y: 20 }, { x: 30, y: 20 }, { x: 10, y: 20 }),
    { x: 10, y: 20, dx: 10, dy: 0, scale: 1 })
})
