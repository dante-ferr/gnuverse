'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { GameApi } from '../game/api/game-api'
import type { ChatMessage } from '../game/model/types'
import type { Connection } from '../game/hooks/use-room-lobby'
import {
  fetchCanvas,
  muralPath,
  muralRulesFrom,
  type MuralDetail,
  type MuralRules,
} from './mural-api'

export type PresencePlayer = { id: string; nickname: string; cell: { x: number; y: number } | null }

/** Painted pixels as a flat `[x, y, color, …]` list, or `null` when the whole canvas was replaced. */
export type CanvasPatchListener = (pixels: number[] | null) => void

/**
 * Live mural room: rules, room detail, chat, presence, and the canvas.
 *
 * The SSE stream opens before the canvas download; `pixels` events that
 * arrive meanwhile are buffered and replayed when newer than the download.
 * A version gap or a `reset` event refetches the whole canvas.
 */
export function useMuralRoom(api: GameApi, roomId: string) {
  const [rules, setRules] = useState<MuralRules | null>(null)
  const [rawRules, setRawRules] = useState<Record<string, unknown> | null>(null)
  const [detail, setDetail] = useState<MuralDetail | null>(null)
  const [chat, setChat] = useState<ChatMessage[]>([])
  const [presence, setPresence] = useState<PresencePlayer[]>([])
  const [connection, setConnection] = useState<Connection>('connecting')
  const [canvasReady, setCanvasReady] = useState(false)
  const [loadError, setLoadError] = useState('')
  const pixels = useRef<Uint8Array | null>(null)
  const version = useRef(-1)
  const listeners = useRef(new Set<CanvasPatchListener>())
  const pending = useRef<{ version: number; pixels: number[] }[] | null>(null)
  const sizeRef = useRef(0)

  const emit = (patch: number[] | null) => {
    for (const listener of listeners.current) listener(patch)
  }

  const subscribeCanvas = useCallback((listener: CanvasPatchListener) => {
    listeners.current.add(listener)
    return () => {
      listeners.current.delete(listener)
    }
  }, [])

  const refresh = useCallback(async () => {
    if (!roomId) return
    try {
      const next = await api.request<MuralDetail>(muralPath(roomId))
      setDetail(next)
      setLoadError('')
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : 'Não foi possível carregar o mural.')
    }
  }, [api, roomId])

  const applyPatch = (patch: number[]) => {
    const target = pixels.current
    const size = sizeRef.current
    if (!target || !size) return
    for (let offset = 0; offset + 2 < patch.length; offset += 3)
      target[patch[offset + 1]! * size + patch[offset]!] = patch[offset + 2]!
    emit(patch)
  }

  const loadCanvas = useCallback(async () => {
    if (!roomId) return
    pending.current = []
    try {
      const loaded = await fetchCanvas(api, roomId)
      pixels.current = loaded.pixels
      version.current = loaded.version
      const buffered = pending.current ?? []
      pending.current = null
      emit(null)
      setCanvasReady(true)
      for (const event of buffered) {
        if (event.version <= version.current) continue
        if (event.version !== version.current + 1) {
          void loadCanvas()
          return
        }
        version.current = event.version
        applyPatch(event.pixels)
      }
    } catch (cause) {
      pending.current = null
      setLoadError(cause instanceof Error ? cause.message : 'Não foi possível carregar o mural.')
    }
    // `applyPatch`/`emit` only touch refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, roomId])

  useEffect(() => {
    let active = true
    void api
      .request<{ rules: Record<string, unknown> }>('/api/rules')
      .then((result) => {
        if (!active) return
        setRawRules(result.rules)
        const mural = muralRulesFrom(result.rules)
        if (mural) sizeRef.current = mural.canvasSize
        setRules(mural)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [api])

  // Load the detail up front too: a missing room never sends `hello`.
  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (!roomId || !rules) return
    setCanvasReady(false)
    pixels.current = null
    version.current = -1
    const source = api.streamPath(muralPath(roomId, '/events'))
    let changeTimer: ReturnType<typeof setTimeout> | null = null
    source.addEventListener('hello', () => {
      setConnection('live')
      // (Re)connected: anything could have been missed, so start from a fresh copy.
      void loadCanvas()
      void refresh()
    })
    source.addEventListener('pixels', (event) => {
      const data = JSON.parse((event as MessageEvent).data) as { version: number; pixels: number[] }
      if (pending.current) {
        pending.current.push(data)
        return
      }
      if (data.version <= version.current) return
      if (data.version !== version.current + 1) {
        void loadCanvas()
        return
      }
      version.current = data.version
      applyPatch(data.pixels)
    })
    source.addEventListener('reset', () => void loadCanvas())
    source.addEventListener('change', () => {
      // Paints and decisions arrive in bursts; one refetch covers them.
      if (changeTimer) return
      changeTimer = setTimeout(() => {
        changeTimer = null
        void refresh()
      }, 250)
    })
    source.addEventListener('chat', (event) => {
      const data = JSON.parse((event as MessageEvent).data) as { chat: ChatMessage[] }
      setChat(Array.isArray(data.chat) ? data.chat : [])
    })
    source.addEventListener('presence', (event) => {
      const data = JSON.parse((event as MessageEvent).data) as { players: PresencePlayer[] }
      setPresence(Array.isArray(data.players) ? data.players : [])
    })
    source.onerror = () => setConnection('offline')
    return () => {
      if (changeTimer) clearTimeout(changeTimer)
      source.close()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, roomId, rules !== null])

  return {
    rules,
    rawRules,
    detail,
    chat,
    presence,
    connection,
    canvasReady,
    loadError,
    pixels,
    subscribeCanvas,
    refresh,
  }
}
