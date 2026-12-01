import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Rules } from '../domain/types.ts'
import { HttpError, fail } from '../domain/validation.ts'
import { GameStore } from '../persistence/game-store.ts'
import { AuthService, publicUser } from '../auth/auth-service.ts'
import { WalletService } from '../economy/wallet-service.ts'
import { RewardService } from '../economy/reward-service.ts'
import { RoomService } from '../rooms/room-service.ts'
import { GovernanceService } from '../governance/governance-service.ts'
import { SimulationCoordinator } from '../runtime/simulation-coordinator.ts'
import { clientAddress, json, readBody } from './http-helpers.ts'
import type { MuralRoutes } from './mural-routes.ts'
import { can, canManageRoom } from '../../core/authz/policy.ts'
import { isPipelineFrame } from '../pipeline/world/frame.ts'
import {
  verifyCMSAdministrator,
  verifyCMSChatModerator,
} from '../auth/cms-panel.ts'

function decodePathSegment(segment: string) {
  try {
    return decodeURIComponent(segment)
  } catch {
    fail(400, 'Endereço inválido.')
  }
}

/** Frequent in-room actions that may reuse a recently verified token (see AuthService). */
const HOT_ROOM_ACTIONS = new Set(['place', 'place-machine', 'remove', 'presence', 'chat', 'join'])

type Dependencies = {
  store: GameStore
  rules: Readonly<Rules>
  auth: AuthService
  wallet: WalletService
  rewards: RewardService
  rooms: RoomService
  governance: GovernanceService
  runtime: SimulationCoordinator
  murals?: MuralRoutes
  origins: string[]
}

/** Maps HTTP requests to domain operations; mutations run in one store transaction. */
export class HttpApplication {
  private services: Dependencies
  constructor(services: Dependencies) {
    this.services = services
  }

