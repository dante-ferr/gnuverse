'use client'

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import styles from './star-chart.module.css'

/**
 * Home hero with an interactive celestial chart of free-software milestones.
 * Desktop (> 900px): constellation and hotspots overlay the right half of the
 * hero with a floating tooltip anchored to the active star.
 * Mobile (<= 900px): copy stacks cleanly above a dedicated constellation stage
 * with remapped full-width coordinates and an inline detail card below it.
 */

type Star = {
  id: string
  label: string
  year: number
  x: number
  y: number
  blurb: string
  /** Core milestones get a larger dot and a concentric ring. */
  core?: boolean
  /** Anchor the label on the left of the dot (for stars near the right edge). */
  flip?: boolean
}

const stars: Star[] = [
  {
    id: 'gnu',
    label: 'GNU',
    year: 1983,
    x: 70,
    y: 12,
    core: true,
    blurb:
      'Richard Stallman anuncia o projeto GNU para criar um sistema operacional inteiramente livre.',
  },
  {
    id: 'gcc',
    label: 'GCC',
    year: 1987,
    x: 86,
    y: 18,
    blurb: 'O compilador do GNU tornou possível construir software livre usando apenas ferramentas livres.',
  },
  {
    id: 'gplv3',
    label: 'GPLv3',
    year: 2007,
    x: 79,
    y: 32,
    core: true,
    blurb:
      'Terceira versão da GPL: reforça o copyleft contra travas de hardware e ameaças de patentes.',
  },
  {
    id: 'linux',
    label: 'Linux',
    year: 1991,
    x: 65,
    y: 48,
    core: true,
    blurb:
      'Linus Torvalds publica o kernel que, unido às ferramentas GNU, completa um sistema operacional livre.',
  },
  {
    id: 'git',
    label: 'Git',
    year: 2005,
    x: 77,
    y: 62,
    blurb: 'Criado para desenvolver o Linux, tornou a colaboração distribuída o padrão dos projetos abertos.',
  },
  {
    id: 'debian',
    label: 'Debian',
    year: 1993,
    x: 92,
    y: 42,
    flip: true,
    blurb: 'Distribuição mantida por voluntários e guiada por um contrato social com seus usuários.',
  },
  {
    id: 'firefox',
    label: 'Firefox',
    year: 2004,
    x: 95,
    y: 64,
    flip: true,
    blurb: 'Navegador livre da Mozilla que quebrou o monopólio dos navegadores e defendeu a web aberta.',
  },
  {
    id: 'vlc',
    label: 'VLC',
    year: 2001,
    x: 86,
    y: 76,
    flip: true,
    blurb: 'Reprodutor multimídia livre que toca praticamente qualquer formato, em qualquer sistema.',
  },
  {
    id: 'blender',
    label: 'Blender',
    year: 2002,
    x: 64,
    y: 82,
    blurb: 'Liberado após uma campanha coletiva de doações, virou referência em criação 3D livre.',
  },
  {
    id: 'python',
    label: 'Python',
    year: 1991,
    x: 54,
    y: 88,
    blurb: 'Linguagem aberta e legível que popularizou a programação no ensino e na ciência.',
  },
]

/** Constellation lines between related milestones. */
const links: [string, string][] = [
  ['gnu', 'gcc'],
  ['gnu', 'gplv3'],
  ['gcc', 'gplv3'],
  ['gnu', 'linux'],
  ['linux', 'git'],
  ['linux', 'debian'],
  ['debian', 'firefox'],
  ['debian', 'vlc'],
  ['git', 'blender'],
  ['blender', 'python'],
]

/** Unlabeled background stars (140), matching AmbientStarfield's visual style
 * (pure white #ffffff and light cyan #b8f2ec HTML dots from 1.5px to 3px with
 * subtle glow on larger ones and 0.25 -> 1 twinkle). */
type FieldStar = {
  x: number
  y: number
  size: number
  opacity: number
  cyan: boolean
  glow: boolean
  twinkleDuration?: number
  twinkleDelay?: number
}

function halton(index: number, base: number): number {
  let result = 0
  let f = 1 / base
  let i = index
  while (i > 0) {
    result += f * (i % base)
    i = Math.floor(i / base)
    f /= base
  }
  return result
}

const TWINKLE_DURATIONS = [2.6, 3.5, 4.4, 5.6, 6.8]

