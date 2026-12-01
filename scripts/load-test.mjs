#!/usr/bin/env node
/**
 * Load test for ~30 concurrent GNUverse users.
 *
 * Usage:
 *   node scripts/load-test.mjs prod   [--users 30] [--duration 25]
 *   node scripts/load-test.mjs local  [--users 30] [--duration 20] [--url http://localhost:3002]
 *
 * Modes:
 *   prod  — Read-only against production (Vercel site, Vercel CMS, Railway game-server + 30 SSE streams).
 *   local — Full write simulation (30 bots from the same NAT IP registering, joining, SSE, belts, chat).
 *           Without --url, spins up an isolated in-memory game-server with TestIdentityProvider.
 *           With --url, runs against your local server so you can watch the room live in the browser.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SITE_URL = (process.env.SITE_URL || 'https://gnuverse.vercel.app').replace(/\/$/, '')
const CMS_URL = (process.env.CMS_URL || 'https://gnuverse-cms.vercel.app').replace(/\/$/, '')
const GAME_URL = (
  process.env.GAME_URL || 'https://gnuverse-production.up.railway.app'
).replace(/\/$/, '')

function parseArgs(argv) {
  const mode = argv[0] === 'local' ? 'local' : argv[0] === 'prod' ? 'prod' : null
  let users = 30
  let durationSec = mode === 'local' ? 20 : 25
  let customUrl = null
  for (let i = 1; i < argv.length; i += 1) {
    if (argv[i] === '--users' && argv[i + 1]) users = Number(argv[++i])
    else if (argv[i] === '--duration' && argv[i + 1]) durationSec = Number(argv[++i])
    else if (argv[i] === '--url' && argv[i + 1]) customUrl = argv[++i].replace(/\/$/, '')
  }
  return { mode, users, durationSec, customUrl }
}

function summarizeLatencies(samples) {
  if (samples.length === 0) return 'n/a'
  const sorted = [...samples].sort((a, b) => a - b)
  const pick = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]
  return `min=${sorted[0]}ms p50=${pick(0.5)}ms p95=${pick(0.95)}ms max=${sorted.at(-1)}ms`
}

async function timedFetch(url, init = {}) {
  const start = performance.now()
  try {
    const res = await fetch(url, init)
    await res.arrayBuffer()
    return { ok: res.ok, status: res.status, ms: Math.round(performance.now() - start) }
  } catch (error) {
    return {
      ok: false,
      status: 0,
      ms: Math.round(performance.now() - start),
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

async function runBurst(label, count, makeRequest) {
  const results = await Promise.all(Array.from({ length: count }, (_, i) => makeRequest(i)))
  const latencies = results.map((r) => r.ms)
  const byStatus = {}
  for (const r of results) {
    const key = r.status || `ERR(${r.error})`
    byStatus[key] = (byStatus[key] ?? 0) + 1
  }
  const okCount = results.filter((r) => r.ok).length
  console.log(
    `[${label}] ${okCount}/${count} ok | ${summarizeLatencies(latencies)} | status=${JSON.stringify(byStatus)}`,
  )
  return { okCount, count, results }
}

async function openSsePool(streamUrl, count, durationSec, headers = {}) {
  const controller = new AbortController()
  const stats = { connected: 0, failed: 0, dropped: 0, frames: 0 }
  const decoder = new TextDecoder()

  const workers = Array.from({ length: count }, async () => {
    try {
      const res = await fetch(streamUrl, {
        headers: { Accept: 'text/event-stream', ...headers },
        signal: controller.signal,
      })
      if (!res.ok || !res.body) {
        stats.failed += 1
        return
      }
      stats.connected += 1
      const reader = res.body.getReader()
      let buffer = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) {
          if (!controller.signal.aborted) stats.dropped += 1
          break
        }
        buffer += decoder.decode(value, { stream: true })
        const events = buffer.split('\n\n')
        buffer = events.pop() ?? ''
        stats.frames += events.filter((chunk) => chunk.includes('data:')).length
      }
    } catch {
      if (!controller.signal.aborted) stats.dropped += 1
    }
  })

  const startedAt = Date.now()
  const ticker = setInterval(() => {
    const elapsed = Math.round((Date.now() - startedAt) / 1000)
    console.log(
      `  [SSE t=${elapsed}s/${durationSec}s] connected=${stats.connected}/${count} failed=${stats.failed} dropped=${stats.dropped} events_received=${stats.frames}`,
    )
  }, 5000)

  await new Promise((resolve) => setTimeout(resolve, durationSec * 1000))
  clearInterval(ticker)
  controller.abort()
  await Promise.allSettled(workers)
  console.log(
    `[SSE final] connected=${stats.connected}/${count} failed=${stats.failed} dropped=${stats.dropped} total_events=${stats.frames}`,
  )
  return stats
}

async function runProd(users, durationSec) {
  console.log(`=== PROD LOAD TEST (read-only) — ${users} concurrent users ===`)
  console.log(`Site: ${SITE_URL}\nCMS:  ${CMS_URL}\nGame: ${GAME_URL}\n`)

  const corsHeaders = { Origin: SITE_URL }

  await runBurst('Site /', users, () => timedFetch(`${SITE_URL}/`))
  await runBurst('Site /blog/', users, () => timedFetch(`${SITE_URL}/blog/`))
  await runBurst('Site /jogo/', users, () => timedFetch(`${SITE_URL}/jogo/`))
  await runBurst('CMS /api/articles', users, () =>
    timedFetch(`${CMS_URL}/api/articles?limit=12`, { headers: corsHeaders }),
  )
  await runBurst('Game /api/health', users, () =>
    timedFetch(`${GAME_URL}/api/health`, { headers: corsHeaders }),
  )
  await runBurst('Game /api/rooms', users, () =>
    timedFetch(`${GAME_URL}/api/rooms`, { headers: corsHeaders }),
  )

  const roomsRes = await fetch(`${GAME_URL}/api/rooms`, { headers: corsHeaders })
  const roomsData = await roomsRes.json()
  const room = roomsData.rooms?.[0]
  if (!room) {
    console.log('No room found on game-server to test SSE stream.')
    return
  }

  console.log(`\nOpening ${users} simultaneous SSE streams on room "${room.name}" (${room.id}) for ${durationSec}s...`)
  console.log(`Tip: watch Railway Metrics + ${SITE_URL}/jogo/sala/?id=${room.id} right now.\n`)
  await openSsePool(`${GAME_URL}/api/rooms/${room.id}/events`, users, durationSec, corsHeaders)
}

async function runLocal(users, durationSec, customUrl) {
  console.log(`=== LOCAL WRITE LOAD TEST — ${users} bots from 1 shared NAT IP ===`)
  let baseUrl = customUrl
  let cleanup = async () => {}

  if (!baseUrl) {
    const { createGameServer } = await import('../game-server/server.ts')
    const { createTestIdentityProvider } = await import('../tests/helpers/identity-provider.ts')
    const dir = mkdtempSync(join(tmpdir(), 'gnuverse-load-'))
    const game = createGameServer({
      dbPath: join(dir, 'game.sqlite'),
      identityProvider: createTestIdentityProvider(),
    })
    baseUrl = await game.listen(0, '127.0.0.1')
    cleanup = async () => {
      await game.close()
      rmSync(dir, { recursive: true, force: true })
    }
    console.log(`Started isolated local game-server at ${baseUrl}\n`)
  } else {
    console.log(`Targeting running local game-server at ${baseUrl}\n`)
  }

  const sharedNatHeaders = {
    'Content-Type': 'application/json',
    'X-Forwarded-For': '203.0.113.42',
  }

  try {
    const runTag = Date.now().toString(36)
    const tokens = []

    const reg = await runBurst('POST /api/register (same NAT IP)', users, async (i) => {
      const start = performance.now()
      const res = await fetch(`${baseUrl}/api/register`, {
        method: 'POST',
        headers: sharedNatHeaders,
        body: JSON.stringify({
          email: `bot-${runTag}-${i}@load.test`,
          password: 'load-test-password-123',
          nickname: `bot_${runTag}_${i}`,
        }),
      })
      const data = await res.json().catch(() => null)
      if (res.ok && data?.token) tokens[i] = data.token
      return { ok: res.ok, status: res.status, ms: Math.round(performance.now() - start) }
    })

    const activeTokens = tokens.filter(Boolean)
    if (activeTokens.length === 0) {
      console.error('No bots registered — aborting write phase.')
      return
    }

    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { ...sharedNatHeaders, Authorization: `Bearer ${activeTokens[0]}` },
      body: JSON.stringify({ name: `carga-${runTag}` }),
    })
    const created = await createRes.json()
    const roomId = created.room?.id ?? created.id
    console.log(`\nCreated room "${created.room?.name ?? roomId}" (${roomId})`)
    if (customUrl) {
      console.log(`Watch live in browser: http://localhost:3000/jogo/sala/?id=${roomId}\n`)
    }

    await runBurst('POST /api/rooms/:id/join', activeTokens.length, (i) =>
      timedFetch(`${baseUrl}/api/rooms/${roomId}/join`, {
        method: 'POST',
        headers: { ...sharedNatHeaders, Authorization: `Bearer ${activeTokens[i]}` },
        body: '{}',
      }),
    )

    // Keep all 30 SSE streams open while bots send presence, chat, and belt placements.
    const ssePromise = openSsePool(
      `${baseUrl}/api/rooms/${roomId}/events`,
      activeTokens.length,
      durationSec,
    )

    await runBurst('POST /api/rooms/:id/presence', activeTokens.length, (i) =>
      timedFetch(`${baseUrl}/api/rooms/${roomId}/presence`, {
        method: 'POST',
        headers: { ...sharedNatHeaders, Authorization: `Bearer ${activeTokens[i]}` },
        body: '{}',
      }),
    )

    await runBurst('POST /api/rooms/:id/chat', activeTokens.length, (i) =>
      timedFetch(`${baseUrl}/api/rooms/${roomId}/chat`, {
        method: 'POST',
        headers: { ...sharedNatHeaders, Authorization: `Bearer ${activeTokens[i]}` },
        body: JSON.stringify({ text: `Bot #${i + 1} online na sala!` }),
      }),
    )

    // Fetch the room layout so each bot places a belt on a valid free cell inside an owned chunk.
    const roomRes = await fetch(`${baseUrl}/api/rooms/${roomId}`, {
      headers: { Authorization: `Bearer ${activeTokens[0]}` },
    })
    const roomDetail = await roomRes.json()
    const frame = roomDetail.room?.frame ?? roomDetail.frame
    const occupied = new Set()
    const markFootprint = (x, y, size) => {
      for (let dx = 0; dx < size; dx += 1) {
        for (let dy = 0; dy < size; dy += 1) occupied.add(`${x + dx},${y + dy}`)
      }
    }
    if (frame?.core) markFootprint(frame.core.x, frame.core.y, 5)
    for (const core of frame?.cores ?? []) markFootprint(core.x, core.y, 5)
    for (const src of frame?.sources ?? []) markFootprint(src.x, src.y, 3)

    const chunkSize = frame?.width && frame?.ownedChunks?.length ? 20 : 16
    const originX = frame?.core ? Math.floor(frame.core.x / chunkSize) * chunkSize : 0
    const originY = frame?.core ? Math.floor(frame.core.y / chunkSize) * chunkSize : 0
    const freeCells = []
    for (let y = originY; y < originY + chunkSize && freeCells.length < activeTokens.length; y += 1) {
      for (let x = originX; x < originX + chunkSize && freeCells.length < activeTokens.length; x += 1) {
        if (!occupied.has(`${x},${y}`)) freeCells.push({ x, y })
      }
    }

    await runBurst('POST /api/rooms/:id/place', freeCells.length, (i) =>
      timedFetch(`${baseUrl}/api/rooms/${roomId}/place`, {
        method: 'POST',
        headers: { ...sharedNatHeaders, Authorization: `Bearer ${activeTokens[i]}` },
        body: JSON.stringify({
          cells: [{ x: freeCells[i].x, y: freeCells[i].y, direction: 'east' }],
        }),
      }),
    )

    await ssePromise
    console.log(
      `\nSummary: registered=${reg.okCount}/${users} (expect ${users}/${users} with 0 HTTP 429).`,
    )
  } finally {
    await cleanup()
  }
}

const { mode, users, durationSec, customUrl } = parseArgs(process.argv.slice(2))
if (!mode) {
  console.log('Usage:')
  console.log('  node scripts/load-test.mjs prod  [--users 30] [--duration 25]')
  console.log('  node scripts/load-test.mjs local [--users 30] [--duration 20] [--url http://localhost:3002]')
  process.exit(1)
}

if (mode === 'prod') await runProd(users, durationSec)
else await runLocal(users, durationSec, customUrl)
