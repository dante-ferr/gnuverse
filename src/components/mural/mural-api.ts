import type { GameApi } from '../game/api/game-api'
import type { ChatMessage, Checkpoint, Member, Proposal, Wallet } from '../game/model/types'

/** Mural rules from `game-server/config/mural.toml` (`rules.mural` on `/api/rules`). */
export type MuralRules = {
  canvasSize: number
  pixelCost: number
  overwriteCost: number
  maxPixelsPerPaint: number
  checkpointSpendCoins: number
  checkpointLimit: number
  thumbnailSize: number
  palette: string[]
}

export type MuralRoomSummary = {
  id: string
  name: string
  creatorId: string
  createdAt: number
  restoreByMajority: boolean
  banByMajority: boolean
  checkpointSpend: number
  eligibilityMode: 'automatic' | 'manual'
  minContributions: number
  painted: number
  version: number
  actionCount: number
}

export type MuralDetail = {
  room: MuralRoomSummary
  snapshots: Checkpoint[]
  members: Member[]
  chat: ChatMessage[]
  proposals: Proposal[]
  spentByUserId: Record<string, number>
}

export type MuralSort = 'oldest' | 'newest' | 'name' | 'painted-desc'

export type PaintResult = {
  wallet: Wallet
  cost: number
  pixels: number
  overwritten: number
  version: number
}

export type PixelBlame = {
  x: number
  y: number
  color: number
  author: { id: string; nickname: string } | null
}

export const muralPath = (roomId: string, suffix = '') =>
  `/api/murals/${encodeURIComponent(roomId)}${suffix}`

/** Reads `rules.mural` from the rules payload, or null when missing. */
export function muralRulesFrom(rules: Record<string, unknown> | null | undefined): MuralRules | null {
  const mural = rules?.mural as Partial<MuralRules> | undefined
  if (!mural || typeof mural.canvasSize !== 'number' || !Array.isArray(mural.palette)) return null
  return mural as MuralRules
}

export function listMurals(
  api: GameApi,
  options: { search: string; sort: MuralSort; mine: boolean; page: number },
) {
  const params = new URLSearchParams({
    page: String(options.page),
    limit: '12',
    sort: options.sort,
  })
  if (options.search) params.set('search', options.search)
  if (options.mine) params.set('mine', 'true')
  return api.request<{
    rooms: MuralRoomSummary[]
    page: number
    pageCount: number
    total: number
  }>(`/api/murals?${params}`)
}

export function createMuralFromForm(api: GameApi, form: HTMLFormElement) {
  const data = new FormData(form)
  return api.request<{ room: MuralRoomSummary }>('/api/murals', {
    name: data.get('name'),
    minContributions: Number(data.get('minContributions')),
    restoreByMajority: data.get('restoreByMajority') === 'on',
    banByMajority: data.get('banByMajority') === 'on',
  })
}

export async function fetchCanvas(api: GameApi, roomId: string) {
  const { bytes, headers } = await api.requestBytes(muralPath(roomId, '/canvas'))
  return { pixels: bytes, version: Number(headers.get('x-mural-version') ?? 0) }
}

export async function fetchThumbnail(api: GameApi, roomId: string) {
  return (await api.requestBytes(muralPath(roomId, '/thumbnail'))).bytes
}

export async function fetchSnapshotPixels(api: GameApi, roomId: string, snapshotId: string) {
  return (await api.requestBytes(muralPath(roomId, `/snapshots/${encodeURIComponent(snapshotId)}`)))
    .bytes
}

/** `#rrggbb` palette as packed RGBA (little-endian ABGR) for `ImageData` writes. */
export function paletteRgba(palette: string[]) {
  return Uint32Array.from(palette, (hex) => {
    const value = Number.parseInt(hex.slice(1), 16)
    const r = (value >> 16) & 255
    const g = (value >> 8) & 255
    const b = value & 255
    return ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0
  })
}

/** Draws palette indices into a canvas element of the same pixel size. */
export function drawIndices(
  canvas: HTMLCanvasElement,
  indices: Uint8Array,
  size: number,
  palette: Uint32Array,
) {
  canvas.width = size
  canvas.height = size
  const context = canvas.getContext('2d')
  if (!context) return
  const image = context.createImageData(size, size)
  const out = new Uint32Array(image.data.buffer)
  for (let index = 0; index < indices.length && index < out.length; index++)
    out[index] = palette[indices[index]!] ?? palette[0]!
  context.putImageData(image, 0, 0)
}
