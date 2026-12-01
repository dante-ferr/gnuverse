import type { SerializedEditorState } from '@payloadcms/richtext-lexical/lexical'
import { categoryNames, type ArticleReference } from './article-meta.ts'

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

// Keep below Vercel's 4.5 MB serverless body limit including multipart overhead.
export const MAX_MEDIA_UPLOAD_BYTES = 4 * 1024 * 1024

export const ALLOWED_MEDIA_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const

export function validateMediaUploadFile(file: {
  size: number
  type?: string
}): { ok: true } | { ok: false; error: string } {
  const mime = (file.type ?? '').trim().toLowerCase()
  if (
    mime &&
    !(ALLOWED_MEDIA_MIME_TYPES as readonly string[]).includes(mime)
  ) {
    return {
      ok: false,
      error: 'Formato de imagem não suportado. Use JPEG, PNG ou WebP.',
    }
  }
  if (file.size > MAX_MEDIA_UPLOAD_BYTES) {
    const sizeMb = (file.size / (1024 * 1024)).toFixed(1).replace('.', ',')
    return {
      ok: false,
      error: `A imagem selecionada tem ${sizeMb} MB e ultrapassa o limite de 4 MB. Comprima ou escolha uma imagem menor.`,
    }
  }
  return { ok: true }
}

export type ReviewStatus =
  | 'draft'
  | 'in_review'
  | 'changes_requested'
  | 'approved'

export const REVIEW_STATUS_LABELS: Record<ReviewStatus, string> = {
  draft: 'Rascunho',
  in_review: 'Em revisão',
  changes_requested: 'Ajustes solicitados',
  approved: 'Aprovado',
}

export type SubmissionMedia = {
  id: string | number
  url?: string
  alt?: string
  credit?: string
}

export type SubmissionArticle = {
  id: string | number
  title: string
  slug: string
  summary: string
  author: string
  category?: string
  cover?: string | number | SubmissionMedia | null
  hashtags?: Array<{ tag?: string } | string>
  body?: unknown
  references?: ArticleReference[]
  _status?: 'draft' | 'published'
  reviewStatus?: ReviewStatus
  reviewNotes?: string | null
  updatedAt?: string
}

const MAX_HASHTAGS = 10

/**
 * Converte texto livre de hashtags (separadas por vírgula ou espaço) em uma
 * lista normalizada, única e limitada a 10 itens.
 */
export function parseHashtagsInput(input: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  const tokens = input.split(/[\s,]+/)

  for (const raw of tokens) {
    const cleaned = raw
      .trim()
      .replace(/^#+/, '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '')

    if (!cleaned || seen.has(cleaned)) continue
    seen.add(cleaned)
    result.push(cleaned)
    if (result.length >= MAX_HASHTAGS) break
  }

  return result
}

/**
 * Formata uma lista de hashtags do CMS ou formulário para edição em texto.
 */
export function formatHashtagsInput(
  tags?: Array<{ tag?: string } | string>,
): string {
  if (!Array.isArray(tags) || tags.length === 0) return ''
  const raw = tags
    .map((item) => (typeof item === 'string' ? item : item?.tag ?? ''))
    .join(' ')
  return parseHashtagsInput(raw)
    .map((tag) => `#${tag}`)
    .join(', ')
}

export function slugifyTitle(title: string): string {
  return title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function makeTextNode(text: string, format = 0) {
  return {
    type: 'text',
    version: 1,
    text,
    format,
    detail: 0,
    mode: 'normal',
    style: '',
  }
}

function parseInlineNodes(text: string): Array<Record<string, unknown>> {
  const nodes: Array<Record<string, unknown>> = []
  const tokenPattern =
    /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\[[^\]\n]+\]\((?:https?:\/\/|mailto:|\/|#)[^\s)]+\))/g
  let lastIndex = 0

  for (const match of text.matchAll(tokenPattern)) {
    const index = match.index ?? 0
    if (index > lastIndex) {
      nodes.push(makeTextNode(text.slice(lastIndex, index), 0))
    }
    const token = match[0]
    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(makeTextNode(token.slice(2, -2), 1))
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(makeTextNode(token.slice(1, -1), 2))
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(makeTextNode(token.slice(1, -1), 16))
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]\n]+)\]\(([^)\s]+)\)$/.exec(token)
      if (linkMatch) {
        nodes.push({
          type: 'link',
          version: 3,
          direction: 'ltr',
          format: '',
          indent: 0,
          fields: {
            linkType: 'custom',
            newTab: linkMatch[2].startsWith('http'),
            url: linkMatch[2],
          },
          children: [makeTextNode(linkMatch[1], 0)],
        })
      } else {
        nodes.push(makeTextNode(token, 0))
      }
    }
    lastIndex = index + token.length
  }

  if (lastIndex < text.length) {
    nodes.push(makeTextNode(text.slice(lastIndex), 0))
  }
  return nodes.length > 0 ? nodes : [makeTextNode(text, 0)]
}

