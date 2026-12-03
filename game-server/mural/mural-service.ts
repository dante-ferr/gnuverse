import { can } from '../../core/authz/policy.ts'
import { randomUUID } from 'node:crypto'
import type { Member, MuralRoom, MuralSnapshot, Rules, User } from '../domain/types.ts'
import { fail, integer, mode, text } from '../domain/validation.ts'
import type { GameStore } from '../persistence/game-store.ts'
import type { WalletService } from '../economy/wallet-service.ts'
import type { HistoryService } from '../rooms/history-service.ts'
import { RoomCommon } from '../rooms/room-common.ts'
import type { RestoreTarget } from '../governance/governance-service.ts'
import type { MuralCanvasStore } from './canvas-store.ts'
import type { MuralRuntime } from './mural-runtime.ts'

/** Author indices are uint16; index 0 is blank. */
const MAX_AUTHORS = 65_535

/**
 * Mural checkpoints. Same rules as factory checkpoints (docs/src/game/checkpoints.md):
 * `created`, `spend` every `checkpoint_spend_coins`, and `pre-restore`. The canvas
 * copy is a blob; the JSON state keeps only the metadata.
 */
export class MuralCheckpointService implements RestoreTarget<MuralRoom, MuralSnapshot> {
  private rules: Readonly<Rules>
  private now: () => number
  private history: HistoryService
  private canvases: MuralCanvasStore
  private runtime: MuralRuntime
  constructor(
    rules: Readonly<Rules>,
    now: () => number,
    history: HistoryService,
    canvases: MuralCanvasStore,
    runtime: MuralRuntime,
  ) {
    this.rules = rules
    this.now = now
    this.history = history
    this.canvases = canvases
    this.runtime = runtime
  }

  recordSpend(room: MuralRoom, actorId: string, amount: number) {
    if (!Number.isInteger(amount) || amount < 1) return
    room.checkpointSpend = (room.checkpointSpend ?? 0) + amount
    if (room.checkpointSpend < this.rules.checkpoints.spendCoins) return
    const spent = room.checkpointSpend
    room.checkpointSpend = 0
    this.save(room, actorId, 'spend', `Checkpoint após ${spent} moedas gastas`)
  }

  save(room: MuralRoom, actorId: string | null, kind: MuralSnapshot['kind'], reason: string) {
    const snapshot: MuralSnapshot = {
      id: randomUUID(),
      createdAt: this.now(),
      actorId,
      reason,
      kind,
      painted: room.painted,
    }
    this.canvases.saveSnapshot(room.id, snapshot.id, this.canvases.get(room.id))
    room.snapshots.push(snapshot)
    this.history.event(room, 'snapshot', actorId, { snapshotId: snapshot.id, reason, kind })
    this.prune(room)
  }

  find(room: MuralRoom, snapshotId: string) {
    const snapshot = room.snapshots.find((item) => item.id === snapshotId)
    if (!snapshot) fail(404, 'Checkpoint não encontrado.')
    return snapshot
  }

  /** Replaces the canvas with the checkpoint copy. Call `loadSnapshot` first. */
  restore(room: MuralRoom, snapshot: MuralSnapshot, actorId: string | null, proposalId: string) {
    const saved = this.canvases.takeSnapshot(room.id, snapshot.id).clone()
    this.save(room, actorId, 'pre-restore', 'Antes da restauração')
    this.canvases.replace(room.id, saved)
    room.painted = saved.painted()
    room.version++
    room.checkpointSpend = 0
    this.history.event(room, 'restore', actorId, {
      snapshotId: snapshot.id,
      proposalId,
      snapshotCreatedAt: snapshot.createdAt,
    })
    this.runtime.publishReset(room.id, room.version)
  }

  summaries(room: MuralRoom) {
    return room.snapshots.map((snapshot) => ({
      id: snapshot.id,
      createdAt: snapshot.createdAt,
      actorId: snapshot.actorId,
      reason: snapshot.reason,
      kind: snapshot.kind,
      painted: snapshot.painted,
    }))
  }

