'use client'

import { useEffect, useRef, type MutableRefObject } from 'react'
import type { CanvasPatchListener, PresencePlayer } from './use-mural-room'
import styles from './mural.module.css'

export type MuralTool = 'move' | 'pencil' | 'eraser' | 'bucket'

type Props = {
  size: number
  palette: string[]
  pixels: MutableRefObject<Uint8Array | null>
  canvasReady: boolean
  subscribeCanvas: (listener: CanvasPatchListener) => () => void
  tool: MuralTool
  color: number
  /** Staged pixel index (`y * size + x`) → palette index. */
  staged: Map<number, number>
  /** `start` is true for the first pixels of a new stroke. */
  onStage: (indices: number[], start: boolean) => void
  onHover: (cell: { x: number; y: number } | null) => void
  presence: PresencePlayer[]
  userId: string | null
  /** Pixels per confirmation; caps the bucket fill. */
  maxPixels: number
  /** When true, staged pixel clusters get a moving dashed outline. */
  highlightStaged: boolean
}

type Camera = { x: number; y: number; scale: number }

/**
 * Boundary of the staged pixel set as merged straight segments in cell units
 * (`[x0, y0, x1, y1]`). Touching pixels share one outline, so each cluster is
 * outlined once instead of every pixel.
 */
function clusterOutline(staged: Map<number, number>, size: number): number[][] {
  const horizontal: number[] = []
  const vertical: number[] = []
  for (const index of staged.keys()) {
    const x = index % size
    const y = Math.floor(index / size)
    if (y === 0 || !staged.has(index - size)) horizontal.push(y * size + x)
    if (y === size - 1 || !staged.has(index + size)) horizontal.push((y + 1) * size + x)
    if (x === 0 || !staged.has(index - 1)) vertical.push(x * size + y)
    if (x === size - 1 || !staged.has(index + 1)) vertical.push((x + 1) * size + y)
  }
  const segments: number[][] = []
  const merge = (keys: number[], horizontalRuns: boolean) => {
    keys.sort((a, b) => a - b)
    let start = 0
    for (let i = 0; i < keys.length; i++) {
      const next = keys[i + 1]
      if (next !== undefined && next === keys[i]! + 1 && Math.floor(next / size) === Math.floor(keys[i]! / size))
        continue
      const line = Math.floor(keys[start]! / size)
      const from = keys[start]! % size
      const to = (keys[i]! % size) + 1
      segments.push(horizontalRuns ? [from, line, to, line] : [line, from, line, to])
      start = i + 1
    }
  }
  merge(horizontal, true)
  merge(vertical, false)
  return segments
}

const MIN_SCALE = 0.25
const MAX_SCALE = 48
const GRID_SCALE = 10

/**
 * The mural canvas: a size×size bitmap drawn with nearest-neighbour scaling,
 * the staged pixels on top, and pan / zoom / pinch. Painting only stages
 * pixels; the parent confirms them.
 */
