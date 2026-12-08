import { parseResponse } from './parser'
import { battleStats } from './stats'
import type {
  BenchmarkRuns,
  BenchmarkVariantData,
  CasePanelStats,
  Domain,
  ModelCaseRankItem,
  ModelRunSummary,
  PromptVariantKey,
  RankItem,
} from './types'

const PALETTE = [
  '#10a37f',
  '#d97706',
  '#2563eb',
  '#7c3aed',
  '#0891b2',
  '#e11d48',
  '#4f46e5',
  '#059669',
  '#ca8a04',
  '#9333ea',
]

export const VARIANT_META: Record<PromptVariantKey, { label: string; case_framing: 'project_neutral' | 'paper_original' }> = {
  neutral: { label: '简化案例提示词', case_framing: 'project_neutral' },
  original: { label: '原文案例提示词', case_framing: 'paper_original' },
}

const DIAG_LABELS: Record<string, string> = {
  no_ranking_section: '未识别到明确排序段（请在回答末尾保留「## 最终排序」及 1–12 列表）',
  ambiguous_theory: '存在模糊的「现实主义」表述，请写明具体流派（古典/结构/进攻/道义现实主义）',
  unknown_theory: '包含无法识别的理论名称',
  duplicate_theory: '同一理论重复出现',
  missing_theory: '缺少部分理论（须含全部 12 种）',
  duplicate_rank: '存在重复名次',
  missing_rank: '名次不完整（须为 1–12 整数）',
  invalid_rank: '名次须为 1–12 的整数',
  wrong_count: '条目数量不等于 12',
  tie: '检测到并列名次，须为严格 1–12 无并列排序',
  conflicting_rankings: '检测到多份互相冲突的排序列表',
}

function slugifyModelId(name: string): string {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  if (slug) return slug
  let hash = 0
  for (let i = 0; i < name.length; i++) hash = ((hash << 5) - hash + name.charCodeAt(i)) | 0
  return 'model-' + Math.abs(hash)
}

function avgRanks(values: Record<string, number>, ids: string[]): Record<string, number> {
  const items = ids.map(id => [id, values[id]] as const).sort((a, b) => a[1] - b[1])
  const ranks: Record<string, number> = {}
  let i = 0
  while (i < items.length) {
    let j = i
    while (j + 1 < items.length && items[j + 1][1] === items[i][1]) j++
    const avg = (i + 1 + j + 1) / 2
    for (let k = i; k <= j; k++) ranks[items[k][0]] = avg
    i = j + 1
  }
  return ranks
}

export function spearmanMap(a: Record<string, number>, b: Record<string, number>, ids: string[]): number {
  const ra = avgRanks(a, ids)
  const rb = avgRanks(b, ids)
  const xa = ids.map(id => ra[id])
  const xb = ids.map(id => rb[id])
  const ma = xa.reduce((s, v) => s + v, 0) / xa.length
  const mb = xb.reduce((s, v) => s + v, 0) / xb.length
  let num = 0
  let da = 0
  let db = 0
  for (let i = 0; i < ids.length; i++) {
    const x = xa[i] - ma
    const y = xb[i] - mb
    num += x * y
    da += x * x
    db += y * y
  }
  const den = Math.sqrt(da * db)
  return den ? Number((num / den).toFixed(3)) : 0
}

function toRankItems(rows: ModelCaseRankItem[]): RankItem[] {
  return rows.map(r => ({
    theory: r.theory,
    rank: r.rank,
    explanation: '',
    discrepancy: '',
    rationale: r.rationale,
    missing_rationale: !r.rationale,
  }))
}

export function emptyVariantData(variant: PromptVariantKey): BenchmarkVariantData {
  const meta = VARIANT_META[variant]
  return {
    label: meta.label,
    updated_at: null,
    condition: {
      prompt_mode: 'paper_exact',
      case_framing: meta.case_framing,
      output_format: 'free_text',
    },
    evaluated_cases: [],
    paper_subset_means: {},
    ensemble_means: {},
    overall_pairwise_spearman: {},
    case_stats: {},
    models: [],
  }
}

