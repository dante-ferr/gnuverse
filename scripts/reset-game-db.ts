/**
 * Wipes the local game database (accounts' game profiles, rooms, murals,
 * canvases). Refuses while a game server holds the database lock.
 *
 * Usage: node --env-file-if-exists=.env.local scripts/reset-game-db.ts
 */
import { rmSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { acquireDatabaseLock } from '../game-server/persistence/database-lock.ts'

const dbPath = resolve(process.env.GAME_DB_PATH ?? '.content/game.sqlite')
let release: () => void
try {
  release = acquireDatabaseLock(dbPath)
} catch {
  console.error('O servidor do jogo ainda está usando o banco. Pare o `make dev` e tente de novo.')
  process.exit(1)
}
// The `.writer-lock` sidecar stays: unlinking it could let two writers in.
for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(`${dbPath}${suffix}`, { force: true })
release()
console.log('Banco local do jogo removido:', relative(process.cwd(), dbPath))
