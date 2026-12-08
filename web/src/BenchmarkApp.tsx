import { useMemo, useState } from 'react'
import { getVariantData, spearmanMap } from './ingest'
import { ModelLogo } from './ModelLogo'
import { tier } from './stats'
import type { BenchmarkRuns, BenchmarkVariantData, Case, Domain, ModelRunSummary, PromptVariantKey } from './types'

type PanelScope = 'overall' | string
type PanelLayout = 'matrix' | 'cards'
type VariantMode = 'original' | 'neutral' | 'compare'
type CompareSort = 'original' | 'neutral' | 'delta'
type BaselineSortCol = 'table3' | 'table1' | 'table2'
type MatrixGroup = 'all' | 'A' | 'B'

const SCHOLAR_NAMES: Record<string, string> = {
  moral_realism: '阎学通',
  classical_realism: '摩根索',
  structural_realism: '华尔兹',
  constructivism: '温特',
  liberal_institutionalism: '约瑟夫·奈',
  offensive_realism: '米尔斯海默',
  world_systems: '沃勒斯坦',
  social_evolution: '唐世平',
  geopolitics: '科恩',
  relational_theory: '秦亚青',
  symbiosis_theory: '金应忠',
  tianxia_system: '赵汀阳',
}

const DOMAIN_LABEL: Record<string, string> = {
  security: '安全',
  economy: '经济',
  diplomacy: '外交',
  ideology: '观念与制度',
}

function pairKey(a: string, b: string, map: Record<string, number>): number | null {
  if (a === b) return 1
  if (map[`${a}__${b}`] !== undefined) return map[`${a}__${b}`]
  if (map[`${b}__${a}`] !== undefined) return map[`${b}__${a}`]
  return null
}

function rankTierClass(val: number | null): string {
  if (val === null) return ''
  return `cell-${tier(val)}`
}

function pillTierClass(val: number | null): string {
  if (val === null) return ''
  return `pill-${tier(val)}`
}

function rhoToneStyle(val: number | null, isSelf: boolean): React.CSSProperties | undefined {
  if (isSelf || val === null) return undefined
  const clamped = Math.max(-1, Math.min(1, val))
  const norm = (clamped + 1) / 2
  const alpha = (0.03 + norm * 0.21).toFixed(3)
  return { backgroundColor: `rgba(37, 99, 235, ${alpha})` }
}

function formatSignedDelta(delta: number | null): string {
  if (delta === null) return '—'
  const rounded = Number(delta.toFixed(2))
  if (Object.is(rounded, -0) || rounded === 0) return '0.00'
  return rounded > 0 ? `+${rounded.toFixed(2)}` : rounded.toFixed(2)
}

function resolveIssueSubmitUrl(): string | null {
  const configured = (import.meta.env.VITE_REPO_URL as string | undefined)?.trim().replace(/\/+$/, '')
  if (configured) {
    return `${configured}/issues/new?template=submit-run.yml`
  }
  if (typeof window !== 'undefined' && window.location.hostname.endsWith('.github.io')) {
    const owner = window.location.hostname.replace(/\.github\.io$/, '')
    const repo = window.location.pathname.split('/').filter(Boolean)[0]
    if (owner && repo) {
      return `https://github.com/${owner}/${repo}/issues/new?template=submit-run.yml`
    }
  }
  return null
}

function CopyButton({
  text,
  label = '复制提示词',
  size = 'default',
}: {
  text: string
  label?: string
  size?: 'default' | 'compact'
}) {
  const [state, setState] = useState<'idle' | 'ok' | 'fail'>('idle')
  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(text)
      setState('ok')
      window.setTimeout(() => setState('idle'), 2000)
    } catch {
      setState('fail')
    }
  }
  return (
    <button
      type="button"
      className={size === 'compact' ? 'aa-inline-toggle' : 'btn-outline'}
      onClick={handleCopy}
    >
      {state === 'ok' ? '已复制' : state === 'fail' ? '请手动复制' : label}
    </button>
  )
}

