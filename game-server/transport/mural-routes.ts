import type { IncomingMessage, ServerResponse } from 'node:http'
import type { MuralRoom } from '../domain/types.ts'
import { fail } from '../domain/validation.ts'
import type { GameStore } from '../persistence/game-store.ts'
import type { AuthService } from '../auth/auth-service.ts'
import type { GovernanceService } from '../governance/governance-service.ts'
import type { MuralService } from '../mural/mural-service.ts'
import type { MuralRuntime } from '../mural/mural-runtime.ts'
import type { MuralCanvasStore } from '../mural/canvas-store.ts'
import { can, canManageRoom } from '../../core/authz/policy.ts'
import { binary, json } from './http-helpers.ts'

/** Frequent in-room actions that may reuse a recently verified token. */
const HOT_MURAL_ACTIONS = new Set(['paint', 'quote', 'presence', 'chat'])

type Dependencies = {
  store: GameStore
  auth: AuthService
  murals: MuralService
  governance: GovernanceService<MuralRoom>
  runtime: MuralRuntime
  canvases: MuralCanvasStore
}

function decodePathSegment(segment: string) {
  try {
    return decodeURIComponent(segment)
  } catch {
    fail(400, 'Endereço inválido.')
  }
}

const normalize = (value: string) =>
  value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR')

/** `/api/murals/…` routes. Mirrors `/api/rooms` for the shared room systems. */
export class MuralRoutes {
  private deps: Dependencies
  constructor(deps: Dependencies) {
    this.deps = deps
  }