  private prune(room: MuralRoom) {
    const pinned = new Set(
      room.proposals
        .filter((proposal) => proposal.type === 'restore' && proposal.status === 'pending')
        .map((proposal) => proposal.targetId),
    )
    const rolling = room.snapshots.filter(
      (snapshot) => snapshot.kind !== 'created' && !pinned.has(snapshot.id),
    )
    const excess = rolling.length - this.rules.checkpoints.limit
    if (excess <= 0) return
    const drop = new Set(rolling.slice(0, excess).map((snapshot) => snapshot.id))
    for (const snapshotId of drop) this.canvases.deleteSnapshot(room.id, snapshotId)
    room.snapshots = room.snapshots.filter((snapshot) => !drop.has(snapshot.id))
  }
}

/** Mural rooms: creation, painting, pixel blame, chat. Spec: docs/src/game/mural.md */
export class MuralService {
  private store: GameStore
  private rules: Readonly<Rules>
  private now: () => number
  private wallet: WalletService
  private history: HistoryService
  private canvases: MuralCanvasStore
  private runtime: MuralRuntime
  readonly checkpoints: MuralCheckpointService
  readonly common: RoomCommon
  constructor(
    store: GameStore,
    rules: Readonly<Rules>,
    now: () => number,
    wallet: WalletService,
    history: HistoryService,
    canvases: MuralCanvasStore,
    runtime: MuralRuntime,
  ) {
    this.store = store
    this.rules = rules
    this.now = now
    this.wallet = wallet
    this.history = history
    this.canvases = canvases
    this.runtime = runtime
    this.checkpoints = new MuralCheckpointService(rules, now, history, canvases, runtime)
    this.common = new RoomCommon(rules, now, history)
  }

  thumbnailSize() {
    return this.rules.mural.thumbnailSize
  }

  publicRoom(room: MuralRoom) {
    return {
      id: room.id,
      name: room.name,
      creatorId: room.creatorId,
      createdAt: room.createdAt,
      restoreByMajority: room.restoreByMajority === true,
      banByMajority: room.banByMajority === true,
      checkpointSpend: room.checkpointSpend ?? 0,
      eligibilityMode: room.eligibilityMode,
      minContributions: room.minContributions,
      painted: room.painted,
      version: room.version,
      actionCount: room.actionCount,
    }
  }

  detail(room: MuralRoom) {
    return {
      room: this.publicRoom(room),
      snapshots: this.checkpoints.summaries(room),
      members: Object.values(room.members),
      chat: room.chat ?? [],
      spentByUserId: room.spentByUserId,
    }
  }

  create(user: User, body: Record<string, unknown>) {
    const murals = Object.values(this.store.state.murals)
    if (murals.length >= this.rules.mural.maxRooms) fail(409, 'Limite de murais atingido.')
    const unlimited = can({ id: user.id, roles: user.roles ?? [] }, 'room:create:unlimited')
    if (
      !unlimited &&
      murals.filter((room) => room.creatorId === user.id).length >= this.rules.mural.maxRoomsPerCreator
    )
      fail(409, 'Você já criou o máximo de murais permitidos.')
    const room: MuralRoom = {
      kind: 'mural',
      id: randomUUID(),
      name: text(body.name, 3, 60, 'Nome'),
      creatorId: user.id,
      createdAt: this.now(),
      allowCreatorBan: false,
      restoreByMajority: body.restoreByMajority === true,
      banByMajority: body.banByMajority === true,
      checkpointSpend: 0,
      eligibilityMode: mode(body.eligibilityMode, ['automatic', 'manual'], 'automatic'),
      minContributions: integer(
        body.minContributions ?? this.rules.minContributions,
        1,
        1000,
        'Contribuições mínimas',
      ),
      members: {},
      chat: [],
      events: [],
      proposals: [],
      snapshots: [],
      actionCount: 0,
      authors: [],
      version: 0,
      painted: 0,
      spentByUserId: {},
    }
    this.common.member(room, user)
    this.store.state.murals[room.id] = room
    this.canvases.create(room.id)
    this.history.event(room, 'created', user.id, {
      eligibilityMode: room.eligibilityMode,
      minContributions: room.minContributions,
    })
    this.checkpoints.save(room, user.id, 'created', 'Mural criado')
    return { room: this.publicRoom(room) }
  }

  /** Prices staged pixels without painting. Canvas must be loaded. */
  quote(room: MuralRoom, user: User, body: Record<string, unknown>) {
    const { cost, changes, overwritten } = this.price(room, user, body)
    return { cost, pixels: changes.length, overwritten }
  }

