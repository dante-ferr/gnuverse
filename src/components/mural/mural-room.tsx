'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { canManageRoom } from '../../../core/authz/policy'
import { CoinIcon } from '../game/coin-icon'
import { CreateRoomPanel } from '../game/construction/create-room-panel'
import { RoomToolbar } from '../game/construction/room-toolbar'
import { GameTopBar } from '../game/game-top-bar'
import { useActionFeedback } from '../game/hooks/use-action-feedback'
import { useGameSession } from '../game/hooks/use-game-session'
import type { Checkpoint, Wallet } from '../game/model/types'
import { RoomChatSidebar } from '../game/pipeline/room-chat-sidebar'
import { checkpointSpendCoinsFrom } from '../game/pipeline/model/frame'
import { RoomDecisions } from '../game/pipeline/room-decisions'
import { RoomParticipants } from '../game/pipeline/room-participants'
import gameStyles from '../game/game-shell.module.css'
import { MuralCanvas, type MuralTool } from './mural-canvas'
import { createMuralFromForm, muralPath, type PaintResult, type PixelBlame } from './mural-api'
import { SnapshotPreview } from './mural-thumbnail'
import { useMuralRoom } from './use-mural-room'
import styles from './mural.module.css'

type SidebarPage = 'mural' | 'participantes' | 'decisoes'

const pages: { id: SidebarPage; label: string }[] = [
  { id: 'mural', label: 'Mural' },
  { id: 'participantes', label: 'Participantes' },
  { id: 'decisoes', label: 'Decisões' },
]

const toolList: { id: MuralTool; label: string; hotkey: string; iconSrc: string }[] = [
  { id: 'pencil', label: 'Lápis', hotkey: 'D', iconSrc: '/mural/tool-pencil.svg' },
  { id: 'eraser', label: 'Borracha', hotkey: 'E', iconSrc: '/mural/tool-eraser.svg' },
  { id: 'bucket', label: 'Balde', hotkey: 'F', iconSrc: '/mural/tool-bucket.svg' },
  { id: 'move', label: 'Mover', hotkey: 'M', iconSrc: '/mural/tool-move.svg' },
]

const formatNumber = (value: number) => new Intl.NumberFormat('pt-BR').format(value)

function loginHrefHere() {
  if (typeof window === 'undefined') return '/login/'
  return `/login/?next=${encodeURIComponent(window.location.pathname + window.location.search)}`
}

