import type { MarketSkill } from './api.ts'

export function marketSkillName(skill: MarketSkill): string {
  return skill.skillName ?? ''
}

export function marketDisplayName(skill: MarketSkill): string {
  const value = skill.skillNameCn ?? skill.displayName
  return value !== undefined && value.trim() !== '' ? value : marketSkillName(skill)
}

export function marketDescription(skill: MarketSkill): string {
  return (skill.descriptionCn ?? skill.description ?? '').trim()
}

export function marketVersions(skill: MarketSkill): string[] {
  const values = (skill.versions ?? []).map(entry => entry.version.trim()).filter(Boolean)
  const latest = skill.latestVersion ?? skill.version
  if (latest !== undefined && latest.trim() !== '') values.unshift(latest.trim())
  return [...new Set(values)]
}

export function marketKey(sourceId: string, skillName: string): string {
  return `${sourceId}:${skillName}`
}

export function isMovingVersion(version: string): boolean {
  return version === '' || version === 'latest'
}

export function appendMarketSkills(current: MarketSkill[], incoming: MarketSkill[]): MarketSkill[] {
  const seen = new Set(current.map(marketSkillName).filter(Boolean))
  return current.concat(incoming.filter(skill => {
    const name = marketSkillName(skill)
    if (name !== '' && seen.has(name)) return false
    if (name !== '') seen.add(name)
    return true
  }))
}

export function safeMarketError(body: unknown, fallback: string): string {
  const record = body !== null && typeof body === 'object' ? body as Record<string, unknown> : {}
  const raw = typeof record.error === 'string' ? record.error : fallback
  return raw
    .replace(/Bearer\s+[^\s,;]+/giu, 'Bearer [redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/gu, '[redacted]')
    .replace(/((?:api[-_ ]?)?token|authorization)\s*[:=]\s*[^\s,;]+/giu, '$1=[redacted]')
}

export function formatMarketBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function scalarFrontmatter(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.filter(item => typeof item === 'string').join(', ')
  return ''
}