  private price(room: MuralRoom, user: User, body: Record<string, unknown>) {
    const { canvasSize: size, palette, maxPixelsPerPaint, pixelCost, overwriteCost, pixelsPerCoin } = this.rules.mural
    const raw = body.pixels
    if (!Array.isArray(raw) || raw.length === 0 || raw.length % 3 !== 0)
      fail(400, 'Informe os pixels a pintar.')
    if (raw.length / 3 > maxPixelsPerPaint)
      fail(400, `Pinte no máximo ${maxPixelsPerPaint} pixels por vez.`)
    // Later entries for the same pixel win.
    const requested = new Map<number, number>()
    for (let offset = 0; offset < raw.length; offset += 3) {
      const x = integer(raw[offset], 0, size - 1, 'X')
      const y = integer(raw[offset + 1], 0, size - 1, 'Y')
      const color = integer(raw[offset + 2], 0, palette.length - 1, 'Cor')
      requested.set(y * size + x, color)
    }
    const canvas = this.canvases.get(room.id)
    const authorIndex = room.authors.indexOf(user.id) + 1
    let units = 0
    let overwritten = 0
    const changes: [index: number, color: number][] = []
    for (const [index, color] of requested) {
      const author = canvas.authors[index]!
      if (author !== 0 && canvas.pixels[index] === color) continue
      const foreign = author !== 0 && author !== authorIndex
      if (foreign) overwritten++
      units += foreign ? overwriteCost : pixelCost
      changes.push([index, color])
    }
    const cost = Math.ceil(units / pixelsPerCoin)
    return { canvas, authorIndex, cost, overwritten, changes }
  }

  /** Canvas must be loaded (`MuralCanvasStore.load`) before the transaction. */
  paint(room: MuralRoom, user: User, participant: Member, body: Record<string, unknown>) {
    const size = this.rules.mural.canvasSize
    const { canvas, cost, overwritten, changes } = this.price(room, user, body)
    let authorIndex = room.authors.indexOf(user.id) + 1
    if (!changes.length) fail(409, 'Esses pixels já têm essa cor.')
    if (authorIndex === 0 && room.authors.length >= MAX_AUTHORS)
      fail(409, 'Este mural atingiu o limite de participantes.')
    // Charge before touching the canvas: a failed charge must leave RAM unchanged.
    const wallet = this.wallet.spend(user, cost)
    if (authorIndex === 0) {
      room.authors.push(user.id)
      authorIndex = room.authors.length
    }
    const painted: number[] = []
    for (const [index, color] of changes) {
      if (canvas.authors[index] === 0) room.painted++
      canvas.pixels[index] = color
      canvas.authors[index] = authorIndex
      painted.push(index % size, Math.floor(index / size), color)
    }
    this.canvases.markDirty(room.id)
    room.version++
    if (cost > 0) room.spentByUserId[user.id] = (room.spentByUserId[user.id] ?? 0) + cost
    this.common.contributed(room, user, participant)
    this.history.event(room, 'mural-paint', user.id, {
      pixels: changes.length,
      cost,
      overwritten,
    })
    this.checkpoints.recordSpend(room, user.id, cost)
    this.runtime.publishPixels(room.id, room.version, painted)
    const last = changes.at(-1)![0]
    this.runtime.noteEdit(room.id, user, { x: last % size, y: Math.floor(last / size) })
    return { wallet, cost, pixels: changes.length, overwritten, version: room.version }
  }

  /** Who painted a pixel last. Canvas must be loaded. */
  blame(room: MuralRoom, x: number, y: number) {
    const size = this.rules.mural.canvasSize
    const canvas = this.canvases.get(room.id)
    const index = integer(y, 0, size - 1, 'Y') * size + integer(x, 0, size - 1, 'X')
    const author = canvas.authors[index]!
    const authorId = author === 0 ? null : room.authors[author - 1] ?? null
    return {
      x,
      y,
      color: canvas.pixels[index]!,
      author: authorId
        ? { id: authorId, nickname: room.members[authorId]?.nickname ?? 'Jogador' }
        : null,
    }
  }

  chat(room: MuralRoom, user: User, participant: Member, body: Record<string, unknown>) {
    const result = this.common.chat(room, user, participant, body)
    this.runtime.publishChat(room.id, room.chat)
    return result
  }

  delete(room: MuralRoom) {
    this.runtime.remove(room.id)
    this.canvases.deleteRoom(
      room.id,
      room.snapshots.map((snapshot) => snapshot.id),
    )
    delete this.store.state.murals[room.id]
  }
}
