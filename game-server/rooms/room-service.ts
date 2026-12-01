import { can } from '../../core/authz/policy.ts'
import { randomUUID } from 'node:crypto'
import type { Member, Rules, Room, User } from '../domain/types.ts'
import { fail, text, integer, mode } from '../domain/validation.ts'
import { GameStore } from '../persistence/game-store.ts'
import { machineListPrice, speedDowngradeRefund, structureRefund } from '../economy/prices.ts'
import { WalletService } from '../economy/wallet-service.ts'
import { SimulationCoordinator } from '../runtime/simulation-coordinator.ts'
import { HistoryService } from './history-service.ts'
import { CheckpointService } from './checkpoint-service.ts'
import { RoomCommon } from './room-common.ts'
import { isDirection } from '../pipeline/geometry/direction.ts'
import { Match } from '../pipeline/world/match.ts'
import type { MachinePlaceRequest } from '../pipeline/world/edit/machine-editor.ts'
import { isPipelineFrame } from '../pipeline/world/frame.ts'
import { forceAdvance } from '../pipeline/world/progression/unlock.ts'
import {
  applyChunkContribution,
  quoteChunkContribution,
  settleFundedPledges,
} from '../pipeline/world/chunks/purchase.ts'
import {
  applyCoreContribution,
  quoteCoreContribution,
  settleFundedCorePledges,
} from '../pipeline/world/chunks/core-purchase.ts'
import { recordRoomSpend } from '../economy/room-spend.ts'

