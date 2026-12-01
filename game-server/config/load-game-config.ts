import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { parse } from 'smol-toml'
import type { Rules } from '../domain/types.ts'
import { pipelineRulesFrom } from '../pipeline/load-rules.ts'
import type { PipelineRules } from '../pipeline/rules.ts'
import { muralRulesFrom, type MuralRules } from '../mural/rules.ts'

export type GameRules = {
  initialBalance: number
  actionCooldownMs: number
  /** Passive income stops at this balance. Refunds may sit above it. */
  passiveCap: number
  /** Absolute wallet maximum. */
  walletCap: number
  coinsPerMinute: number
  rewardArticleReadCoins: number
  rewardArticleMinReadSeconds: number
  rewardQuizCorrectCoins: number
  rewardQuizPerfectBonusCoins: number
  /** Coins spent in a room since the last checkpoint that trigger a new one. */
  checkpointSpendCoins: number
  /** Spend checkpoints kept per room (plus the room-creation one). */
  checkpointLimit: number
  minContributions: number
  banDurationMs: number
  maxBelts: number
  maxRooms: number
  maxRoomsPerCreator: number
  sessionDurationMs: number
  chatMessageMaxLength: number
  chatHistoryLimit: number
  chatCooldownMs: number
  prototype: boolean
  bdflVeto: boolean
}

export type LoadedGameConfig = {
  rules: GameRules
  pipeline: PipelineRules
  mural: MuralRules
}

/**
 * `game.config.toml` layout: `[table].key` -> `GameRules` field, default and bounds.
 * `[wallet]`, `[rewards]` and `[checkpoints]` are global and live on the top-level `Rules`.
 */
type Spec = { key: string; fallback: number | boolean; min?: number; max?: number }
const globalSchema: Record<string, Record<string, Spec>> = {
  server: {
    max_rooms: { key: 'maxRooms', fallback: 200, min: 1, max: 100_000 },
    max_rooms_per_creator: { key: 'maxRoomsPerCreator', fallback: 3, min: 1, max: 100_000 },
    session_duration_ms: { key: 'sessionDurationMs', fallback: 604_800_000, min: 60_000, max: 31_536_000_000 },
    prototype: { key: 'prototype', fallback: true },
    bdfl_veto: { key: 'bdflVeto', fallback: false },
  },
  moderation: {
    min_contributions: { key: 'minContributions', fallback: 10, min: 1, max: 1_000_000 },
    ban_duration_ms: { key: 'banDurationMs', fallback: 600_000, min: 1_000, max: 31_536_000_000 },
  },
  chat: {
    message_max_length: { key: 'chatMessageMaxLength', fallback: 280, min: 1, max: 2000 },
    history_limit: { key: 'chatHistoryLimit', fallback: 100, min: 10, max: 500 },
    cooldown_ms: { key: 'chatCooldownMs', fallback: 1000, min: 0, max: 60_000 },
  },
  wallet: {
    initial_balance: { key: 'initialBalance', fallback: 120, min: 0, max: 1_000_000_000_000 },
    action_cooldown_ms: { key: 'actionCooldownMs', fallback: 0, min: 0, max: 86_400_000 },
    passive_cap: { key: 'passiveCap', fallback: 120, min: 1, max: 1_000_000_000_000 },
    wallet_cap: { key: 'walletCap', fallback: 1_000_000_000, min: 1, max: 1_000_000_000_000 },
    coins_per_minute: { key: 'coinsPerMinute', fallback: 12, min: 1, max: 60 },
  },
  rewards: {
    article_read_coins: { key: 'rewardArticleReadCoins', fallback: 75, min: 0, max: 1_000_000 },
    article_min_read_seconds: { key: 'rewardArticleMinReadSeconds', fallback: 45, min: 0, max: 3600 },
    quiz_correct_coins: { key: 'rewardQuizCorrectCoins', fallback: 30, min: 0, max: 1_000_000 },
    quiz_perfect_bonus_coins: { key: 'rewardQuizPerfectBonusCoins', fallback: 60, min: 0, max: 1_000_000 },
  },
  checkpoints: {
    spend_coins: { key: 'checkpointSpendCoins', fallback: 200, min: 1, max: 1_000_000_000 },
    limit: { key: 'checkpointLimit', fallback: 20, min: 1, max: 200 },
  },
}

