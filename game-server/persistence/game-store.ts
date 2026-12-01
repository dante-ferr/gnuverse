import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { State } from '../domain/types.ts'
import { acquireDatabaseLock } from './database-lock.ts'

const BLOB_TABLE_SQL =
  'CREATE TABLE IF NOT EXISTS game_blobs (key TEXT PRIMARY KEY, value BLOB NOT NULL)'

export type PostgresPoolLike = {
  query: (
    text: string,
    values?: unknown[],
  ) => Promise<{ rows: Array<{ value?: string | Uint8Array }> }>
  end: () => Promise<void>
}

function normalizeState(saved: Partial<State> & { towers?: State['rooms'] } | undefined): State {
  // Legacy key from pre-pipeline saves (rooms were stored as `towers`).
  // Sessions belong to the identity issuer; stored hashes confer no access.
  const { towers: _legacyRooms, ...rest } = saved ?? {}
  return {
    // Keep keys this build does not know: an older build started on a newer
    // database (e.g. after a branch switch under `make dev`) must not drop them.
    ...rest,
    users: saved?.users ?? {},
    sessions: {},
    rooms: saved?.rooms ?? saved?.towers ?? {},
    murals: saved?.murals ?? {},
  }
}

function normalizeLoadedRooms(state: State) {
  for (const room of Object.values(state.rooms)) {
    room.allowCreatorBan = room.allowCreatorBan === true
    room.chat ??= []
  }
  for (const room of Object.values(state.murals)) room.chat ??= []
}

