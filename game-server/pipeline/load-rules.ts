import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parse } from 'smol-toml'
import { catalogToJson, loadElementCatalog } from './elements/load-catalog.mjs'
import type { ElementCatalogJson } from './elements/index.ts'
import type { PipelineRules } from './rules.ts'
import { layoutMatchFromSeed } from './world/chunks/match-layout.ts'

/**
 * Defaults are the packaged `config/pipeline.toml` + `config/pipeline-presentation.toml`, so the
 * shipped files are the single source of truth (no second copy of every number in TypeScript).
 * Keys owned by other loaders (`max_belts`) are skipped.
 */
function packagedDefaults(): Record<string, number | string> {
  const merged: Record<string, number | string> = {}
  for (const name of ['pipeline.toml', 'pipeline-presentation.toml']) {
    const file = fileURLToPath(new URL(`../config/${name}`, import.meta.url))
    const parsed = parse(readFileSync(file, 'utf8')) as Record<string, number | string>
    Object.assign(merged, parsed)
  }
  delete merged.max_belts
  return merged
}

const defaults = packagedDefaults()

const integers = {
  tick_ms: [50, 5_000],
  grid_width: [24, 64],
  grid_height: [24, 64],
  decor_darken_percent: [0, 90],
  outline_width_px: [1, 12],
  decor_stroke_width: [12, 64],
  resource_glyph_orbit_px: [0, 48],
  resource_glyph_orbit_ms: [500, 20_000],
  resource_glyph_outline_outer_width_px: [0, 16],
  resource_glyph_outline_inner_width_px: [0, 16],
  craft_progress_wheel_width_px: [1, 24],
  core_gear_outer_ms: [1000, 60_000],
  core_gear_inner_ms: [1000, 60_000],
  core_gear_active_ms: [0, 60_000],
  belt_chevron_stroke_px: [2, 16],
  belt_chevron_flow_ms: [200, 5000],
  belt_speed_fast: [2, 8],
  belt_fast_chevron_flow_ms: [50, 5000],
  belt_fast_chevron_arm_percent: [8, 40],
  belt_fast_side_inset_percent: [2, 30],
  tunnel_max_gap: [0, 32],
  tunnel_ghost_radius_percent: [6, 40],
  tunnel_seam_width_percent: [6, 40],
  tunnel_pulse_ms: [200, 5000],
  machine_clearance_min: [1, 8],
  core_clearance_extra: [0, 8],
  chunk_size: [8, 64],
  map_chunk_extent: [3, 128],
  chunk_cost_base: [0, 1_000_000],
  chunk_cost_step: [0, 1_000_000],
  belt_cost: [0, 1_000_000],
  fast_belt_cost: [0, 1_000_000],
  splitter_cost: [0, 1_000_000],
  trashcan_cost: [0, 1_000_000],
  combiner_cost: [0, 1_000_000],
  tunnel_cost: [0, 1_000_000],
  fast_tunnel_cost: [0, 1_000_000],
  refund_percent: [0, 100],
  satellite_core_count: [0, 8],
  satellite_core_ring_min: [1, 32],
  satellite_core_ring_max: [1, 32],
  optional_core_spawn_chance_percent: [0, 100],
  optional_core_cost: [1, 1_000_000],
  slot_input_depth_percent: [5, 45],
  slot_output_depth_percent: [5, 45],
  slot_bracket_thick_percent: [5, 35],
  slot_flow_mark_depth_percent: [4, 20],
  camera_enter_view_cells: [4, 64],
  lobby_thumbnail_view_cells: [8, 48],
} as const

const floats = {
  grid_visible_min_zoom: [0.1, 10],
  camera_zoom_min: [0.02, 2],
  camera_zoom_max: [0.5, 10],
  lod_detail_min_zoom: [0, 10],
  lod_structure_min_zoom: [0, 10],
  resource_glyph_world_min_zoom: [0.05, 10],
  resource_glyph_outline_spread: [0.5, 4],
  craft_progress_wheel_min_zoom: [0, 10],
  tunnel_ghost_alpha: [0.05, 1],
  tunnel_seam_alpha: [0.05, 1],
} as const

