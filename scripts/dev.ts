import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, type Server } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  getLocalCMSURL,
  loadLocalEnvironment,
} from '../cms/scripts/local-config.mjs'
import { getDevConfig } from './dev-config.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
loadLocalEnvironment()
const cmsURL = getLocalCMSURL()
const config = getDevConfig()
const children = new Set<ChildProcess>()
const controller = new AbortController()
let stopping = false

function stop(code = 0) {
  if (stopping) return
  stopping = true
  process.exitCode = code
  controller.abort()
  for (const child of children) {
    try {
      // Include Next.js workers and npm subprocesses in shutdown.
      if (process.platform !== 'win32' && child.pid)
        process.kill(-child.pid, 'SIGTERM')
      else child.kill('SIGTERM')
    } catch (cause) {
      const error = cause as NodeJS.ErrnoException
      if (error.code !== 'ESRCH')
        console.error('Não foi possível encerrar um servidor:', error.message)
    }
  }
}

function start(
  args: string[],
  label: string,
  env: Record<string, string | undefined> = {},
) {
  const child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
    cwd: root,
    stdio: 'inherit',
    detached: process.platform !== 'win32',
    env: { ...process.env, ...env },
  })
  children.add(child)
  child.on('error', (error) => {
    console.error(`${label}: ${error.message}`)
    stop(1)
  })
  child.on('exit', (code, signal) => {
    children.delete(child)
    if (!stopping) {
      console.error(
        `${label} encerrou (${signal ?? code}). Encerrando os demais servidores.`,
      )
      stop(code || 1)
    }
  })
}

async function checkPorts() {
  const reservations: Server[] = []
  try {
    for (const [label, port] of [
      ['CMS', new URL(cmsURL).port],
      ['Jogo', config.gamePort],
      ['Site', config.sitePort],
    ]) {
      const server = createServer()
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          // Bind on all interfaces, including IPv4 when IPv6 is available.
          server.listen({ port: Number(port), exclusive: true }, () => {
            server.removeListener('error', reject)
            resolve()
          })
        })
        reservations.push(server)
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'EADDRINUSE') {
          throw new Error(
            `${label}: a porta ${port} já está em uso. Encerre a instância anterior (Ctrl+C no terminal onde executou make dev) ou configure outra porta no .env.local. Nenhum servidor foi iniciado.`,
          )
        }
        throw cause
      }
    }
  } finally {
    await Promise.all(
      reservations.map(
        (server) => new Promise<void>((resolve) => server.close(() => resolve())),
      ),
    )
  }
}

async function waitForAPI(
  url: string,
  label: string,
  validate: (body: Record<string, unknown>) => boolean,
) {
  const deadline = Date.now() + 180000
  while (!stopping && Date.now() < deadline) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(10000),
        ]),
      })
      if (response.ok && validate(await response.json())) return
    } catch {
      if (stopping) return
    }
    if (!stopping)
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer)
          controller.signal.removeEventListener('abort', finish)
          resolve()
        }
        const timer = setTimeout(finish, 1000)
        controller.signal.addEventListener('abort', finish, { once: true })
      })
  }
  if (!stopping)
    throw new Error(
      `${label} não ficou pronto. Confira o terminal e execute make setup se ainda não preparou o projeto.`,
    )
}

process.on('SIGINT', () => stop())
process.on('SIGTERM', () => stop())

try {
  await checkPorts()
  if (stopping) process.exit()
  console.log(
    `Iniciando CMS em ${cmsURL}/admin e jogo em ${config.gameURL}. Aguardando as APIs…`,
  )
  console.log(
    'E-mails locais: inicie make mailpit e abra a URL do inbox que o comando imprimir (SMTP em 127.0.0.1:1025).',
  )
  start(['run', 'cms:dev'], 'CMS', {
    CMS_ALLOWED_ORIGINS: config.allowedOrigins,
    ...(config.siteURL ? { GNUVERSE_SITE_URL: config.siteURL } : {}),
  })
  start(['run', 'game:dev'], 'Jogo', {
    GAME_PORT: config.gamePort,
    ...(config.siteURL ? { GAME_HOST: '0.0.0.0' } : {}),
    GAME_ALLOWED_ORIGINS: config.allowedOrigins,
    CMS_URL: cmsURL,
    CMS_PORT: new URL(cmsURL).port || process.env.CMS_PORT || '3001',
  })
  await Promise.all([
    waitForAPI(`${cmsURL}/api/articles?limit=1`, 'CMS', (body) =>
      Array.isArray(body.docs),
    ),
    waitForAPI(
      `${config.gameURL}/api/health`,
      'Jogo',
      (body) => body.ok === true,
    ),
  ])
  if (!stopping) {
    if (config.siteURL) console.log('Abra no celular na mesma rede: ' + config.siteURL + '/jogo/')
    console.log(
      'CMS e jogo prontos. Iniciando o site; Ctrl+C encerra os três servidores.',
    )
    start(
      ['run', 'dev', '--', '--webpack', '--port', config.sitePort],
      'Site',
      {
        CMS_CONTENT_MODE: 'live',
        CMS_URL: cmsURL,
        NEXT_PUBLIC_CMS_URL: config.publicCmsURL ?? cmsURL,
        NEXT_PUBLIC_CMS_PORT: new URL(cmsURL).port || process.env.CMS_PORT || '3001',
        NEXT_PUBLIC_GAME_API_URL: config.publicGameURL,
      },
    )
  }
} catch (cause) {
  console.error(cause instanceof Error ? cause.message : cause)
  stop(1)
}