function shouldUsePostgresSSL(connectionString: string): boolean {
  try {
    const parsed = new URL(connectionString)
    const sslMode = parsed.searchParams.get('sslmode')?.toLowerCase()
    if (sslMode === 'disable') return false
    if (sslMode) return true
    return !['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)
  } catch {
    return false
  }
}

export class GameStore {
  state: State
  private db: DatabaseSync | null = null
  private save: StatementSync | null = null
  private releaseLock: () => void = () => {}
  private pool: PostgresPoolLike | null = null
  private pendingSnapshot: string | null = null
  private flushing: Promise<void> | null = null
  /** Postgres blob writes waiting for the flush loop (`null` deletes). Latest write per key wins. */
  private pendingBlobs = new Map<string, Uint8Array | null>()
  private getBlobStatement: StatementSync | null = null
  private putBlobStatement: StatementSync | null = null
  private deleteBlobStatement: StatementSync | null = null
  onRollback: () => void = () => {}

  constructor(dbPath: string) {
    if (dbPath !== ':memory:')
      mkdirSync(dirname(resolve(dbPath)), { recursive: true })
    this.releaseLock = acquireDatabaseLock(dbPath)
    let db: DatabaseSync
    try {
      db = new DatabaseSync(dbPath)
    } catch (error) {
      this.releaseLock()
      throw error
    }
    try {
      db.exec(
        'PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS game_state (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL); ' +
          BLOB_TABLE_SQL,
      )
    } catch (error) {
      db.close()
      this.releaseLock()
      throw error
    }
    this.db = db
    const saved = db.prepare('SELECT value FROM game_state WHERE id=1').get()
    this.state = normalizeState(saved ? JSON.parse(saved.value as string) : undefined)
    normalizeLoadedRooms(this.state)
    this.save = db.prepare(
      'INSERT INTO game_state(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value',
    )
    this.getBlobStatement = db.prepare('SELECT value FROM game_blobs WHERE key=?')
    this.putBlobStatement = db.prepare(
      'INSERT INTO game_blobs(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    )
    this.deleteBlobStatement = db.prepare('DELETE FROM game_blobs WHERE key=?')
  }

  private static createFromPostgres(pool: PostgresPoolLike, initialState: State): GameStore {
    const store = Object.create(GameStore.prototype) as GameStore
    store.db = null
    store.save = null
    store.releaseLock = () => {}
    store.pool = pool
    store.pendingSnapshot = null
    store.flushing = null
    store.pendingBlobs = new Map()
    store.getBlobStatement = null
    store.putBlobStatement = null
    store.deleteBlobStatement = null
    store.onRollback = () => {}
    store.state = initialState
    normalizeLoadedRooms(store.state)
    return store
  }

  static async openPostgres(connectionString: string): Promise<GameStore> {
    const { Pool } = await import('pg')
    const pool = new Pool({
      connectionString,
      max: 3,
      ...(shouldUsePostgresSSL(connectionString)
        ? { ssl: { rejectUnauthorized: false } }
        : {}),
    })
    try {
      return await GameStore.fromPostgresPool(pool)
    } catch (error) {
      await pool.end().catch(() => {})
      throw error
    }
  }

  static async fromPostgresPool(pool: PostgresPoolLike): Promise<GameStore> {
    await pool.query(
      'CREATE TABLE IF NOT EXISTS game_state (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL)',
    )
    await pool.query(BLOB_TABLE_SQL.replace('BLOB', 'BYTEA'))
    const result = await pool.query('SELECT value FROM game_state WHERE id=1')
    const raw = result.rows[0]?.value as string | undefined
    const initialState = normalizeState(raw ? JSON.parse(raw) : undefined)
    return GameStore.createFromPostgres(pool, initialState)
  }

  private async flushLoop(): Promise<void> {
    try {
      while ((this.pendingSnapshot !== null || this.pendingBlobs.size) && this.pool) {
        const snapshot = this.pendingSnapshot
        this.pendingSnapshot = null
        if (snapshot !== null)
          await this.pool.query(
            'INSERT INTO game_state(id,value) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET value=excluded.value',
            [snapshot],
          )
        const blobs = [...this.pendingBlobs]
        this.pendingBlobs.clear()
        for (const [key, value] of blobs) {
          if (value === null) await this.pool.query('DELETE FROM game_blobs WHERE key=$1', [key])
          else
            await this.pool.query(
              'INSERT INTO game_blobs(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
              [key, Buffer.from(value)],
            )
        }
      }
    } catch (error) {
      console.error('Failed to persist game state to Postgres:', error)
    } finally {
      this.flushing = null
      if ((this.pendingSnapshot !== null || this.pendingBlobs.size) && this.pool) {
        this.flushing = this.flushLoop()
      }
    }
  }

  async flush(): Promise<void> {
    while (this.flushing) {
      await this.flushing
    }
  }

  private persistSnapshot(snapshot: string) {
    if (this.save) {
      this.save.run(snapshot)
      return
    }
    if (this.pool) {
      this.pendingSnapshot = snapshot
      if (!this.flushing) {
        this.flushing = this.flushLoop()
      }
    }
  }

  /** Reads a binary value stored next to the JSON state (mural canvases). */
  async getBlob(key: string): Promise<Uint8Array | null> {
    if (this.getBlobStatement) {
      const row = this.getBlobStatement.get(key)
      return row ? new Uint8Array(row.value as Uint8Array) : null
    }
    if (this.pool) {
      if (this.pendingBlobs.has(key)) return this.pendingBlobs.get(key) ?? null
      const result = await this.pool.query('SELECT value FROM game_blobs WHERE key=$1', [key])
      const value = result.rows[0]?.value
      return value instanceof Uint8Array ? new Uint8Array(value) : null
    }
    return null
  }

  /** Writes a binary value. SQLite writes now; Postgres queues it for the flush loop. */
  putBlob(key: string, value: Uint8Array) {
    if (this.putBlobStatement) {
      this.putBlobStatement.run(key, value)
      return
    }
    this.queueBlob(key, value)
  }

  deleteBlob(key: string) {
    if (this.deleteBlobStatement) {
      this.deleteBlobStatement.run(key)
      return
    }
    this.queueBlob(key, null)
  }

  private queueBlob(key: string, value: Uint8Array | null) {
    if (!this.pool) return
    this.pendingBlobs.set(key, value)
    if (!this.flushing) this.flushing = this.flushLoop()
  }

  persist() {
    this.persistSnapshot(JSON.stringify(this.state))
  }

  atomic<T>(fn: () => T): T {
    const previous = JSON.stringify(this.state)
    if (this.db) this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      const next = JSON.stringify(this.state)
      if (next !== previous) {
        this.persistSnapshot(next)
      }
      if (this.db) this.db.exec('COMMIT')
      return result
    } catch (error) {
      if (this.db) this.db.exec('ROLLBACK')
      this.state = JSON.parse(previous)
      this.onRollback()
      throw error
    }
  }

  async close(): Promise<void> {
    if (this.db) {
      try {
        this.db.close()
      } finally {
        this.releaseLock()
      }
      return
    }
    if (this.pool) {
      await this.flush()
      await this.pool.end()
    }
  }
}