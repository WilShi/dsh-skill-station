import React, { useMemo, type JSX, type ReactNode } from 'react'

type Block =
  | { type: 'heading'; level: number; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'code'; language: string; text: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'quote'; text: string }
  | { type: 'table'; head: string[]; rows: string[][] }
  | { type: 'rule' }

function isSpecial(lines: string[], index: number): boolean {
  const line = lines[index] ?? ''
  const trimmed = line.trim()
  return trimmed === '' || trimmed.startsWith('```') || /^#{1,6}\s/.test(trimmed) || /^>\s?/.test(trimmed) ||
    /^[-*+]\s+/.test(trimmed) || /^\d+[.)]\s+/.test(trimmed) || /^[-*:_|\s]+$/.test(trimmed) || trimmed.startsWith('|')
}

function cells(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())
}

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    const trimmed = line.trim()
    if (trimmed === '') { index += 1; continue }
    if (trimmed.startsWith('```')) {
      const language = trimmed.slice(3).trim()
      const body: string[] = []
      index += 1
      while (index < lines.length && !(lines[index] ?? '').trim().startsWith('```')) {
        body.push(lines[index] ?? '')
        index += 1
      }
      if (index < lines.length) index += 1
      blocks.push({ type: 'code', language, text: body.join('\n') })
      continue
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(trimmed)
    if (heading !== null) {
      blocks.push({ type: 'heading', level: heading[1]!.length, text: heading[2]! })
      index += 1
      continue
    }
    if (/^[-*_]{3,}$/.test(trimmed)) {
      blocks.push({ type: 'rule' })
      index += 1
      continue
    }
    if (trimmed.startsWith('|') && /^\|?\s*:?-{2,}/.test((lines[index + 1] ?? '').trim())) {
      const head = cells(trimmed)
      index += 2
      const rows: string[][] = []
      while (index < lines.length && (lines[index] ?? '').trim().startsWith('|')) {
        rows.push(cells(lines[index] ?? ''))
        index += 1
      }
      blocks.push({ type: 'table', head, rows })
      continue
    }
    if (/^>\s?/.test(trimmed)) {
      const body: string[] = []
      while (index < lines.length && /^>\s?/.test((lines[index] ?? '').trim())) {
        body.push((lines[index] ?? '').trim().replace(/^>\s?/, ''))
        index += 1
      }
      blocks.push({ type: 'quote', text: body.join(' ') })
      continue
    }
    const unordered = /^[-*+]\s+/.test(trimmed)
    const ordered = /^\d+[.)]\s+/.test(trimmed)
    if (unordered || ordered) {
      const items: string[] = []
      const pattern = ordered ? /^\d+[.)]\s+/ : /^[-*+]\s+/
      while (index < lines.length && pattern.test((lines[index] ?? '').trim())) {
        items.push((lines[index] ?? '').trim().replace(pattern, ''))
        index += 1
      }
      blocks.push({ type: 'list', ordered, items })
      continue
    }
    const paragraph: string[] = [trimmed]
    index += 1
    while (index < lines.length && !isSpecial(lines, index)) {
      paragraph.push((lines[index] ?? '').trim())
      index += 1
    }
    blocks.push({ type: 'paragraph', text: paragraph.join(' ') })
  }
  return blocks
}

function safeLink(value: string): string | null {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'mailto:' ? url.href : null
  } catch {
    return null
  }
}

function inline(text: string): ReactNode[] {
  const parts = text.split(/(!?\[[^\]]+\]\([^)\s]+\)|\*\*[^*]+\*\*|`[^`]+)/g)
  return parts.map((part, index) => {
    if (part === '') return null
    const image = /^!\[([^\]]*)\]\(([^)\s]+)\)$/.exec(part)
    if (image !== null) {
      const href = safeLink(image[2]!)
      return href === null ? <span key={index}>{image[1]}</span> : <a key={index} href={href} target="_blank" rel="noreferrer noopener">{image[1] || 'Image'} ↗</a>
    }
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part)
    if (link !== null) {
      const href = safeLink(link[2]!)
      return href === null ? <span key={index}>{link[1]}</span> : <a key={index} href={href} target="_blank" rel="noreferrer noopener">{link[1]}</a>
    }
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>
    if (part.startsWith('`') && part.endsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>
    return part
  })
}

/** Small, safe Markdown renderer for untrusted market documentation. */
export function MarkdownView({ markdown }: { markdown: string }): JSX.Element {
  const blocks = useMemo(() => parseBlocks(markdown), [markdown])
  return <div className="ss_markdown">{blocks.map((block, index) => {
    if (block.type === 'heading') {
      const Tag = block.level <= 2 ? 'h2' : block.level === 3 ? 'h3' : 'h4'
      return <Tag key={index}>{inline(block.text)}</Tag>
    }
    if (block.type === 'code') return <div className="ss_mdCodeWrap" key={index}>{block.language !== '' ? <span className="ss_mdLanguage">{block.language}</span> : null}<pre>{block.text}</pre></div>
    if (block.type === 'list') {
      const Tag = block.ordered ? 'ol' : 'ul'
      return <Tag key={index}>{block.items.map((item, itemIndex) => <li key={itemIndex}>{inline(item)}</li>)}</Tag>
    }
    if (block.type === 'quote') return <blockquote key={index}>{inline(block.text)}</blockquote>
    if (block.type === 'table') return <div className="ss_mdTableWrap" key={index}><table><thead><tr>{block.head.map((cell, cellIndex) => <th key={cellIndex}>{inline(cell)}</th>)}</tr></thead><tbody>{block.rows.map((row, rowIndex) => <tr key={rowIndex}>{block.head.map((_, cellIndex) => <td key={cellIndex}>{inline(row[cellIndex] ?? '')}</td>)}</tr>)}</tbody></table></div>
    if (block.type === 'rule') return <hr key={index}/>
    return <p key={index}>{inline(block.text)}</p>
  })}</div>
}
