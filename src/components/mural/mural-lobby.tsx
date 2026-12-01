'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { CreateRoomPanel } from '../game/construction/create-room-panel'
import { useActionFeedback } from '../game/hooks/use-action-feedback'
import { useGameSession } from '../game/hooks/use-game-session'
import type { Connection } from '../game/hooks/use-room-lobby'
import gameStyles from '../game/game-shell.module.css'
import {
  createMuralFromForm,
  listMurals,
  muralRulesFrom,
  type MuralRoomSummary,
  type MuralRules,
  type MuralSort,
} from './mural-api'
import { MuralThumbnail } from './mural-thumbnail'

const formatNumber = (value: number) => new Intl.NumberFormat('pt-BR').format(value)
const LOGIN_NEXT = '/login/?next=%2Fmural%2F%3Fnovo%3D1&notice=login-required'

/** Mural lobby: list, search, and create mural rooms. */
export function MuralLobby() {
  const session = useGameSession()
  const router = useRouter()
  const feedback = useActionFeedback()
  const [rooms, setRooms] = useState<MuralRoomSummary[]>([])
  const [rules, setRules] = useState<MuralRules | null>(null)
  const [rawRules, setRawRules] = useState<Record<string, unknown> | null>(null)
  const [connection, setConnection] = useState<Connection>('connecting')
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState({ search: '', sort: 'newest' as MuralSort, mine: false, page: 1 })
  const [pageInfo, setPageInfo] = useState({ total: 0, pageCount: 1 })
  const [showCreate, setShowCreate] = useState(false)
  const [versions, setVersions] = useState<Record<string, number>>({})
  const requestId = useRef(0)

  const refresh = useCallback(async () => {
    const id = ++requestId.current
    const [list, config] = await Promise.all([
      listMurals(session.api, { ...query, mine: query.mine && Boolean(session.user) }),
      session.api.request<{ rules: Record<string, unknown> }>('/api/rules'),
    ])
    if (id !== requestId.current) return
    setRawRules(config.rules)
    setRules(muralRulesFrom(config.rules))
    setRooms(list.rooms)
    setPageInfo({ total: list.total, pageCount: list.pageCount })
    setVersions((current) => {
      const next = { ...current }
      for (const room of list.rooms) next[room.id] = room.version
      return next
    })
  }, [session.api, session.user, query])

  useEffect(() => {
    let active = true
    const update = () =>
      refresh()
        .then(() => active && setConnection('live'))
        .catch(() => active && setConnection('offline'))
    void update()
    const timer = setInterval(update, 15_000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [refresh])

  // One SSE stream for the visible cards: a `change` refetches the list (new thumbnails).
  const roomKey = rooms.map((room) => room.id).join(',')
  useEffect(() => {
    if (!roomKey) return
    const source = session.api.streamPath(`/api/murals/events?ids=${encodeURIComponent(roomKey)}`)
    let timer: ReturnType<typeof setTimeout> | null = null
    source.addEventListener('change', () => {
      if (timer) return
      timer = setTimeout(() => {
        timer = null
        void refresh().catch(() => {})
      }, 2000)
    })
    return () => {
      if (timer) clearTimeout(timer)
      source.close()
    }
  }, [roomKey, session.api, refresh])

  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('novo')) setShowCreate(true)
  }, [])

  const openCreate = () => {
    feedback.setError('')
    if (!session.user) {
      router.push(LOGIN_NEXT)
      return
    }
    setShowCreate(true)
  }

  return (
    <main className={gameStyles.game}>
      <header className={gameStyles.dashboardPageHeading}>
        <div>
          <h1>Mural</h1>
          <p>Pinte pixel por pixel com a comunidade. Cada pixel custa moedas.</p>
        </div>
        <div className={gameStyles.roomFilterActions}>
          <button type="button" className={gameStyles.primary} onClick={openCreate}>
            Novo mural
          </button>
        </div>
      </header>

      {feedback.notice ? (
        <p className={gameStyles.message} role="status">
          {feedback.notice}
        </p>
      ) : null}
      {showCreate ? (
        <CreateRoomPanel
          busy={feedback.busy}
          error={feedback.error || (connection === 'offline' ? 'Servidor indisponível. Reconectando…' : '')}
          loading={!rawRules}
          loginHref={session.user ? undefined : LOGIN_NEXT}
          minContributions={Number(rawRules?.minContributions ?? 1)}
          title="Novo mural"
          submitLabel="Criar mural"
          noun="um mural"
          onClose={() => setShowCreate(false)}
          onCreateRoom={(form) =>
            feedback.run(async () => {
              const result = await createMuralFromForm(session.api, form)
              setShowCreate(false)
              router.push(`/mural/sala/?id=${encodeURIComponent(result.room.id)}`)
            })
          }
        />
      ) : null}

      <section className={gameStyles.roomDashboard} aria-labelledby="mural-dashboard-title">
        <div className={gameStyles.dashboardHeading}>
          <div>
            <h2 id="mural-dashboard-title">Murais</h2>
            <p role="status">
              {connection === 'connecting'
                ? 'Buscando murais…'
                : `${pageInfo.total} ${pageInfo.total === 1 ? 'mural encontrado' : 'murais encontrados'}`}
            </p>
          </div>
          <span className={`${gameStyles.connection} ${connection === 'live' ? gameStyles.live : ''}`}>
            <i />
            {connection === 'live' ? 'Atualizado ao vivo' : connection === 'connecting' ? 'Carregando' : 'Offline'}
          </span>
        </div>
        <form
          className={gameStyles.roomFilters}
          role="search"
          aria-label="Pesquisar e filtrar murais"
          onSubmit={(event) => {
            event.preventDefault()
            setQuery((current) => ({ ...current, search: search.trim(), page: 1 }))
          }}
        >
          <div className={gameStyles.roomSearch}>
            <label htmlFor="mural-search">Pesquisar murais</label>
            <div className={gameStyles.roomSearchInput}>
              <input
                id="mural-search"
                type="search"
                placeholder="Nome do mural"
                maxLength={60}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <button type="submit" className={gameStyles.secondary}>
                Pesquisar
              </button>
            </div>
          </div>
          <label>
            Ordenar por
            <select
              value={query.sort}
              onChange={(event) =>
                setQuery((current) => ({ ...current, sort: event.target.value as MuralSort, page: 1 }))
              }
            >
              <option value="newest">Mais recentes</option>
              <option value="oldest">Mais antigos</option>
              <option value="name">Nome (A–Z)</option>
              <option value="painted-desc">Mais pintados</option>
            </select>
          </label>
          <div className={gameStyles.roomFilterActions}>
            <label className={gameStyles.mineFilter}>
              <input
                type="checkbox"
                checked={query.mine}
                disabled={!session.user}
                onChange={(event) =>
                  setQuery((current) => ({ ...current, mine: event.target.checked, page: 1 }))
                }
              />
              Meus murais
            </label>
          </div>
        </form>
        <div aria-busy={connection === 'connecting'}>
          {rooms.length && rules ? (
            <div className={gameStyles.roomGrid}>
              {rooms.map((room) => (
                <a
                  className={gameStyles.roomCard}
                  key={room.id}
                  href={`/mural/sala/?id=${encodeURIComponent(room.id)}`}
                >
                  <MuralThumbnail
                    api={session.api}
                    roomId={room.id}
                    size={rules.thumbnailSize}
                    palette={rules.palette}
                    version={versions[room.id] ?? room.version}
                  />
                  <span className={gameStyles.roomCardInfo}>
                    <span className={gameStyles.roomCardTop}>
                      <span>{formatNumber(room.painted)} pixels pintados</span>
                      <span aria-hidden="true">↗</span>
                    </span>
                    <strong>{room.name}</strong>
                  </span>
                </a>
              ))}
            </div>
          ) : (
            <p className={gameStyles.emptyRooms}>
              {connection === 'connecting'
                ? 'Carregando murais…'
                : connection === 'offline'
                  ? 'Não foi possível carregar os murais. Tentando reconectar…'
                  : query.search || query.mine
                    ? 'Nenhum mural encontrado com esses filtros.'
                    : 'Nenhum mural ainda. Crie o primeiro.'}
            </p>
          )}
          {pageInfo.pageCount > 1 ? (
            <nav className={gameStyles.pagination} aria-label="Paginação dos murais">
              <button
                className={gameStyles.secondary}
                disabled={query.page <= 1}
                onClick={() => setQuery((current) => ({ ...current, page: current.page - 1 }))}
              >
                Anterior
              </button>
              <span>
                Página {query.page} de {pageInfo.pageCount}
              </span>
              <button
                className={gameStyles.secondary}
                disabled={query.page >= pageInfo.pageCount}
                onClick={() => setQuery((current) => ({ ...current, page: current.page + 1 }))}
              >
                Próxima
              </button>
            </nav>
          ) : null}
        </div>
      </section>
    </main>
  )
}
