import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createGameServer } from '../game-server/server.ts'
import { createTestIdentityProvider } from './helpers/identity-provider.ts'

const SIZE = 64
const THUMB = 8
const rules = {
  initialBalance: 50,
  passiveCap: 50,
  cap: 1_000_000,
  checkpoints: { spendCoins: 5, limit: 2 },
  mural: {
    canvasSize: SIZE,
    thumbnailSize: THUMB,
    pixelCost: 1,
    overwriteCost: 3,
    pixelsPerCoin: 1,
    maxPixelsPerPaint: 16,
  },
}

type Json = Record<string, any>

async function withServer(
  run: (ctx: {
    base: string
    call: (token: string | null, path: string, body?: unknown) => Promise<{ status: number; body: Json }>
    bytes: (path: string) => Promise<{ status: number; data: Uint8Array; headers: Headers }>
    register: (nickname: string) => Promise<{ token: string; id: string }>
    reopen: () => Promise<void>
  }) => Promise<void>,
) {
  const time = 1_000_000
  const folder = await mkdtemp(join(tmpdir(), 'gnuverse-mural-'))
  const dbPath = join(folder, 'game.sqlite')
  const make = () =>
    createGameServer({
      identityProvider: createTestIdentityProvider({ now: () => time }),
      dbPath,
      now: () => time,
      rules,
    })
  let game = make()
  let base = await game.listen()
  const ctx = {
    get base() {
      return base
    },
    call: async (token: string | null, path: string, body?: unknown) => {
      const response = await fetch(`${base}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      return { status: response.status, body: (await response.json()) as Json }
    },
    bytes: async (path: string) => {
      const response = await fetch(`${base}${path}`)
      return {
        status: response.status,
        data: new Uint8Array(await response.arrayBuffer()),
        headers: response.headers,
      }
    },
    register: async (nickname: string) => {
      const result = await ctx.call(null, '/api/register', {
        nickname,
        email: `${nickname}@example.org`,
        password: 'test-password-123',
      })
      assert.equal(result.status, 201)
      return { token: result.body.token as string, id: (result.body.user as { id: string }).id }
    },
    reopen: async () => {
      await game.close()
      game = make()
      base = await game.listen()
    },
  }
  try {
    await run(ctx as never)
  } finally {
    await game.close()
    await rm(folder, { recursive: true, force: true })
  }
}

test('mural: create, list, detail and auth', async () => {
  await withServer(async ({ call, register }) => {
    const owner = await register('dona')
    assert.equal((await call(null, '/api/murals', { name: 'Anônimo' })).status, 401)
    const created = await call(owner.token, '/api/murals', { name: 'Meu mural' })
    assert.equal(created.status, 201)
    const id = created.body.room.id as string

    const list = await call(null, '/api/murals')
    assert.equal(list.status, 200)
    assert.equal(list.body.total, 1)
    assert.equal(list.body.rooms[0].id, id)
    assert.equal(list.body.rooms[0].painted, 0)

    const detail = await call(null, `/api/murals/${id}`)
    assert.equal(detail.status, 200)
    assert.equal(detail.body.snapshots.length, 1)
    assert.equal(detail.body.snapshots[0].kind, 'created')
    assert.equal((await call(null, '/api/murals/nope')).status, 404)
  })
})

test('mural: paint costs, validation, canvas, thumbnail and blame', async () => {
  await withServer(async ({ call, bytes, register }) => {
    const owner = await register('dona')
    const ana = await register('ana')
    const id = (await call(owner.token, '/api/murals', { name: 'Pintura' })).body.room.id as string
    const paint = (token: string, pixels: number[]) => call(token, `/api/murals/${id}/paint`, { pixels })

    // Blank pixels cost pixelCost each.
    const first = await paint(owner.token, [1, 2, 1, 3, 4, 1])
    assert.equal(first.status, 200)
    assert.equal(first.body.cost, 2)
    assert.equal(first.body.pixels, 2)
    assert.equal(first.body.overwritten, 0)
    assert.equal(first.body.wallet.spendable, 48)

    // Own pixel, different color: pixelCost.
    const own = await paint(owner.token, [1, 2, 0])
    assert.equal(own.status, 200)
    assert.equal(own.body.cost, 1)
    assert.equal(own.body.overwritten, 0)
    assert.equal(own.body.wallet.spendable, 47)
    assert.equal((await paint(owner.token, [1, 2, 0])).status, 409)

    // Another player overwrites: overwriteCost.
    const over = await paint(ana.token, [3, 4, 0])
    assert.equal(over.status, 200)
    assert.equal(over.body.cost, 3)
    assert.equal(over.body.overwritten, 1)
    assert.equal(over.body.wallet.spendable, 47)

    // Validation.
    const tooMany = Array.from({ length: 17 }, (_, i) => [i, 10, 1]).flat()
    assert.equal((await paint(owner.token, tooMany)).status, 400)
    assert.equal((await paint(owner.token, [5, 5, 9999])).status, 400)
    assert.equal((await paint(owner.token, [SIZE, 5, 1])).status, 400)
    assert.equal((await paint(owner.token, [])).status, 400)

    // Insufficient coins leave the canvas untouched (ana has 47, overwriting 16 costs 48).
    const before = (await bytes(`/api/murals/${id}/canvas`)).data.slice()
    const bulk = []
    for (let i = 0; i < 16; i++) bulk.push(i, 20, 1)
    assert.equal((await paint(owner.token, bulk)).status, 200) // owner paints blank: 16
    const mid = (await bytes(`/api/murals/${id}/canvas`)).data.slice()
    const flip = bulk.map((v, i) => (i % 3 === 2 ? 0 : v))
    const poor = await paint(ana.token, flip) // 16 * 3 = 48 > 47
    assert.equal(poor.status, 402)
    const after = (await bytes(`/api/murals/${id}/canvas`)).data
    assert.deepEqual(Array.from(after), Array.from(mid))
    assert.notDeepEqual(Array.from(before), Array.from(mid))

    // Canvas binary.
    const canvas = await bytes(`/api/murals/${id}/canvas`)
    assert.equal(canvas.status, 200)
    assert.equal(canvas.data.length, SIZE * SIZE)
    assert.equal(canvas.data[2 * SIZE + 1], 0)
    assert.equal(canvas.data[4 * SIZE + 3], 0)
    assert.equal(canvas.data[20 * SIZE + 5], 1)
    assert.equal(Number(canvas.headers.get('x-mural-version')), 4)
    assert.equal((await call(null, `/api/murals/${id}`)).body.room.version, 4)

    const thumb = await bytes(`/api/murals/${id}/thumbnail`)
    assert.equal(thumb.status, 200)
    assert.equal(thumb.data.length, THUMB * THUMB)

    // Blame.
    const blame = await call(null, `/api/murals/${id}/pixel?x=3&y=4`)
    assert.equal(blame.status, 200)
    assert.equal(blame.body.author.nickname, 'ana')
    assert.equal(blame.body.author.id, ana.id)
    assert.equal((await call(null, `/api/murals/${id}/pixel?x=60&y=60`)).body.author, null)
    assert.equal((await call(null, `/api/murals/${id}/pixel?x=-1&y=0`)).status, 400)

    // History event.
    const history = await call(null, `/api/murals/${id}/members/${owner.id}/history`)
    assert.equal(history.status, 200)
    const events = history.body.events as { type: string; data?: Json; [k: string]: any }[]
    assert.ok(events.some((e) => e.type === 'mural-paint'))
  })
})

test('mural: spend checkpoint, owner restore and ban', async () => {
  await withServer(async ({ call, bytes, register }) => {
    const owner = await register('dona')
    const ana = await register('ana')
    const id = (await call(owner.token, '/api/murals', { name: 'Governança' })).body.room.id as string
    const paint = (token: string, pixels: number[]) => call(token, `/api/murals/${id}/paint`, { pixels })
    const detail = async () => (await call(null, `/api/murals/${id}`)).body

    assert.equal((await paint(owner.token, [0, 0, 1, 1, 0, 1, 2, 0, 1, 3, 0, 1])).status, 200)
    assert.equal((await detail()).snapshots.length, 1)
    assert.equal((await paint(owner.token, [4, 0, 1])).status, 200)
    let state = await detail()
    assert.deepEqual(state.snapshots.map((s: Json) => s.kind), ['created', 'spend'])
    assert.equal(state.snapshots[1].painted, 5)
    const spendId = state.snapshots[1].id as string

    assert.equal((await paint(owner.token, [9, 9, 1])).status, 200)
    let canvas = (await bytes(`/api/murals/${id}/canvas`)).data
    assert.equal(canvas[9 * SIZE + 9], 1)

    const restore = await call(owner.token, `/api/murals/${id}/proposals`, {
      type: 'restore',
      snapshotId: spendId,
      reason: 'Voltar ao checkpoint',
    })
    assert.equal(restore.status, 200)
    state = await detail()
    assert.equal(state.proposals.find((p: Json) => p.id === restore.body.proposal.id).status, 'accepted')
    assert.ok(state.snapshots.some((s: Json) => s.kind === 'pre-restore'))
    assert.equal(state.room.painted, 5)
    canvas = (await bytes(`/api/murals/${id}/canvas`)).data
    assert.equal(canvas[9 * SIZE + 9], 0)
    for (let x = 0; x < 5; x++) assert.equal(canvas[x], 1)
    const snap = await bytes(`/api/murals/${id}/snapshots/${spendId}`)
    assert.equal(snap.status, 200)
    assert.equal(snap.data.length, SIZE * SIZE)

    // Ban: ana joins by painting, the owner suspends her.
    assert.equal((await paint(ana.token, [20, 20, 1])).status, 200)
    const ban = await call(owner.token, `/api/murals/${id}/proposals`, {
      type: 'ban',
      targetId: ana.id,
      reason: 'Atrapalhando',
    })
    assert.equal(ban.status, 200)
    assert.equal((await paint(ana.token, [21, 20, 1])).status, 403)
    assert.equal((await paint(owner.token, [21, 20, 1])).status, 200)
  })
})

test('mural: canvas persists across restart', async () => {
  await withServer(async ({ call, bytes, register, reopen }) => {
    const owner = await register('dona')
    const id = (await call(owner.token, '/api/murals', { name: 'Persistente' })).body.room.id as string
    assert.equal(
      (await call(owner.token, `/api/murals/${id}/paint`, { pixels: [7, 8, 1, 9, 10, 1] })).status,
      200,
    )
    await reopen()
    const canvas = await bytes(`/api/murals/${id}/canvas`)
    assert.equal(canvas.status, 200)
    assert.equal(canvas.data[8 * SIZE + 7], 1)
    assert.equal(canvas.data[10 * SIZE + 9], 1)
    const blame = await call(null, `/api/murals/${id}/pixel?x=7&y=8`)
    assert.equal(blame.body.author.nickname, 'dona')
    assert.equal((await call(null, `/api/murals/${id}`)).body.room.painted, 2)
  })
})

test('mural: pixelsPerCoin rounds the confirmation total up', async () => {
  rules.mural.pixelsPerCoin = 4
  try {
    await withServer(async ({ call, register }) => {
      const owner = await register('dona')
      const id = (await call(owner.token, '/api/murals', { name: 'Preço' })).body.room.id as string
      const paint = (pixels: number[]) => call(owner.token, `/api/murals/${id}/paint`, { pixels })
      assert.equal((await paint([0, 0, 1])).body.cost, 1)
      const five = Array.from({ length: 5 }, (_, x) => [x, 1, 1]).flat()
      assert.equal((await paint(five)).body.cost, 2)
    })
  } finally {
    rules.mural.pixelsPerCoin = 1
  }
})
