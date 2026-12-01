'use client'

import type { ReactNode } from 'react'
import { plainTextToLexical } from '@/lib/blog-submission'

type LexicalNode = {
  type?: string
  text?: string
  format?: number | string
  tag?: string
  url?: string
  fields?: { url?: string }
  value?: string | number | { id?: string | number; url?: string; alt?: string }
  children?: LexicalNode[]
}

const IMAGE_TOKEN_RE = /!\[([^\]]*)\]\(cms-media:([^|)\s]+)(?:\|([^)\s]+))?\)/g

function extractInlineImageMap(bodyText: string): Map<string, { alt: string; url?: string }> {
  const map = new Map<string, { alt: string; url?: string }>()
  for (const match of bodyText.matchAll(IMAGE_TOKEN_RE)) {
    const [, alt = '', id = '', url] = match
    if (id) map.set(id, { alt, url })
  }
  return map
}

function renderInline(nodes: LexicalNode[] | undefined, keyPrefix: string): ReactNode[] {
  if (!Array.isArray(nodes)) return []
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`
    if (node.type === 'text') {
      const bitmask = typeof node.format === 'number' ? node.format : 0
      let content: ReactNode = node.text ?? ''
      if (bitmask & 16) content = <code key={`${key}-c`}>{content}</code>
      if (bitmask & 2) content = <em key={`${key}-i`}>{content}</em>
      if (bitmask & 1) content = <strong key={`${key}-b`}>{content}</strong>
      return <span key={key}>{content}</span>
    }
    if (node.type === 'link') {
      const href = node.fields?.url || node.url || '#'
      return (
        <a key={key} href={href} target="_blank" rel="noopener noreferrer">
          {renderInline(node.children, key)}
        </a>
      )
    }
    if (node.children) {
      return <span key={key}>{renderInline(node.children, key)}</span>
    }
    return null
  })
}

export function MarkdownPreview({ bodyText }: { bodyText: string }) {
  const trimmed = bodyText.trim()
  if (!trimmed) {
    return (
      <p className="py-8 text-center text-sm text-[var(--muted)]">
        Nada para pré-visualizar ainda. Escreva no editor ao lado ou use a barra de formatação.
      </p>
    )
  }

  const lexical = plainTextToLexical(trimmed) as {
    root?: { children?: LexicalNode[] }
  }
  const blocks = lexical.root?.children ?? []
  const inlineImages = extractInlineImageMap(trimmed)

  return (
    <div className="article-body text-[var(--ink)] [&>:first-child]:mt-0 [&>:last-child]:mb-0">
      {blocks.map((node, index) => {
        const key = `block-${index}`
        if (node.type === 'heading') {
          if (node.tag === 'h1') {
            return <h1 key={key}>{renderInline(node.children, key)}</h1>
          }
          if (node.tag === 'h3') {
            return <h3 key={key}>{renderInline(node.children, key)}</h3>
          }
          return <h2 key={key}>{renderInline(node.children, key)}</h2>
        }
        if (node.type === 'quote') {
          return (
            <blockquote key={key} className="my-4 italic">
              {renderInline(node.children, key)}
            </blockquote>
          )
        }
        if (node.type === 'list') {
          const items = (node.children ?? []).map((item, itemIdx) => (
            <li key={`${key}-li-${itemIdx}`}>
              {renderInline(item.children, `${key}-li-${itemIdx}`)}
            </li>
          ))
          return node.tag === 'ol' ? <ol key={key}>{items}</ol> : <ul key={key}>{items}</ul>
        }
        if (node.type === 'upload') {
          const rawId =
            typeof node.value === 'object' && node.value !== null
              ? String(node.value.id ?? '')
              : String(node.value ?? '')
          const meta = inlineImages.get(rawId)
          if (meta?.url) {
            return (
              <figure key={key}>
                <img
                  src={meta.url}
                  alt={meta.alt || 'Imagem anexada'}
                  className="max-h-72 rounded-md border border-[var(--line)] object-contain"
                />
                {meta.alt && <figcaption>{meta.alt}</figcaption>}
              </figure>
            )
          }
          return (
            <div
              key={key}
              className="rounded-md border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--muted)]"
            >
              Imagem anexada (ID {rawId || '?'})
            </div>
          )
        }
        return <p key={key}>{renderInline(node.children, key)}</p>
      })}
    </div>
  )
}
