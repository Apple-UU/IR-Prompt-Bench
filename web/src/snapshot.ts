import { sha256 } from './prompts'
import { object, validateRankings } from './parser'
import { caseFramings, outputFormats, promptModes, sources } from './types'
import type { Attempt, Battle, Parsed, RankItem, RoundInput, Snapshot } from './types'

const text = (value: unknown) => {
  if (typeof value !== 'string') throw new Error('快照文本字段无效。')
  return value
}
const number = (value: unknown) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('快照数值字段无效。')
  return value
}
const array = (value: unknown): unknown[] => {
  if (!Array.isArray(value)) throw new Error('快照列表字段无效。')
  return value
}
const member = <T extends string>(value: unknown, allowed: readonly T[]) => {
  if (!allowed.includes(value as T)) throw new Error('快照的实验条件或来源无效。')
  return value as T
}

function publicRank(value: unknown): RankItem {
  const {theory, rank, explanation, discrepancy, rationale, missing_rationale} = object(value)
  if (typeof missing_rationale !== 'boolean' || missing_rationale !== !text(rationale).trim()) {
    throw new Error('快照的理由标记无效。')
  }
  return { theory: text(theory), rank: number(rank), explanation: text(explanation),
    discrepancy: text(discrepancy), rationale: text(rationale), missing_rationale }
}

function publicParsing(value: unknown, ids: string[]): Parsed {
  const {status, rankings, diagnostics, parser_version} = object(value)
  const result = { status: member(status, ['valid', 'needs_review'] as const), rankings: array(rankings).map(publicRank),
    diagnostics: array(diagnostics).map(text), parser_version: text(parser_version) }
  if (result.status === 'valid' && (result.diagnostics.length || validateRankings(result.rankings, ids).length)) {
    throw new Error('快照标为有效的排序未通过验证。')
  }
  if (result.status === 'needs_review' && !result.diagnostics.length) throw new Error('快照缺少复核原因。')
  return result
}

function publicInput(value: unknown, ids: string[]): RoundInput {
  const data = object(value)
  const format = member(data.output_format, outputFormats)
  const mode = member(data.prompt_mode, promptModes)
  const order = array(data.theory_order).map(text)
  const blind = data.blind_label_map === null ? null : object(data.blind_label_map)
  const full = (values: unknown[]) => values.length === ids.length && ids.every(id => values.includes(id))
  if (!full(order) || (mode === 'blind_with_premises') !== Boolean(blind)
    || (blind && (!full(Object.values(blind)) || Object.keys(blind).some(label => !/^理论 [A-L]$/.test(label))))) {
    throw new Error('快照的理论顺序或盲测映射无效。')
  }
  const round_index = number(data.round_index), seed = number(data.seed)
  if (![round_index, seed].every(n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff)) throw new Error('快照轮次或种子无效。')
  const input_sha256 = text(data.input_sha256)
  if (!/^[0-9a-f]{64}$/.test(input_sha256)) throw new Error('快照摘要格式无效。')
  return Object.freeze({ case_id: text(data.case_id), round_index, seed, prompt_mode: mode,
    case_framing: member(data.case_framing, caseFramings), output_format: format, case_text: text(data.case_text),
    theory_order: Object.freeze(order), blind_label_map: blind && Object.freeze(blind as Record<string, string>),
    rendered_prompt: text(data.rendered_prompt), input_sha256 })
}

function publicAttempt(value: unknown, ids: string[], input: RoundInput, model: string): Attempt {
  const data = object(value)
  if (data.input_sha256 !== input.input_sha256 || data.model_id !== model) throw new Error('快照的回答与轮次或模型不匹配。')
  const params = object(data.sampling_params)
  return { parser_version: text(data.parser_version), model_id: model,
    reported_model: data.reported_model === null ? null : text(data.reported_model), provider: text(data.provider),
    sampling_params: { ...(params.temperature !== undefined ? {temperature: number(params.temperature)} : {}),
      ...(params.max_tokens !== undefined ? {max_tokens: number(params.max_tokens)} : {}) },
    timestamp: text(data.timestamp), source: member(data.source, sources), raw_response: text(data.raw_response),
    input_sha256: input.input_sha256, error: data.error === null ? null : text(data.error),
    parsed: publicParsing(data.parsed, ids) }
}

function project(value: unknown, ids: string[]): Snapshot {
  const data = object(value)
  if (data.schema_version !== 1) throw new Error('快照版本不受支持。')
  const rounds = array(data.rounds).map(entry => {
    const battle = object(entry)
    const input = publicInput(battle.input, ids)
    const participants = array(battle.participants).map(value => {
      const data = object(value)
      const model_id = text(data.model_id)
      const attempts = array(data.attempts).map(a => publicAttempt(a, ids, input, model_id))
      if (data.manual_review === undefined) return { model_id, attempts }
      if (!attempts.length || object(data.manual_review).manually_edited !== true) throw new Error('快照的人工修订来源无效。')
      return { model_id, attempts, manual_review: { ...publicParsing(data.manual_review, ids), manually_edited: true as const } }
    })
    if (participants.length < 2 || participants.length > 4 || participants.some(p => !p.model_id.trim()) ||
      new Set(participants.map(p => p.model_id)).size !== participants.length) throw new Error('快照需要 2 至 4 个不同的模型。')
    return { input, participants }
  })
  if (!rounds.length) throw new Error('快照没有轮次。')
  const keys = rounds.map(r => JSON.stringify([r.input.case_id, r.input.case_text, r.input.round_index, r.input.seed,
    r.input.prompt_mode, r.input.case_framing, r.input.output_format]))
  if (new Set(keys).size !== keys.length) throw new Error('快照包含重复轮次。')
  return { schema_version: 1, rounds }
}

export function exportSnapshot(rounds: Battle[], ids: string[], key = '') {
  const json = JSON.stringify(project({schema_version: 1, rounds}, ids), null, 2)
  if (key && (json.includes(key) || json.includes(JSON.stringify(key).slice(1,-1)))) {
    throw new Error('本轮记录中含有当前的 API 密钥，请先修订记录或开启新一轮。')
  }
  return json
}

export async function importSnapshot(json: string, ids: string[]) {
  const snapshot = project(JSON.parse(json), ids)
  for (const {input} of snapshot.rounds) {
    if (await sha256(input.rendered_prompt) !== input.input_sha256) throw new Error('快照的输入摘要校验失败。')
  }
  return snapshot
}