function makeParagraphNode(text: string) {
  return {
    type: 'paragraph',
    version: 1,
    format: '',
    indent: 0,
    direction: 'ltr',
    children: parseInlineNodes(text),
    textFormat: 0,
    textStyle: '',
  }
}

const INLINE_MEDIA_TOKEN_RE = /!\[([^\]]*)\]\(cms-media:([^)\s]+)\)/g

function parseMediaToken(line: string): Record<string, unknown> | null {
  const match = /^!\[([^\]]*)\]\(cms-media:([^)\s]+)\)$/.exec(line.trim())
  if (!match) return null
  const [, , payload] = match
  const [rawId] = payload.split('|')
  const numericId = Number(rawId)
  const value = Number.isInteger(numericId) && String(numericId) === rawId ? numericId : rawId
  return {
    type: 'upload',
    version: 3,
    format: '',
    id: `media-${rawId}`,
    fields: null,
    relationTo: 'media',
    value,
  }
}

function splitLineAroundMedia(line: string): Array<
  | { kind: 'text'; value: string }
  | { kind: 'upload'; node: Record<string, unknown> }
> {
  const segments: Array<
    | { kind: 'text'; value: string }
    | { kind: 'upload'; node: Record<string, unknown> }
  > = []
  let cursor = 0
  for (const match of line.matchAll(INLINE_MEDIA_TOKEN_RE)) {
    const start = match.index ?? 0
    const before = line.slice(cursor, start).trim()
    if (before) segments.push({ kind: 'text', value: before })
    const uploadNode = parseMediaToken(match[0])
    if (uploadNode) segments.push({ kind: 'upload', node: uploadNode })
    cursor = start + match[0].length
  }
  const rest = line.slice(cursor).trim()
  if (rest) segments.push({ kind: 'text', value: rest })
  return segments
}

/**
 * Converte texto com formatação (Markdown simples + imagens anexadas) em
 * estrutura Lexical esperada pelo Payload CMS.
 */
export function plainTextToLexical(text: string): SerializedEditorState {
  const rawLines = text.split(/\r?\n/)
  const children: Array<Record<string, unknown>> = []
  let paragraphLines: string[] = []

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return
    children.push(makeParagraphNode(paragraphLines.join(' ')))
    paragraphLines = []
  }

  let i = 0
  while (i < rawLines.length) {
    const trimmed = rawLines[i].trim()
    if (!trimmed) {
      flushParagraph()
      i += 1
      continue
    }

    // Standalone or inline cms-media token(s) on this line.
    if (trimmed.includes('](cms-media:')) {
      const segments = splitLineAroundMedia(trimmed)
      if (segments.some((seg) => seg.kind === 'upload')) {
        for (const seg of segments) {
          if (seg.kind === 'upload') {
            flushParagraph()
            children.push(seg.node)
          } else {
            paragraphLines.push(seg.value)
          }
        }
        flushParagraph()
        i += 1
        continue
      }
    }

    // Headings (#, ##, ###)
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed)
    if (headingMatch) {
      flushParagraph()
      const level = headingMatch[1].length
      const tag = level === 1 ? 'h1' : level === 2 ? 'h2' : 'h3'
      children.push({
        type: 'heading',
        version: 1,
        tag,
        format: '',
        indent: 0,
        direction: 'ltr',
        children: parseInlineNodes(headingMatch[2].trim()),
      })
      i += 1
      continue
    }

    // Blockquote (one or more consecutive lines starting with >)
    if (/^>\s?/.test(trimmed)) {
      flushParagraph()
      const quoteLines: string[] = []
      while (i < rawLines.length && /^>\s?/.test(rawLines[i].trim())) {
        quoteLines.push(rawLines[i].trim().replace(/^>\s?/, '').trim())
        i += 1
      }
      const quoteText = quoteLines.filter(Boolean).join(' ')
      if (quoteText) {
        children.push({
          type: 'quote',
          version: 1,
          format: '',
          indent: 0,
          direction: 'ltr',
          children: parseInlineNodes(quoteText),
        })
      }
      continue
    }

    // Unordered list (one or more consecutive lines starting with - or *)
    if (/^[-*]\s+/.test(trimmed)) {
      flushParagraph()
      const listItems: string[] = []
      while (i < rawLines.length && /^[-*]\s+/.test(rawLines[i].trim())) {
        listItems.push(rawLines[i].trim().replace(/^[-*]\s+/, '').trim())
        i += 1
      }
      children.push({
        type: 'list',
        version: 1,
        listType: 'bullet',
        tag: 'ul',
        start: 1,
        format: '',
        indent: 0,
        direction: 'ltr',
        children: listItems.map((item, index) => ({
          type: 'listitem',
          version: 1,
          value: index + 1,
          format: '',
          indent: 0,
          direction: 'ltr',
          children: parseInlineNodes(item),
        })),
      })
      continue
    }

    // Ordered list (one or more consecutive lines starting with 1., 2., ...)
    if (/^\d+\.\s+/.test(trimmed)) {
      flushParagraph()
      const listItems: string[] = []
      while (i < rawLines.length && /^\d+\.\s+/.test(rawLines[i].trim())) {
        listItems.push(rawLines[i].trim().replace(/^\d+\.\s+/, '').trim())
        i += 1
      }
      children.push({
        type: 'list',
        version: 1,
        listType: 'number',
        tag: 'ol',
        start: 1,
        format: '',
        indent: 0,
        direction: 'ltr',
        children: listItems.map((item, index) => ({
          type: 'listitem',
          version: 1,
          value: index + 1,
          format: '',
          indent: 0,
          direction: 'ltr',
          children: parseInlineNodes(item),
        })),
      })
      continue
    }

    paragraphLines.push(trimmed)
    i += 1
  }

  flushParagraph()

  return {
    root: {
      type: 'root',
      version: 1,
      format: '',
      indent: 0,
      direction: 'ltr',
      children,
    },
  } as unknown as SerializedEditorState
}