  async handle(
    req: IncomingMessage,
    res: ServerResponse,
    path: string[],
    url: URL,
    body: Record<string, unknown>,
  ) {
    const { store, auth, murals, governance, runtime, canvases } = this.deps
    if (req.method === 'GET' && path.length === 2) return this.list(req, res, url)
    if (req.method === 'POST' && path.length === 2) {
      const user = await auth.authenticate(req.headers.authorization)
      return json(res, 201, store.atomic(() => murals.create(user, body)))
    }
    if (req.method === 'GET' && path[2] === 'events' && path.length === 3) {
      const roomIds = (url.searchParams.get('ids') ?? '')
        .split(',')
        .filter((id) => Object.hasOwn(store.state.murals, id))
        .slice(0, 50)
      runtime.subscribeLobby(roomIds, res)
      return
    }
    const roomId = path[2]!
    const room = () => {
      const found = store.state.murals[roomId]
      if (!found) fail(404, 'Mural não encontrado.')
      return found
    }
    room()
    if (req.method === 'DELETE' && path.length === 3) {
      const user = await auth.authenticate(req.headers.authorization)
      store.atomic(() => {
        const mural = room()
        if (!canManageRoom({ id: user.id, roles: user.roles ?? [] }, 'delete', mural.creatorId))
          fail(403, 'Somente quem criou o mural pode excluí-lo.')
        murals.delete(mural)
      })
      return json(res, 200, { ok: true })
    }
    if (req.method === 'GET') {
      if (path.length === 3) {
        const mural = room()
        if (governance.hasExpiredBans(mural)) store.atomic(() => governance.expireBans(room()))
        return json(res, 200, { ...murals.detail(mural), proposals: governance.publicProposals(mural) })
      }
      if (path[3] === 'canvas' && path.length === 4) {
        const canvas = await canvases.load(roomId)
        const mural = room()
        return binary(res, canvas.pixels, {
          'X-Mural-Version': String(mural.version),
          'Access-Control-Expose-Headers': 'X-Mural-Version',
        })
      }
      if (path[3] === 'thumbnail' && path.length === 4) {
        const canvas = await canvases.load(roomId)
        return binary(res, canvas.thumbnail(murals.thumbnailSize()))
      }
      if (path[3] === 'snapshots' && path.length === 5) {
        const snapshotId = decodePathSegment(path[4]!)
        murals.checkpoints.find(room(), snapshotId)
        const canvas = await canvases.loadSnapshot(roomId, snapshotId)
        if (!canvas) fail(404, 'Checkpoint não encontrado.')
        return binary(res, canvas.pixels)
      }
      if (path[3] === 'pixel' && path.length === 4) {
        await canvases.load(roomId)
        return json(
          res,
          200,
          murals.blame(room(), Number(url.searchParams.get('x')), Number(url.searchParams.get('y'))),
        )
      }
      if (path[3] === 'members' && path[5] === 'history' && path.length === 6)
        return json(res, 200, murals.common.memberHistory(room(), decodePathSegment(path[4]!)))
      if (path[3] === 'events' && path.length === 4) {
        runtime.subscribe(room(), res)
        return
      }
      fail(404, 'Não encontrado.')
    }
    if (req.method !== 'POST') fail(404, 'Não encontrado.')
    const user = await auth.authenticate(req.headers.authorization, {
      reuse: path.length === 4 && HOT_MURAL_ACTIONS.has(path[3]!),
    })
    if (path[3] === 'presence' && path.length === 4) {
      const member = room().members[user.id]
      if (member?.banned) fail(403, 'Você foi suspenso deste mural.')
      runtime.touchPresence(roomId, { id: user.id, nickname: user.nickname })
      return json(res, 200, { ok: true })
    }
    // Async loads happen before the synchronous transaction.
    if (path[3] === 'paint' || path[3] === 'quote') await canvases.load(roomId)
    // A quote reads only: no transaction, no member record.
    if (path[3] === 'quote' && path.length === 4) return json(res, 200, murals.quote(room(), user, body))
    if (path[3] === 'proposals') {
      await canvases.load(roomId)
      const targets = new Set<string>()
      if (typeof body.snapshotId === 'string') targets.add(body.snapshotId)
      for (const proposal of room().proposals)
        if (proposal.type === 'restore' && proposal.status === 'pending') targets.add(proposal.targetId)
      for (const snapshotId of targets)
        if (room().snapshots.some((snapshot) => snapshot.id === snapshotId))
          await canvases.loadSnapshot(roomId, snapshotId)
    }
    const result = store.atomic(() => {
      const mural = room()
      governance.expireBans(mural)
      const actor = { id: user.id, roles: user.roles ?? [] }
      if (path[3] === 'settings' && path.length === 4 && can(actor, 'room:update:any')) {
        murals.common.member(mural, user)
        murals.common.settings(mural, user, body)
        return { room: murals.publicRoom(mural) }
      }
      const participant = murals.common.member(mural, user)
      if (participant.banned) fail(403, 'Você foi suspenso deste mural.')
      if (path.length === 4) {
        if (path[3] === 'paint') return murals.paint(mural, user, participant, body)
        if (path[3] === 'chat') return murals.chat(mural, user, participant, body)
        if (path[3] === 'settings') {
          murals.common.settings(mural, user, body)
          return { room: murals.publicRoom(mural) }
        }
        // History events publish `change` to viewers (see server.ts).
        if (path[3] === 'proposals') return governance.propose(mural, user, participant, body)
      }
      if (path[3] === 'members' && path[5] === 'eligibility' && path.length === 6)
        return murals.common.eligibility(mural, user, decodePathSegment(path[4]!), body)
      if (path[3] !== 'proposals' || path.length !== 6) fail(404, 'Não encontrado.')
      const proposal = mural.proposals.find((item) => item.id === path[4])
      if (!proposal) fail(404, 'Proposta não encontrada.')
      if (proposal.status !== 'pending') fail(409, 'Proposta encerrada.')
      if (path[5] === 'decide') return governance.decide(mural, user, proposal, body)
      if (path[5] === 'support') return governance.support(mural, user, participant, proposal)
      fail(404, 'Não encontrado.')
    })
    json(res, 200, result)
  }

  private async list(req: IncomingMessage, res: ServerResponse, url: URL) {
    const { store, auth, murals } = this.deps
    const params = url.searchParams
    const pageSize = Math.min(50, Math.max(1, Math.floor(Number(params.get('limit')) || 12)))
    const search = normalize((params.get('search') ?? '').trim())
    const sort = params.get('sort') ?? 'oldest'
    if (!['oldest', 'newest', 'name', 'painted-desc'].includes(sort)) fail(400, 'Ordenação inválida.')
    const creatorId =
      params.get('mine') === 'true' ? (await auth.authenticate(req.headers.authorization)).id : null
    const available = Object.values(store.state.murals).filter(
      (room) =>
        (!search || normalize(room.name).includes(search)) &&
        (!creatorId || room.creatorId === creatorId),
    )
    available.sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name, 'pt-BR')
      if (sort === 'painted-desc') return b.painted - a.painted
      if (sort === 'newest') return b.createdAt - a.createdAt
      return a.createdAt - b.createdAt
    })
    const total = available.length
    const page = Math.min(
      Math.max(1, Math.ceil(total / pageSize)),
      Math.max(1, Math.floor(Number(params.get('page')) || 1)),
    )
    const start = (page - 1) * pageSize
    return json(res, 200, {
      rooms: available.slice(start, start + pageSize).map((room) => murals.publicRoom(room)),
      page,
      pageSize,
      total,
      pageCount: Math.ceil(total / pageSize),
    })
  }
}