/** Positive safe integers with no max (presentation knobs tuned freely in TOML). */
const unboundedPositiveIntegers = new Set<string>(['resource_glyph_size_px'])

const stringEnums: Partial<Record<string, readonly string[]>> = {
  resource_glyph_outline_mode: ['dual', 'single', 'blur'],
}

const mappings = {
  tick_ms: 'tickMs',
  grid_width: 'gridWidth',
  grid_height: 'gridHeight',
  color_background: 'colorBackground',
  color_grid: 'colorGrid',
  grid_visible_min_zoom: 'gridVisibleMinZoom',
  camera_zoom_min: 'cameraZoomMin',
  camera_zoom_max: 'cameraZoomMax',
  camera_enter_view_cells: 'cameraEnterViewCells',
  lobby_thumbnail_view_cells: 'lobbyThumbnailViewCells',
  lod_detail_min_zoom: 'lodDetailMinZoom',
  lod_structure_min_zoom: 'lodStructureMinZoom',
  color_belt: 'colorBelt',
  color_belt_chevron: 'colorBeltChevron',
  color_packet: 'colorPacket',
  color_core: 'colorCore',
  color_source: 'colorSource',
  color_splitter: 'colorSplitter',
  color_trashcan: 'colorTrashcan',
  color_tunnel: 'colorTunnel',
  tunnel_max_gap: 'tunnelMaxGap',
  tunnel_ghost_radius_percent: 'tunnelGhostRadiusPercent',
  tunnel_ghost_alpha: 'tunnelGhostAlpha',
  tunnel_seam_width_percent: 'tunnelSeamWidthPercent',
  tunnel_seam_alpha: 'tunnelSeamAlpha',
  tunnel_pulse_ms: 'tunnelPulseMs',
  color_accent: 'colorAccent',
  color_decor: 'colorDecor',
  decor_darken_percent: 'decorDarkenPercent',
  outline_width_px: 'outlineWidthPx',
  color_outline: 'colorOutline',
  color_surface: 'colorSurface',
  color_muted: 'colorMuted',
  color_highlight: 'colorHighlight',
  color_warning: 'colorWarning',
  color_success: 'colorSuccess',
  color_ink: 'colorInk',
  decor_stroke_width: 'decorStrokeWidth',
  resource_glyph_size_px: 'resourceGlyphSizePx',
  resource_glyph_world_min_zoom: 'resourceGlyphWorldMinZoom',
  resource_glyph_orbit_px: 'resourceGlyphOrbitPx',
  resource_glyph_orbit_ms: 'resourceGlyphOrbitMs',
  resource_glyph_outline_mode: 'resourceGlyphOutlineMode',
  resource_glyph_outline_outer: 'resourceGlyphOutlineOuter',
  resource_glyph_outline_inner: 'resourceGlyphOutlineInner',
  resource_glyph_outline_blur: 'resourceGlyphOutlineBlur',
  resource_glyph_outline_outer_width_px: 'resourceGlyphOutlineOuterWidthPx',
  resource_glyph_outline_inner_width_px: 'resourceGlyphOutlineInnerWidthPx',
  resource_glyph_outline_spread: 'resourceGlyphOutlineSpread',
  craft_progress_wheel_width_px: 'craftProgressWheelWidthPx',
  craft_progress_wheel_min_zoom: 'craftProgressWheelMinZoom',
  core_gear_outer_ms: 'coreGearOuterMs',
  core_gear_inner_ms: 'coreGearInnerMs',
  core_gear_active_ms: 'coreGearActiveMs',
  belt_chevron_stroke_px: 'beltChevronStrokePx',
  belt_chevron_flow_ms: 'beltChevronFlowMs',
  belt_speed_fast: 'beltSpeedFast',
  color_fast_belt: 'colorFastBelt',
  color_fast_belt_chevron: 'colorFastBeltChevron',
  belt_fast_chevron_flow_ms: 'beltFastChevronFlowMs',
  belt_fast_chevron_arm_percent: 'beltFastChevronArmPercent',
  belt_fast_side_inset_percent: 'beltFastSideInsetPercent',
  color_fast_tunnel: 'colorFastTunnel',
  machine_clearance_min: 'machineClearanceMin',
  core_clearance_extra: 'coreClearanceExtra',
  chunk_size: 'chunkSize',
  map_chunk_extent: 'mapChunkExtent',
  chunk_cost_base: 'chunkCostBase',
  chunk_cost_step: 'chunkCostStep',
  belt_cost: 'beltCost',
  fast_belt_cost: 'fastBeltCost',
  splitter_cost: 'splitterCost',
  trashcan_cost: 'trashcanCost',
  combiner_cost: 'combinerCost',
  tunnel_cost: 'tunnelCost',
  fast_tunnel_cost: 'fastTunnelCost',
  refund_percent: 'refundPercent',
  satellite_core_count: 'satelliteCoreCount',
  satellite_core_ring_min: 'satelliteCoreRingMin',
  satellite_core_ring_max: 'satelliteCoreRingMax',
  optional_core_spawn_chance_percent: 'optionalCoreSpawnChancePercent',
  optional_core_cost: 'optionalCoreCost',
  slot_input_depth_percent: 'slotInputDepthPercent',
  slot_output_depth_percent: 'slotOutputDepthPercent',
  slot_bracket_thick_percent: 'slotBracketThickPercent',
  slot_flow_mark_depth_percent: 'slotFlowMarkDepthPercent',
} as const

