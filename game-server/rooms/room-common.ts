import { randomUUID } from 'node:crypto'
import type { ChatMessage, Member, RoomBase, Rules, User } from '../domain/types.ts'
import { fail, integer, mode, text } from '../domain/validation.ts'
import { canManageRoom } from '../../core/authz/policy.ts'
import { HistoryService } from './history-service.ts'

/** Most recent events returned per player history request. */
const MEMBER_HISTORY_LIMIT = 500

/**
 * Membership, chat, room settings and eligibility. Shared by every room kind
 * (Open Pipeline factories and murals).
 */
export class RoomCommon {
  private rules: Readonly<Rules>
  private now: () => number
  private history: HistoryService
  constructor(rules: Readonly<Rules>, now: () => number, history: HistoryService) {
    this.rules = rules
    this.now = now
    this.history = history
  }

  member(room: RoomBase, user: User): Member {
    return (room.members[user.id] ??= {
      id: user.id,
      nickname: user.nickname,
      contributions: 0,
      eligible: user.id === room.creatorId,
      banned: false,
    })
  }

  /** Counts one contribution and applies automatic eligibility. */
  contributed(room: RoomBase, user: User, participant: Member) {
    participant.contributions++
    room.actionCount++
    room.lastActorId = user.id
    if (room.eligibilityMode === 'automatic' && participant.contributions >= room.minContributions)
      participant.eligible = true
  }

  /**
   * One player's history: the room event log filtered by actor, newest first.
   * Served on demand so room refetches do not carry the ever-growing log.
   */
  memberHistory(room: RoomBase, actorId: string) {
    const events = []
    for (let index = room.events.length - 1; index >= 0; index--) {
      const event = room.events[index]!
      if (event.actorId !== actorId) continue
      events.push(event)
      if (events.length >= MEMBER_HISTORY_LIMIT) break
    }
    return { events, truncated: events.length >= MEMBER_HISTORY_LIMIT }
  }

  /** Validates and appends a chat message. The caller publishes `room.chat`. */
  chat(room: RoomBase, user: User, participant: Member, body: Record<string, unknown>) {
    const now = this.now()
    if (
      this.rules.chatCooldownMs > 0 &&
      participant.lastChatAt != null &&
      now - participant.lastChatAt < this.rules.chatCooldownMs
    )
      fail(429, 'Aguarde um momento antes de enviar outra mensagem.')
    const message: ChatMessage = {
      id: randomUUID(),
      authorId: user.id,
      authorNickname: user.nickname,
      text: text(body.text, 1, this.rules.chatMessageMaxLength, 'Mensagem'),
      createdAt: now,
    }
    room.chat = [...(room.chat ?? []), message].slice(-this.rules.chatHistoryLimit)
    participant.lastChatAt = now
    participant.nickname = user.nickname
    return { message, chat: room.chat }
  }

  deleteChatMessage(room: RoomBase, messageId: string, actorId: string | null) {
    const chat = room.chat ?? []
    const index = chat.findIndex((message) => message.id === messageId)
    if (index < 0) fail(404, 'Mensagem não encontrada.')
    const [removed] = chat.splice(index, 1)
    room.chat = chat
    this.history.event(room, 'chat-delete', actorId, { messageId, authorId: removed?.authorId })
    return { chat: room.chat }
  }

  clearChat(room: RoomBase, actorId: string | null) {
    const removed = (room.chat ?? []).length
    room.chat = []
    this.history.event(room, 'chat-clear', actorId, { removed })
    return { chat: room.chat, removed }
  }

  /** Owner (or admin) changes name, eligibility and decision settings. */
  settings(room: RoomBase, user: User, body: Record<string, unknown>) {
    if (!canManageRoom({ id: user.id, roles: user.roles ?? [] }, 'update', room.creatorId))
      fail(403, 'Apenas o criador pode alterar as regras.')
    if (Object.hasOwn(body, 'allowCreatorBan') || Object.hasOwn(body, 'cost'))
      fail(400, 'Custo de referência e suspensão do criador não são mais suportados.')
    if (room.proposals.some((proposal) => proposal.status === 'pending'))
      fail(409, 'Aguarde a proposta pendente antes de alterar regras.')
    const reason = text(body.reason, 3, 500, 'Justificativa')
    const before = {
      name: room.name,
      eligibilityMode: room.eligibilityMode,
      minContributions: room.minContributions,
      restoreByMajority: room.restoreByMajority === true,
      banByMajority: room.banByMajority === true,
    }
    const after = {
      name: body.name === undefined ? room.name : text(body.name, 3, 60, 'Nome'),
      eligibilityMode:
        body.eligibilityMode === undefined
          ? room.eligibilityMode
          : mode(body.eligibilityMode, ['automatic', 'manual']),
      minContributions:
        body.minContributions === undefined
          ? room.minContributions
          : integer(body.minContributions, 1, 1000, 'Contribuições mínimas'),
      restoreByMajority: flag(body.restoreByMajority, before.restoreByMajority, 'Restauração por maioria'),
      banByMajority: flag(body.banByMajority, before.banByMajority, 'Suspensão por maioria'),
    }
    if (Object.entries(before).every(([key, value]) => after[key as keyof typeof after] === value))
      fail(400, 'Escolha ao menos uma alteração.')
    Object.assign(room, after)
    if (room.eligibilityMode === 'automatic')
      for (const participant of Object.values(room.members))
        participant.eligible =
          participant.id === room.creatorId || participant.contributions >= room.minContributions
    this.history.event(room, 'settings', user.id, { before, after, reason })
  }

  eligibility(room: RoomBase, user: User, targetId: string, body: Record<string, unknown>) {
    if (user.id !== room.creatorId || room.eligibilityMode !== 'manual')
      fail(403, 'Apenas o BDFL pode habilitar manualmente.')
    const target = room.members[targetId]
    if (!target || !target.contributions) fail(400, 'Escolha um contribuidor da sala.')
    if (typeof body.eligible !== 'boolean') fail(400, 'Habilitação inválida.')
    target.eligible = body.eligible
    this.history.event(room, 'eligibility', user.id, {
      targetId: target.id,
      eligible: target.eligible,
    })
    return { ok: true }
  }
}

function flag(value: unknown, current: boolean, label: string) {
  if (value === undefined) return current
  if (typeof value !== 'boolean') fail(400, `${label} inválida.`)
  return value
}