const field: FieldStar[] = Array.from({ length: 140 }, (_, idx) => {
  const n = idx + 1
  const x = Number((1 + halton(n, 2) * 98).toFixed(2))
  const y = Number((1.5 + halton(n, 3) * 97).toFixed(2))
  const size = n % 13 === 0 ? 3 : n % 7 === 0 ? 2.5 : n % 2 === 0 ? 2 : 1.5
  const glow = size >= 2.5
  const opacity = Number((0.45 + halton(n, 5) * 0.5).toFixed(2))
  const cyan = n % 3 === 0
  const twinkles = n % 10 === 1 || n % 10 === 3 || n % 10 === 6 || n % 10 === 9
  if (!twinkles) {
    return { x, y, size, opacity, cyan, glow }
  }
  const twinkleDuration = TWINKLE_DURATIONS[idx % TWINKLE_DURATIONS.length]
  const twinkleDelay = Number((-((n * 1.29) % twinkleDuration)).toFixed(2))
  return { x, y, size, opacity, cyan, glow, twinkleDuration, twinkleDelay }
})

/** Concentric celestial chart arcs centered on the constellation region. */
const arcs = [
  { r: '15%', dash: '230 130', offset: '35', opacity: 0.28 },
  { r: '27%', dash: '255 105', offset: '165', opacity: 0.25 },
  { r: '40%', dash: '215 145', offset: '290', opacity: 0.22 },
]

type ShootingStar = {
  id: number
  left: number
  top: number
  angle: number
  length: number
  travel: number
  duration: number
}

const MAX_SHOOTING_STARS = 2
const FIRST_SHOOT_MIN_MS = 1800
const FIRST_SHOOT_MAX_MS = 3500
const SHOOT_INTERVAL_MIN_MS = 4000
const SHOOT_INTERVAL_MAX_MS = 10000

/** Nodes right of this x (%) open the desktop tooltip towards the left. */
const ALIGN_END_FROM_X = 66
/** Nodes below this y (%) open the desktop tooltip upwards. */
const OPEN_ABOVE_FROM_Y = 55

const byId = new Map(stars.map((star) => [star.id, star]))
const pct = (value: number) => `${value}%`
const TOOLTIP_ID = 'star-chart-tooltip'
const MOBILE_DETAIL_ID = 'star-chart-detail'

/** Spread desktop right-half x coordinates (54..95) evenly across 10..90 on mobile,
 * with small nudges so Git 2005 and Firefox 2004 never collide. */
function starCoords(star: Star, compact: boolean): { x: number; y: number } {
  if (!compact) return { x: star.x, y: star.y }
  if (star.id === 'git') return { x: 48, y: 61 }
  if (star.id === 'firefox') return { x: 89, y: 65 }
  return {
    x: Math.round(((star.x - 50) / 48) * 80 + 10),
    y: star.y,
  }
}

function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min)
}