/** Reads pipeline knobs from `pipeline.toml` and loads `elements.toml` into `rules.elements`. */
export function pipelineRulesFrom(section: unknown): PipelineRules {
  const values =
    section === undefined
      ? {}
      : section && typeof section === 'object' && !Array.isArray(section)
        ? (section as Record<string, unknown>)
        : null
  if (!values) throw new Error('pipeline must be a table')

  for (const key of Object.keys(values)) {
    if (!(key in defaults)) throw new Error(`Unknown game config: pipeline.${key}`)
  }
  const result: Record<string, number | string> = {}
  for (const key of Object.keys(mappings) as (keyof typeof mappings)[]) {
    if (!(key in defaults)) throw new Error(`Packaged pipeline config is missing ${key}`)
    const value = values[key] ?? defaults[key]
    const range = integers[key as keyof typeof integers]
    const floatRange = floats[key as keyof typeof floats]
    if (floatRange) {
      const [min, max] = floatRange
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
        throw new Error(`${key} must be a number between ${min} and ${max}`)
    } else if (range) {
      const [min, max] = range
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
        throw new Error(`${key} must be an integer between ${min} and ${max}`)
    } else if (unboundedPositiveIntegers.has(key)) {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
        throw new Error(`${key} must be a positive integer`)
    } else if (key in stringEnums) {
      const allowed = stringEnums[key]!
      if (typeof value !== 'string' || !allowed.includes(value)) {
        throw new Error(`${key} must be one of: ${allowed.join(', ')}`)
      }
    } else if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) {
      throw new Error(`${key} must be a hex color #RRGGBB`)
    }
    result[mappings[key]] = value
  }

  let elements: ElementCatalogJson
  try {
    elements = catalogToJson(loadElementCatalog()) as ElementCatalogJson
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`Invalid element catalog: ${message}`)
  }

  const rules = { ...(result as Omit<PipelineRules, 'elements'>), elements } as PipelineRules
  if (rules.cameraZoomMin >= rules.cameraZoomMax) {
    throw new Error('camera_zoom_min must be less than camera_zoom_max')
  }
  if (rules.lodStructureMinZoom > rules.lodDetailMinZoom) {
    throw new Error('lod_structure_min_zoom must be <= lod_detail_min_zoom')
  }
  if (rules.satelliteCoreRingMin > rules.satelliteCoreRingMax) {
    throw new Error('satellite_core_ring_min must be <= satellite_core_ring_max')
  }
  if (rules.elements.starterSourceIds.length < 1) {
    throw new Error('elements.toml: starter_source_ids must list at least one base')
  }
  try {
    layoutMatchFromSeed(rules, 'config-check')
  } catch {
    throw new Error(
      'Pipeline map is too small for the core, starter sources, and required clearance',
    )
  }
  return rules
}
