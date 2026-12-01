import type { GameStore } from '../persistence/game-store.ts'
import { fail } from '../domain/validation.ts'
import { MuralCanvas } from './canvas.ts'

const canvasKey = (roomId: string) => `mural/${roomId}/canvas`
const snapshotKey = (roomId: string, snapshotId: string) => `mural/${roomId}/snapshot/${snapshotId}`

/** Decoded checkpoint canvases kept ready for a synchronous restore. */
const SNAPSHOT_CACHE_LIMIT = 8

type OpenCanvas = { canvas: MuralCanvas; dirty: boolean; usedAt: number }

/**
 * Mural canvases live in the blob table, not the JSON state. A canvas is
 * loaded into RAM on first use, written back by `flush()` (about once a
 * second), and dropped from RAM by `evictIdle()`.
 *
 * Store transactions are synchronous, so callers `await load()` (and
 * `preloadSnapshot()` before a possible restore) and then use the sync getters.
 */
export class MuralCanvasStore {
  private store: GameStore
  private size: number
  private now: () => number
  private open = new Map<string, OpenCanvas>()
  private snapshots = new Map<string, MuralCanvas>()

  constructor(store: GameStore, size: number, now: () => number = Date.now) {
    this.store = store
    this.size = size
    this.now = now
  }

  async load(roomId: string): Promise<MuralCanvas> {
    const cached = this.open.get(roomId)
    if (cached) {
      cached.usedAt = this.now()
      return cached.canvas
    }
    const data = await this.store.getBlob(canvasKey(roomId))
    // Another request may have loaded it while this one waited.
    const raced = this.open.get(roomId)
    if (raced) return raced.canvas
    const canvas = data ? MuralCanvas.decode(this.size, data) : MuralCanvas.blank(this.size)
    this.open.set(roomId, { canvas, dirty: false, usedAt: this.now() })
    return canvas
  }

  /** Canvas already loaded with `load()`. */
  get(roomId: string): MuralCanvas {
    const entry = this.open.get(roomId)
    if (!entry) fail(503, 'Mural ainda carregando. Tente novamente.')
    entry.usedAt = this.now()
    return entry.canvas
  }

  /** Registers a new blank canvas and writes it now. */
  create(roomId: string) {
    const canvas = MuralCanvas.blank(this.size)
    this.open.set(roomId, { canvas, dirty: false, usedAt: this.now() })
    this.store.putBlob(canvasKey(roomId), canvas.encode())
    return canvas
  }

  markDirty(roomId: string) {
    const entry = this.open.get(roomId)
    if (entry) entry.dirty = true
  }

  /** Replaces the canvas in RAM (restore) and writes it now. */
  replace(roomId: string, canvas: MuralCanvas) {
    this.open.set(roomId, { canvas, dirty: false, usedAt: this.now() })
    this.store.putBlob(canvasKey(roomId), canvas.encode())
  }

  saveSnapshot(roomId: string, snapshotId: string, canvas: MuralCanvas) {
    this.store.putBlob(snapshotKey(roomId, snapshotId), canvas.encode())
  }

  deleteSnapshot(roomId: string, snapshotId: string) {
    this.snapshots.delete(snapshotKey(roomId, snapshotId))
    this.store.deleteBlob(snapshotKey(roomId, snapshotId))
  }

  async loadSnapshot(roomId: string, snapshotId: string): Promise<MuralCanvas | null> {
    const key = snapshotKey(roomId, snapshotId)
    const cached = this.snapshots.get(key)
    if (cached) return cached
    const data = await this.store.getBlob(key)
    if (!data) return null
    const canvas = MuralCanvas.decode(this.size, data)
    this.snapshots.set(key, canvas)
    while (this.snapshots.size > SNAPSHOT_CACHE_LIMIT)
      this.snapshots.delete(this.snapshots.keys().next().value!)
    return canvas
  }

  /** Checkpoint canvas loaded with `loadSnapshot()`. */
  takeSnapshot(roomId: string, snapshotId: string): MuralCanvas {
    const canvas = this.snapshots.get(snapshotKey(roomId, snapshotId))
    if (!canvas) fail(503, 'Checkpoint ainda carregando. Tente novamente.')
    return canvas
  }

  deleteRoom(roomId: string, snapshotIds: string[]) {
    this.open.delete(roomId)
    this.store.deleteBlob(canvasKey(roomId))
    for (const snapshotId of snapshotIds) this.deleteSnapshot(roomId, snapshotId)
  }

  /** Writes every changed canvas. */
  flush() {
    for (const [roomId, entry] of this.open) {
      if (!entry.dirty) continue
      entry.dirty = false
      this.store.putBlob(canvasKey(roomId), entry.canvas.encode())
    }
  }

  /** Writes and drops canvases unused for `idleMs`, except rooms in `keep`. */
  evictIdle(idleMs: number, keep: Set<string>) {
    const now = this.now()
    for (const [roomId, entry] of this.open) {
      if (keep.has(roomId) || now - entry.usedAt < idleMs) continue
      if (entry.dirty) this.store.putBlob(canvasKey(roomId), entry.canvas.encode())
      this.open.delete(roomId)
    }
  }
}
