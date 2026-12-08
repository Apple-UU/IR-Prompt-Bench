import type { Parsed, RankItem, Theory } from './types'

export const parserVersion = '1.0.0'
export const fields = ['explanation', 'discrepancy', 'rationale'] as const
const numerals = '一 二 三 四 五 六 七 八 九 十 十一 十二'.split(' ')
const number = '(?:[0-9]+|十[一二]?|[一二三四五六七八九])'
const rankPattern = '第\\s*(' + number + ')\\s*(?:名|位)'
const listPattern = new RegExp('^(?:[-+*]\\s+)?(?:' + rankPattern + '\\s*[:.)、-]?\\s*|(' + number + ')\\s*[.)、:]\\s*)(.+)$')
const tableRank = new RegExp('^' + rankPattern + '$')
const headingPattern = /^(?:#{1,6}\s*|\s*)?(?:(?:[0-9]+|[一二三四五六七八九十]+)[.)、]\s*)?(?:(?:理论解释力|解释力|最终|综合|一致性|理论|排名与|从高到低的|十二种理论|12种理论|理论解释的)\s*)*(?:排序|排名|final ranking|ranking)(?:结果|列表|如下|及理由|与理由|[（(][^）)]*[）)])*\s*(?:[:：]\s*(.*))?$/i
const fieldNames = new Map<string, typeof fields[number]>([
  ['理论解释', 'explanation'], ['解释', 'explanation'], ['不符之处', 'discrepancy'],
  ['差异', 'discrepancy'], ['排序理由', 'rationale'], ['排名理由', 'rationale'], ['理由', 'rationale'],
])
const marker = String.fromCharCode(96).repeat(3)
const clean = (value: string) => value.normalize('NFKC').replace(/[\u200b\ufeff*_~\x60]/g, '').trim()
const normalized = (value: string) => clean(value).replace(/\s+/g, ' ').replace(/^[ \[\]()【】]+|[ \[\]()【】]+$/g, '').toLowerCase()
const noSpaces = (value: string) => value.replaceAll(' ', '')
const rankNumber = (value: string) => numerals.includes(value) ? numerals.indexOf(value) + 1 : /^[0-9]+$/.test(value) ? Number(value) : null

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('需要 JSON 对象。')
  return value as Record<string, unknown>
}

export function parsedResult(status: Parsed['status'], rankings: RankItem[] = [], diagnostics: string[] = []): Parsed {
  return { status, rankings, diagnostics: [...new Set(diagnostics)], parser_version: parserVersion }
}

export function validateRankings(rows: readonly Pick<RankItem, 'theory' | 'rank'>[], ids: string[]) {
  const errors = []
  const names = new Set(rows.map(row => row.theory))
  const ranks = new Set(rows.map(row => row.rank))
  if ([...names].some(name => !ids.includes(name))) errors.push('unknown_theory')
  if (names.size < rows.length) errors.push('duplicate_theory')
  if (ids.some(id => !names.has(id))) errors.push('missing_theory')
  if (ranks.size < rows.length) errors.push('duplicate_rank')
  if ([...ranks].some(rank => !Number.isInteger(rank) || rank < 1 || rank > ids.length)) errors.push('invalid_rank')
  if (ids.some((_, i) => !ranks.has(i + 1)) || ranks.size !== ids.length) errors.push('missing_rank')
  if (rows.length !== ids.length) errors.push('wrong_count')
  return errors
}

