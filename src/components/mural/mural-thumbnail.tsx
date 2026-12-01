'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import type { GameApi } from '../game/api/game-api'
import { drawIndices, fetchSnapshotPixels, fetchThumbnail, paletteRgba } from './mural-api'
import styles from './mural.module.css'

/** Lobby card cover: the downscaled canvas, refetched when `version` changes. */
export function MuralThumbnail({
  api,
  roomId,
  size,
  palette,
  version,
}: {
  api: GameApi
  roomId: string
  size: number
  palette: string[]
  version: number
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const colors = useMemo(() => paletteRgba(palette), [palette])
  useEffect(() => {
    let active = true
    fetchThumbnail(api, roomId)
      .then((bytes) => {
        if (active && ref.current) drawIndices(ref.current, bytes, size, colors)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [api, roomId, size, colors, version])
  return <canvas ref={ref} className={styles.thumbnail} aria-hidden="true" />
}

/** Checkpoint preview in the Decisões timeline. */
export function SnapshotPreview({
  api,
  roomId,
  snapshotId,
  size,
  palette,
}: {
  api: GameApi
  roomId: string
  snapshotId: string
  size: number
  palette: string[]
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const colors = useMemo(() => paletteRgba(palette), [palette])
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  useEffect(() => {
    let active = true
    setState('loading')
    fetchSnapshotPixels(api, roomId, snapshotId)
      .then((bytes) => {
        if (!active || !ref.current) return
        drawIndices(ref.current, bytes, size, colors)
        setState('ready')
      })
      .catch(() => {
        if (active) setState('error')
      })
    return () => {
      active = false
    }
  }, [api, roomId, snapshotId, size, colors])
  return (
    <div className={styles.snapshotPreview}>
      <canvas ref={ref} className={styles.thumbnail} aria-label="Prévia do checkpoint" role="img" />
      {state === 'loading' ? <p>Carregando prévia…</p> : null}
      {state === 'error' ? <p role="alert">Não foi possível carregar a prévia.</p> : null}
    </div>
  )
}
