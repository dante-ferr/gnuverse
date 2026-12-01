import type { ServerResponse } from 'node:http'
import type { ChatMessage, MuralRoom } from '../domain/types.ts'
import { fail } from '../domain/validation.ts'
import { RoomPresence, type PresenceCell } from '../runtime/room-presence.ts'
import type { MuralCanvasStore } from './canvas-store.ts'

/** Canvases nobody used for this long leave RAM. */
const CANVAS_IDLE_MS = 10 * 60_000
const MAX_BUFFERED = 1024 * 1024

/**
 * SSE fan-out for mural rooms and the mural lobby, plus the canvas write-back
 * timer. There is no simulation tick: events go out when someone paints.
 */
export class MuralRuntime {
  private streams = new Map<string, Set<ServerResponse>>()
  private lobbyStreams = new Map<ServerResponse, Set<string>>()
  private presence = new RoomPresence()
  private canvases: MuralCanvasStore
  private timer?: ReturnType<typeof setInterval>
  private seconds = 0

  constructor(canvases: MuralCanvasStore) {
    this.canvases = canvases
  }

  afterAction(room: MuralRoom) {
    this.publishChange(room.id)
  }

  private send(roomId: string, payload: string) {
    for (const response of this.streams.get(roomId) ?? [])
      if (response.writableLength < MAX_BUFFERED) response.write(payload)
  }

  publishChange(roomId: string) {
    this.send(roomId, 'event: change\ndata: {}\n\n')
    const lobbyPayload = `event: change\ndata: ${JSON.stringify({ roomId })}\n\n`
    for (const [response, roomIds] of this.lobbyStreams)
      if (roomIds.has(roomId) && response.writableLength < MAX_BUFFERED) response.write(lobbyPayload)
  }

  /** Painted pixels as a flat `[x, y, color, …]` list, tagged with the canvas version after the paint. */
  publishPixels(roomId: string, version: number, pixels: number[]) {
    this.send(roomId, `event: pixels\ndata: ${JSON.stringify({ version, pixels })}\n\n`)
  }

  /** The whole canvas changed (restore): clients refetch it. */
  publishReset(roomId: string, version: number) {
    this.send(roomId, `event: reset\ndata: ${JSON.stringify({ version })}\n\n`)
  }

  publishChat(roomId: string, chat: ChatMessage[]) {
    this.send(roomId, `event: chat\ndata: ${JSON.stringify({ chat })}\n\n`)
  }

  private publishPresence(roomId: string) {
    this.send(roomId, `event: presence\ndata: ${JSON.stringify({ players: this.presence.snapshot(roomId) })}\n\n`)
  }

  touchPresence(roomId: string, user: { id: string; nickname: string }) {
    if (this.presence.touch(roomId, user)) this.publishPresence(roomId)
  }

  noteEdit(roomId: string, user: { id: string; nickname: string }, cell: PresenceCell) {
    this.presence.noteEdit(roomId, user, cell)
    this.publishPresence(roomId)
  }

  subscribe(room: MuralRoom, response: ServerResponse) {
    if ((this.streams.get(room.id)?.size ?? 0) >= 200) fail(503, 'Muitos espectadores.')
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    response.write(`event: hello\ndata: ${JSON.stringify({ version: room.version })}\n\n`)
    response.write(`event: chat\ndata: ${JSON.stringify({ chat: room.chat ?? [] })}\n\n`)
    response.write(
      `event: presence\ndata: ${JSON.stringify({ players: this.presence.snapshot(room.id) })}\n\n`,
    )
    if (!this.streams.has(room.id)) this.streams.set(room.id, new Set())
    this.streams.get(room.id)!.add(response)
    response.on('close', () => this.streams.get(room.id)?.delete(response))
  }

  subscribeLobby(roomIds: string[], response: ServerResponse) {
    if (this.lobbyStreams.size >= 500) fail(503, 'Muitos espectadores.')
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    response.write(': ok\n\n')
    this.lobbyStreams.set(response, new Set(roomIds))
    response.on('close', () => this.lobbyStreams.delete(response))
  }

  remove(roomId: string) {
    for (const response of this.streams.get(roomId) ?? []) response.end()
    this.streams.delete(roomId)
    this.presence.clear(roomId)
  }

  /** `onSecond` runs each second (ban expiry); canvases flush each second. */
  start(onSecond: () => void = () => {}) {
    if (this.timer) clearInterval(this.timer)
    this.timer = setInterval(() => {
      try {
        this.seconds++
        this.canvases.flush()
        for (const roomId of this.presence.sweep()) this.publishPresence(roomId)
        onSecond()
        if (this.seconds % 15 === 0) {
          for (const viewers of this.streams.values())
            for (const response of viewers) response.write(': ping\n\n')
          for (const response of this.lobbyStreams.keys()) response.write(': ping\n\n')
        }
        if (this.seconds % 60 === 0) {
          const watched = new Set(
            [...this.streams].filter(([, viewers]) => viewers.size > 0).map(([roomId]) => roomId),
          )
          this.canvases.evictIdle(CANVAS_IDLE_MS, watched)
        }
      } catch (error) {
        console.error('Mural runtime failed:', error)
      }
    }, 1000)
    this.timer.unref()
  }

  close() {
    clearInterval(this.timer)
    this.canvases.flush()
    for (const viewers of this.streams.values()) for (const response of viewers) response.end()
    for (const response of this.lobbyStreams.keys()) response.end()
  }
}