function extractInlineText(node: unknown): string {
  if (!node || typeof node !== 'object') return ''
  const record = node as Record<string, unknown>
  if (record.type === 'linebreak') return '\n'
  if (typeof record.text === 'string') {
    const format = typeof record.format === 'number' ? record.format : 0
    let text = record.text
    if (format & 16) text = `\`${text}\``
    if (format & 1) text = `**${text}**`
    else if (format & 2) text = `*${text}*`
    return text
  }
  if (record.type === 'link' || record.type === 'autolink') {
    const fields = record.fields as Record<string, unknown> | undefined
    const url = typeof fields?.url === 'string' ? fields.url : ''
    const label = Array.isArray(record.children)
      ? record.children.map(extractInlineText).join('')
      : url
    return url ? `[${label}](${url})` : label
  }
  if (!Array.isArray(record.children)) return ''
  return record.children.map(extractInlineText).join('')
}

function extractNodeText(node: unknown): string {
  if (!node || typeof node !== 'object') return ''
  const record = node as Record<string, unknown>
  if (record.type === 'upload' && record.relationTo === 'media') {
    const value = record.value as Record<string, unknown> | string | number | undefined
    if (value && typeof value === 'object') {
      const id = String(value.id ?? '')
      const alt = typeof value.alt === 'string' ? value.alt : 'Imagem'
      const url = typeof value.url === 'string' ? value.url : ''
      return id ? `![${alt}](cms-media:${id}${url ? `|${url}` : ''})` : ''
    }
    return value ? `![Imagem](cms-media:${value})` : ''
  }
  if (record.type === 'heading') {
    const prefix =
      record.tag === 'h1' ? '# ' : record.tag === 'h3' ? '### ' : '## '
    const text = Array.isArray(record.children)
      ? record.children.map(extractInlineText).join('').trim()
      : ''
    return text ? `${prefix}${text}` : ''
  }
  if (record.type === 'quote') {
    const text = Array.isArray(record.children)
      ? record.children.map(extractInlineText).join('').trim()
      : ''
    return text ? `> ${text}` : ''
  }
  if (record.type === 'list' && Array.isArray(record.children)) {
    const ordered = record.listType === 'number' || record.tag === 'ol'
    return record.children
      .map((item, index) => {
        const text = extractInlineText(item).trim()
        return text ? `${ordered ? `${index + 1}.` : '-'} ${text}` : ''
      })
      .filter(Boolean)
      .join('\n')
  }
  return extractInlineText(record)
}

export function lexicalToPlainText(body: unknown): string {
  if (!body || typeof body !== 'object') return ''
  const root = (body as { root?: { children?: unknown[] } }).root
  if (!root || !Array.isArray(root.children)) return ''
  return root.children
    .map((child) => extractNodeText(child).trim())
    .filter(Boolean)
    .join('\n\n')
}