export function BenchmarkApp({ domain, runs }: { domain: Domain; runs: BenchmarkRuns }) {
  const { theories, cases, baseline, prompts } = domain
  const [variantMode, setVariantMode] = useState<VariantMode>('original')
  const [compareSort, setCompareSort] = useState<CompareSort>('original')
  const [showAltCaseText, setShowAltCaseText] = useState(false)
  const [caseCatalogOpen, setCaseCatalogOpen] = useState(false)
  const [catalogCaseId, setCatalogCaseId] = useState<string>('A1')
  const [panelScope, setPanelScope] = useState<PanelScope>('overall')
  const [scopeNotice, setScopeNotice] = useState('')
  const [panelLayout, setPanelLayout] = useState<PanelLayout>('cards')
  const [focusedTheory, setFocusedTheory] = useState<string | null>(null)

  const [baselineSortCol, setBaselineSortCol] = useState<BaselineSortCol>('table3')
  const [matrixGroup, setMatrixGroup] = useState<MatrixGroup>('all')
  const [selectedCaseId, setSelectedCaseId] = useState<string>('A1')
  const [showBaselineRewrite, setShowBaselineRewrite] = useState(false)

  const theoryById = useMemo(() => new Map(theories.map(t => [t.id, t])), [theories])
  const caseById = useMemo(() => new Map(cases.map(c => [c.id, c])), [cases])
  const theoryIds = useMemo(() => theories.map(t => t.id), [theories])
  const orderIndex = useMemo(() => new Map(theories.map(t => [t.id, t.prompt_order_index])), [theories])

  const originalData = useMemo(() => getVariantData(runs, 'original'), [runs])
  const neutralData = useMemo(() => getVariantData(runs, 'neutral'), [runs])

  const activeVariantKey: PromptVariantKey = variantMode === 'neutral' ? 'neutral' : 'original'
  const activeData = activeVariantKey === 'original' ? originalData : neutralData
  const models = activeData.models

  const sharedCompareCases = useMemo(() => {
    const neutralSet = new Set(neutralData.evaluated_cases)
    return originalData.evaluated_cases.filter(cid => neutralSet.has(cid))
  }, [originalData.evaluated_cases, neutralData.evaluated_cases])

  const effectiveEvalCases = variantMode === 'compare' ? sharedCompareCases : activeData.evaluated_cases
  const activeScopeCase = panelScope === 'overall' ? null : caseById.get(panelScope) ?? null
  const catalogCase = caseById.get(catalogCaseId) ?? cases[0]

  const issueSubmitUrl = useMemo(() => resolveIssueSubmitUrl(), [])

  const fullPromptForCase = (c: Case, variant: PromptVariantKey): string | null => {
    const body = variant === 'original' ? c.paper_description : c.description
    if (!body) return null
    return `${prompts.paper_exact}\n\n待解释现象\n${body}`
  }

  const getModelRank = (model: ModelRunSummary, theoryId: string, scope: PanelScope): number | null => {
    if (scope === 'overall') {
      return model.theory_means[theoryId] ?? null
    }
    const found = model.by_case[scope]?.find(item => item.theory === theoryId)
    return found ? found.rank : null
  }

  const getPaperReference = (
    theoryId: string,
    scope: PanelScope,
    vData: BenchmarkVariantData,
  ): number | null => {
    if (scope === 'overall') {
      if (vData.evaluated_cases.length === cases.length) {
        return baseline.table_3.published_summary[theoryId]
      }
      return vData.paper_subset_means[theoryId] ?? null
    }
    const c = caseById.get(scope)
    if (!c) return null
    return (c.group === 'A' ? baseline.table_1 : baseline.table_2).rows[theoryId].cases[scope]
  }

  const getPaperRefLabel = (scope: PanelScope, vData: BenchmarkVariantData): string => {
    if (scope === 'overall') {
      return vData.evaluated_cases.length === cases.length ? '原刊表 3' : '原刊同案均值'
    }
    const c = caseById.get(scope)
    return c?.group === 'A' ? '原刊表 1' : '原刊表 2'
  }

  const getModelPaperRho = (
    model: ModelRunSummary,
    scope: PanelScope,
    vData: BenchmarkVariantData,
  ): number | null => {
    if (scope === 'overall') {
      if (model.covered_cases === cases.length && vData.evaluated_cases.length === cases.length) {
        return spearmanMap(model.theory_means, baseline.table_3.published_summary, theoryIds)
      }
      return model.spearman_vs_paper
    }
    const rows = model.by_case[scope]
    const c = caseById.get(scope)
    if (!rows || !c) return null
    const modelMap = Object.fromEntries(rows.map(r => [r.theory, r.rank]))
    const table = c.group === 'A' ? baseline.table_1 : baseline.table_2
    const paperMap = Object.fromEntries(theoryIds.map(tid => [tid, table.rows[tid].cases[scope]]))
    return spearmanMap(modelMap, paperMap, theoryIds)
  }

  const pairedModels = useMemo(() => {
    const neutralMap = new Map(neutralData.models.map(m => [m.model_id, m]))
    return originalData.models
      .filter(om => neutralMap.has(om.model_id))
      .map(om => {
        const nm = neutralMap.get(om.model_id)!
        const shared = Object.keys(om.by_case).filter(cid => Boolean(nm.by_case[cid]))
        const origPairedMeans: Record<string, number> = {}
        const neutPairedMeans: Record<string, number> = {}
        if (shared.length > 0) {
          for (const tid of theoryIds) {
            origPairedMeans[tid] = Number(
              (shared.reduce((s, cid) => s + om.by_case[cid].find(r => r.theory === tid)!.rank, 0) / shared.length).toFixed(2),
            )
            neutPairedMeans[tid] = Number(
              (shared.reduce((s, cid) => s + nm.by_case[cid].find(r => r.theory === tid)!.rank, 0) / shared.length).toFixed(2),
            )
          }
        }
        const getVal = (which: 'original' | 'neutral', tid: string, scope: PanelScope): number | null => {
          if (scope === 'overall') {
            return shared.length ? (which === 'original' ? origPairedMeans[tid] : neutPairedMeans[tid]) : null
          }
          if (!om.by_case[scope] || !nm.by_case[scope]) return null
          const src = which === 'original' ? om.by_case[scope] : nm.by_case[scope]
          return src.find(r => r.theory === tid)?.rank ?? null
        }
        const selfRho =
          panelScope === 'overall'
            ? shared.length
              ? spearmanMap(origPairedMeans, neutPairedMeans, theoryIds)
              : null
            : om.by_case[panelScope] && nm.by_case[panelScope]
              ? spearmanMap(
                  Object.fromEntries(om.by_case[panelScope].map(r => [r.theory, r.rank])),
                  Object.fromEntries(nm.by_case[panelScope].map(r => [r.theory, r.rank])),
                  theoryIds,
                )
              : null
        return {
          model_id: om.model_id,
          display_name: om.display_name,
          provider: om.provider,
          color: om.color,
          original: om,
          neutral: nm,
          sharedCases: shared,
          getVal,
          selfRho,
        }
      })
      .filter(pm => (panelScope === 'overall' ? pm.sharedCases.length > 0 : Boolean(pm.original.by_case[panelScope] && pm.neutral.by_case[panelScope])))
  }, [originalData.models, neutralData.models, panelScope, theoryIds])

  const totalPairedPairs = useMemo(() => {
    if (panelScope === 'overall') {
      return pairedModels.reduce((s, pm) => s + pm.sharedCases.length, 0)
    }
    return pairedModels.length
  }, [pairedModels, panelScope])

  const avgSelfRho = useMemo(() => {
    const vals = pairedModels.map(p => p.selfRho).filter((v): v is number => v !== null)
    if (!vals.length) return null
    return (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(3)
  }, [pairedModels])

  const panelTheories = useMemo(() => {
    const scoreForSort = (id: string) => {
      const vals = models
        .map(m => getModelRank(m, id, panelScope))
        .filter((v): v is number => v !== null)
      if (vals.length) return vals.reduce((a, b) => a + b, 0) / vals.length
      return getPaperReference(id, panelScope, activeData) ?? 12
    }
    return theories
      .slice()
      .sort((a, b) => scoreForSort(a.id) - scoreForSort(b.id) || a.prompt_order_index - b.prompt_order_index)
  }, [theories, models, panelScope, activeData, baseline])

  const compareRows = useMemo(() => {
    const rows = theories.map(t => {
      const oVals = pairedModels
        .map(p => p.getVal('original', t.id, panelScope))
        .filter((v): v is number => v !== null)
      const nVals = pairedModels
        .map(p => p.getVal('neutral', t.id, panelScope))
        .filter((v): v is number => v !== null)
      const originalMean = oVals.length ? oVals.reduce((a, b) => a + b, 0) / oVals.length : null
      const neutralMean = nVals.length ? nVals.reduce((a, b) => a + b, 0) / nVals.length : null
      const delta = originalMean !== null && neutralMean !== null ? originalMean - neutralMean : null
      return { theory: t, originalMean, neutralMean, delta }
    })
    return rows.sort((a, b) => {
      const idxA = orderIndex.get(a.theory.id) ?? 0
      const idxB = orderIndex.get(b.theory.id) ?? 0
      if (compareSort === 'delta') {
        const da = a.delta === null ? -1 : Math.abs(a.delta)
        const db = b.delta === null ? -1 : Math.abs(b.delta)
        return db - da || (a.originalMean ?? 12) - (b.originalMean ?? 12) || idxA - idxB
      }
      if (compareSort === 'neutral') {
        return (a.neutralMean ?? 12) - (b.neutralMean ?? 12) || idxA - idxB
      }
      return (a.originalMean ?? 12) - (b.originalMean ?? 12) || idxA - idxB
    })
  }, [theories, pairedModels, panelScope, compareSort, orderIndex])

  const getKendallSummary = (vData: BenchmarkVariantData, scope: PanelScope): { label: string; value: string | null } => {
    if (scope !== 'overall') {
      const st = vData.case_stats[scope]
      return { label: '本案一致度 W', value: st ? st.kendall_w.toFixed(3) : null }
    }
    const vals = Object.values(vData.case_stats).map(s => s.kendall_w)
    if (!vals.length) return { label: '逐案 W 均值', value: null }
    return { label: '逐案 W 均值', value: (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(3) }
  }

  const scrollTo = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  function handleSelectVariant(next: VariantMode) {
    setVariantMode(next)
    setFocusedTheory(null)
    setShowAltCaseText(false)
    setScopeNotice('')
    const nextCases =
      next === 'original'
        ? originalData.evaluated_cases
        : next === 'neutral'
          ? neutralData.evaluated_cases
          : sharedCompareCases
    if (panelScope !== 'overall' && !nextCases.includes(panelScope)) {
      setScopeNotice(`${panelScope} 暂无该版本结果，已显示全部案例`)
      setPanelScope('overall')
    }
  }

  function handleScopeChange(nextScope: PanelScope) {
    setPanelScope(nextScope)
    setFocusedTheory(null)
    setShowAltCaseText(false)
    setScopeNotice('')
    if (nextScope !== 'overall') {
      setCaseCatalogOpen(false)
      setCatalogCaseId(nextScope)
      setSelectedCaseId(nextScope)
    }
  }

  function jumpToCaseInPanel(cid: string) {
    if (effectiveEvalCases.includes(cid)) {
      handleScopeChange(cid)
    } else {
      setVariantMode('original')
      handleScopeChange(originalData.evaluated_cases.includes(cid) ? cid : 'overall')
    }
    scrollTo('model-panel')
  }

  const baselineSorted = useMemo(() => {
    const score = (id: string) => {
      if (baselineSortCol === 'table1') return baseline.table_1.rows[id].published_summary
      if (baselineSortCol === 'table2') return baseline.table_2.rows[id].published_summary
      return baseline.table_3.published_summary[id]
    }
    return theories
      .slice()
      .sort((a, b) => score(a.id) - score(b.id) || a.prompt_order_index - b.prompt_order_index)
  }, [theories, baseline, baselineSortCol])

  const visibleMatrixCases = useMemo(
    () => cases.filter(c => matrixGroup === 'all' || c.group === matrixGroup),
    [cases, matrixGroup],
  )

  const activeMatrixCase: Case = useMemo(() => {
    const picked = caseById.get(selectedCaseId)
    if (picked && (matrixGroup === 'all' || picked.group === matrixGroup)) return picked
    return visibleMatrixCases[0] ?? cases[0]
  }, [caseById, selectedCaseId, matrixGroup, visibleMatrixCases, cases])

  const allSortedByTable3 = useMemo(
    () =>
      theories
        .slice()
        .sort(
          (a, b) =>
            baseline.table_3.published_summary[a.id] - baseline.table_3.published_summary[b.id] ||
            a.prompt_order_index - b.prompt_order_index,
        ),
    [theories, baseline],
  )

  const renderCorrelationMatrix = (vData: BenchmarkVariantData, title?: string) => {
    const vModels = vData.models
    const pairwise =
      panelScope === 'overall'
        ? vData.overall_pairwise_spearman
        : (vData.case_stats[panelScope]?.pairwise_spearman ?? {})
    const paperColLabel =
      panelScope === 'overall'
        ? vData.evaluated_cases.length === cases.length
          ? '与原刊表 3 的 ρ'
          : '与原刊同案均值的 ρ'
        : caseById.get(panelScope)?.group === 'A'
          ? '与原刊表 1 本案的 ρ'
          : '与原刊表 2 本案的 ρ'
    const wInfo = getKendallSummary(vData, panelScope)
    const blockTitle = title
      ? panelScope === 'overall'
        ? `${title}（${vData.evaluated_cases.length} 案）`
        : `${title}（${panelScope}）`
      : undefined

    if (vModels.length < 2) {
      return (
        <div className="aa-empty-variant">
          <strong>{blockTitle ? `${blockTitle}：不足两款模型` : '该版本暂无结果'}</strong>
        </div>
      )
    }

    return (
      <div className="aa-corr-block">
        {blockTitle && (
          <div className="aa-corr-block-head">
            <strong>{blockTitle}</strong>
            {wInfo.value && <span className="aa-meta-pill">{wInfo.label} = {wInfo.value}</span>}
          </div>
        )}
        <div className="aa-board-wrap">
          <table className="aa-board aa-corr-table">
            <thead>
              <tr>
                <th className="aa-sticky-col">模型</th>
                {vModels.map(m => (
                  <th key={m.model_id} className="col-num">
                    <div className="aa-th-model">
                      <ModelLogo modelId={m.model_id} displayName={m.display_name} color={m.color} size={15} />
                      <span>{m.display_name}</span>
                    </div>
                  </th>
                ))}
                <th className="col-num col-paper-sep">
                  <button
                    type="button"
                    className="aa-th-link"
                    onClick={() => scrollTo('paper-baseline')}
                  >
                    {paperColLabel}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody>
              {vModels.map(rowM => {
                const paperRho = getModelPaperRho(rowM, panelScope, vData)
                return (
                  <tr key={rowM.model_id}>
                    <td className="aa-sticky-col">
                      <div className="aa-th-model">
                        <ModelLogo modelId={rowM.model_id} displayName={rowM.display_name} color={rowM.color} size={16} />
                        <strong>{rowM.display_name}</strong>
                      </div>
                    </td>
                    {vModels.map(colM => {
                      const val = pairKey(rowM.model_id, colM.model_id, pairwise)
                      const isSelf = rowM.model_id === colM.model_id
                      return (
                        <td key={colM.model_id} className="col-num">
                          <span
                            className={`aa-corr-chip ${isSelf ? 'corr-self' : 'corr-mono'}`}
                            style={rhoToneStyle(val, isSelf)}
                          >
                            {val === null ? '—' : val.toFixed(3)}
                          </span>
                        </td>
                      )
                    })}
                    <td className="col-num col-paper-sep">
                      <span
                        className="aa-corr-chip corr-mono"
                        style={rhoToneStyle(paperRho, false)}
                      >
                        {paperRho === null ? '—' : paperRho.toFixed(3)}
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    )
  }

  const singleSampleText =
    panelScope === 'overall'
      ? `${models.length} 款模型 · ${activeData.evaluated_cases.length} 个案例 · ${models.reduce((s, m) => s + m.valid_rounds, 0)} 组有效排序`
      : `${models.filter(m => Boolean(m.by_case[panelScope])).length} 款模型 · ${panelScope}`

  const compareSampleText =
    panelScope === 'overall'
      ? `${pairedModels.length} 款配对模型 · ${sharedCompareCases.length} 个案例 · ${totalPairedPairs} 个模型与案例配对`
      : `${pairedModels.length} 款配对模型 · ${panelScope}`

  const activeW = getKendallSummary(activeData, panelScope)
  const corrScopeLabel =
    panelScope === 'overall'
      ? `${effectiveEvalCases.length} 个案例`
      : `${panelScope} · ${activeScopeCase?.title ?? ''}`

  return (
    <div className="aa-page">
      <header className="aa-topbar">
        <div className="aa-container aa-topbar-inner">
          <a
            href="#top"
            className="aa-brand"
            onClick={e => {
              e.preventDefault()
              window.scrollTo({ top: 0, behavior: 'smooth' })
            }}
          >
            <span className="aa-logo-mark" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <span className="aa-brand-name">IR Prompt Bench</span>
          </a>
          <nav className="aa-nav" aria-label="页面分区">
            <button type="button" onClick={() => scrollTo('model-panel')}>模型排序</button>
            <button type="button" onClick={() => scrollTo('agreement')}>排序相关性</button>
            <button type="button" onClick={() => scrollTo('paper-baseline')}>论文基准</button>
            <button type="button" onClick={() => scrollTo('sources')}>提示词与来源</button>
          </nav>
        </div>
      </header>

      <main id="top" className="aa-container aa-main">
        {/* Minimal Hero */}
        <section className="aa-hero aa-hero-compact">
          <div className="aa-hero-row">
            <h1>国际关系理论的多模型排序</h1>
            {runs.updated_at && (
              <time className="aa-updated" dateTime={runs.updated_at}>
                数据更新于 {runs.updated_at}
              </time>
            )}
          </div>
          <p className="aa-method-note">
            全部结果经由{' '}
            <a href="https://openrouter.ai" target="_blank" rel="noreferrer">OpenRouter</a>{' '}
            API 调用公开模型接口获得（<code>deepseek/deepseek-v4-pro</code>、<code>qwen/qwen4-max</code>、<code>moonshotai/kimi-k3.1-pro</code>、<code>z-ai/glm-5.4</code>、<code>minimax/minimax-m4</code>）。每次请求为独立单轮会话，不带历史上下文与联网搜索，参数统一为{' '}
            <code>temperature = 0.3</code>、<code>reasoning.effort = low</code>、<code>max_tokens = 16000</code>；主提示词沿用阎学通、沈宏叡（2026）第 4 页原文，另附篇幅与 1–12 无并列列表格式要求，将 20 个案例分别按论文第二节原文与事实简化文本各测 1 轮，两版各得 100 组有效排序。
          </p>
        </section>

        {/* SECTION 1: Multi-Model Ranking */}
        <section id="model-panel" className="aa-card">
          <div className="aa-card-head">
            <h2>多模型排序</h2>
            <span className="aa-sample-badge">
              {variantMode === 'compare' ? compareSampleText : singleSampleText}
            </span>
          </div>

          <div className="aa-variant-bar">
            <div className="aa-segmented aa-variant-tabs" role="tablist" aria-label="案情提示词版本">
              <button
                type="button"
                role="tab"
                aria-selected={variantMode === 'original'}
                className={variantMode === 'original' ? 'is-active' : ''}
                onClick={() => handleSelectVariant('original')}
              >
                原文案例提示词
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={variantMode === 'neutral'}
                className={variantMode === 'neutral' ? 'is-active' : ''}
                onClick={() => handleSelectVariant('neutral')}
              >
                简化案例提示词
              </button>
              {originalData.models.length > 0 && neutralData.models.length > 0 && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={variantMode === 'compare'}
                  className={variantMode === 'compare' ? 'is-active' : ''}
                  onClick={() => handleSelectVariant('compare')}
                >
                  双版本对照
                </button>
              )}
            </div>
            {variantMode !== 'compare' && (
              <div className="aa-tier-legend" aria-label="名次色标">
                <span className="aa-pill pill-strong">&lt; 5</span>
                <span className="aa-pill pill-medium">5–8</span>
                <span className="aa-pill pill-weak">&gt; 8</span>
              </div>
            )}
          </div>

          <div className="aa-controls">
            <div className="aa-scope-inline">
              <button
                type="button"
                className={`aa-scope-btn ${panelScope === 'overall' ? 'is-active' : ''}`}
                onClick={() => handleScopeChange('overall')}
              >
                全部案例（{effectiveEvalCases.length} 案）
              </button>
              <select
                aria-label="选择案例"
                className={`aa-case-select ${panelScope !== 'overall' ? 'is-active' : ''}`}
                value={panelScope === 'overall' ? '' : panelScope}
                onChange={e => handleScopeChange(e.target.value || 'overall')}
              >
                <option value="">选择案例</option>
                {effectiveEvalCases.map(cid => {
                  const c = caseById.get(cid)
                  return (
                    <option key={cid} value={cid}>
                      {cid} · {c?.title ?? cid}
                    </option>
                  )
                })}
              </select>
              {panelScope === 'overall' && (
                <button
                  type="button"
                  className={`aa-inline-toggle ${caseCatalogOpen ? 'is-accent' : ''}`}
                  aria-expanded={caseCatalogOpen}
                  onClick={() => setCaseCatalogOpen(open => !open)}
                >
                  {caseCatalogOpen ? '收起案例全文' : '案例全文'}
                </button>
              )}
            </div>

            {variantMode !== 'compare' ? (
              <div className="aa-segmented" role="group" aria-label="版式切换">
                <button
                  type="button"
                  className={panelLayout === 'cards' ? 'is-active' : ''}
                  onClick={() => setPanelLayout('cards')}
                >
                  模型卡片
                </button>
                <button
                  type="button"
                  className={panelLayout === 'matrix' ? 'is-active' : ''}
                  onClick={() => setPanelLayout('matrix')}
                >
                  表格
                </button>
              </div>
            ) : (
              <div className="aa-segmented" role="group" aria-label="行序排列">
                <button
                  type="button"
                  className={compareSort === 'original' ? 'is-active' : ''}
                  onClick={() => setCompareSort('original')}
                >
                  原文均值
                </button>
                <button
                  type="button"
                  className={compareSort === 'neutral' ? 'is-active' : ''}
                  onClick={() => setCompareSort('neutral')}
                >
                  简化均值
                </button>
                <button
                  type="button"
                  className={compareSort === 'delta' ? 'is-active' : ''}
                  onClick={() => setCompareSort('delta')}
                >
                  名次差幅度
                </button>
              </div>
            )}
          </div>

          {scopeNotice && <p className="aa-inline-notice">{scopeNotice}</p>}

          {/* In-place Case Full-Text Browser (no jarring scroll jump) */}
          {panelScope === 'overall' && caseCatalogOpen && (
            <div className="aa-catalog-drawer">
              <div className="aa-catalog-pills" role="tablist" aria-label="浏览全部案例文本">
                {cases.map(c => (
                  <button
                    key={c.id}
                    type="button"
                    role="tab"
                    title={`${c.id} · ${c.title}`}
                    aria-selected={catalogCase.id === c.id}
                    className={catalogCase.id === c.id ? 'is-active' : ''}
                    onClick={() => setCatalogCaseId(c.id)}
                  >
                    {c.id}
                  </button>
                ))}
              </div>
              <div className="aa-catalog-head">
                <div className="aa-case-title-row">
                  <span className="aa-case-code">{catalogCase.id}</span>
                  <strong>{catalogCase.title}</strong>
                  <span className="aa-case-tag">{DOMAIN_LABEL[catalogCase.domain] ?? catalogCase.domain}</span>
                  <span className="aa-case-tag">{catalogCase.era}</span>
                </div>
                {effectiveEvalCases.includes(catalogCase.id) && (
                  <button
                    type="button"
                    className="aa-inline-toggle is-accent"
                    onClick={() => handleScopeChange(catalogCase.id)}
                  >
                    筛选该案排序
                  </button>
                )}
              </div>
              <div className="aa-dual-case-box aa-dual-case-inline">
                <div className="aa-dual-case-col">
                  <div className="aa-case-title-row">
                    <strong>案情原文</strong>
                    {fullPromptForCase(catalogCase, 'original') && (
                      <div className="aa-case-inline-actions">
                        <CopyButton
                          text={fullPromptForCase(catalogCase, 'original')!}
                          label="复制本案提示词"
                          size="compact"
                        />
                      </div>
                    )}
                  </div>
                  <p className="aa-prewrap">{catalogCase.paper_description || '该案原文暂缺'}</p>
                </div>
                <div className="aa-dual-case-col">
                  <div className="aa-case-title-row">
                    <strong>简化案情</strong>
                    {fullPromptForCase(catalogCase, 'neutral') && (
                      <div className="aa-case-inline-actions">
                        <CopyButton
                          text={fullPromptForCase(catalogCase, 'neutral')!}
                          label="复制本案提示词"
                          size="compact"
                        />
                      </div>
                    )}
                  </div>
                  <p className="aa-prewrap">{catalogCase.description}</p>
                </div>
              </div>
            </div>
          )}

          {/* COMPARE MODE */}
          {variantMode === 'compare' && (
            <>
              {activeScopeCase && (
                <div className="aa-dual-case-box">
                  <div className="aa-dual-case-col">
                    <div className="aa-case-title-row">
                      <span className="aa-case-code">{activeScopeCase.id}</span>
                      <strong>案情原文</strong>
                      <span className="aa-case-tag">{activeScopeCase.title}</span>
                      {fullPromptForCase(activeScopeCase, 'original') && (
                        <div className="aa-case-inline-actions">
                          <CopyButton
                            text={fullPromptForCase(activeScopeCase, 'original')!}
                            label="复制本案提示词"
                            size="compact"
                          />
                        </div>
                      )}
                    </div>
                    <p className="aa-prewrap">{activeScopeCase.paper_description || '该案原文暂缺'}</p>
                  </div>
                  <div className="aa-dual-case-col">
                    <div className="aa-case-title-row">
                      <span className="aa-case-code">{activeScopeCase.id}</span>
                      <strong>简化案情</strong>
                      <span className="aa-case-tag">{DOMAIN_LABEL[activeScopeCase.domain] ?? activeScopeCase.domain}</span>
                      {fullPromptForCase(activeScopeCase, 'neutral') && (
                        <div className="aa-case-inline-actions">
                          <CopyButton
                            text={fullPromptForCase(activeScopeCase, 'neutral')!}
                            label="复制本案提示词"
                            size="compact"
                          />
                        </div>
                      )}
                    </div>
                    <p className="aa-prewrap">{activeScopeCase.description}</p>
                  </div>
                </div>
              )}

              <div className="aa-board-wrap">
                <table className="aa-board aa-compare-table">
                  <thead>
                    <tr>
                      <th className="col-theory aa-sticky-col">国际关系理论</th>
                      <th className="col-num">原文平均名次</th>
                      <th className="col-num">简化平均名次</th>
                      <th className="col-delta">名次差 Δ</th>
                      {pairedModels.map(pm => (
                        <th key={pm.model_id} className="col-model-head">
                          <div className="aa-th-model">
                            <ModelLogo modelId={pm.model_id} displayName={pm.display_name} color={pm.color} size={16} />
                            <span>{pm.display_name}</span>
                          </div>
                          <div className="aa-th-sub">原文 / 简化</div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {compareRows.map(row => {
                      const isFocused = focusedTheory === row.theory.id
                      return (
                        <tr key={row.theory.id} className={isFocused ? 'is-focused-row' : ''}>
                          <td className="col-theory aa-sticky-col">
                            {panelScope !== 'overall' ? (
                              <button
                                type="button"
                                className="aa-theory-btn"
                                onClick={() => setFocusedTheory(isFocused ? null : row.theory.id)}
                                aria-expanded={isFocused}
                              >
                                <span className="aa-theory-name">{row.theory.name}</span>
                                <span className="aa-theory-meta">{SCHOLAR_NAMES[row.theory.id]}</span>
                              </button>
                            ) : (
                              <>
                                <div className="aa-theory-name">{row.theory.name}</div>
                                <div className="aa-theory-meta">{SCHOLAR_NAMES[row.theory.id]}</div>
                              </>
                            )}
                          </td>
                          <td className="col-num col-strong-num">
                            {row.originalMean === null ? '—' : row.originalMean.toFixed(2)}
                          </td>
                          <td className="col-num">
                            {row.neutralMean === null ? '—' : row.neutralMean.toFixed(2)}
                          </td>
                          <td className="col-delta">
                            <span className={row.delta === null ? 'aa-delta-missing' : 'aa-delta-neutral'}>
                              {formatSignedDelta(row.delta)}
                            </span>
                          </td>
                          {pairedModels.map(pm => {
                            const ov = pm.getVal('original', row.theory.id, panelScope)
                            const nv = pm.getVal('neutral', row.theory.id, panelScope)
                            const fmt = (v: number | null) =>
                              v === null ? '—' : panelScope === 'overall' ? v.toFixed(2) : String(v)
                            return (
                              <td key={pm.model_id} className="col-model-cell">
                                <span className="aa-pair-cell">
                                  {fmt(ov)} / {fmt(nv)}
                                </span>
                              </td>
                            )
                          })}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>

              <p className="aa-footnote">Δ = 原文平均名次 − 简化平均名次</p>

              {panelScope !== 'overall' && focusedTheory && (
                <div className="aa-rationale-drawer">
                  <div className="aa-rationale-head">
                    <strong>
                      {panelScope} · {theoryById.get(focusedTheory)?.name}
                    </strong>
                    <button type="button" className="btn-ghost" onClick={() => setFocusedTheory(null)}>收起</button>
                  </div>
                  <div className="aa-rationale-grid">
                    {pairedModels.map(pm => {
                      const oItem = pm.original.by_case[panelScope]?.find(r => r.theory === focusedTheory)
                      const nItem = pm.neutral.by_case[panelScope]?.find(r => r.theory === focusedTheory)
                      return (
                        <div key={pm.model_id} className="aa-rationale-card">
                          <div className="aa-model-tile-head">
                            <ModelLogo modelId={pm.model_id} displayName={pm.display_name} color={pm.color} size={16} />
                            <strong>{pm.display_name}</strong>
                            <span className="aa-case-tag">
                              原文第 {oItem?.rank ?? '—'} 名 / 简化第 {nItem?.rank ?? '—'} 名
                            </span>
                          </div>
                          <p><strong>原文版：</strong>{oItem?.rationale || '未提供理由'}</p>
                          <p><strong>简化版：</strong>{nItem?.rationale || '未提供理由'}</p>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
            </>
          )}

          {/* SINGLE-VERSION MODE */}
          {variantMode !== 'compare' && (
            <>
              {models.length === 0 ? (
                <div className="aa-empty-variant">
                  <strong>该版本暂无结果</strong>
                </div>
              ) : (
                <>
                  {activeScopeCase && (
                    <div className="aa-case-text-card">
                      <div className="aa-case-title-row">
                        <span className="aa-case-code">{activeScopeCase.id}</span>
                        <strong>{activeScopeCase.title}</strong>
                        <span className="aa-case-tag">
                          {activeVariantKey === 'original' ? '案情原文' : '简化案情'}
                        </span>
                        <span className="aa-case-tag">{DOMAIN_LABEL[activeScopeCase.domain] ?? activeScopeCase.domain}</span>
                        <div className="aa-case-inline-actions">
                          {fullPromptForCase(activeScopeCase, activeVariantKey) && (
                            <CopyButton
                              text={fullPromptForCase(activeScopeCase, activeVariantKey)!}
                              label="复制本案提示词"
                              size="compact"
                            />
                          )}
                          <button
                            type="button"
                            className="aa-inline-toggle"
                            onClick={() => setShowAltCaseText(v => !v)}
                          >
                            {showAltCaseText
                              ? '收起对照'
                              : activeVariantKey === 'original'
                                ? '查看简化文本'
                                : '查看原文'}
                          </button>
                        </div>
                      </div>
                      <p className="aa-prewrap">
                        {activeVariantKey === 'original'
                          ? (activeScopeCase.paper_description || '该案原文暂缺')
                          : activeScopeCase.description}
                      </p>
                      {showAltCaseText && (
                        <div className="aa-alt-case-note">
                          <strong>{activeVariantKey === 'original' ? '简化案情：' : '案情原文：'}</strong>
                          <span className="aa-prewrap">
                            {activeVariantKey === 'original'
                              ? activeScopeCase.description
                              : (activeScopeCase.paper_description || '该案原文暂缺')}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {panelLayout === 'matrix' && (
                    <div className="aa-board-wrap">
                      <table className="aa-board aa-compare-table">
                        <thead>
                          <tr>
                            <th className="col-theory aa-sticky-col">国际关系理论</th>
                            {models.map(m => (
                              <th key={m.model_id} className="col-model-head">
                                <div className="aa-th-model">
                                  <ModelLogo modelId={m.model_id} displayName={m.display_name} color={m.color} size={16} />
                                  <span>{m.display_name}</span>
                                </div>
                                <div className="aa-th-sub">
                                  {panelScope === 'overall' ? `${m.covered_cases}/${cases.length} 案` : m.provider}
                                </div>
                              </th>
                            ))}
                            <th className="col-num">模型平均名次</th>
                            <th className="col-num col-paper-ref">
                              <button
                                type="button"
                                className="aa-th-link"
                                onClick={() => scrollTo('paper-baseline')}
                              >
                                {getPaperRefLabel(panelScope, activeData)}
                              </button>
                            </th>
                            <th className="col-num">模型间名次范围</th>
                          </tr>
                        </thead>
                        <tbody>
                          {panelTheories.map(t => {
                            const modelVals = models.map(m => getModelRank(m, t.id, panelScope))
                            const validVals = modelVals.filter((v): v is number => v !== null)
                            const meanVal = validVals.length
                              ? validVals.reduce((a, b) => a + b, 0) / validVals.length
                              : null
                            const minVal = validVals.length >= 2 ? Math.min(...validVals) : null
                            const maxVal = validVals.length >= 2 ? Math.max(...validVals) : null
                            const paperVal = getPaperReference(t.id, panelScope, activeData)
                            const isFocused = focusedTheory === t.id
                            return (
                              <tr key={t.id} className={isFocused ? 'is-focused-row' : ''}>
                                <td className="col-theory aa-sticky-col">
                                  {panelScope !== 'overall' ? (
                                    <button
                                      type="button"
                                      className="aa-theory-btn"
                                      onClick={() => setFocusedTheory(isFocused ? null : t.id)}
                                      aria-expanded={isFocused}
                                    >
                                      <span className="aa-theory-name">{t.name}</span>
                                      <span className="aa-theory-meta">{SCHOLAR_NAMES[t.id]}</span>
                                    </button>
                                  ) : (
                                    <>
                                      <div className="aa-theory-name">{t.name}</div>
                                      <div className="aa-theory-meta">{SCHOLAR_NAMES[t.id]}</div>
                                    </>
                                  )}
                                </td>
                                {models.map((m, mi) => {
                                  const v = modelVals[mi]
                                  return (
                                    <td key={m.model_id} className="col-model-cell">
                                      <span className={`aa-rank-chip ${rankTierClass(v)}`}>
                                        {v === null ? '—' : panelScope === 'overall' ? v.toFixed(2) : String(v)}
                                      </span>
                                    </td>
                                  )
                                })}
                                <td className="col-num col-strong-num">
                                  {meanVal === null ? '—' : meanVal.toFixed(2)}
                                </td>
                                <td className="col-num col-paper-ref">
                                  {paperVal === null ? '—' : paperVal.toFixed(2)}
                                </td>
                                <td className="col-num aa-range-cell">
                                  {minVal === null || maxVal === null
                                    ? '—'
                                    : panelScope === 'overall'
                                      ? `${minVal.toFixed(2)}–${maxVal.toFixed(2)}`
                                      : `${minVal}–${maxVal}`}
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {panelLayout === 'matrix' && panelScope !== 'overall' && focusedTheory && (
                    <div className="aa-rationale-drawer">
                      <div className="aa-rationale-head">
                        <strong>
                          {panelScope} · {theoryById.get(focusedTheory)?.name}
                        </strong>
                        <button type="button" className="btn-ghost" onClick={() => setFocusedTheory(null)}>收起</button>
                      </div>
                      <div className="aa-rationale-grid">
                        {models.map(m => {
                          const item = m.by_case[panelScope]?.find(r => r.theory === focusedTheory)
                          return (
                            <div key={m.model_id} className="aa-rationale-card">
                              <div className="aa-model-tile-head">
                                <ModelLogo modelId={m.model_id} displayName={m.display_name} color={m.color} size={16} />
                                <strong>{m.display_name}</strong>
                                <span className="aa-case-tag">第 {item?.rank ?? '—'} 名</span>
                              </div>
                              <p>{item?.rationale || '未提供理由'}</p>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )}

                  {panelLayout === 'cards' && (
                    <div className="aa-panel-cards-grid">
                      {models.map(m => {
                        const items =
                          panelScope === 'overall'
                            ? theories
                                .map(t => ({
                                  theory: t.id,
                                  score: m.theory_means[t.id],
                                  rationale: '',
                                }))
                                .sort((a, b) => a.score - b.score || (orderIndex.get(a.theory) ?? 0) - (orderIndex.get(b.theory) ?? 0))
                            : (m.by_case[panelScope] ?? []).map(r => ({
                                theory: r.theory,
                                score: r.rank,
                                rationale: r.rationale,
                              }))
                        return (
                          <div key={m.model_id} className="aa-model-panel-card">
                            <div className="aa-model-panel-head" style={{ borderTopColor: m.color }}>
                              <div className="aa-model-card-brand">
                                <span className="aa-model-logo-badge">
                                  <ModelLogo modelId={m.model_id} displayName={m.display_name} color={m.color} size={20} />
                                </span>
                                <div>
                                  <h3>{m.display_name}</h3>
                                  <span className="aa-card-sub">{m.provider} · {m.covered_cases}/{cases.length} 案</span>
                                </div>
                              </div>
                            </div>
                            <ol className="aa-panel-ol">
                              {items.map((item, idx) => {
                                const t = theoryById.get(item.theory)
                                return (
                                  <li key={item.theory} className="aa-panel-li">
                                    <div className="aa-panel-li-top">
                                      <span className="aa-rank-num">{idx + 1}</span>
                                      <span className="aa-panel-li-name">{t?.name ?? item.theory}</span>
                                      <span className={`aa-pill aa-card-score-pill ${pillTierClass(item.score)}`}>
                                        {panelScope === 'overall' ? item.score.toFixed(2) : String(item.score)}
                                      </span>
                                    </div>
                                    {item.rationale && <p className="aa-panel-li-rationale">{item.rationale}</p>}
                                  </li>
                                )
                              })}
                            </ol>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </section>

        {/* SECTION 2: Correlation */}
        <section id="agreement" className="aa-card">
          <div className="aa-card-head">
            <div>
              <h2>排序相关性</h2>
              <p className="aa-card-sub">Spearman ρ · {corrScopeLabel}</p>
            </div>
            {variantMode !== 'compare' && activeW.value && (
              <span className="aa-sample-badge">
                {activeW.label} = {activeW.value}
              </span>
            )}
          </div>

          {variantMode === 'compare' ? (
            <>
              <div className="aa-dual-corr-grid">
                {renderCorrelationMatrix(originalData, '案情原文')}
                {renderCorrelationMatrix(neutralData, '简化案情')}
              </div>

              {pairedModels.length > 0 && (
                <div className="aa-self-rho-block">
                  <div className="aa-corr-block-head">
                    <strong>同一模型的两版排序相关性</strong>
                    {avgSelfRho && <span className="aa-meta-pill">平均 ρ = {avgSelfRho}</span>}
                  </div>
                  <div className="aa-self-rho-strip">
                    {pairedModels.map(pm => (
                      <div key={pm.model_id} className="aa-self-rho-item">
                        <div className="aa-th-model">
                          <ModelLogo modelId={pm.model_id} displayName={pm.display_name} color={pm.color} size={16} />
                          <span>{pm.display_name}</span>
                        </div>
                        <strong>{pm.selfRho === null ? '—' : pm.selfRho.toFixed(3)}</strong>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : (
            renderCorrelationMatrix(activeData)
          )}
        </section>

        {/* SECTION 3: Paper Baseline */}
        <section id="paper-baseline" className="aa-card">
          <div className="aa-card-head">
            <h2>论文基准</h2>
          </div>

          <div className="aa-board-wrap">
            <table className="aa-board aa-baseline-summary-table">
              <thead>
                <tr>
                  <th className="col-theory aa-sticky-col">国际关系理论</th>
                  <th className="col-num" aria-sort={baselineSortCol === 'table3' ? 'ascending' : 'none'}>
                    <button
                      type="button"
                      className={`aa-sort-btn ${baselineSortCol === 'table3' ? 'is-active' : ''}`}
                      onClick={() => setBaselineSortCol('table3')}
                    >
                      表 3 · 全部 20 案{baselineSortCol === 'table3' ? ' ▲' : ''}
                    </button>
                  </th>
                  <th className="col-num" aria-sort={baselineSortCol === 'table1' ? 'ascending' : 'none'}>
                    <button
                      type="button"
                      className={`aa-sort-btn ${baselineSortCol === 'table1' ? 'is-active' : ''}`}
                      onClick={() => setBaselineSortCol('table1')}
                    >
                      表 1 · A 组（历史 10 案）{baselineSortCol === 'table1' ? ' ▲' : ''}
                    </button>
                  </th>
                  <th className="col-num" aria-sort={baselineSortCol === 'table2' ? 'ascending' : 'none'}>
                    <button
                      type="button"
                      className={`aa-sort-btn ${baselineSortCol === 'table2' ? 'is-active' : ''}`}
                      onClick={() => setBaselineSortCol('table2')}
                    >
                      表 2 · B 组（2017–2026）{baselineSortCol === 'table2' ? ' ▲' : ''}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {baselineSorted.map(t => {
                  const s3 = baseline.table_3.published_summary[t.id]
                  const s1 = baseline.table_1.rows[t.id].published_summary
                  const s2 = baseline.table_2.rows[t.id].published_summary
                  return (
                    <tr key={t.id}>
                      <td className="col-theory aa-sticky-col">
                        <div className="aa-theory-name">{t.name}</div>
                        <div className="aa-theory-meta">{SCHOLAR_NAMES[t.id]}</div>
                      </td>
                      <td className={`col-num ${baselineSortCol === 'table3' ? 'col-strong-num' : ''}`}>{s3.toFixed(2)}</td>
                      <td className={`col-num ${baselineSortCol === 'table1' ? 'col-strong-num' : ''}`}>{s1.toFixed(2)}</td>
                      <td className={`col-num ${baselineSortCol === 'table2' ? 'col-strong-num' : ''}`}>{s2.toFixed(2)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          <div id="paper-baseline-cases" className="aa-subblock">
            <div className="aa-card-head">
              <h3>逐案平均名次（12 × 20）</h3>
              <div className="aa-segmented" role="tablist" aria-label="原刊案例分组">
                {(
                  [
                    ['all', '全部 20 案'],
                    ['A', '表 1 · A 组'],
                    ['B', '表 2 · B 组'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={matrixGroup === key}
                    className={matrixGroup === key ? 'is-active' : ''}
                    onClick={() => setMatrixGroup(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="aa-case-text-card" aria-live="polite">
              <div className="aa-case-title-row">
                <span className="aa-case-code">{activeMatrixCase.id}</span>
                <strong>{activeMatrixCase.title}</strong>
                <span className="aa-case-tag">{DOMAIN_LABEL[activeMatrixCase.domain] ?? activeMatrixCase.domain}</span>
                <span className="aa-case-tag">{activeMatrixCase.era}</span>
                <div className="aa-case-inline-actions">
                  <button
                    type="button"
                    className="aa-inline-toggle"
                    onClick={() => setShowBaselineRewrite(v => !v)}
                  >
                    {showBaselineRewrite ? '收起简化文本' : '查看简化文本'}
                  </button>
                  <button
                    type="button"
                    className="aa-inline-toggle is-accent"
                    onClick={() => jumpToCaseInPanel(activeMatrixCase.id)}
                  >
                    查看模型排序
                  </button>
                </div>
              </div>
              {showBaselineRewrite ? (
                <div className="aa-dual-case-box aa-dual-case-inline">
                  <div className="aa-dual-case-col">
                    <div className="aa-mini-label">案情原文</div>
                    <p className="aa-prewrap">{activeMatrixCase.paper_description || '该案原文暂缺'}</p>
                  </div>
                  <div className="aa-dual-case-col">
                    <div className="aa-mini-label">简化案情</div>
                    <p className="aa-prewrap">{activeMatrixCase.description}</p>
                  </div>
                </div>
              ) : (
                <p className="aa-prewrap">{activeMatrixCase.paper_description || '该案原文暂缺'}</p>
              )}
            </div>

            <div className="aa-matrix-wrap">
              <table className="aa-matrix">
                <thead>
                  <tr>
                    <th scope="col" className="aa-sticky-col">理论</th>
                    {visibleMatrixCases.map(c => (
                      <th scope="col" key={c.id} className={activeMatrixCase.id === c.id ? 'is-selected-col' : ''}>
                        <button
                          type="button"
                          className="aa-col-btn"
                          onClick={() => setSelectedCaseId(c.id)}
                          title={`${c.id} ${c.title}`}
                        >
                          <span>{c.id}</span>
                          <small>{c.title}</small>
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {allSortedByTable3.map(t => (
                    <tr key={t.id}>
                      <th scope="row" className="aa-sticky-col">{t.name}</th>
                      {visibleMatrixCases.map(c => {
                        const table = c.group === 'A' ? baseline.table_1 : baseline.table_2
                        const val = table.rows[t.id].cases[c.id]
                        return (
                          <td key={c.id} className={`aa-cell ${activeMatrixCase.id === c.id ? 'is-selected-col' : ''}`}>
                            <button
                              type="button"
                              className={rankTierClass(val)}
                              onClick={() => setSelectedCaseId(c.id)}
                              aria-label={`${c.id} ${c.title}，${t.name}，名次 ${val.toFixed(2)}`}
                            >
                              {val.toFixed(2)}
                            </button>
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        {/* SECTION 4: Prompt & Sources */}
        <section id="sources" className="aa-card">
          <div className="aa-card-head">
            <h2>提示词与来源</h2>
            {issueSubmitUrl && (
              <a
                className="btn-outline"
                href={issueSubmitUrl}
                target="_blank"
                rel="noreferrer"
              >
                提交评测结果
              </a>
            )}
          </div>

          <details className="aa-details">
            <summary>统一主提示词</summary>
            <div className="aa-details-body">
              <blockquote className="aa-prompt-quote">{prompts.paper_exact}</blockquote>
              <CopyButton text={prompts.paper_exact} label="复制主提示词" />
            </div>
          </details>

          <p className="aa-citation">
            阎学通、沈宏叡：《国际关系理论解释力的检验及范式启示》，《国际政治科学》2026 年第 11 卷第 4 期，第 4 页、第 10–12 页，DOI: 10.16513/j.cnki.qjip.20261202.002。
            {baseline.table_3.source.url && (
              <>
                {' '}
                <a href={baseline.table_3.source.url} target="_blank" rel="noreferrer">
                  期刊页面
                </a>
              </>
            )}
          </p>
        </section>
      </main>
    </div>
  )
}
