/**
 * Local game demo seed: mural rooms painted by the CMS demo accounts.
 *
 * Runs the real game server in-process on the local game database (stop
 * `make dev` first; the database lock refuses a second writer) and drives the
 * `/api/murals` API, so seeded rooms go through the same rules, history and
 * checkpoints as real play. Demo accounts are read from the CMS SQLite database
 * (run `make cms-seed` first). Idempotent: murals that already exist are skipped.
 *
 * Usage: node --env-file-if-exists=.env.local scripts/seed-game-demo.ts
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createGameServer } from '../game-server/server.ts'
import type { IdentityAccount, IdentityProvider } from '../core/authn/identity-provider.ts'
import type { Role } from '../core/authz/policy.ts'
import { fail } from '../game-server/domain/validation.ts'

type CmsUser = { id: number; email: string; username: string; name: string; role: string }

const cmsDbUrl = process.env.CMS_DATABASE_URL ?? 'file:./cms/data/gnuverse.db'
const cmsDbPath = resolve(cmsDbUrl.replace(/^file:/, ''))
if (!existsSync(cmsDbPath)) {
  console.error(`CMS database not found at ${cmsDbPath}. Run \`make cms-seed\` first.`)
  process.exit(1)
}
const cms = new DatabaseSync(cmsDbPath, { readOnly: true })
const cmsUsers = cms
  .prepare('SELECT id, email, username, name, role FROM users')
  .all() as unknown as CmsUser[]
cms.close()
const byEmail = new Map(cmsUsers.map((user) => [user.email, user]))

/** Seed-only issuer: token `seed:<cms id>` is that CMS demo account. Never used by the running server. */
const seedIdentity: IdentityProvider = {
  async authenticate(token) {
    const user = cmsUsers.find((item) => `seed:${item.id}` === token)
    if (!user) fail(401, 'Conta de seed desconhecida.')
    const roles: Role[] = user.role === 'admin' ? ['admin'] : ['member']
    return {
      identity: { provider: 'cms', id: String(user.id) },
      email: user.email,
      name: user.name,
      nickname: user.username,
      roles,
    } satisfies IdentityAccount
  },
  login: () => fail(400, 'Seed não faz login.'),
  register: () => fail(400, 'Seed não cria contas.'),
  logout: async () => {},
  forgotPassword: async () => {},
  resetPassword: async () => {},
  verifyEmail: async () => {},
}

const game = createGameServer({
  identityProvider: seedIdentity,
  dbPath: process.env.GAME_DB_PATH ?? resolve('.content/game.sqlite'),
  // Seeding spends nothing from demo wallets.
  rules: { infiniteCoins: true },
})
const base = await game.listen(0)
const size = game.rules.mural.canvasSize
const maxBatch = game.rules.mural.maxPixelsPerPaint
const palette = game.rules.mural.palette
const color = (hex: string) => {
  const index = palette.indexOf(hex)
  if (index < 0) throw new Error(`Color ${hex} is not in mural.toml`)
  return index
}

async function call<T>(token: string | null, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${base}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = (await response.json()) as T & { error?: string }
  if (!response.ok) throw new Error(`${path}: ${data.error ?? response.status}`)
  return data
}

function token(email: string) {
  const user = byEmail.get(email)
  if (!user) throw new Error(`CMS demo account ${email} is missing. Run \`make cms-seed\`.`)
  return `seed:${user.id}`
}

type Pixel = [x: number, y: number, color: number]

async function paint(roomId: string, who: string, pixels: Pixel[]) {
  const inside = pixels.filter(([x, y]) => x >= 0 && y >= 0 && x < size && y < size)
  for (let start = 0; start < inside.length; start += maxBatch) {
    const batch = inside.slice(start, start + maxBatch).flat()
    try {
      await call(token(who), `/api/murals/${roomId}/paint`, { pixels: batch })
    } catch (error) {
      // A batch where every pixel already has its color is fine on re-runs.
      if (!String(error).includes('já têm essa cor')) throw error
    }
  }
}

// ---- Pixel art helpers -------------------------------------------------------

function rect(x0: number, y0: number, w: number, h: number, c: number): Pixel[] {
  const out: Pixel[] = []
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) out.push([x, y, c])
  return out
}

