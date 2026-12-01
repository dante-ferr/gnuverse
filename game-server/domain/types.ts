import type { PipelineRules } from '../pipeline/rules.ts'
import type { PipelineFrame } from '../pipeline/world/frame.ts'
import type { MuralRules } from '../mural/rules.ts'
import type { Role } from '../../core/authz/policy.ts'
import type { Identity } from '../../core/authz/identity.ts'
import type { IdentityProvider } from '../../core/authn/identity-provider.ts'

export type Rules = {
  cap: number
  initialBalance: number
  intervalMs: number
  /** Passive income stops at this balance. Refunds may sit above it. */
  passiveCap: number
  coinsPerMinute: number
  /** Learning rewards (separate reward wallet). */
  rewards: {
    articleReadCoins: number
    articleMinReadSeconds: number
    quizCorrectCoins: number
    quizPerfectBonusCoins: number
  }
  /** Factory checkpoints, shared by Pipeline and Mural. */
  checkpoints: { spendCoins: number; limit: number }
  cooldownMs: number
  minContributions: number
  maxBelts: number
  maxRooms: number
  maxRoomsPerCreator: number
  tokenLifetimeMs: number
  banDurationMs: number
  chatMessageMaxLength: number
  chatHistoryLimit: number
  chatCooldownMs: number
  bdflVeto: boolean
  prototype: boolean
  infiniteCoins: boolean
  pipeline: PipelineRules
  mural: MuralRules
}
export type User = {
  roles?: readonly Role[]
  id: string
  nickname: string
  email: string
  identity?: Identity
  salt?: string
  password?: string
  balance: number
  /** Reward coins (blog and quizzes): separate from passive income and not capped by it. */
  rewardBalance?: number
  /** Reward claims already paid, keyed by `article:<slug>`, `quiz:<slug>:<question>` or `quiz:<slug>:perfect`. */
  rewardClaims?: Record<string, number>
  coinAt: number
  lastAction: number | null
}
export type Member = {
  id: string
  nickname: string
  contributions: number
  eligible: boolean
  banned: boolean
  bannedUntil?: number
  lastChatAt?: number
}
export type ChatMessage = {
  id: string
  authorId: string
  authorNickname: string
  text: string
  createdAt: number
}
export type RoomEvent = {
  id: string
  type: string
  actorId: string | null
  detail: unknown
  createdAt: number
}
/**
 * Restore point of a room's factory. `created` is the room-creation snapshot,
 * `spend` is saved each time `checkpoints.spendCoins` is spent in the room, and
 * `pre-restore` keeps the factory as it was just before a restore.
 */
export type SnapshotKind = 'created' | 'spend' | 'pre-restore'
export type Snapshot = {
  id: string
  createdAt: number
  frame: PipelineFrame
  actorId: string | null
  reason: string
  kind?: SnapshotKind
}
export type ProposalType = 'ban' | 'restore'
export type Proposal = {
  id: string
  type: ProposalType
  /** Ban: member to suspend. Restore: checkpoint (snapshot) id. */
  targetId: string
  reason: string
  actorId: string
  status: 'pending' | 'accepted' | 'rejected'
  createdAt: number
  /** Contributors who agreed (the proposer agrees on creation). */
  supporters?: string[]
  /** How the proposal closed: room owner decision or contributor majority. */
  decidedByMajority?: boolean
  decisionReason?: string
  decidedAt?: number
  decidedBy?: string | null
  executionStatus?: 'executed'
  executedAt?: number
}
/** Fields every room kind shares: membership, chat, history and governance. */
export type RoomBase = {
  id: string
  name: string
  creatorId: string
  allowCreatorBan: boolean
  /** Contributor majority restores checkpoints without the owner. Off by default. */
  restoreByMajority?: boolean
  /** Contributor majority suspends members (never the owner). Off by default. */
  banByMajority?: boolean
  /** Coins spent since the last checkpoint. */
  checkpointSpend?: number
  eligibilityMode: 'automatic' | 'manual'
  minContributions: number
  members: Record<string, Member>
  chat: ChatMessage[]
  events: RoomEvent[]
  proposals: Proposal[]
  lastActorId?: string
  actionCount: number
}
export type Room = RoomBase & {
  cost: number
  snapshots: Snapshot[]
  beltCount: number
  frame: PipelineFrame
}
/** Mural checkpoint metadata. Pixels live in the blob store under the snapshot id. */
export type MuralSnapshot = {
  id: string
  createdAt: number
  actorId: string | null
  reason: string
  kind: SnapshotKind
  /** Painted (non-blank) pixels when the checkpoint was saved. */
  painted: number
}
/** Mural room. Canvas pixels are not in the JSON state (see `mural/canvas-store.ts`). */
export type MuralRoom = RoomBase & {
  kind: 'mural'
  createdAt: number
  snapshots: MuralSnapshot[]
  /** Pixel author ids. A canvas author index `n` (1-based) is `authors[n - 1]`; 0 is blank. */
  authors: string[]
  /** Increments on every paint and restore. Clients use it to spot missed events. */
  version: number
  /** Pixels with an author (not blank). */
  painted: number
  /** Coins spent in this room per player. Kept across restores. */
  spentByUserId: Record<string, number>
}
export type State = {
  users: Record<string, User>
  sessions: Record<string, { userId: string; expiresAt: number }>
  rooms: Record<string, Room>
  murals: Record<string, MuralRoom>
}
export type ServerOptions = {
  identityProvider?: IdentityProvider
  dbPath?: string
  store?: import('../persistence/game-store.ts').GameStore
  contentCatalog?: import('../economy/content-catalog.ts').ContentCatalog
  now?: () => number
  allowedOrigins?: string[]
  rules?: Partial<Omit<Rules, 'pipeline' | 'mural'>> & {
    pipeline?: Partial<PipelineRules>
    mural?: Partial<MuralRules>
  }
}