export function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

export function canAuthorEditSubmission(
  doc: Pick<SubmissionArticle, '_status' | 'reviewStatus'>,
): boolean {
  if (doc._status === 'published') return false
  return (
    !doc.reviewStatus ||
    doc.reviewStatus === 'draft' ||
    doc.reviewStatus === 'changes_requested'
  )
}

export type SubmissionFormValues = {
  title: string
  slug: string
  summary: string
  author: string
  category?: string
  hashtags: string[]
  bodyText: string
  references: ArticleReference[]
}

export type ValidatedSubmission = {
  title: string
  slug: string
  summary: string
  author: string
  category: string
  hashtags: string[]
  body: SerializedEditorState
  references: ArticleReference[]
}

export function validateSubmissionInput(
  input: SubmissionFormValues,
): { ok: true; data: ValidatedSubmission } | { ok: false; error: string } {
  const title = input.title.trim()
  const slug = input.slug.trim()
  const summary = input.summary.trim()
  const author = input.author.trim()
  const rawCategory = (input.category ?? '').trim()
  const category = rawCategory && Object.hasOwn(categoryNames, rawCategory) ? rawCategory : 'reflexoes'

  if (!title) return { ok: false, error: 'Informe o título do artigo.' }
  if (!slug || !SLUG_PATTERN.test(slug)) {
    return {
      ok: false,
      error:
        'O slug deve usar apenas letras minúsculas, números e hífens entre palavras (ex.: software-livre-na-escola).',
    }
  }
  if (!summary) return { ok: false, error: 'Informe o resumo do artigo.' }
  if (summary.length > 300) {
    return { ok: false, error: 'O resumo pode ter no máximo 300 caracteres.' }
  }
  if (!author) return { ok: false, error: 'Não foi possível identificar a autoria da conta.' }

  const body = plainTextToLexical(input.bodyText)
  if (body.root.children.length === 0) {
    return { ok: false, error: 'Escreva ao menos um parágrafo no texto.' }
  }

  const references: ArticleReference[] = []
  for (const row of input.references) {
    const label = row.label.trim()
    const url = row.url.trim()
    if (!label && !url) continue
    if (!label || !url) {
      return {
        ok: false,
        error: 'Preencha título e link para cada referência adicionada.',
      }
    }
    if (!isValidHttpUrl(url)) {
      return {
        ok: false,
        error: `Link inválido nas referências: ${url}. Use HTTP ou HTTPS.`,
      }
    }
    references.push({ label, url })
  }

  const hashtags = parseHashtagsInput(
    Array.isArray(input.hashtags) ? input.hashtags.join(' ') : '',
  )

  return {
    ok: true,
    data: { title, slug, summary, author, category, hashtags, body, references },
  }
}

export function extractCmsErrorMessage(payload: unknown, status: number): string {
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>
    if (Array.isArray(record.errors) && record.errors.length > 0) {
      const first = record.errors[0] as Record<string, unknown> | undefined
      const nested = (first?.data as Record<string, unknown> | undefined)?.errors
      if (Array.isArray(nested) && nested.length > 0) {
        const firstNested = nested[0] as Record<string, unknown> | undefined
        if (typeof firstNested?.message === 'string' && firstNested.message.trim()) {
          return firstNested.message
        }
      }
      if (typeof first?.message === 'string' && first.message.trim()) {
        return first.message
      }
    }
    if (typeof record.message === 'string' && record.message.trim()) {
      return record.message
    }
    if (typeof record.error === 'string' && record.error.trim()) {
      return record.error
    }
  }
  if (status === 401) return 'E-mail, apelido ou senha inválidos, ou sessão expirada.'
  if (status === 403) return 'Você não tem permissão para realizar esta ação.'
  if (status === 404) return 'Artigo ou recurso não encontrado no CMS.'
  if (status >= 500) {
    return 'O servidor do CMS encontrou um erro interno. Tente novamente em instantes.'
  }
  return `Não foi possível concluir a requisição (HTTP ${status}).`
}

export function formatRequestFailure(cause: unknown): string {
  if (cause instanceof Error) {
    if (cause.name === 'TimeoutError' || cause.name === 'AbortError') {
      return 'A solicitação demorou mais que o esperado. Tente novamente em instantes.'
    }
    if (cause instanceof TypeError) {
      return 'Não foi possível concluir a conexão no momento. Aguarde alguns segundos e tente novamente.'
    }
    return cause.message
  }
  return 'Erro inesperado ao enviar a solicitação.'
}