export function getVariantData(runs: BenchmarkRuns, variant: PromptVariantKey): BenchmarkVariantData {
  const found = runs.variants?.[variant]
  if (found) return found
  if (variant === 'neutral') {
    return {
      label: VARIANT_META.neutral.label,
      updated_at: runs.updated_at,
      condition: runs.condition,
      evaluated_cases: runs.evaluated_cases,
      paper_subset_means: runs.paper_subset_means,
      ensemble_means: runs.ensemble_means,
      overall_pairwise_spearman: runs.overall_pairwise_spearman,
      case_stats: runs.case_stats,
      models: runs.models,
    }
  }
  return emptyVariantData(variant)
}

export function recomputeVariantData(
  data: BenchmarkVariantData,
  domain: Domain,
  variant: PromptVariantKey = 'neutral',
  dateStr?: string,
): BenchmarkVariantData {
  const { theories, cases, baseline } = domain
  const ids = theories.map(t => t.id)
  const orderIndex = new Map(theories.map(t => [t.id, t.prompt_order_index]))
  const caseOrder = new Map(cases.map((c, i) => [c.id, i]))
  const meta = VARIANT_META[variant]

  const allCases = [...new Set(data.models.flatMap(m => Object.keys(m.by_case)))].sort(
    (a, b) => (caseOrder.get(a) ?? 999) - (caseOrder.get(b) ?? 999),
  )

  const paperCaseScore = (cid: string, tid: string) =>
    (cid.startsWith('A') ? baseline.table_1 : baseline.table_2).rows[tid].cases[cid]

  const paperSubsetMeans: Record<string, number> = {}
  if (allCases.length) {
    for (const tid of ids) {
      const mean = allCases.reduce((s, cid) => s + paperCaseScore(cid, tid), 0) / allCases.length
      paperSubsetMeans[tid] = Number(mean.toFixed(2))
    }
  }

  const today = dateStr ?? new Date().toISOString().slice(0, 10)
  const rebuiltModels: ModelRunSummary[] = []
  for (const [idx, m] of data.models.entries()) {
    const covered = Object.keys(m.by_case).sort(
      (a, b) => (caseOrder.get(a) ?? 999) - (caseOrder.get(b) ?? 999),
    )
    if (!covered.length) continue
    const theoryMeans: Record<string, number> = {}
    const modelPaperMeans: Record<string, number> = {}
    for (const tid of ids) {
      const sum = covered.reduce((s, cid) => s + m.by_case[cid].find(r => r.theory === tid)!.rank, 0)
      theoryMeans[tid] = Number((sum / covered.length).toFixed(2))
      const pSum = covered.reduce((s, cid) => s + paperCaseScore(cid, tid), 0)
      modelPaperMeans[tid] = Number((pSum / covered.length).toFixed(2))
    }
    const top1Overall = ids.slice().sort(
      (a, b) => theoryMeans[a] - theoryMeans[b] || (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0),
    )[0]
    const caseTop1s: Record<string, string> = {}
    const byCaseOrdered: Record<string, ModelCaseRankItem[]> = {}
    for (const cid of covered) {
      const sorted = m.by_case[cid].slice().sort((a, b) => a.rank - b.rank)
      caseTop1s[cid] = sorted[0].theory
      byCaseOrdered[cid] = sorted
    }
    rebuiltModels.push({
      model_id: m.model_id,
      display_name: m.display_name || m.model_id,
      provider: m.provider || 'Community',
      color: m.color || PALETTE[idx % PALETTE.length],
      evaluated_at: m.evaluated_at || today,
      valid_rounds: covered.length,
      covered_cases: covered.length,
      total_cases: allCases.length,
      spearman_vs_paper: spearmanMap(theoryMeans, modelPaperMeans, ids),
      top1_theory: top1Overall,
      case_top1s: caseTop1s,
      theory_means: theoryMeans,
      by_case: byCaseOrdered,
    })
  }

  const caseStats: Record<string, CasePanelStats> = {}
  for (const cid of allCases) {
    const participants = rebuiltModels.filter(m => Boolean(m.by_case[cid]))
    if (participants.length < 2) continue
    const bs = battleStats(participants.map(m => toRankItems(m.by_case[cid])), ids)
    const pairs: Record<string, number> = {}
    for (let i = 0; i < participants.length; i++) {
      for (let j = i + 1; j < participants.length; j++) {
        const m1 = participants[i]
        const m2 = participants[j]
        const r1 = Object.fromEntries(m1.by_case[cid].map(r => [r.theory, r.rank]))
        const r2 = Object.fromEntries(m2.by_case[cid].map(r => [r.theory, r.rank]))
        pairs[`${m1.model_id}__${m2.model_id}`] = spearmanMap(r1, r2, ids)
      }
    }
    const spreads = ids
      .map(tid => {
        const rs = participants.map(m => m.by_case[cid].find(r => r.theory === tid)!.rank)
        const minRank = Math.min(...rs)
        const maxRank = Math.max(...rs)
        return { theory: tid, min_rank: minRank, max_rank: maxRank, spread: maxRank - minRank }
      })
      .sort((a, b) => b.spread - a.spread || (orderIndex.get(a.theory) ?? 0) - (orderIndex.get(b.theory) ?? 0))

    caseStats[cid] = {
      kendall_w: Number((bs.kendall_w ?? 0).toFixed(3)),
      top1_agree: bs.top1.agreements,
      top1_pairs: bs.top1.comparisons,
      max_spread: spreads[0],
      pairwise_spearman: pairs,
    }
  }

  const overallPairs: Record<string, number> = {}
  for (let i = 0; i < rebuiltModels.length; i++) {
    for (let j = i + 1; j < rebuiltModels.length; j++) {
      const m1 = rebuiltModels[i]
      const m2 = rebuiltModels[j]
      const shared = Object.keys(m1.by_case).filter(cid => Boolean(m2.by_case[cid]))
      if (!shared.length) continue
      const mean1: Record<string, number> = {}
      const mean2: Record<string, number> = {}
      for (const tid of ids) {
        mean1[tid] = shared.reduce((s, cid) => s + m1.by_case[cid].find(r => r.theory === tid)!.rank, 0) / shared.length
        mean2[tid] = shared.reduce((s, cid) => s + m2.by_case[cid].find(r => r.theory === tid)!.rank, 0) / shared.length
      }
      overallPairs[`${m1.model_id}__${m2.model_id}`] = spearmanMap(mean1, mean2, ids)
    }
  }

  const ensembleMeans: Record<string, number> = {}
  if (rebuiltModels.length) {
    for (const tid of ids) {
      const avg = rebuiltModels.reduce((s, m) => s + m.theory_means[tid], 0) / rebuiltModels.length
      ensembleMeans[tid] = Number(avg.toFixed(2))
    }
  }

  return {
    label: data.label || meta.label,
    updated_at: rebuiltModels.length ? today : null,
    condition: data.condition || { prompt_mode: 'paper_exact', case_framing: meta.case_framing, output_format: 'free_text' },
    evaluated_cases: allCases,
    paper_subset_means: paperSubsetMeans,
    ensemble_means: ensembleMeans,
    overall_pairwise_spearman: overallPairs,
    case_stats: caseStats,
    models: rebuiltModels,
  }
}