function disc(cx: number, cy: number, r: number, c: number): Pixel[] {
  const out: Pixel[] = []
  for (let y = -r; y <= r; y++)
    for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r) out.push([cx + x, cy + y, c])
  return out
}

/** 5×7 bitmap font for the few letters the seed writes. */
const FONT: Record<string, string[]> = {
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01111'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
}

function text(value: string, x0: number, y0: number, scale: number, c: number): Pixel[] {
  const out: Pixel[] = []
  ;[...value].forEach((letter, index) => {
    const rows = FONT[letter]
    if (!rows) throw new Error(`No glyph for ${letter}`)
    rows.forEach((row, ry) =>
      [...row].forEach((bit, rx) => {
        if (bit === '1')
          out.push(...rect(x0 + (index * 6 + rx) * scale, y0 + ry * scale, scale, scale, c))
      }),
    )
  })
  return out
}

/** Deterministic pseudo-random so re-runs paint the same stars. */
function rng(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

// ---- Murals -----------------------------------------------------------------

type Existing = { rooms: { id: string; name: string; creatorId: string }[] }

async function ensureMural(owner: string, name: string, options: Record<string, unknown> = {}) {
  const ownerId = `cms:${byEmail.get(owner)!.id}`
  const existing = await call<Existing>(null, `/api/murals?limit=50&search=${encodeURIComponent(name)}`)
  const found = existing.rooms.find((room) => room.name === name && room.creatorId === ownerId)
  if (found) {
    console.log(`  = ${name} (já existe)`)
    return null
  }
  const created = await call<{ room: { id: string } }>(token(owner), '/api/murals', {
    name,
    ...options,
  })
  console.log(`  + ${name}`)
  return created.room.id
}

const ADMIN = 'admin@gnuverse.local'
const RUI = 'revisor@gnuverse.local'
const ANA = 'autora@gnuverse.local'
const BETO = 'autor2@gnuverse.local'

try {
  console.log('Seeding murals…')
  const mid = Math.floor(size / 2)

  // 1. Logo: sun, ground, and the GNUVERSE wordmark (several authors, one overwrite).
  const logo = await ensureMural(ADMIN, 'Boas-vindas ao GNUverse')
  if (logo) {
    await paint(logo, ADMIN, rect(mid - 120, mid - 60, 240, 120, color('#2450a4')))
    await paint(logo, ANA, disc(mid + 70, mid - 20, 22, color('#ffd635')))
    await paint(logo, BETO, rect(mid - 120, mid + 40, 240, 20, color('#00a368')))
    await paint(logo, RUI, text('GNUVERSE', mid - 94, mid - 48, 4, color('#ffffff')))
    // Ana fixes the sun color over Rui's area: overwrite pricing in the history.
    await paint(logo, ANA, disc(mid + 70, mid - 20, 10, color('#ffa800')))
  }

  // 2. Night sky: a dark field with stars by three players, majority decisions on.
  const sky = await ensureMural(ANA, 'Céu estrelado', { restoreByMajority: true, banByMajority: true })
  if (sky) {
    await paint(sky, ANA, rect(mid - 96, mid - 64, 192, 128, color('#000000')))
    const random = rng(7)
    const stars = (count: number, c: number): Pixel[] =>
      Array.from({ length: count }, () => [
        mid - 96 + Math.floor(random() * 192),
        mid - 64 + Math.floor(random() * 128),
        c,
      ])
    await paint(sky, BETO, stars(120, color('#ffffff')))
    await paint(sky, RUI, stars(60, color('#fff8b8')))
    await paint(sky, ADMIN, disc(mid - 60, mid - 30, 9, color('#d4d7d9')))
  }

  // 3. Small sketch: a single author's heart, for the "Meus murais" filter.
  const heart = await ensureMural(BETO, 'Rascunho do Beto')
  if (heart) {
    const shape = [
      '01100110',
      '11111111',
      '11111111',
      '11111111',
      '01111110',
      '00111100',
      '00011000',
    ]
    const pixels: Pixel[] = []
    shape.forEach((row, ry) =>
      [...row].forEach((bit, rx) => {
        if (bit === '1') pixels.push(...rect(mid - 32 + rx * 8, mid - 28 + ry * 8, 8, 8, color('#be0039')))
      }),
    )
    await paint(heart, BETO, pixels)
  }
  console.log('Murals seeded.')
} finally {
  await game.close()
}