  async handle(req: IncomingMessage, res: ServerResponse) {
    const { store, rules, auth, rewards, rooms, governance, runtime, origins } =
      this.services
    try {
      const origin = req.headers.origin
      if (origin && !origins.includes(origin))
        fail(403, 'Origem não permitida.')
      if (origin) {
        res.setHeader('Access-Control-Allow-Origin', origin)
        res.setHeader('Vary', 'Origin')
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
          'Access-Control-Max-Age': '600',
        })
        res.end()
        return
      }
      const requestUrl = new URL(req.url ?? '/', 'http://localhost')
      const path = requestUrl.pathname
        .split('/')
        .filter(Boolean)
      if (path[0] !== 'api') fail(404, 'Não encontrado.')
      if (req.method === 'GET' && path[1] === 'health' && path.length === 2)
        return json(res, 200, { ok: true })
      if (req.method === 'GET' && path[1] === 'warmup' && path.length === 2) {
        auth.warmup()
        return json(res, 200, { ok: true })
      }
      if (req.method === 'GET' && path[1] === 'rules' && path.length === 2) {
        const sandboxAllowed =
          rules.prototype === true && process.env.NODE_ENV !== 'production'
        return json(res, 200, { rules: { ...rules, sandboxAllowed } })
      }
      if (req.method === 'GET' && path[1] === 'admin' && path[2] === 'accounts' && path.length === 3) {
        await verifyCMSAdministrator({ cookie: req.headers.cookie, authorization: req.headers.authorization })
        return json(res, 200, { accounts: Object.values(store.state.users).map((user) => ({
          provider: 'game', id: user.id, name: user.nickname, email: user.email,
          cmsUserId: user.identity?.provider === 'cms' ? user.identity.id : undefined,
        })) })
      }
      if (path[1] === 'admin' && path[2] === 'rooms') {
        await verifyCMSChatModerator({
          cookie: req.headers.cookie,
          authorization: req.headers.authorization,
        })
        if (req.method === 'GET' && path.length === 3)
          return json(res, 200, { rooms: rooms.adminRooms() })
        if (req.method === 'GET' && path[4] === 'chat' && path.length === 5) {
          const room = store.state.rooms[path[3]]
          if (!room) fail(404, 'Sala não encontrada.')
          return json(res, 200, rooms.adminChat(room))
        }
        if (req.method === 'DELETE' && path[4] === 'chat' && path.length === 5) {
          return json(
            res,
            200,
            store.atomic(() => {
              const room = store.state.rooms[path[3]]
              if (!room) fail(404, 'Sala não encontrada.')
              return rooms.clearChat(room, null)
            }),
          )
        }
        if (req.method === 'DELETE' && path[4] === 'chat' && path.length === 6) {
          return json(
            res,
            200,
            store.atomic(() => {
              const room = store.state.rooms[path[3]]
              if (!room) fail(404, 'Sala não encontrada.')
              return rooms.deleteChatMessage(room, path[5], null)
            }),
          )
        }
        fail(404, 'Não encontrado.')
      }
      const body = req.method === 'POST' ? await readBody(req) : {}
      if (
        req.method === 'POST' &&
        ['register', 'login'].includes(path[1]) &&
        path.length === 2
      ) {
        const ip = clientAddress(req)
        const isRegister = path[1] === 'register'
        const limitKey = `${path[1]}:${ip}`
        if (isRegister) {
          const parsedMax = Number(process.env.GAME_REGISTER_RATE_LIMIT_MAX)
          const registerMax = Number.isInteger(parsedMax) && parsedMax > 0 ? parsedMax : 60
          auth.rateLimit(limitKey, registerMax)
          const result = await auth.login(body, true)
          return json(res, 201, result)
        }
        auth.checkRateLimit(limitKey)
        try {
          const result = await auth.login(body, false)
          return json(res, 200, result)
        } catch (error) {
          const status = (error as { status?: number } | null)?.status
          if (status === 401 || status === 403) {
            auth.recordRateLimitAttempt(limitKey)
          }
          throw error
        }
      }
      if (req.method === 'POST' && path[1] === 'forgot-password' && path.length === 2) {
        auth.rateLimit(`forgot-password:${clientAddress(req)}`)
        return json(res, 200, await auth.forgotPassword(body))
      }
      if (req.method === 'POST' && path[1] === 'reset-password' && path.length === 2) {
        auth.rateLimit(`reset-password:${clientAddress(req)}`)
        return json(res, 200, await auth.resetPassword(body))
      }
      if (req.method === 'POST' && path[1] === 'verify-email' && path.length === 3) {
        auth.rateLimit(`verify-email:${clientAddress(req)}`)
        return json(res, 200, await auth.verifyEmail(path[2]))
      }
      if (req.method === 'GET' && path[1] === 'me' && path.length === 2) {
        return json(res, 200, await auth.me(req.headers.authorization))
      }
      if (req.method === 'POST' && path[1] === 'logout' && path.length === 2) {
        await auth.logout(req.headers.authorization)
        return json(res, 200, { ok: true })
      }
      if (req.method === 'POST' && path[1] === 'rewards' && path.length === 4) {
        const user = await auth.authenticate(req.headers.authorization)
        auth.rateLimit(`rewards:${user.id}`)
        if (path[2] === 'article' && path[3] === 'open')
          return json(res, 200, await rewards.openArticle(user, body.slug))
        if (path[2] === 'article' && path[3] === 'claim')
          return json(res, 200, store.atomic(() => rewards.claimArticle(user, body.slug)))
        if (path[2] === 'quiz' && path[3] === 'claim') {
          const quiz = await rewards.gradeQuiz(user, body.slug, body.answers)
          return json(res, 200, store.atomic(() => rewards.payQuiz(user, quiz)))
        }
        fail(404, 'Não encontrado.')
      }
      if (path[1] === 'murals' && this.services.murals)
        return await this.services.murals.handle(req, res, path, requestUrl, body)
      if (path[1] !== 'rooms') fail(404, 'Não encontrado.')
      if (req.method === 'GET' && path.length === 2) {
        const pageSize = Math.min(
          50,
          Math.max(1, Math.floor(Number(requestUrl.searchParams.get('limit')) || 12)),
        )
        const params = requestUrl.searchParams
        const normalize = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR')
        const search = normalize((params.get('search') ?? '').trim())
        const sort = params.get('sort') ?? 'oldest'
        if (!['oldest', 'name', 'belts-desc', 'score-desc'].includes(sort))
          fail(400, 'Ordenação inválida.')
        const creatorId = params.get('mine') === 'true'
          ? (await auth.authenticate(req.headers.authorization)).id : null
        const available = Object.values(store.state.rooms).filter((room) =>
          isPipelineFrame(room.frame) &&
          (!search || normalize(room.name).includes(search)) &&
          (!creatorId || room.creatorId === creatorId),
        )
        available.sort((a, b) => {
          if (sort === 'name') return a.name.localeCompare(b.name, 'pt-BR')
          if (sort === 'belts-desc')
            return b.frame.belts.length - a.frame.belts.length
          if (sort === 'score-desc') return b.frame.deliveries - a.frame.deliveries
          return 0
        })
        const total = available.length
        const page = Math.min(
          Math.max(1, Math.ceil(total / pageSize)),
          Math.max(1, Math.floor(Number(params.get('page')) || 1)),
        )
        const start = (page - 1) * pageSize
        return json(res, 200, {
          filtersApplied: true,
          rooms: available.slice(start, start + pageSize).map((room) => rooms.publicRoom(room)),
          page,
          pageSize,
          total,
          pageCount: Math.ceil(total / pageSize),
        })
      }
      if (req.method === 'POST' && path.length === 2) {
        const user = await auth.authenticate(req.headers.authorization)
        return json(
          res,
          201,
          store.atomic(() =>
            rooms.create(user, body),
          ),
        )
      }
      if (req.method === 'GET' && path[2] === 'events' && path.length === 3) {
        const roomIds = (requestUrl.searchParams.get('ids') ?? '')
          .split(',')
          .filter((id) => Object.hasOwn(store.state.rooms, id))
          .slice(0, 50)
        runtime.subscribeLobby(roomIds, res)
        return
      }
      const room = store.state.rooms[path[2]]
      if (!room) fail(404, 'Sala não encontrada.')
      if (req.method === 'DELETE' && path.length === 3) {
        const user = await auth.authenticate(req.headers.authorization)
        store.atomic(() => {
          const room = store.state.rooms[path[2]]
          if (!room) fail(404, 'Sala não encontrada.')
          if (!canManageRoom({ id: user.id, roles: user.roles ?? [] }, 'delete', room.creatorId))
            fail(403, 'Somente quem criou a sala pode excluí-la.')
          runtime.remove(room.id)
          delete store.state.rooms[room.id]
        })
        return json(res, 200, { ok: true })
      }
      if (req.method === 'GET' && path[3] === 'status' && path.length === 4) {
        const user = await auth.authenticate(req.headers.authorization)
        return json(
          res,
          200,
          store.atomic(() => rooms.statusPayload(room, user)),
        )
      }
      if (req.method === 'GET' && path.length === 3) {
        // Every viewer refetches on each edit; only open a write transaction when a ban lapsed.
        if (governance.hasExpiredBans(room)) store.atomic(() => governance.expireBans(room))
        return json(res, 200, {
          ...rooms.detail(room),
          proposals: governance.publicProposals(room),
        })
      }
      if (req.method === 'GET' && path[3] === 'snapshots' && path.length === 5) {
        const snapshot = room.snapshots.find((item) => item.id === path[4])
        if (!snapshot) fail(404, 'Checkpoint não encontrado.')
        return json(res, 200, { frame: snapshot.frame })
      }
      if (req.method === 'GET' && path[3] === 'members' && path[5] === 'history' && path.length === 6)
        return json(res, 200, rooms.memberHistory(room, decodePathSegment(path[4])))
      if (req.method === 'GET' && path[3] === 'events' && path.length === 4) {
        runtime.subscribe(room, res)
        return
      }
      if (req.method !== 'POST') fail(404, 'Não encontrado.')
      const user = await auth.authenticate(req.headers.authorization, {
        reuse: path.length === 4 && HOT_ROOM_ACTIONS.has(path[3]),
      })
      if (path[3] === 'presence' && path.length === 4) {
        // Heartbeats are in-memory only, so they skip the persisting transaction.
        const member = room.members[user.id]
        if (!member || member.banned) fail(403, 'Você não participa desta sala.')
        runtime.touchPresence(room.id, { id: user.id, nickname: user.nickname })
        return json(res, 200, { ok: true })
      }
      const result = store.atomic(() => {
        const room = store.state.rooms[path[2]]
        if (!room) fail(404, 'Sala não encontrada.')
        governance.expireBans(room)
        const actor = { id: user.id, roles: user.roles ?? [] }
        // Administrative actions do not depend on room membership or local governance.
        if (path[3] === 'settings' && path.length === 4 && can(actor, 'room:update:any')) {
          rooms.member(room, user)
          return rooms.settings(room, user, body)
        }
        if (path[3] === 'advance' && path.length === 4) return rooms.advance(room, user)
        const participant = rooms.member(room, user)
        if (participant.banned) fail(403, 'Você foi banido desta sala.')
        if (path[3] === 'settings' && path.length === 4)
          return rooms.settings(room, user, body)
        const pipelineActions = [
          'place',
          'remove',
          'join',
          'chat',
          'buy-chunk',
          'buy-core',
          'place-machine',
        ] as const
        if (
          pipelineActions.includes(path[3] as (typeof pipelineActions)[number]) &&
          path.length === 4
        ) {
          if (path[3] === 'place') return rooms.place(room, user, participant, body)
          if (path[3] === 'place-machine') return rooms.placeMachine(room, user, participant, body)
          if (path[3] === 'remove') return rooms.removeCells(room, user, participant, body)
          if (path[3] === 'chat') return rooms.chat(room, user, participant, body)
          if (path[3] === 'buy-chunk') return rooms.buyChunk(room, user, participant, body)
          if (path[3] === 'buy-core') return rooms.buyCore(room, user, participant, body)
          return rooms.join(room, user)
        }
        if (
          path[3] === 'members' &&
          path[5] === 'eligibility' &&
          path.length === 6
        )
          return rooms.eligibility(room, user, path[4], body)
        if (path[3] !== 'proposals') fail(404, 'Não encontrado.')
        if (path.length === 4)
          return governance.propose(room, user, participant, body)
        const proposal = room.proposals.find((item) => item.id === path[4])
        if (!proposal) fail(404, 'Proposta não encontrada.')
        if (proposal.status !== 'pending') fail(409, 'Proposta encerrada.')
        if (path[5] === 'decide' && path.length === 6)
          return governance.decide(room, user, proposal, body)
        if (path[5] === 'support' && path.length === 6)
          return governance.support(room, user, participant, proposal)
        fail(404, 'Não encontrado.')
      })
      json(res, 200, result)
    } catch (error) {
      if (!(error instanceof HttpError))
        console.error('Game request failed:', error)
      if (!res.headersSent)
        json(res, error instanceof HttpError ? error.status : 500, {
          error:
            error instanceof HttpError
              ? error.message
              : 'Erro interno do servidor.',
        })
      else res.end()
    }
  }
}