export function StarChart({ children }: { children: ReactNode }) {
  const [activeId, setActiveId] = useState<string | null>(null)
  const [shootingStars, setShootingStars] = useState<ShootingStar[]>([])
  const [isCompact, setIsCompact] = useState(false)
  const [isTouch, setIsTouch] = useState(false)

  useEffect(() => {
    const compactQuery = window.matchMedia('(max-width: 900px)')
    const touchQuery = window.matchMedia('(hover: none), (pointer: coarse)')
    const syncViewport = () => {
      setIsCompact(compactQuery.matches)
      setIsTouch(touchQuery.matches)
    }
    syncViewport()
    compactQuery.addEventListener('change', syncViewport)
    touchQuery.addEventListener('change', syncViewport)
    return () => {
      compactQuery.removeEventListener('change', syncViewport)
      touchQuery.removeEventListener('change', syncViewport)
    }
  }, [])

  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
    let timer: number | undefined
    let nextId = 1

    const scheduleNext = (minMs: number, maxMs: number) => {
      if (mediaQuery.matches) return
      const delay = randomBetween(minMs, maxMs)
      timer = window.setTimeout(() => {
        if (mediaQuery.matches) return
        const star: ShootingStar = {
          id: nextId++,
          left: Math.round(randomBetween(12, 78)),
          top: Math.round(randomBetween(4, 48)),
          angle: Math.round(randomBetween(26, 38)),
          length: Math.round(randomBetween(95, 165)),
          travel: Math.round(randomBetween(240, 380)),
          duration: Number(randomBetween(0.85, 1.35).toFixed(2)),
        }
        setShootingStars((prev) =>
          prev.length >= MAX_SHOOTING_STARS ? [...prev.slice(1), star] : [...prev, star],
        )
        scheduleNext(SHOOT_INTERVAL_MIN_MS, SHOOT_INTERVAL_MAX_MS)
      }, delay)
    }

    const handleMotionChange = () => {
      if (timer !== undefined) {
        window.clearTimeout(timer)
        timer = undefined
      }
      if (mediaQuery.matches) {
        setShootingStars([])
      } else {
        scheduleNext(FIRST_SHOOT_MIN_MS, FIRST_SHOOT_MAX_MS)
      }
    }

    if (!mediaQuery.matches) {
      scheduleNext(FIRST_SHOOT_MIN_MS, FIRST_SHOOT_MAX_MS)
    }
    mediaQuery.addEventListener('change', handleMotionChange)

    return () => {
      if (timer !== undefined) window.clearTimeout(timer)
      mediaQuery.removeEventListener('change', handleMotionChange)
    }
  }, [])

  const active = activeId ? (byId.get(activeId) ?? null) : null
  const connected = new Set(
    links.filter(([a, b]) => a === activeId || b === activeId).flat(),
  )
  const tapMode = isCompact || isTouch
  const arcCenterX = isCompact ? '52%' : '76%'

  const tooltipClass = active
    ? [
        styles.tooltip,
        active.x >= ALIGN_END_FROM_X ? styles.alignEnd : styles.alignStart,
        active.y >= OPEN_ABOVE_FROM_Y ? styles.above : styles.below,
      ].join(' ')
    : ''

  return (
    <section
      className={`${styles.hero}${active ? ` ${styles.hasActive}` : ''}`}
      aria-labelledby="home-title"
    >
      <div className={styles.starfield} aria-hidden="true">
        {field.map((star, index) => (
          <span
            key={index}
            className={[
              styles.fieldStar,
              star.cyan ? styles.starCyan : styles.starWhite,
              star.glow ? styles.starGlow : '',
              star.twinkleDuration ? styles.twinkle : '',
            ]
              .filter(Boolean)
              .join(' ')}
            style={{
              left: pct(star.x),
              top: pct(star.y),
              width: `${star.size}px`,
              height: `${star.size}px`,
              ...(star.twinkleDuration
                ? {
                    animationDuration: `${star.twinkleDuration}s`,
                    animationDelay: `${star.twinkleDelay}s`,
                  }
                : { opacity: star.opacity }),
            }}
          />
        ))}
      </div>

      {shootingStars.length > 0 && (
        <div className={styles.shootingLayer} aria-hidden="true">
          {shootingStars.map((star) => (
            <span
              key={star.id}
              className={styles.shootingStar}
              style={
                {
                  left: pct(star.left),
                  top: pct(star.top),
                  width: `${star.length}px`,
                  '--angle': `${star.angle}deg`,
                  '--travel': `${star.travel}px`,
                  animationDuration: `${star.duration}s`,
                } as CSSProperties
              }
              onAnimationEnd={() =>
                setShootingStars((prev) => prev.filter((item) => item.id !== star.id))
              }
            />
          ))}
        </div>
      )}

      <div className={styles.inner}>
        <div className={styles.copy}>{children}</div>
        <p className={styles.desktopHint} aria-hidden={active ? true : undefined}>
          {isTouch
            ? 'Toque nos astros para explorar'
            : 'Passe o mouse ou use Tab nos astros para explorar'}
        </p>
      </div>

      <div className={styles.constellationStage}>
        <svg className={styles.sky} width="100%" height="100%" aria-hidden="true" focusable="false">
          <g className={styles.arcs}>
            {arcs.map((arc) => (
              <circle
                key={arc.r}
                cx={arcCenterX}
                cy="50%"
                r={arc.r}
                pathLength={360}
                strokeDasharray={arc.dash}
                strokeDashoffset={arc.offset}
                style={{ opacity: arc.opacity }}
              />
            ))}
          </g>
          <g className={styles.links}>
            {links.map(([from, to]) => {
              const a = starCoords(byId.get(from)!, isCompact)
              const b = starCoords(byId.get(to)!, isCompact)
              const lit = from === activeId || to === activeId
              return (
                <line
                  key={`${from}-${to}`}
                  className={lit ? styles.linkActive : undefined}
                  x1={pct(a.x)}
                  y1={pct(a.y)}
                  x2={pct(b.x)}
                  y2={pct(b.y)}
                />
              )
            })}
          </g>
          <g>
            {stars.map((star) => {
              const isActive = star.id === activeId
              const isNeighbor = !isActive && connected.has(star.id)
              const stateClass = isActive
                ? styles.nodeActive
                : isNeighbor
                  ? styles.nodeNeighbor
                  : ''
              const pos = starCoords(star, isCompact)
              const flipLabel = isCompact
                ? pos.x > 62 || star.id === 'git'
                : Boolean(star.flip)
              return (
                <g
                  key={star.id}
                  className={`${styles.node} ${star.core ? styles.core : ''} ${stateClass}`}
                >
                  {star.core && (
                    <circle className={styles.ring} cx={pct(pos.x)} cy={pct(pos.y)} r={7} />
                  )}
                  <circle
                    className={styles.dot}
                    cx={pct(pos.x)}
                    cy={pct(pos.y)}
                    r={star.core ? 2.5 : 1.5}
                  />
                  <text
                    className={styles.label}
                    x={pct(pos.x)}
                    y={pct(pos.y)}
                    dx={flipLabel ? -12 : 12}
                    dy={4}
                    textAnchor={flipLabel ? 'end' : 'start'}
                  >
                    {star.label} <tspan className={styles.year}>{star.year}</tspan>
                  </text>
                </g>
              )
            })}
          </g>
        </svg>

        <div
          className={styles.hotspots}
          role="group"
          aria-label="Marcos do software livre na carta celeste"
        >
          {stars.map((star) => {
            const isActive = star.id === activeId
            const pos = starCoords(star, isCompact)
            return (
              <button
                key={star.id}
                type="button"
                className={styles.hotspot}
                style={{ left: pct(pos.x), top: pct(pos.y) }}
                aria-label={`${star.label}, ${star.year}`}
                aria-pressed={tapMode ? isActive : undefined}
                aria-describedby={
                  isActive ? (isCompact ? MOBILE_DETAIL_ID : TOOLTIP_ID) : undefined
                }
                onMouseEnter={() => {
                  if (!tapMode) setActiveId(star.id)
                }}
                onMouseLeave={() => {
                  if (!tapMode) {
                    setActiveId((prev) => (prev === star.id ? null : prev))
                  }
                }}
                onFocus={() => {
                  if (!tapMode) setActiveId(star.id)
                }}
                onBlur={() => {
                  if (!tapMode) {
                    setActiveId((prev) => (prev === star.id ? null : prev))
                  }
                }}
                onClick={() => {
                  if (tapMode) {
                    setActiveId((prev) => (prev === star.id ? null : star.id))
                  } else {
                    setActiveId(star.id)
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    setActiveId(null)
                  }
                }}
              />
            )
          })}
        </div>
      </div>

      {/* Desktop floating tooltip */}
      {active && !isCompact && (
        <div
          id={TOOLTIP_ID}
          role="tooltip"
          className={tooltipClass}
          style={{ '--x': pct(active.x), '--y': pct(active.y) } as CSSProperties}
        >
          <p className={styles.tooltipHead}>
            <strong>{active.label}</strong>
            <span className={styles.tooltipYear}>{active.year}</span>
          </p>
          <p className={styles.tooltipText}>{active.blurb}</p>
        </div>
      )}

      {/* Mobile inline detail card in normal flow below the constellation */}
      <div className={styles.mobileDetailWrap}>
        <div
          id={MOBILE_DETAIL_ID}
          className={styles.mobileDetail}
          aria-live="polite"
        >
          {active ? (
            <>
              <p className={styles.tooltipHead}>
                <strong>{active.label}</strong>
                <span className={styles.tooltipYear}>{active.year}</span>
              </p>
              <p className={styles.tooltipText}>{active.blurb}</p>
            </>
          ) : (
            <p className={styles.mobileHint}>Toque nos astros para explorar</p>
          )}
        </div>
      </div>
    </section>
  )
}
