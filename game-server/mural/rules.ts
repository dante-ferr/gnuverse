/** Mural rules from `mural.toml`. Spec: docs/src/game/mural.md */
export type MuralRules = {
  canvasSize: number
  pixelCost: number
  overwriteCost: number
  maxPixelsPerPaint: number
  checkpointSpendCoins: number
  checkpointLimit: number
  maxRooms: number
  maxRoomsPerCreator: number
  thumbnailSize: number
  /** Hex colors (`#rrggbb`). Index 0 is the blank canvas color. */
  palette: string[]
}

const integers = {
  canvas_size: { key: 'canvasSize', min: 16, max: 4096, fallback: 1024 },
  pixel_cost: { key: 'pixelCost', min: 0, max: 1_000_000, fallback: 1 },
  overwrite_cost: { key: 'overwriteCost', min: 0, max: 1_000_000, fallback: 3 },
  max_pixels_per_paint: { key: 'maxPixelsPerPaint', min: 1, max: 4096, fallback: 256 },
  checkpoint_spend_coins: { key: 'checkpointSpendCoins', min: 1, max: 1_000_000_000, fallback: 200 },
  checkpoint_limit: { key: 'checkpointLimit', min: 1, max: 1000, fallback: 20 },
  max_rooms: { key: 'maxRooms', min: 1, max: 10_000, fallback: 50 },
  max_rooms_per_creator: { key: 'maxRoomsPerCreator', min: 1, max: 10_000, fallback: 3 },
  thumbnail_size: { key: 'thumbnailSize', min: 8, max: 512, fallback: 128 },
} as const

const DEFAULT_PALETTE = ['#ffffff', '#000000']

/** Validates the flat `mural.toml` table. Throws on unknown keys or bad values. */
export function muralRulesFrom(table: Record<string, unknown>): MuralRules {
  for (const key of Object.keys(table))
    if (key !== 'palette' && !Object.hasOwn(integers, key))
      throw new Error(`mural.toml: unknown key ${key}`)
  const rules: Record<string, unknown> = {}
  for (const [tomlKey, spec] of Object.entries(integers)) {
    const value = table[tomlKey] ?? spec.fallback
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < spec.min || value > spec.max)
      throw new Error(`mural.toml: ${tomlKey} must be an integer between ${spec.min} and ${spec.max}`)
    rules[spec.key] = value
  }
  const palette = table.palette ?? DEFAULT_PALETTE
  if (
    !Array.isArray(palette) ||
    palette.length < 2 ||
    palette.length > 256 ||
    !palette.every((color) => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color))
  )
    throw new Error('mural.toml: palette must list 2 to 256 colors as #rrggbb')
  rules.palette = palette.map((color: string) => color.toLowerCase())
  const result = rules as MuralRules
  if (result.canvasSize % result.thumbnailSize !== 0)
    throw new Error('mural.toml: thumbnail_size must divide canvas_size')
  return result
}