export function parseResponse(raw: string, theories: Theory[], blindMap: Readonly<Record<string, string>> | null, truncated = false): Parsed {
  if (truncated) return parsedResult('needs_review', [], ['truncated'])
  const ids = theories.map(t => t.id)
  const compact = (s: string) => s.replace(/[\s·•的]+/g, '')
  const aliases = new Map(theories.flatMap(t => [t.id, ...t.aliases].map(a => [normalized(a), t.id])))
  for (const t of theories) {
    for (const a of t.aliases) {
      const k = compact(normalized(a))
      if (!aliases.has(k)) aliases.set(k, t.id)
    }
  }
  const blind = new Map(Object.entries(blindMap ?? {}).map(([k, v]) => [noSpaces(normalized(k)), v]))
  const errors: string[] = []
  const details = new Map<string, Partial<RankItem>>()

  function resolve(label: string) {
    const rawClean = clean(label)
    const key = normalized(rawClean)
    if (key === '现实主义' || key === 'realism') {
      errors.push('ambiguous_theory')
      return
    }
    const combined = key.match(/^(理论\s*[a-l])\s*(?:[(:【]\s*)?([^):】]+)[)】]?$/)
    if (combined && blind.size) {
      const mapped = blind.get(noSpaces(combined[1]))
      if (aliases.get(normalized(combined[2])) !== mapped) {
        errors.push('blind_label_conflict')
        return
      }
      return mapped
    }
    let mapped = blind.size ? blind.get(noSpaces(key)) : aliases.get(key)
    if (!mapped && !blind.size) {
      const stripped = normalized(rawClean.replace(/\([^)]*\)|（[^）]*）/g, ''))
      mapped = aliases.get(stripped) ?? aliases.get(compact(stripped))
    }
    if (!mapped) errors.push('unknown_theory')
    return mapped
  }

  function row(label: string, rank: number, input: Record<string, unknown>): RankItem | undefined {
    const theory = resolve(label)
    if (!theory) return
    const field = (key: typeof fields[number]) => (typeof input[key] === 'string' ? input[key].trim() : '') || details.get(theory)?.[key] || ''
    const rationale = field('rationale')
    return { theory, rank, explanation: field('explanation'), discrepancy: field('discrepancy'), rationale, missing_rationale: !rationale }
  }

  function jsonRows(payload: unknown) {
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      const data = object(payload)
      if (data.ties === true) errors.push('tie')
      payload = data.rankings
    }
    if (!Array.isArray(payload)) {
      errors.push('invalid_json')
      return []
    }
    const rows: RankItem[] = []
    for (const value of payload) {
      const input = value && typeof value === 'object' && !Array.isArray(value) ? object(value) : {}
      if (typeof input.theory !== 'string' || ('label' in input && typeof input.label !== 'string')) {
        errors.push('invalid_item')
        continue
      }
      const rank = input.rank
      if (typeof rank !== 'number' || !Number.isInteger(rank) || rank < 1 || rank > ids.length) {
        errors.push('invalid_rank')
        continue
      }
      const label = typeof input.label === 'string' && blind.size ? input.label + '(' + input.theory + ')' : input.theory
      const item = row(label, rank, input)
      if (item) rows.push(item)
    }
    return rows
  }

  function textRows(section: string) {
    const ties = section.replace(/(?:无|没有|不分|不设|不含|不允许|不接受|不要有)\s*并列|并列为零|no ties?/gi, '')
    if (/并列|同列|\btied\b/i.test(ties) || /^\s*[^:\n=]+=\s*[^=\n]+$/m.test(ties)) errors.push('tie')
    const rows: RankItem[] = []
    for (const rawLine of section.split('\n')) {
      const line = rawLine.trim()
      const match = line.match(listPattern)
      let candidates: [number, string][]
      if (match) {
        candidates = [[rankNumber(match[1] ?? match[2])!, match[3]]]
      } else if (line.includes('|')) {
        const cells = line.replace(/^\||\|$/g, '').split('|').map(s => s.trim())
        const rank = rankNumber(cells[0].match(tableRank)?.[1] ?? cells[0])
        if (rank === null || cells.length < 2) continue
        candidates = [[rank, cells.slice(1, 3).join('：')]]
      } else {
        if (line.startsWith('>') || line.startsWith('＞')) continue
        const arrows = line.split(/\s*(?:→|＞|>|->)\s*/)
        if (arrows.length < 2 || arrows.some(part => !part.trim())) continue
        candidates = arrows.map((text, i) => [i + 1, text])
      }
      for (const [rank, rawCandidate] of candidates) {
        const candidate = rawCandidate.trim().replace(new RegExp('^' + rankPattern + '\\s*[:：.)、-]?\\s*'), '')
        const split = candidate.match(/^([^:：。—–()]*(?:\([^)]*\)[^:：。—–()]*)*?)\s*(?:[:：。]|—+|–+|\s+-\s+)\s*(.*)$/)
        const item = row(split?.[1] ?? candidate, rank, { rationale: split?.[2] ?? '' })
        if (item) rows.push(item)
      }
    }
    return rows
  }

  const stripped = raw.trim().replace(/^\ufeff/, '')
  const rawJson = /^[{\[]/.test(stripped)
  const fence = new RegExp(marker + '(?:json\\s*|\\s*(?=[{\\[]))([\\s\\S]*?)' + marker, 'gi')
  const blocks = [...stripped.matchAll(fence)].map(m => m[1])
  const jsonInputs = rawJson ? [stripped] : blocks
  if (stripped.toLowerCase().includes(marker + 'json') && !blocks.length) errors.push('truncated')
  const sections: string[][] = []
  let current: string[] | undefined
  let currentTheory: string | undefined
  for (const original of stripped.replace(fence, '').split('\n')) {
    const line = clean(original)
    const heading = line.match(headingPattern)
    if (heading) {
      current = []
      sections.push(current)
      if (heading[1]) current.push(heading[1])
    } else if (line.startsWith('#')) {
      current = undefined
    } else if (current) {
      current.push(line)
    }
    if (sections.length === 0) {
      const [label, ...rest] = line.replace(/^(?:#+\s*|(?:[0-9]+|[一二三四五六七八九十]+)[.)、]\s*)+/, '').split(':')
      const description = rest.join(':').trim()
      const key = normalized(label)
      const theory = blind.size ? blind.get(noSpaces(key)) : aliases.get(key)
      if (theory) {
        currentTheory = theory
        if (!details.has(theory)) details.set(theory, {})
        if (description) details.get(theory)!.explanation = description
      } else {
        const field = fieldNames.get(label)
        if (currentTheory && field && description) details.get(currentTheory)![field] = description
      }
    }
  }
  const candidates: RankItem[][] = []
  for (const value of jsonInputs) {
    try {
      candidates.push(jsonRows(JSON.parse(value)))
    } catch {
      errors.push('invalid_json')
    }
  }
  if (!rawJson) {
    for (const section of sections) {
      const rows = textRows(section.join('\n'))
      if (rows.length || !jsonInputs.length) candidates.push(rows)
    }
  }
  if (!candidates.length) return parsedResult('needs_review', [], errors.length ? errors : ['no_ranking_section'])
  const primary = candidates[0]
  const signature = (rows: RankItem[]) => JSON.stringify(rows.map(r => r.theory + ':' + r.rank).sort())
  for (const rows of candidates) {
    errors.push(...validateRankings(rows, ids))
    if (signature(rows) !== signature(primary)) errors.push('conflicting_rankings')
  }
  return parsedResult(errors.length ? 'needs_review' : 'valid', primary.sort((a, b) => a.rank - b.rank), errors)
}
