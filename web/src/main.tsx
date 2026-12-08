import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BenchmarkApp } from './BenchmarkApp'
import type { BenchmarkRuns, Domain } from './types'
import './style.css'

const load = async <T,>(filename: string): Promise<T> => {
  const response = await fetch(import.meta.env.BASE_URL + 'data/' + filename + '.json')
  if (!response.ok) throw new Error('无法读取 ' + filename)
  return response.json()
}

const emptyRuns: BenchmarkRuns = {
  updated_at: null,
  condition: { prompt_mode: 'paper_exact', case_framing: 'project_neutral', output_format: 'free_text' },
  evaluated_cases: [],
  paper_subset_means: {},
  ensemble_means: {},
  overall_pairwise_spearman: {},
  case_stats: {},
  models: [],
}

function Root() {
  const [domain, setDomain] = useState<Domain>()
  const [runs, setRuns] = useState<BenchmarkRuns>(emptyRuns)
  const [error, setError] = useState('')

  useEffect(() => {
    Promise.all([
      load<Domain['theories']>('theories'),
      load<Domain['cases']>('cases'),
      load<Domain['prompts']>('prompts'),
      load<Domain['baseline']>('paper_baseline'),
      load<BenchmarkRuns>('benchmark_runs').catch(() => emptyRuns),
    ])
      .then(([theories, cases, prompts, baseline, loadedRuns]) => {
        setDomain({ theories, cases, prompts, baseline })
        setRuns(loadedRuns)
      })
      .catch(() => setError('数据加载失败，请刷新页面重试。'))
  }, [])

  if (error) return <div className="aa-state" role="alert">{error}</div>
  if (!domain) return <div className="aa-state" role="status">正在加载评测数据…</div>
  return <BenchmarkApp domain={domain} runs={runs} />
}

createRoot(document.getElementById('root')!).render(<Root />)