/** Keys that belong in game.config.toml and must not appear in the per-game files. */
const globalOnlyKeys = new Set([
  'passive_cap',
  'wallet_cap',
  'coins_per_minute',
  'reward_article_read_coins',
  'reward_article_min_read_seconds',
  'reward_quiz_correct_coins',
  'reward_quiz_perfect_bonus_coins',
  'checkpoint_spend_coins',
  'checkpoint_limit',
])

let cached: LoadedGameConfig | null = null

function validateGlobal(contents: Record<string, unknown>): GameRules {
  for (const table of Object.keys(contents)) {
    if (!(table in globalSchema)) throw new Error(`Unknown game config: ${table}`)
  }
  const flat: Record<string, unknown> = {}
  for (const [table, specs] of Object.entries(globalSchema)) {
    const values = contents[table] ?? {}
    if (typeof values !== 'object' || Array.isArray(values))
      throw new Error(`game.config.toml: [${table}] must be a table`)
    const given = values as Record<string, unknown>
    for (const key of Object.keys(given)) {
      if (!(key in specs)) throw new Error(`Unknown game config: ${table}.${key}`)
    }
    for (const [tomlKey, spec] of Object.entries(specs)) {
      const value = given[tomlKey] ?? spec.fallback
      const name = `${table}.${tomlKey}`
      if (typeof spec.fallback === 'boolean') {
        if (typeof value !== 'boolean') throw new Error(`${name} must be a boolean`)
      } else if (spec.min !== undefined && spec.max !== undefined) {
        if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < spec.min || value > spec.max)
          throw new Error(`${name} must be an integer between ${spec.min} and ${spec.max}`)
      } else if (typeof value !== 'number') {
        throw new Error(`${name} must be a number`)
      }
      flat[spec.key] = value
    }
  }
  flat.maxBelts = 200 // Overridden by max_belts in pipeline.toml
  const rules = flat as unknown as GameRules
  if (rules.bdflVeto) {
    throw new Error('bdfl_veto is reserved and cannot be enabled in this version')
  }
  if (rules.passiveCap > rules.walletCap) {
    throw new Error('passive_cap must not exceed wallet_cap')
  }
  if (rules.initialBalance > rules.passiveCap) {
    throw new Error('initial_balance must not exceed passive_cap')
  }
  return rules
}

/** Reads an optional sibling TOML next to `game.config.toml`. Missing file means empty. */
function readSiblingTable(configAbsolutePath: string, name: string): Record<string, unknown> {
  const siblingPath = path.join(path.dirname(configAbsolutePath), name)
  if (!existsSync(siblingPath)) return {}
  return parse(readFileSync(siblingPath, 'utf8')) as Record<string, unknown>
}

/** Merges `pipeline.toml` (gameplay) with `pipeline-presentation.toml`; flat keys, no duplicates. */
function readPipelineTable(configAbsolutePath: string): Record<string, unknown> {
  const tables = ['pipeline.toml', 'pipeline-presentation.toml'].map((name) => {
    const table = readSiblingTable(configAbsolutePath, name)
    if ('pipeline' in table) throw new Error(`${name}: use flat keys, not a [pipeline] table`)
    for (const key of Object.keys(table)) {
      if (globalOnlyKeys.has(key))
        throw new Error(`${name}: ${key} is a global rule; move it to game.config.toml`)
    }
    return [name, table] as const
  })
  const merged: Record<string, unknown> = {}
  for (const [name, table] of tables) {
    for (const [key, value] of Object.entries(table)) {
      if (key in merged) throw new Error(`${name}: ${key} is already defined in the other pipeline file`)
      merged[key] = value
    }
  }
  return merged
}

function parseConfig(
  contents: Record<string, unknown>,
  configAbsolutePath: string,
): LoadedGameConfig {
  const rules = validateGlobal(contents)
  const { max_belts: maxBelts, ...pipelineTable } = readPipelineTable(configAbsolutePath)
  if (maxBelts !== undefined) {
    if (typeof maxBelts !== 'number' || !Number.isSafeInteger(maxBelts) || maxBelts < 1 || maxBelts > 500)
      throw new Error('max_belts must be an integer between 1 and 500')
    rules.maxBelts = maxBelts
  }
  const pipeline = pipelineRulesFrom(pipelineTable)
  const mural = muralRulesFrom(readSiblingTable(configAbsolutePath, 'mural.toml'))
  return { rules, pipeline, mural }
}