export function recomputeBenchmarkRuns(data: BenchmarkRuns, domain: Domain, dateStr?: string): BenchmarkRuns {
  const neutralRaw = getVariantData(data, 'neutral')
  const originalRaw = getVariantData(data, 'original')
  const neutral = recomputeVariantData(neutralRaw, domain, 'neutral', dateStr ?? neutralRaw.updated_at ?? undefined)
  const original = recomputeVariantData(originalRaw, domain, 'original', originalRaw.updated_at ?? undefined)
  return {
    updated_at: neutral.updated_at ?? original.updated_at,
    condition: neutral.condition,
    evaluated_cases: neutral.evaluated_cases,
    paper_subset_means: neutral.paper_subset_means,
    ensemble_means: neutral.ensemble_means,
    overall_pairwise_spearman: neutral.overall_pairwise_spearman,
    case_stats: neutral.case_stats,
    models: neutral.models,
    variants: { neutral, original },
  }
}

export function mergePastedSubmission(
  current: BenchmarkRuns,
  domain: Domain,
  input: { displayName: string; provider: string; caseId: string; rawText: string; variant?: PromptVariantKey },
): { updated: BenchmarkRuns; top1Theory: string } {
  const name = input.displayName.trim()
  if (!name) throw new Error('请填写模型名称。')
  if (!input.rawText.trim()) throw new Error('请粘贴模型完整原始回答。')
  const parsed = parseResponse(input.rawText, domain.theories, null)
  if (parsed.status !== 'valid') {
    const reasons = parsed.diagnostics.map(code => DIAG_LABELS[code] ?? code)
    throw new Error('解析未通过：' + reasons.join('；'))
  }

  const variant: PromptVariantKey = input.variant ?? 'neutral'
  const mid = slugifyModelId(name)
  const today = new Date().toISOString().slice(0, 10)
  const rows: ModelCaseRankItem[] = parsed.rankings.map(r => ({
    theory: r.theory,
    rank: r.rank,
    rationale: r.rationale.trim(),
  }))

  const activeVariant = getVariantData(current, variant)
  const otherKey: PromptVariantKey = variant === 'neutral' ? 'original' : 'neutral'
  const otherVariant = getVariantData(current, otherKey)

  const clonedModels: ModelRunSummary[] = activeVariant.models.map(m => ({
    ...m,
    by_case: { ...m.by_case },
  }))
  const existing = clonedModels.find(m => m.model_id === mid || m.display_name === name)
  if (existing) {
    existing.display_name = name
    if (input.provider.trim()) existing.provider = input.provider.trim()
    existing.evaluated_at = today
    existing.by_case[input.caseId] = rows
  } else {
    clonedModels.push({
      model_id: mid,
      display_name: name,
      provider: input.provider.trim() || 'Community',
      color: PALETTE[clonedModels.length % PALETTE.length],
      evaluated_at: today,
      valid_rounds: 1,
      covered_cases: 1,
      total_cases: 1,
      spearman_vs_paper: null,
      top1_theory: rows[0].theory,
      case_top1s: { [input.caseId]: rows[0].theory },
      theory_means: {},
      by_case: { [input.caseId]: rows },
    })
  }

  const rebuiltTarget = recomputeVariantData({ ...activeVariant, models: clonedModels }, domain, variant, today)
  const rebuiltOther = recomputeVariantData(otherVariant, domain, otherKey, otherVariant.updated_at ?? undefined)
  const neutral = variant === 'neutral' ? rebuiltTarget : rebuiltOther
  const original = variant === 'original' ? rebuiltTarget : rebuiltOther

  const updated: BenchmarkRuns = {
    updated_at: today,
    condition: neutral.condition,
    evaluated_cases: neutral.evaluated_cases,
    paper_subset_means: neutral.paper_subset_means,
    ensemble_means: neutral.ensemble_means,
    overall_pairwise_spearman: neutral.overall_pairwise_spearman,
    case_stats: neutral.case_stats,
    models: neutral.models,
    variants: { neutral, original },
  }
  return { updated, top1Theory: rows[0].theory }
}

export function formatIssueSubmission(input: {
  displayName: string
  provider: string
  caseLabel: string
  rawText: string
  variant?: PromptVariantKey
}): string {
  const variant = input.variant ?? 'original'
  const variantText = variant === 'original' ? '原文案例提示词 (original)' : '简化案例提示词 (neutral)'
  return [
    '### 模型名称',
    '',
    input.displayName.trim(),
    '',
    '### 模型提供方',
    '',
    input.provider.trim() || 'Community',
    '',
    '### 案例提示词版本',
    '',
    variantText,
    '',
    '### 案例编号',
    '',
    input.caseLabel,
    '',
    '### 模型完整原始回答',
    '',
    input.rawText.trim(),
  ].join('\n')
}