export class RoomService {
  private store: GameStore
  private rules: Readonly<Rules>
  private now: () => number
  private wallet: WalletService
  private runtime: SimulationCoordinator
  private history: HistoryService
  private checkpoints: CheckpointService
  private common: RoomCommon
  constructor(
    store: GameStore,
    rules: Readonly<Rules>,
    now: () => number,
    wallet: WalletService,
    runtime: SimulationCoordinator,
    history: HistoryService,
    checkpoints = new CheckpointService(rules, history),
  ) {
    this.store = store
    this.rules = rules
    this.now = now
    this.wallet = wallet
    this.runtime = runtime
    this.history = history
    this.checkpoints = checkpoints
    this.common = new RoomCommon(rules, now, history)
  }
  member(room: Room, user: User): Member {
    return this.common.member(room, user)
  }
  publicRoom(room: Room) {
    const frame = isPipelineFrame(room.frame) ? room.frame : null
    const belts = frame ? frame.belts.length : 0
    return {
      id: room.id,
      name: room.name,
      creatorId: room.creatorId,
      allowCreatorBan: room.allowCreatorBan === true,
      restoreByMajority: room.restoreByMajority === true,
      banByMajority: room.banByMajority === true,
      checkpointSpend: room.checkpointSpend ?? 0,
      cost: room.cost,
      eligibilityMode: room.eligibilityMode,
      minContributions: room.minContributions,
      beltCount: belts,
      deliveries: frame?.deliveries ?? 0,
      actionCount: room.actionCount,
      outcome: frame ? 'playing' : 'lost',
    }
  }
  detail(room: Room) {
    return {
      room: this.publicRoom(room),
      frame: this.runtime.publicFrame(room),
      snapshots: this.checkpoints.summaries(room),
      members: Object.values(room.members),
      chat: room.chat ?? [],
      proposals: room.proposals,
      rules: this.rules,
    }
  }
  memberHistory(room: Room, actorId: string) {
    return this.common.memberHistory(room, actorId)
  }
  statusPayload(room: Room, user: User) {
    const frame = this.runtime.publicFrame(room)
    return {
      id: room.id,
      deliveries: frame.deliveries,
      tick: frame.tick,
      coins: this.wallet.read(user).spendable,
    }
  }
  create(user: User, body: Record<string, unknown>) {
    if (Object.keys(this.store.state.rooms).length >= this.rules.maxRooms)
      fail(409, 'Limite de salas atingido.')
    const unlimited = can({ id: user.id, roles: user.roles ?? [] }, 'room:create:unlimited')
    if (
      !unlimited &&
      Object.values(this.store.state.rooms).filter(
        (room) => room.creatorId === user.id,
      ).length >= this.rules.maxRoomsPerCreator
    )
      fail(409, 'Você já criou o máximo de salas permitidas.')

    if (Object.hasOwn(body, 'allowCreatorBan') || Object.hasOwn(body, 'cost'))
      fail(400, 'Custo de referência e suspensão do criador não são mais suportados.')
    const sandbox = body.sandbox === true
    if (sandbox && (!this.rules.prototype || process.env.NODE_ENV === 'production')) {
      fail(403, 'Sala teste indisponível neste ambiente.')
    }
    const roomId = randomUUID()
    const defaultName = sandbox ? 'Sandbox elementos' : undefined
    const room: Room = {
      id: roomId,
      name: text(body.name ?? defaultName, 3, 60, 'Nome'),
      creatorId: user.id,
      allowCreatorBan: false,
      restoreByMajority: body.restoreByMajority === true,
      banByMajority: body.banByMajority === true,
      checkpointSpend: 0,
      cost: 0,
      eligibilityMode: mode(
        body.eligibilityMode,
        ['automatic', 'manual'],
        'automatic',
      ),
      minContributions: integer(
        body.minContributions ?? this.rules.minContributions,
        1,
        1000,
        'Contribuições mínimas',
      ),
      members: {},
      chat: [],
      snapshots: [],
      events: [],
      proposals: [],
      beltCount: 0,
      actionCount: 0,
      frame: (sandbox
        ? Match.createSandbox(roomId, this.rules.pipeline)
        : Match.create(roomId, this.rules.pipeline)
      ).toFrame(),
    }
    this.member(room, user)
    this.store.state.rooms[room.id] = room
    this.history.event(room, 'created', user.id, {
      eligibilityMode: room.eligibilityMode,
      minContributions: room.minContributions,
    })
    this.checkpoints.save(room, user.id, 'created', 'Sala criada')
    return { room: this.publicRoom(room) }
  }
  settings(room: Room, user: User, body: Record<string, unknown>) {
    this.common.settings(room, user, body)
    return { room: this.publicRoom(room) }
  }
  placeMachine(room: Room, user: User, participant: Member, body: Record<string, unknown>) {
    const match = this.editable(room)
    const machineId = body.machineId
    if (!isDirection(body.facing)) fail(400, 'Direção inválida.')
    let spec: MachinePlaceRequest
    if (machineId === 'combiner_2' || machineId === 'combiner_3') {
      spec = {
        machineId,
        x: integer(body.x, 0, match.width - 1, 'X'),
        y: integer(body.y, 0, match.height - 1, 'Y'),
        facing: body.facing,
      }
    } else if (machineId === 'splitter') {
      spec = {
        machineId: 'splitter',
        x: integer(body.x, 0, match.width - 1, 'X'),
        y: integer(body.y, 0, match.height - 1, 'Y'),
        facing: body.facing,
      }
    } else if (machineId === 'trashcan') {
      spec = {
        machineId: 'trashcan',
        x: integer(body.x, 0, match.width - 1, 'X'),
        y: integer(body.y, 0, match.height - 1, 'Y'),
        facing: body.facing,
      }
    } else if (machineId === 'tunnel' || machineId === 'fast_tunnel') {
      spec = {
        machineId,
        entranceX: integer(body.entranceX, 0, match.width - 1, 'Entrada X'),
        entranceY: integer(body.entranceY, 0, match.height - 1, 'Entrada Y'),
        exitX: integer(body.exitX, 0, match.width - 1, 'Saída X'),
        exitY: integer(body.exitY, 0, match.height - 1, 'Saída Y'),
        facing: body.facing,
      }
    } else {
      fail(400, 'Máquina inválida.')
    }
    if (body.rotate === true) {
      const at =
        'exitX' in spec ? { x: spec.entranceX, y: spec.entranceY } : { x: spec.x, y: spec.y }
      const error = match.rotateMachine(spec, at, body.facing, { id: user.id, nickname: user.nickname })
      if (error) fail(409, error)
      const committed = this.commitMachine(room, user, participant, match, String(machineId))
      this.runtime.noteEdit?.(room.id, user, at)
      return { ...committed, wallet: this.settle(user, 0, 0), cost: 0, refund: 0 }
    }
    const placed = match.placeMachineBilling(spec, { id: user.id, nickname: user.nickname })
    if (placed.error) fail(409, placed.error)
    const listPrice = machineListPrice(match.rules, String(machineId))
    const cost = match.sandbox || !placed.billable ? 0 : listPrice
    const refund = match.sandbox
      ? 0
      : (placed.refund ? speedDowngradeRefund(match.rules, 'tunnel') : 0) +
        (placed.overwrittenRefund ?? 0)
    const wallet = this.settle(user, cost, refund)
    if (cost > 0) recordRoomSpend(match, user.id, cost)
    const committed = this.commitMachine(room, user, participant, match, String(machineId), cost, refund)
    this.runtime.noteEdit?.(room.id, user, machineEditCell(spec))
    this.checkpoints.recordSpend(room, user.id, cost)
    return { ...committed, wallet, cost, refund }
  }
  place(room: Room, user: User, participant: Member, body: Record<string, unknown>) {
    const match = this.editable(room)
    const raw = body.cells
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 64)
      fail(400, 'Informe as células da esteira.')
    const cells = raw.map((cell) => this.stroke(cell, match.width, match.height))
    const speedRaw = body.speed
    const speed =
      speedRaw === undefined
        ? 1
        : typeof speedRaw === 'number' && Number.isSafeInteger(speedRaw)
          ? speedRaw
          : NaN
    if (!Number.isSafeInteger(speed) || (speed !== 1 && speed !== match.rules.beltSpeedFast)) {
      fail(400, 'Velocidade da esteira inválida.')
    }
    const placed = match.placeBilling(cells, { id: user.id, nickname: user.nickname }, speed)
    if (placed.error) fail(409, placed.error)
    const unit = speed === match.rules.beltSpeedFast ? match.rules.fastBeltCost : match.rules.beltCost
    const cost = match.sandbox ? 0 : placed.billableCells * unit
    const refund = match.sandbox
      ? 0
      : placed.refundCells * speedDowngradeRefund(match.rules, 'belt')
    const wallet = this.settle(user, cost, refund)
    if (cost > 0) recordRoomSpend(match, user.id, cost)
    const structure = speed === match.rules.beltSpeedFast ? 'fast_belt' : 'belt'
    const committed = this.commit(room, user, participant, match, 'place', structure, {
      cost,
      refund,
    })
    this.runtime.noteEdit?.(room.id, user, cells[cells.length - 1])
    this.checkpoints.recordSpend(room, user.id, cost)
    return { ...committed, wallet, cost, refund }
  }
  /** Removes many cells in one request so other players receive a single change event. */
  removeCells(room: Room, user: User, participant: Member, body: Record<string, unknown>) {
    if (!Array.isArray(body.cells)) return this.removeBelt(room, user, participant, body)
    const cells = body.cells as Record<string, unknown>[]
    if (cells.length === 0 || cells.length > 4096) fail(400, 'Seleção inválida.')
    this.publishDeferred = { room, dirty: false }
    let last: ReturnType<RoomService['removeBelt']> | null = null
    let firstError: unknown = null
    let refund = 0
    try {
      for (const cell of cells) {
        try {
          last = this.removeBelt(room, user, participant, cell ?? {})
          refund += last.refund
        } catch (error) {
          firstError ??= error
        }
      }
    } finally {
      const dirty = this.publishDeferred?.dirty
      this.publishDeferred = null
      if (dirty) this.runtime.afterAction(room)
    }
    if (!last) throw firstError
    return { ...last, frame: room.frame, refund }
  }
  private publishDeferred: { room: Room; dirty: boolean } | null = null
  private notify(room: Room) {
    if (this.publishDeferred?.room === room) this.publishDeferred.dirty = true
    else this.runtime.afterAction(room)
  }
  removeBelt(room: Room, user: User, participant: Member, body: Record<string, unknown>) {
    const match = this.editable(room)
    const result = match.remove(
      {
        x: integer(body.x, 0, match.width - 1, 'X'),
        y: integer(body.y, 0, match.height - 1, 'Y'),
      },
      { id: user.id, nickname: user.nickname },
    )
    if (result.error) fail(409, result.error)
    this.runtime.noteEdit?.(room.id, user, {
      x: integer(body.x, 0, match.width - 1, 'X'),
      y: integer(body.y, 0, match.height - 1, 'Y'),
    })
    const refund =
      match.sandbox || result.authorId !== user.id
        ? 0
        : structureRefund(match.rules, result.listPrice)
    const wallet = this.refund(user, refund)
    const structure =
      result.kind === 'belt'
        ? result.speed === match.rules.beltSpeedFast
          ? 'fast_belt'
          : 'belt'
        : result.kind === 'tunnel'
          ? result.speed === match.rules.beltSpeedFast
            ? 'fast_tunnel'
            : 'tunnel'
          : (result.kind ?? 'belt')
    if (
      result.kind === 'combiner' ||
      result.kind === 'splitter' ||
      result.kind === 'trashcan' ||
      result.kind === 'tunnel'
    ) {
      room.frame = match.toFrame()
      participant.contributions++
      room.actionCount++
      room.lastActorId = user.id
      this.history.event(room, 'machine-remove', user.id, {
        structure,
        refund,
        combiners: match.combiners.length,
        splitters: match.splitters.length,
        trashcans: match.trashcans.length,
        tunnels: match.tunnels.length,
      })
      this.notify(room)
      return { frame: room.frame, wallet, refund }
    }
    const committed = this.commit(room, user, participant, match, 'remove', structure, { refund })
    return { ...committed, wallet, refund }
  }
  join(room: Room, user: User) {
    const match = this.editable(room)
    match.noteCollaborator({ id: user.id, nickname: user.nickname })
    room.frame = match.toFrame()
    this.member(room, user)
    this.runtime.afterAction(room)
    return { frame: room.frame }
  }
  advance(room: Room, user: User) {
    if (!can({ id: user.id, roles: user.roles ?? [] }, 'game:version:advance'))
      fail(403, 'Apenas administradores podem avançar a versão.')
    const match = this.editable(room)
    const from = match.version
    forceAdvance(match)
    room.frame = match.toFrame()
    this.history.event(room, 'version-advance', user.id, { from, to: match.version })
    this.runtime.afterAction(room)
    return { frame: room.frame }
  }
  buyChunk(room: Room, user: User, participant: Member, body: Record<string, unknown>) {
    const match = this.editable(room)
    const extent = this.rules.pipeline.mapChunkExtent
    const cx = integer(body.cx, 0, extent - 1, 'Chunk X')
    const cy = integer(body.cy, 0, extent - 1, 'Chunk Y')
    const amount = integer(body.amount, 1, this.rules.cap, 'Moedas')
    settleFundedPledges(match)
    room.frame = match.toFrame()
    const quote = quoteChunkContribution(match, { cx, cy }, amount)
    if (!quote.ok) {
      this.runtime.afterAction(room)
      fail(quote.status, quote.error)
    }
    const wallet = this.wallet.spend(user, amount)
    recordRoomSpend(match, user.id, amount)
    const funded = applyChunkContribution(match, { cx, cy }, user.id, amount)
    room.frame = match.toFrame()
    participant.contributions++
    room.actionCount++
    room.lastActorId = user.id
    this.history.event(room, 'chunk-fund', user.id, {
      cx,
      cy,
      amount,
      paid: funded.paid,
      cost: funded.cost,
    })
    if (funded.completed) {
      this.history.event(room, 'chunk-buy', user.id, { cx, cy, cost: funded.cost })
    }
    this.checkpoints.recordSpend(room, user.id, amount)
    this.runtime.afterAction(room)
    return {
      frame: room.frame,
      wallet,
      cost: funded.cost,
      paid: funded.paid,
      amount,
      completed: funded.completed,
    }
  }
  buyCore(room: Room, user: User, participant: Member, body: Record<string, unknown>) {
    const match = this.editable(room)
    const extent = this.rules.pipeline.mapChunkExtent
    const cx = integer(body.cx, 0, extent - 1, 'Chunk X')
    const cy = integer(body.cy, 0, extent - 1, 'Chunk Y')
    const amount = integer(body.amount, 1, this.rules.cap, 'Moedas')
    settleFundedPledges(match)
    settleFundedCorePledges(match)
    room.frame = match.toFrame()
    const quote = quoteCoreContribution(match, { cx, cy }, amount)
    if (!quote.ok) {
      this.runtime.afterAction(room)
      fail(quote.status, quote.error)
    }
    const wallet = this.wallet.spend(user, amount)
    recordRoomSpend(match, user.id, amount)
    const funded = applyCoreContribution(match, { cx, cy }, user.id, amount)
    room.frame = match.toFrame()
    participant.contributions++
    room.actionCount++
    room.lastActorId = user.id
    this.history.event(room, 'core-fund', user.id, {
      cx,
      cy,
      amount,
      paid: funded.paid,
      cost: funded.cost,
    })
    if (funded.completed) {
      this.history.event(room, 'core-buy', user.id, { cx, cy, cost: funded.cost })
    }
    this.checkpoints.recordSpend(room, user.id, amount)
    this.runtime.afterAction(room)
    return {
      frame: room.frame,
      wallet,
      cost: funded.cost,
      paid: funded.paid,
      amount,
      completed: funded.completed,
    }
  }
  chat(room: Room, user: User, participant: Member, body: Record<string, unknown>) {
    this.editable(room)
    const result = this.common.chat(room, user, participant, body)
    this.runtime.publishChat(room.id, room.chat)
    return result
  }
  adminRooms() {
    return Object.values(this.store.state.rooms)
      .filter((room) => isPipelineFrame(room.frame))
      .map((room) => ({
        ...this.publicRoom(room),
        chatCount: (room.chat ?? []).length,
        lastChatAt: room.chat?.at(-1)?.createdAt ?? null,
      }))
      .sort((a, b) => (b.lastChatAt ?? 0) - (a.lastChatAt ?? 0))
  }
  adminChat(room: Room) {
    return { room: this.publicRoom(room), chat: room.chat ?? [] }
  }
  deleteChatMessage(room: Room, messageId: string, actorId: string | null) {
    const result = this.common.deleteChatMessage(room, messageId, actorId)
    this.runtime.publishChat(room.id, room.chat)
    return result
  }
  clearChat(room: Room, actorId: string | null) {
    const result = this.common.clearChat(room, actorId)
    this.runtime.publishChat(room.id, room.chat)
    return result
  }
  private editable(room: Room) {
    if (!isPipelineFrame(room.frame))
      fail(409, 'Esta sala é de uma versão anterior.')
    return Match.fromFrame(room.frame, this.rules.pipeline)
  }
  private stroke(cell: unknown, width: number, height: number) {
    if (!cell || typeof cell !== 'object') fail(400, 'Célula inválida.')
    const record = cell as Record<string, unknown>
    if (!isDirection(record.direction)) fail(400, 'Direção inválida.')
    return {
      x: integer(record.x, 0, width - 1, 'X'),
      y: integer(record.y, 0, height - 1, 'Y'),
      direction: record.direction,
    }
  }
  private pay(user: User, amount: number) {
    if (amount <= 0) return this.wallet.read(user)
    return this.wallet.spend(user, amount)
  }
  private refund(user: User, amount: number) {
    if (amount <= 0) return this.wallet.read(user)
    return this.wallet.credit(user, amount)
  }
  /** Spend then credit so a mixed stroke can charge some cells and refund others. */
  private settle(user: User, cost: number, refund: number) {
    this.pay(user, cost)
    return this.refund(user, refund)
  }
  private commitMachine(
    room: Room,
    user: User,
    participant: Member,
    match: Match,
    structure: string,
    cost = 0,
    refund = 0,
  ) {
    room.frame = match.toFrame()
    participant.contributions++
    room.actionCount++
    room.lastActorId = user.id
    this.history.event(room, 'machine-place', user.id, {
      structure,
      cost,
      refund,
      combiners: match.combiners.length,
      splitters: match.splitters.length,
      trashcans: match.trashcans.length,
      tunnels: match.tunnels.length,
    })
    this.runtime.afterAction(room)
    return { frame: room.frame }
  }
  private commit(
    room: Room,
    user: User,
    participant: Member,
    match: Match,
    eventType: string,
    structure: 'belt' | 'fast_belt' | 'fast_tunnel' | 'tunnel' | 'splitter' | 'combiner' | 'trashcan' = 'belt',
    detail: Record<string, unknown> = {},
  ) {
    room.frame = match.toFrame()
    participant.contributions++
    room.actionCount++
    room.lastActorId = user.id
    room.beltCount = room.frame.belts.length
    if (
      room.eligibilityMode === 'automatic' &&
      participant.contributions >= room.minContributions
    )
      participant.eligible = true
    this.history.event(room, eventType, user.id, {
      structure,
      belts: room.beltCount,
      ...detail,
    })
    this.notify(room)
    return { frame: room.frame }
  }
  eligibility(room: Room, user: User, targetId: string, body: Record<string, unknown>) {
    return this.common.eligibility(room, user, targetId, body)
  }
}

/** Cell a presence label points at after a machine edit (tunnels point at the exit). */
function machineEditCell(spec: MachinePlaceRequest) {
  return 'exitX' in spec ? { x: spec.exitX, y: spec.exitY } : { x: spec.x, y: spec.y }
}