/** Mural room: canvas, paint panel, Participantes, Decisões, and chat. */
export function MuralRoom() {
  const session = useGameSession()
  const router = useRouter()
  const feedback = useActionFeedback()
  const [roomId, setRoomId] = useState('')
  const live = useMuralRoom(session.api, roomId)
  const [page, setPage] = useState<SidebarPage>('mural')
  const [mobilePanel, setMobilePanel] = useState<'game' | 'chat' | null>(null)
  const [selectedTool, setTool] = useState<MuralTool>('pencil')
  const [shiftHeld, setShiftHeld] = useState(false)
  // Holding Shift pans without changing the selected tool.
  const tool: MuralTool = shiftHeld ? 'move' : selectedTool
  const [color, setColor] = useState(4)
  const [staged, setStaged] = useState<Map<number, number>>(() => new Map())
  const [highlightStaged, setHighlightStaged] = useState(false)
  /** Per stroke: each touched pixel with its previous staged color (undefined = was not staged). */
  const strokes = useRef<[number, number | undefined][][]>([])
  const [quote, setQuote] = useState<{ cost: number; overwritten: number; pixels: number } | null>(null)
  const [blame, setBlame] = useState<PixelBlame | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  const [loginHref, setLoginHref] = useState('/login/')
  const clearOnPatch = useRef(false)
  const rules = live.rules
  const detail = live.detail
  const size = rules?.canvasSize ?? 0
  const maxPixels = rules?.maxPixelsPerPaint ?? 0

  useEffect(() => {
    setRoomId(new URLSearchParams(window.location.search).get('id') ?? '')
    setLoginHref(loginHrefHere())
    // Phones start in Mover so the first drag pans instead of staging pixels.
    if (window.matchMedia('(pointer: coarse)').matches) setTool('move')
  }, [])

  // Tool hotkeys; Shift is a hold-to-pan modifier.
  useEffect(() => {
    const editable = (target: EventTarget | null) =>
      target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
    const onKeyDown = (event: KeyboardEvent) => {
      if (editable(event.target)) return
      if (event.key === 'Shift') {
        setShiftHeld(true)
        return
      }
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return
      const match = toolList.find((item) => item.hotkey === event.key.toUpperCase())
      if (match) setTool(match.id)
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Shift') setShiftHeld(false)
    }
    const release = () => setShiftHeld(false)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', release)
    }
  }, [])

  useEffect(() => {
    if (!feedback.notice) return
    const timer = setTimeout(() => feedback.setNotice(''), 2500)
    return () => clearTimeout(timer)
  }, [feedback.notice, feedback.setNotice])

  // Presence heartbeats while the room is open.
  useEffect(() => {
    if (!session.user || !roomId) return
    const beat = () => session.api.request(muralPath(roomId, '/presence'), {}).catch(() => {})
    void beat()
    const timer = setInterval(() => void beat(), 15_000)
    return () => clearInterval(timer)
  }, [session.user, session.api, roomId])

  // After a confirmed paint, keep the staged overlay until the server's pixels arrive (no flicker).
  useEffect(
    () =>
      live.subscribeCanvas(() => {
        if (!clearOnPatch.current) return
        clearOnPatch.current = false
        setStaged(new Map())
        strokes.current = []
      }),
    [live.subscribeCanvas],
  )

  const stagedRef = useRef(staged)
  stagedRef.current = staged
  const stage = useCallback(
    (indices: number[], start: boolean) => {
      if (!session.user) {
        feedback.setError('Entre na conta para pintar.')
        return
      }
      const next = new Map(stagedRef.current)
      const added: [number, number | undefined][] = []
      const canvas = live.pixels.current
      for (const index of indices) {
        const before = next.get(index)
        if (tool === 'eraser') {
          // Erasing drops a staged pixel, or stages blank over a painted one.
          if (before !== undefined) next.delete(index)
          else if (canvas && canvas[index] !== 0) next.set(index, 0)
          else continue
        } else {
          if (before === undefined && next.size >= maxPixels) {
            feedback.setNotice(`Limite de ${maxPixels} pixels por confirmação.`)
            break
          }
          next.set(index, color)
        }
        added.push([index, before])
      }
      if (start || strokes.current.length === 0) strokes.current.push(added)
      else strokes.current.at(-1)!.push(...added)
      stagedRef.current = next
      setStaged(next)
    },
    [color, tool, maxPixels, session.user, feedback, live.pixels],
  )

  const undoStroke = () => {
    const last = strokes.current.pop()
    if (!last) return
    setStaged((current) => {
      const next = new Map(current)
      for (const [index, before] of last.toReversed()) {
        if (before === undefined) next.delete(index)
        else next.set(index, before)
      }
      return next
    })
  }

  const clearStaged = () => {
    strokes.current = []
    setStaged(new Map())
  }

  const flatPixels = useCallback(() => {
    const flat: number[] = []
    for (const [index, paletteIndex] of staged)
      flat.push(index % size, Math.floor(index / size), paletteIndex)
    return flat
  }, [staged, size])

  // Exact price (overwrites cost more) from the server, debounced while drawing.
  useEffect(() => {
    if (!session.user || !roomId || staged.size === 0) {
      setQuote(null)
      return
    }
    let active = true
    const timer = setTimeout(() => {
      session.api
        .request<{ cost: number; overwritten: number; pixels: number }>(muralPath(roomId, '/quote'), {
          pixels: flatPixels(),
        })
        .then((result) => {
          if (active) setQuote(result)
        })
        .catch(() => {
          if (active) setQuote(null)
        })
    }, 250)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [staged, session.user, session.api, roomId, flatPixels])

  // Pixel blame on hover / tap.
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const onHover = useCallback(
    (cell: { x: number; y: number } | null) => {
      if (hoverTimer.current) clearTimeout(hoverTimer.current)
      if (!cell || !roomId) {
        setBlame(null)
        return
      }
      hoverTimer.current = setTimeout(() => {
        session.api
          .request<PixelBlame>(muralPath(roomId, `/pixel?x=${cell.x}&y=${cell.y}`))
          .then(setBlame)
          .catch(() => setBlame(null))
      }, 200)
    },
    [roomId, session.api],
  )

  const confirmPaint = () => {
    if (!session.user) {
      router.push(loginHref)
      return
    }
    if (staged.size === 0) return
    void feedback.run(async () => {
      const result = await session.api.request<PaintResult>(muralPath(roomId, '/paint'), {
        pixels: flatPixels(),
      })
      if (result.wallet) session.setWallet(result.wallet as Wallet)
      clearOnPatch.current = true
      // Fallback when the stream is down.
      setTimeout(() => {
        if (!clearOnPatch.current) return
        clearOnPatch.current = false
        clearStaged()
      }, 2000)
      feedback.setNotice(
        `${formatNumber(result.pixels)} ${result.pixels === 1 ? 'pixel pintado' : 'pixels pintados'} por ${formatNumber(result.cost)} moedas.`,
      )
    })
  }

  const sendChat = (text: string) => {
    if (!session.user) {
      router.push(loginHref)
      return
    }
    void session.api
      .request(muralPath(roomId, '/chat'), { text })
      .catch((cause) =>
        feedback.setError(cause instanceof Error ? cause.message : 'O servidor não respondeu. Confira a conexão.'),
      )
  }

  const governance = {
    restoreByMajority: detail?.room.restoreByMajority ?? false,
    banByMajority: detail?.room.banByMajority ?? false,
    checkpointSpend: detail?.room.checkpointSpend ?? 0,
  }
  const chatMaxLength =
    typeof live.rawRules?.chatMessageMaxLength === 'number' ? live.rawRules.chatMessageMaxLength : 280
  const spendable = session.wallet?.spendable ?? session.wallet?.balance ?? 0
  const cost = quote?.cost ?? null
  const cannotAfford = cost !== null && session.user !== null && cost > spendable
  const blameText = blame
    ? blame.author
      ? `(${blame.x}, ${blame.y}) · pintado por ${blame.author.nickname}`
      : `(${blame.x}, ${blame.y}) · em branco`
    : null

  const confirmButton = (
    <button
      type="button"
      className={gameStyles.primary}
      disabled={feedback.busy || staged.size === 0 || cannotAfford}
      onClick={confirmPaint}
      onPointerEnter={() => setHighlightStaged(true)}
      onPointerLeave={() => setHighlightStaged(false)}
      onFocus={() => setHighlightStaged(true)}
      onBlur={() => setHighlightStaged(false)}
    >
      {staged.size === 0
        ? 'Pintar'
        : `Pintar ${formatNumber(staged.size)} · ${cost === null ? '…' : formatNumber(cost)}`}
      {staged.size > 0 ? <CoinIcon /> : null}
    </button>
  )

  if (!roomId) {
    return (
      <main className={gameStyles.gameShell}>
        <p className={gameStyles.message} role="status">
          Mural não encontrado. <a href="/mural/">Voltar aos murais</a>
        </p>
      </main>
    )
  }

  return (
    <main className={gameStyles.gameShell}>
      <GameTopBar
        user={session.user}
        wallet={session.wallet}
        secondsToCoin={session.secondsToCoin}
        busy={feedback.busy}
        onLogout={() => feedback.run(session.logout)}
        onOpenAuth={() => router.push(loginHref)}
      >
        <RoomToolbar
          connection={live.connection}
          title={detail?.room.name ?? 'Mural'}
          product="Mural"
          backHref="/mural/"
          backLabel="← Murais"
          createLabel="Novo mural"
          onCreate={() => setShowCreate(true)}
          canDelete={Boolean(
            session.user &&
              detail &&
              canManageRoom({ ...session.user, roles: session.user.roles ?? [] }, 'delete', detail.room.creatorId),
          )}
          onDelete={() =>
            feedback.run(async () => {
              await session.api.request(muralPath(roomId), undefined, 'DELETE')
              router.push('/mural/')
            })
          }
        />
      </GameTopBar>
      {feedback.error || live.loadError ? (
        <div className={gameStyles.playToast} role="alert">
          {feedback.error || live.loadError}
        </div>
      ) : null}
      {feedback.notice ? (
        <div className={`${gameStyles.playToast} ${gameStyles.playToastNotice}`} role="status">
          {feedback.notice}
        </div>
      ) : null}
      {showCreate ? (
        <CreateRoomPanel
          busy={feedback.busy}
          error={feedback.error}
          loading={!live.rawRules}
          loginHref={session.user ? undefined : loginHref}
          minContributions={Number(live.rawRules?.minContributions ?? 1)}
          title="Novo mural"
          submitLabel="Criar mural"
          noun="um mural"
          onClose={() => setShowCreate(false)}
          onCreateRoom={(form) =>
            feedback.run(async () => {
              const result = await createMuralFromForm(session.api, form)
              setShowCreate(false)
              window.location.href = `/mural/sala/?id=${encodeURIComponent(result.room.id)}`
            })
          }
        />
      ) : null}
      <div className={gameStyles.pipelinePlay} data-mobile-panel={mobilePanel ?? 'none'}>
        <RoomChatSidebar
          messages={live.chat}
          user={session.user}
          loginHref={loginHref}
          maxLength={chatMaxLength}
          onSend={sendChat}
        />
        <div className={gameStyles.sceneViewport}>
          {live.loadError && !detail ? (
            <p className={styles.canvasLoading}>{live.loadError}</p>
          ) : rules ? (
            <MuralCanvas
              size={size}
              palette={rules.palette}
              pixels={live.pixels}
              canvasReady={live.canvasReady}
              subscribeCanvas={live.subscribeCanvas}
              tool={tool}
              color={color}
              staged={staged}
              onStage={stage}
              onHover={onHover}
              presence={live.presence}
              userId={session.user?.id ?? null}
              maxPixels={maxPixels}
              highlightStaged={highlightStaged}
            />
          ) : (
            <p className={styles.canvasLoading}>Carregando regras…</p>
          )}
          {blameText ? <p className={styles.blame}>{blameText}</p> : null}
          {staged.size > 0 ? (
            <div className={styles.confirmBar} role="group" aria-label="Pixels marcados">
              <button type="button" className={gameStyles.secondary} onClick={undoStroke}>
                Desfazer
              </button>
              <button type="button" className={gameStyles.secondary} onClick={clearStaged}>
                Limpar
              </button>
              {confirmButton}
            </div>
          ) : null}
        </div>
        <aside className={gameStyles.gameSidebar} aria-label="Painel do mural">
          <div className={gameStyles.sidebarTabRow}>
            <div className={gameStyles.tabs} role="tablist" aria-label="Páginas do mural">
              {pages.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={page === item.id}
                  onClick={() => setPage(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
          <div className={gameStyles.sidebarPage} role="tabpanel">
            {page === 'mural' && rules ? (
              <section className={styles.paintPanel} aria-labelledby="mural-paint-heading">
                <h2 id="mural-paint-heading" className={gameStyles.sidebarSectionTitle}>
                  Ferramentas
                </h2>
                <div className={gameStyles.structureList} role="list">
                  {toolList.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={gameStyles.structureItem}
                      role="listitem"
                      aria-pressed={selectedTool === item.id}
                      aria-keyshortcuts={item.hotkey}
                      title={`${item.label} — ${item.hotkey}`}
                      onClick={() => setTool(item.id)}
                    >
                      <kbd className={gameStyles.structureHotkey} aria-hidden>
                        {item.hotkey}
                      </kbd>
                      <span
                        className={gameStyles.structureIcon}
                        style={{ maskImage: `url(${item.iconSrc})`, WebkitMaskImage: `url(${item.iconSrc})` }}
                        aria-hidden
                      />
                      <span className={gameStyles.structureLabel}>{item.label}</span>
                    </button>
                  ))}
                </div>
                <p className={gameStyles.editModeHints}>
                  <span>Segurar Shift ou botão do meio arrasta o mapa</span>
                </p>
                <h2 className={gameStyles.sidebarSectionTitle}>Cores</h2>
                <div className={styles.palette} role="radiogroup" aria-label="Paleta">
                  {rules.palette.map((hex, index) => (
                    <button
                      key={hex + index}
                      type="button"
                      role="radio"
                      aria-checked={color === index}
                      aria-label={`Cor ${index + 1} ${hex}`}
                      className={styles.swatch}
                      style={{ background: hex }}
                      onClick={() => {
                        setColor(index)
                        if (selectedTool === 'move') setTool('pencil')
                      }}
                    />
                  ))}
                </div>
                <dl className={styles.prices}>
                  <div>
                    <dt>Pixel vazio ou seu</dt>
                    <dd>
                      {formatNumber(rules.pixelCost)} <CoinIcon />
                    </dd>
                  </div>
                  <div>
                    <dt>Pixel de outra pessoa</dt>
                    <dd>
                      {formatNumber(rules.overwriteCost)} <CoinIcon />
                    </dd>
                  </div>
                </dl>
                <p className={styles.hint}>
                  Toque ou arraste para marcar pixels e confirme para pintar. Até{' '}
                  {formatNumber(rules.maxPixelsPerPaint)} por vez.
                </p>
                <div className={styles.stagedSummary}>
                  <span>
                    {formatNumber(staged.size)}/{formatNumber(rules.maxPixelsPerPaint)} marcados
                    {quote && quote.overwritten > 0 ? ` · ${formatNumber(quote.overwritten)} de outras pessoas` : ''}
                  </span>
                  {cannotAfford ? <span role="alert">Moedas insuficientes.</span> : null}
                </div>
                {detail ? (
                  <p className={styles.hint}>
                    {formatNumber(detail.room.painted)} de {formatNumber(size * size)} pixels pintados
                  </p>
                ) : null}
              </section>
            ) : null}
            {page === 'participantes' && detail ? (
              <RoomParticipants
                api={session.api}
                apiBase="/api/murals"
                roomId={roomId}
                user={session.user}
                creatorId={detail.room.creatorId}
                members={detail.members}
                spentByUserId={detail.spentByUserId}
                busy={feedback.busy}
                onRefresh={live.refresh}
                onError={feedback.setError}
              />
            ) : null}
            {page === 'decisoes' && detail ? (
              <RoomDecisions
                api={session.api}
                apiBase="/api/murals"
                roomId={roomId}
                user={session.user}
                creatorId={detail.room.creatorId}
                members={detail.members}
                proposals={detail.proposals}
                checkpoints={detail.snapshots}
                governance={governance}
                rules={null}
                checkpointSpendCoins={checkpointSpendCoinsFrom(live.rawRules)}
                renderCheckpointPreview={(checkpoint: Checkpoint) =>
                  rules ? (
                    <SnapshotPreview
                      api={session.api}
                      roomId={roomId}
                      snapshotId={checkpoint.id}
                      size={size}
                      palette={rules.palette}
                    />
                  ) : null
                }
                busy={feedback.busy}
                onRefresh={live.refresh}
                onError={feedback.setError}
              />
            ) : null}
          </div>
        </aside>
        <div className={gameStyles.mobileRoomControls}>
          <div role="group" aria-label="Ferramentas de toque">
            {toolList.map((item) => (
              <button key={item.id} type="button" aria-pressed={selectedTool === item.id} onClick={() => setTool(item.id)}>
                {item.label}
              </button>
            ))}
          </div>
          <div role="group" aria-label="Painéis do mural">
            <button
              type="button"
              aria-expanded={mobilePanel === 'game'}
              onClick={() => {
                setMobilePanel(mobilePanel === 'game' ? null : 'game')
                setPage('mural')
              }}
            >
              Cores
            </button>
            <button
              type="button"
              aria-expanded={mobilePanel === 'chat'}
              onClick={() => setMobilePanel(mobilePanel === 'chat' ? null : 'chat')}
            >
              Chat
            </button>
          </div>
        </div>
      </div>
    </main>
  )
}