function readGameConfigFromDisk(absolutePath: string): LoadedGameConfig {
  const contents = readFileSync(absolutePath, 'utf8')
  const parsed = parse(contents) as Record<string, unknown>
  return parseConfig(parsed, absolutePath)
}

/** Resolves `GAME_CONFIG_PATH` or the packaged default to an absolute path. */
export function resolveGameConfigPath(configPath?: string): string {
  const defaultConfigPath = fileURLToPath(
    new URL('./game.config.toml', import.meta.url),
  )
  const projectRootPath = fileURLToPath(new URL('../../', import.meta.url))
  // Empty `GAME_CONFIG_PATH=` from .env must not win over the default: `??`
  // only skips null/undefined, so "" was resolved as the repo root and the
  // watcher looked for `../elements.toml` outside the project.
  const selectedPath =
    configPath?.trim() ||
    process.env.GAME_CONFIG_PATH?.trim() ||
    defaultConfigPath
  return path.isAbsolute(selectedPath)
    ? selectedPath
    : path.resolve(projectRootPath, selectedPath)
}

export function clearGameConfigCache(): void {
  cached = null
}

/** Re-reads config from disk. Updates the startup cache when the default path is used. */
export function reloadGameConfig(configPath?: string): LoadedGameConfig {
  clearGameConfigCache()
  const absolutePath = resolveGameConfigPath(configPath)
  const config = readGameConfigFromDisk(absolutePath)
  if (absolutePath === resolveGameConfigPath()) cached = config
  return config
}

/** Lê e valida as regras. O erro de leitura, sintaxe ou validação aborta a inicialização. */
export function loadGameConfig(configPath?: string): LoadedGameConfig {
  if (!configPath && cached) return cached
  const absolutePath = resolveGameConfigPath(configPath)
  const config = readGameConfigFromDisk(absolutePath)
  if (!configPath) cached = config
  return config
}

export function rewardsFrom(rules: GameRules): Rules['rewards'] {
  return {
    articleReadCoins: rules.rewardArticleReadCoins,
    articleMinReadSeconds: rules.rewardArticleMinReadSeconds,
    quizCorrectCoins: rules.rewardQuizCorrectCoins,
    quizPerfectBonusCoins: rules.rewardQuizPerfectBonusCoins,
  }
}

export function checkpointsFrom(rules: GameRules): Rules['checkpoints'] {
  return { spendCoins: rules.checkpointSpendCoins, limit: rules.checkpointLimit }
}

/** Copies a reloaded TOML snapshot into the live server rules object. */
export function applyLoadedGameConfig(rules: Rules, loaded: LoadedGameConfig): void {
  const pipeline = rules.pipeline as unknown as Record<string, unknown>
  for (const key of Object.keys(pipeline)) delete pipeline[key]
  Object.assign(rules.pipeline, loaded.pipeline)
  // Canvas size is fixed once canvases exist; keep the running value.
  Object.assign(rules.mural, { ...loaded.mural, canvasSize: rules.mural.canvasSize })
  rules.cap = loaded.rules.walletCap
  rules.passiveCap = loaded.rules.passiveCap
  rules.coinsPerMinute = loaded.rules.coinsPerMinute
  Object.assign(rules.rewards, rewardsFrom(loaded.rules))
  Object.assign(rules.checkpoints, checkpointsFrom(loaded.rules))
  rules.initialBalance = loaded.rules.initialBalance
  rules.intervalMs = Math.max(1, Math.round(60_000 / loaded.rules.coinsPerMinute))
  rules.cooldownMs = loaded.rules.actionCooldownMs
  rules.minContributions = loaded.rules.minContributions
  rules.maxBelts = loaded.rules.maxBelts
  rules.maxRooms = loaded.rules.maxRooms
  rules.maxRoomsPerCreator = loaded.rules.maxRoomsPerCreator
  rules.tokenLifetimeMs = loaded.rules.sessionDurationMs
  rules.banDurationMs = loaded.rules.banDurationMs
  rules.chatMessageMaxLength = loaded.rules.chatMessageMaxLength
  rules.chatHistoryLimit = loaded.rules.chatHistoryLimit
  rules.chatCooldownMs = loaded.rules.chatCooldownMs
  rules.prototype = loaded.rules.prototype
  rules.bdflVeto = loaded.rules.bdflVeto
}