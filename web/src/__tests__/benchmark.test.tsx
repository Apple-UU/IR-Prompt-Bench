// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import baseline from '../../../data/paper_baseline.json'
import cases from '../../../data/cases.json'
import prompts from '../../../data/prompts.json'
import theories from '../../../data/theories.json'
import runs from '../../../data/benchmark_runs.json'
import { BenchmarkApp } from '../BenchmarkApp'
import type { BenchmarkRuns, Case, Domain } from '../types'

const domain: Domain = { baseline, cases: cases as Case[], prompts, theories }

let root: ReturnType<typeof createRoot>
let mount: HTMLDivElement

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  await act(async () => root.render(<BenchmarkApp domain={domain} runs={runs as BenchmarkRuns} />))
})

afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  vi.unstubAllGlobals()
})

it('renders clean original-first panel with zero eyebrow slogans or paste form', async () => {
  const text = mount.textContent ?? ''
  const tabs = [...mount.querySelectorAll<HTMLButtonElement>('.aa-variant-tabs button')]
  expect(tabs.map(b => b.textContent?.trim())).toEqual([
    '原文案例提示词',
    '简化案例提示词',
    '双版本对照',
  ])
  expect(tabs[0].getAttribute('aria-selected')).toBe('true')
  expect(text).toContain('国际关系理论的多模型排序')
  expect(text).toContain('数据更新于 2026-12-08')
  expect(text).toContain('OpenRouter')
  expect(text).toContain('temperature = 0.3')
  expect(text).toContain('DeepSeek V4 Pro')
  expect(text).toContain('Qwen 4 Max')
  expect(text).toContain('Kimi K3.1 Pro')
  expect(text).toContain('GLM-5.4')
  expect(text).toContain('MiniMax M4')
  expect(text).toContain('与原刊表 3 的 ρ')
  expect(text).toContain('提示词与来源')

  // Removed AI eyebrows, paste drawer, footer, and judgmental terms
  expect(mount.querySelector('textarea')).toBeNull()
  expect(mount.querySelector('footer')).toBeNull()
  expect(text).not.toContain('案情表述稳健性对照')
  expect(text).not.toContain('措辞中立')
  expect(text).not.toContain('中国学者')
  expect(text).not.toContain('西方学者')

  // Defaults to model cards view with brand logos and 3-tier score pills
  expect(mount.querySelectorAll('.aa-model-panel-card')).toHaveLength(5)
  expect(mount.querySelectorAll('.aa-model-panel-card .aa-model-logo')).toHaveLength(5)
  expect(mount.querySelector('.aa-card-score-pill.pill-strong')).not.toBeNull()
  expect(mount.querySelector('.aa-card-score-pill.pill-medium')).not.toBeNull()
  expect(mount.querySelector('.aa-card-score-pill.pill-weak')).not.toBeNull()

  // Open in-place case full-text catalog without jumping away
  const catalogBtn = [...mount.querySelectorAll('button')].find(b => b.textContent?.trim() === '案例全文')!
  expect(catalogBtn.getAttribute('aria-expanded')).toBe('false')
  await act(async () => catalogBtn.click())
  expect(catalogBtn.getAttribute('aria-expanded')).toBe('true')
  expect(mount.querySelector('.aa-catalog-drawer')).not.toBeNull()
  expect(mount.textContent).toContain('案情原文')
  expect(mount.textContent).toContain('简化案情')

  // Switch to table view and verify 3-tier rank color chips
  const tableBtn = [...mount.querySelectorAll('button')].find(b => b.textContent?.trim() === '表格')!
  await act(async () => tableBtn.click())
  expect(mount.querySelector('.aa-rank-chip.cell-strong')).not.toBeNull()
  expect(mount.querySelector('.aa-rank-chip.cell-medium')).not.toBeNull()
  expect(mount.querySelector('.aa-rank-chip.cell-weak')).not.toBeNull()

  // Select single case via dropdown and verify original prompt copy button & Table 2 rho
  const caseSelect = mount.querySelector<HTMLSelectElement>('select[aria-label="选择案例"]')!
  await act(async () => {
    caseSelect.value = 'B1'
    caseSelect.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(mount.textContent).toContain('以往美国政府都拒绝了以色列总理内塔尼亚胡')
  expect(mount.textContent).toContain('复制本案提示词')
  expect(mount.textContent).toContain('与原刊表 2 本案的 ρ')

  // Expand rationale for first theory row
  const firstTheoryBtn = mount.querySelector<HTMLButtonElement>('.aa-theory-btn')!
  expect(firstTheoryBtn.getAttribute('aria-expanded')).toBe('false')
  await act(async () => firstTheoryBtn.click())
  expect(firstTheoryBtn.getAttribute('aria-expanded')).toBe('true')
  expect(mount.querySelector('.aa-rationale-drawer')).not.toBeNull()
})

it('renders neutral paired dual-version comparison and dual correlation matrices', async () => {
  const compareTab = [...mount.querySelectorAll<HTMLButtonElement>('.aa-variant-tabs button')].find(
    b => b.textContent?.trim() === '双版本对照',
  )!
  await act(async () => compareTab.click())

  const text = mount.textContent ?? ''
  expect(text).toContain('5 款配对模型 · 20 个案例 · 100 个模型与案例配对')
  expect(text).toContain('Δ = 原文平均名次 − 简化平均名次')
  expect(text).toContain('同一模型的两版排序相关性')
  expect(mount.querySelectorAll('.aa-dual-corr-grid .aa-corr-table')).toHaveLength(2)
})