export function MuralCanvas({
  size,
  palette,
  pixels,
  canvasReady,
  subscribeCanvas,
  tool,
  color,
  staged,
  onStage,
  onHover,
  presence,
  userId,
  maxPixels,
  highlightStaged,
}: Props) {
  const viewRef = useRef<HTMLCanvasElement>(null)
  const baseRef = useRef<HTMLCanvasElement | null>(null)
  const camera = useRef<Camera | null>(null)
  const hover = useRef<{ x: number; y: number } | null>(null)
  const dirty = useRef(true)
  const canvasReadyRef = useRef(canvasReady)
  canvasReadyRef.current = canvasReady
  const props = useRef({ tool, color, staged, onStage, onHover, presence, userId, palette, maxPixels, highlightStaged })
  props.current = { tool, color, staged, onStage, onHover, presence, userId, palette, maxPixels, highlightStaged }

  // Staged pixels, presence and hover changes only need a redraw.
  useEffect(() => {
    dirty.current = true
  }, [staged, presence, color, tool, highlightStaged])

  // Base bitmap: full redraw on (re)load, single pixels on patches.
  useEffect(() => {
    if (!baseRef.current) baseRef.current = document.createElement('canvas')
    const base = baseRef.current
    const redrawAll = () => {
      const data = pixels.current
      base.width = size
      base.height = size
      const context = base.getContext('2d')
      if (!context || !data) return
      const image = context.createImageData(size, size)
      const rgba = image.data
      const parsed = palette.map((hex) => {
        const value = Number.parseInt(hex.slice(1), 16)
        return [(value >> 16) & 255, (value >> 8) & 255, value & 255] as const
      })
      for (let index = 0; index < data.length; index++) {
        const [r, g, b] = parsed[data[index]!] ?? parsed[0]!
        rgba[index * 4] = r
        rgba[index * 4 + 1] = g
        rgba[index * 4 + 2] = b
        rgba[index * 4 + 3] = 255
      }
      context.putImageData(image, 0, 0)
      dirty.current = true
    }
    if (canvasReady) redrawAll()
    return subscribeCanvas((patch) => {
      if (!patch) {
        redrawAll()
        return
      }
      const context = base.getContext('2d')
      if (!context) return
      for (let offset = 0; offset + 2 < patch.length; offset += 3) {
        context.fillStyle = palette[patch[offset + 2]!] ?? palette[0]!
        context.fillRect(patch[offset]!, patch[offset + 1]!, 1, 1)
      }
      dirty.current = true
    })
  }, [size, palette, pixels, canvasReady, subscribeCanvas])

  // Drawing loop, resize, and input.
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const context = view.getContext('2d')
    if (!context) return
    let frame = 0
    const ratio = () => window.devicePixelRatio || 1

    const fit = () => {
      const rect = view.getBoundingClientRect()
      view.width = Math.max(1, Math.round(rect.width * ratio()))
      view.height = Math.max(1, Math.round(rect.height * ratio()))
      if (!camera.current) {
        const scale = Math.max(MIN_SCALE, Math.min(rect.width, rect.height) / size) * 0.95
        camera.current = {
          scale,
          x: (rect.width - size * scale) / 2,
          y: (rect.height - size * scale) / 2,
        }
      }
      dirty.current = true
    }
    const observer = new ResizeObserver(fit)
    observer.observe(view)
    fit()

    const css = getComputedStyle(view)
    const sceneColor = css.getPropertyValue('--scene').trim() || '#16181b'
    const lineColor = css.getPropertyValue('--scene-line').trim() || '#2a2e33'

    let outline: { staged: Map<number, number> | null; segments: number[][] } = { staged: null, segments: [] }

    const draw = () => {
      frame = requestAnimationFrame(draw)
      if (props.current.highlightStaged && props.current.staged.size) dirty.current = true
      if (!dirty.current || !camera.current) return
      dirty.current = false
      const { x, y, scale } = camera.current
      const dpr = ratio()
      const { staged: stagedNow, presence: players, userId: me, palette: colors, highlightStaged: marching } = props.current
      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      context.fillStyle = sceneColor
      context.fillRect(0, 0, view.width / dpr, view.height / dpr)
      context.imageSmoothingEnabled = false
      if (baseRef.current && canvasReadyRef.current)
        context.drawImage(baseRef.current, x, y, size * scale, size * scale)
      context.strokeStyle = lineColor
      context.lineWidth = 1
      context.strokeRect(x - 0.5, y - 0.5, size * scale + 1, size * scale + 1)
      if (scale >= GRID_SCALE) {
        const width = view.width / dpr
        const height = view.height / dpr
        const x0 = Math.max(0, Math.floor(-x / scale))
        const x1 = Math.min(size, Math.ceil((width - x) / scale))
        const y0 = Math.max(0, Math.floor(-y / scale))
        const y1 = Math.min(size, Math.ceil((height - y) / scale))
        context.globalAlpha = 0.18
        context.strokeStyle = '#000000'
        context.beginPath()
        for (let column = x0; column <= x1; column++) {
          context.moveTo(x + column * scale, y + y0 * scale)
          context.lineTo(x + column * scale, y + y1 * scale)
        }
        for (let row = y0; row <= y1; row++) {
          context.moveTo(x + x0 * scale, y + row * scale)
          context.lineTo(x + x1 * scale, y + row * scale)
        }
        context.stroke()
        context.globalAlpha = 1
      }
      for (const [index, paletteIndex] of stagedNow) {
        const px = index % size
        const py = Math.floor(index / size)
        context.fillStyle = colors[paletteIndex] ?? colors[0]!
        context.fillRect(x + px * scale, y + py * scale, Math.max(scale, 1), Math.max(scale, 1))
      }
      // Staged pixels get a dashed outline so they read as "not painted yet".
      if (stagedNow.size && marching) {
        if (outline.staged !== stagedNow) outline = { staged: stagedNow, segments: clusterOutline(stagedNow, size) }
        const offset = performance.now() / 40
        context.beginPath()
        for (const [x0, y0, x1, y1] of outline.segments as [number, number, number, number][]) {
          context.moveTo(x + x0 * scale, y + y0 * scale)
          context.lineTo(x + x1 * scale, y + y1 * scale)
        }
        context.lineWidth = 2
        context.setLineDash([6, 6])
        context.strokeStyle = '#000000'
        context.lineDashOffset = -offset
        context.stroke()
        context.strokeStyle = '#ffffff'
        context.lineDashOffset = -offset - 6
        context.stroke()
        context.setLineDash([])
        context.lineDashOffset = 0
        context.lineWidth = 1
      } else if (stagedNow.size && scale >= 4) {
        context.setLineDash([2, 2])
        context.strokeStyle = '#000000'
        for (const index of stagedNow.keys())
          context.strokeRect(
            x + (index % size) * scale + 0.5,
            y + Math.floor(index / size) * scale + 0.5,
            scale - 1,
            scale - 1,
          )
        context.setLineDash([])
      }
      const cell = hover.current
      if (cell) {
        context.strokeStyle = '#ffffff'
        context.lineWidth = 2
        context.strokeRect(x + cell.x * scale - 1, y + cell.y * scale - 1, Math.max(scale, 2) + 2, Math.max(scale, 2) + 2)
        context.lineWidth = 1
      }
      context.font = '12px var(--body-font, sans-serif)'
      context.textBaseline = 'bottom'
      for (const player of players) {
        if (!player.cell || player.id === me) continue
        const lx = x + (player.cell.x + 0.5) * scale
        const ly = y + player.cell.y * scale - 4
        const label = player.nickname
        const width = context.measureText(label).width + 8
        context.fillStyle = 'rgba(17, 18, 20, 0.85)'
        context.fillRect(lx - width / 2, ly - 18, width, 18)
        context.fillStyle = '#f2f3f5'
        context.fillText(label, lx - width / 2 + 4, ly - 3)
      }
    }
    frame = requestAnimationFrame(draw)

    const cellAt = (clientX: number, clientY: number) => {
      const rect = view.getBoundingClientRect()
      const cam = camera.current!
      const cx = Math.floor((clientX - rect.left - cam.x) / cam.scale)
      const cy = Math.floor((clientY - rect.top - cam.y) / cam.scale)
      if (cx < 0 || cy < 0 || cx >= size || cy >= size) return null
      return { x: cx, y: cy }
    }
    const zoomAt = (clientX: number, clientY: number, factor: number) => {
      const cam = camera.current
      if (!cam) return
      const rect = view.getBoundingClientRect()
      const px = clientX - rect.left
      const py = clientY - rect.top
      const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, cam.scale * factor))
      cam.x = px - ((px - cam.x) * scale) / cam.scale
      cam.y = py - ((py - cam.y) * scale) / cam.scale
      cam.scale = scale
      dirty.current = true
    }
    /** Every cell on the segment between two cells (Bresenham), so fast drags leave no gaps. */
    const line = (from: { x: number; y: number }, to: { x: number; y: number }) => {
      const out: number[] = []
      let x0 = from.x
      let y0 = from.y
      const dx = Math.abs(to.x - x0)
      const dy = -Math.abs(to.y - y0)
      const sx = x0 < to.x ? 1 : -1
      const sy = y0 < to.y ? 1 : -1
      let error = dx + dy
      for (;;) {
        out.push(y0 * size + x0)
        if (x0 === to.x && y0 === to.y) break
        const e2 = 2 * error
        if (e2 >= dy) {
          error += dy
          x0 += sx
        }
        if (e2 <= dx) {
          error += dx
          y0 += sy
        }
      }
      return out
    }

    /** Flood fill (4-connected) over the staged-over-canvas image, capped at the paint limit. */
    const fill = (from: { x: number; y: number }) => {
      const data = pixels.current
      const { staged: stagedNow, color: chosen, maxPixels: limit } = props.current
      if (!data) return []
      const colorAt = (index: number) => stagedNow.get(index) ?? data[index]!
      const origin = from.y * size + from.x
      const target = colorAt(origin)
      if (target === chosen) return []
      const seen = new Set<number>([origin])
      const queue = [origin]
      for (let head = 0; head < queue.length && queue.length < limit; head++) {
        const index = queue[head]!
        const x = index % size
        const neighbours = [
          x > 0 ? index - 1 : -1,
          x < size - 1 ? index + 1 : -1,
          index >= size ? index - size : -1,
          index < size * (size - 1) ? index + size : -1,
        ]
        for (const next of neighbours) {
          if (next < 0 || seen.has(next) || colorAt(next) !== target) continue
          seen.add(next)
          queue.push(next)
          if (queue.length >= limit) break
        }
      }
      return queue
    }

    const pointers = new Map<number, { x: number; y: number }>()
    let gesture: { kind: 'pan'; moved: number } | { kind: 'paint'; last: { x: number; y: number } | null } | {
      kind: 'pinch'
      distance: number
      cx: number
      cy: number
    } | null = null

    const pinchState = () => {
      const [a, b] = [...pointers.values()]
      return {
        kind: 'pinch' as const,
        distance: Math.hypot(a!.x - b!.x, a!.y - b!.y) || 1,
        cx: (a!.x + b!.x) / 2,
        cy: (a!.y + b!.y) / 2,
      }
    }
    const onDown = (event: PointerEvent) => {
      if (!camera.current) return
      view.setPointerCapture(event.pointerId)
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (pointers.size === 2) {
        gesture = pinchState()
        return
      }
      if (pointers.size > 2) return
      const panButton = event.button === 1 || event.button === 2
      if (props.current.tool === 'move' || panButton) {
        gesture = { kind: 'pan', moved: 0 }
        return
      }
      const cell = cellAt(event.clientX, event.clientY)
      if (props.current.tool === 'bucket') {
        gesture = null
        if (cell) props.current.onStage(fill(cell), true)
        return
      }
      gesture = { kind: 'paint', last: cell }
      if (cell) props.current.onStage([cell.y * size + cell.x], true)
    }
    const onMove = (event: PointerEvent) => {
      const previous = pointers.get(event.pointerId)
      if (event.pointerType === 'mouse' || !previous) {
        const cell = cellAt(event.clientX, event.clientY)
        const before = hover.current
        if (cell?.x !== before?.x || cell?.y !== before?.y) {
          hover.current = cell
          props.current.onHover(cell)
          dirty.current = true
        }
      }
      if (!previous) return
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      const cam = camera.current
      if (!cam || !gesture) return
      if (gesture.kind === 'pinch' && pointers.size >= 2) {
        const next = pinchState()
        cam.x += next.cx - gesture.cx
        cam.y += next.cy - gesture.cy
        zoomAt(next.cx, next.cy, next.distance / gesture.distance)
        gesture = next
        dirty.current = true
        return
      }
      if (gesture.kind === 'pan') {
        gesture.moved += Math.abs(event.clientX - previous.x) + Math.abs(event.clientY - previous.y)
        cam.x += event.clientX - previous.x
        cam.y += event.clientY - previous.y
        dirty.current = true
        return
      }
      if (gesture.kind === 'paint') {
        const cell = cellAt(event.clientX, event.clientY)
        if (!cell) return
        const last = gesture.last
        if (last && last.x === cell.x && last.y === cell.y) return
        props.current.onStage(last ? line(last, cell).slice(1) : [cell.y * size + cell.x], !last)
        gesture.last = cell
      }
    }
    const onUp = (event: PointerEvent) => {
      // A tap (no drag) on touch shows who painted that pixel.
      if (gesture?.kind === 'pan' && gesture.moved < 6 && event.pointerType !== 'mouse' && pointers.size === 1) {
        const cell = cellAt(event.clientX, event.clientY)
        hover.current = cell
        props.current.onHover(cell)
        dirty.current = true
      }
      pointers.delete(event.pointerId)
      if (pointers.size === 0) gesture = null
      // Lifting one finger of a pinch must not start painting.
      else if (gesture?.kind === 'pinch') gesture = { kind: 'pan', moved: Infinity }
    }
    const onLeave = () => {
      if (hover.current) {
        hover.current = null
        props.current.onHover(null)
        dirty.current = true
      }
    }
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      zoomAt(event.clientX, event.clientY, Math.exp(-event.deltaY * 0.0015))
    }
    const onContext = (event: MouseEvent) => event.preventDefault()
    view.addEventListener('pointerdown', onDown)
    view.addEventListener('pointermove', onMove)
    view.addEventListener('pointerup', onUp)
    view.addEventListener('pointercancel', onUp)
    view.addEventListener('pointerleave', onLeave)
    view.addEventListener('wheel', onWheel, { passive: false })
    view.addEventListener('contextmenu', onContext)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      view.removeEventListener('pointerdown', onDown)
      view.removeEventListener('pointermove', onMove)
      view.removeEventListener('pointerup', onUp)
      view.removeEventListener('pointercancel', onUp)
      view.removeEventListener('pointerleave', onLeave)
      view.removeEventListener('wheel', onWheel)
      view.removeEventListener('contextmenu', onContext)
    }
  }, [size])

  const zoomButton = (factor: number) => {
    const view = viewRef.current
    const cam = camera.current
    if (!view || !cam) return
    const rect = view.getBoundingClientRect()
    const cx = rect.width / 2
    const cy = rect.height / 2
    const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, cam.scale * factor))
    cam.x = cx - ((cx - cam.x) * scale) / cam.scale
    cam.y = cy - ((cy - cam.y) * scale) / cam.scale
    cam.scale = scale
    dirty.current = true
  }

  return (
    <div className={styles.canvasWrap}>
      <canvas
        ref={viewRef}
        className={styles.canvas}
        data-tool={tool}
        aria-label="Mural de pixels"
        role="img"
      />
      {!canvasReady ? <p className={styles.canvasLoading}>Carregando mural…</p> : null}
      <div className={styles.zoomControls} role="group" aria-label="Zoom">
        <button type="button" onClick={() => zoomButton(1.5)} aria-label="Aproximar">
          +
        </button>
        <button type="button" onClick={() => zoomButton(1 / 1.5)} aria-label="Afastar">
          −
        </button>
      </div>
    </div>
  )
}
