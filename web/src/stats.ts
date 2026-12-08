import { validateRankings } from './parser'
import type { Battle, Conditions, Participant, RankItem } from './types'

export const conditionFields = ['prompt_mode', 'case_framing', 'output_format'] as const
export const conditionsOf = ({prompt_mode, case_framing, output_format}: Conditions): Conditions =>
  ({prompt_mode, case_framing, output_format})
export const conditionKey = (input: Conditions) => JSON.stringify(conditionFields.map(key => input[key]))

export function chosen(participant: Participant) {
  return participant.manual_review ?? participant.attempts.at(-1)?.parsed
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
const mean = (values: number[]) => sum(values) / values.length

export function battleStats(rankings: RankItem[][], ids: string[]) {
  if (rankings.some(rows => validateRankings(rows, ids).length)) throw new Error('需要完整排序。')
  const votes = rankings.map(rows => new Map(rows.map(r => [r.theory, r.rank])))
  const m = votes.length
  const n = ids.length
  const top1 = { agreements: 0, comparisons: m * (m - 1) / 2 }
  const winners = rankings.map(rows => rows.find(r => r.rank === 1)?.theory)
  for (let i = 0; i < m; i++) for (let j = i + 1; j < m; j++) {
    if (winners[i] === winners[j]) top1.agreements++
  }
  const byTheory = ids.map(t => votes.map(v => v.get(t)!))
  const spearman = m === 2 ? 1 - 6 * sum(byTheory.map(([a,b]) => (a-b)**2)) / (n * (n*n-1)) : null
  const kendall_w = m >= 2 ? 3 * sum(byTheory.map(v => (2*sum(v) - m*(n+1))**2)) / (m*m*(n**3-n)) : null
  const spreads = m >= 2 ? byTheory.map(v => Math.max(...v) - Math.min(...v)) : []
  const spread = Math.max(...spreads)
  const max_disagreement = m >= 2 ? { spread, theories: ids.filter((_,i) => spreads[i] === spread).sort() } : null
  return { valid_models: m, spearman, kendall_w, top1, max_disagreement }
}

function getOrCreate<K,V>(map: Map<K,V>, key: K, create: () => V) {
  if (!map.has(key)) map.set(key, create())
  return map.get(key)!
}

export function aggregate(rounds: Battle[], ids: string[]) {
  const groups = new Map<string, Battle[]>()
  for (const battle of rounds) getOrCreate(groups, conditionKey(battle.input), () => []).push(battle)
  return [...groups.values()].map(entries => {
    const cases = new Map<string, Pick<Battle['input'], 'case_id' | 'case_text'>>()
    const models = new Map<string, Map<string, Map<string, number>[]>>()
    for (const {input, participants} of entries) {
      const key = JSON.stringify([input.case_id, input.case_text])
      cases.set(key, { case_id: input.case_id, case_text: input.case_text })
      for (const p of participants) {
        if (!p.model_id) continue
        const recorded = getOrCreate(models, p.model_id, () => new Map())
        const parsed = chosen(p)
        if (parsed?.status === 'valid') {
          getOrCreate(recorded, key, () => []).push(new Map(parsed.rankings.map(r => [r.theory, r.rank])))
        }
      }
    }
    const shared = [...cases.keys()].filter(key => models.size && [...models.values()].every(model => model.has(key)))
    return {
      conditions: conditionsOf(entries[0].input),
      byCase: [...models].flatMap(([model_id, recorded]) => [...recorded].map(([key, votes]) => ({
        model_id, ...cases.get(key)!, valid_rounds: votes.length,
        scores: Object.fromEntries(ids.map(id => {
          const values = votes.map(v => v.get(id)!)
          const average = mean(values)
          const sd = values.length === 1 ? null : Math.sqrt(sum(values.map(v => (v - average)**2)) / (values.length - 1))
          return [id, { mean: average, sd }]
        })),
      }))),
      acrossCases: [...models].map(([model_id, recorded]) => {
        const scores = shared.length ? ids.map(id => mean(shared.map(c => mean(recorded.get(c)!.map(v => v.get(id)!))))) : []
        return { model_id, covered_cases: shared.length, total_cases: cases.size,
          valid_rounds: sum(shared.map(c => recorded.get(c)!.length)),
          scores: Object.fromEntries(scores.map((score, i) =>
            [ids[i], { mean: score, rank: 1 + scores.filter(v => v < score).length }])),
        }
      }),
    }
  })
}

export const tier = (score: number) => score < 5 ? 'strong' : score <= 8 ? 'medium' : 'weak'
