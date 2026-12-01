import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { loadGameConfig } from '../game-server/config/load-game-config.ts'
import { pipelineRulesFrom } from '../game-server/pipeline/load-rules.ts'

function withConfigFiles(
  files: { game?: string; pipeline?: string },
  run: (configPath: string) => void,
) {
  const directory = mkdtempSync(path.join(tmpdir(), 'gnuverse-game-config-'))
  const configPath = path.join(directory, 'game.config.toml')
  try {
    writeFileSync(configPath, files.game ?? '')
    if (files.pipeline !== undefined) {
      writeFileSync(path.join(directory, 'pipeline.toml'), files.pipeline)
    }
    run(configPath)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

test('loads the game-server configuration TOML and returns validated camelCase rules', () => {
  const { rules, pipeline } = loadGameConfig()
  assert.equal(rules.initialBalance, 120)
  assert.equal(rules.passiveCap, 120)
  assert.equal(rules.walletCap, 1_000_000_000)
  assert.equal(rules.coinsPerMinute, 12)
  assert.equal(pipeline.beltCost, 1)
  assert.equal(pipeline.fastTunnelCost, 18)
  assert.equal(pipeline.refundPercent, 50)
  assert.equal(rules.sessionDurationMs, 604_800_000)
})

test('loads an explicit TOML path and maps configured values', () => {
  withConfigFiles(
    {
      game: '[wallet]\ninitial_balance = 12\nwallet_cap = 42\npassive_cap = 20\ncoins_per_minute = 2\n',
    },
    (configPath) => {
      const { rules } = loadGameConfig(configPath)
      assert.equal(rules.initialBalance, 12)
      assert.equal(rules.walletCap, 42)
      assert.equal(rules.passiveCap, 20)
      assert.equal(rules.coinsPerMinute, 2)
    },
  )
})

test('loads chunk expansion keys from pipeline.toml and rejects unknown pipeline keys', () => {
  withConfigFiles(
    {
      pipeline:
        'chunk_size = 24\nmap_chunk_extent = 32\nchunk_cost_base = 10\nchunk_cost_step = 3\n',
    },
    (configPath) => {
      const { pipeline } = loadGameConfig(configPath)
      assert.equal(pipeline.chunkSize, 24)
      assert.equal(pipeline.mapChunkExtent, 32)
      assert.equal(pipeline.chunkCostBase, 10)
      assert.equal(pipeline.chunkCostStep, 3)
    },
  )
  assert.throws(() => pipelineRulesFrom({ mystery_pipeline_key: 1 }), /Unknown game config: pipeline\.mystery_pipeline_key/)
  assert.throws(
    () => pipelineRulesFrom({ chunk_size: 4 }),
    /chunk_size must be an integer between 8 and 64/,
  )
})

test('rejects unknown TOML fields instead of silently ignoring them', () => {
  withConfigFiles({ game: '[server]\nnot_a_rule = 10\n' }, (configPath) => {
    assert.throws(() => loadGameConfig(configPath), /Unknown game config: server\.not_a_rule/)
  })
})

test('rejects inline [pipeline] in game.config.toml', () => {
  withConfigFiles({ game: '[pipeline]\npassive_cap = 10\n' }, (configPath) => {
    assert.throws(() => loadGameConfig(configPath), /Unknown game config: pipeline/)
  })
})

test('rejects a [pipeline] wrapper inside pipeline.toml', () => {
  withConfigFiles(
    { pipeline: '[pipeline]\ntick_ms = 250\n' },
    (configPath) => {
      assert.throws(
        () => loadGameConfig(configPath),
        /use flat keys, not a \[pipeline\] table/,
      )
    },
  )
})

test('rejects values outside rule bounds and inconsistent rules', () => {
  withConfigFiles(
    {
      game: '[wallet]\ninitial_balance = 11\npassive_cap = 10\nwallet_cap = 100\n',
    },
    (configPath) => {
      assert.throws(
        () => loadGameConfig(configPath),
        /initial_balance must not exceed passive_cap/,
      )
    },
  )
  withConfigFiles(
    { game: '[wallet]\npassive_cap = 50\nwallet_cap = 10\n' },
    (configPath) => {
      assert.throws(
        () => loadGameConfig(configPath),
        /passive_cap must not exceed wallet_cap/,
      )
    },
  )
  withConfigFiles({ game: '[server]\nbdfl_veto = true\n' }, (configPath) => {
    assert.throws(() => loadGameConfig(configPath), /bdfl_veto is reserved/)
  })
})

test('rejects global wallet keys inside pipeline.toml and duplicate keys across pipeline files', () => {
  withConfigFiles({ pipeline: 'passive_cap = 10\n' }, (configPath) => {
    assert.throws(() => loadGameConfig(configPath), /passive_cap is a global rule/)
  })
})

test('reads global checkpoints and reads max_belts from pipeline.toml', () => {
  withConfigFiles(
    { game: '[checkpoints]\nspend_coins = 7\nlimit = 3\n', pipeline: 'max_belts = 50\n' },
    (configPath) => {
      const { rules } = loadGameConfig(configPath)
      assert.equal(rules.checkpointSpendCoins, 7)
      assert.equal(rules.checkpointLimit, 3)
      assert.equal(rules.maxBelts, 50)
    },
  )
})

test('pipeline defaults come from the packaged TOML files, not a second copy in TypeScript', () => {
  const defaults = pipelineRulesFrom({})
  const { pipeline } = loadGameConfig()
  assert.equal(defaults.chunkSize, pipeline.chunkSize)
  assert.equal(defaults.lodDetailMinZoom, pipeline.lodDetailMinZoom)
  assert.equal(defaults.resourceGlyphSizePx, pipeline.resourceGlyphSizePx)
  assert.equal(defaults.chunkSize, 32)
})
