import { caseFramings, outputFormats, promptModes } from './types'
import type { Domain, RoundInput, RoundSettings } from './types'

const MAX_UINT32 = 0xffffffff
const encoder = new TextEncoder()

export function permutation(ids: string[], caseId: string, round: number, seed: number, stream: string) {
  let state = 2166136261
  for (const byte of encoder.encode(JSON.stringify([caseId, round, seed, stream]))) {
    state = Math.imul(state ^ byte, 16777619) >>> 0
  }
  state ||= 0x6d2b79f5
  const result = [...ids]
  for (let i = result.length - 1; i > 0; i--) {
    const bound = i + 1
    const limit = Math.floor(MAX_UINT32 / bound) * bound
    do {
      state ^= state << 13
      state ^= state >>> 17
      state = (state ^ (state << 5)) >>> 0
    } while (state > limit)
    const swap = (state - 1) % bound
    ;[result[i], result[swap]] = [result[swap], result[i]]
  }
  return result
}

export async function sha256(text: string) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoder.encode(text))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

const enumerateNames = (names: string[]) => names.slice(0, -1).join('、') + '和' + names.at(-1)

export async function freezeRound(settings: RoundSettings, domain: Domain): Promise<RoundInput> {
  const { case_id, round_index, seed, prompt_mode, case_framing, output_format } = settings
  if (typeof case_id !== 'string' || !case_id.trim() ||
      ![round_index, seed].every(n => Number.isInteger(n) && n >= 0 && n <= MAX_UINT32) ||
      !promptModes.includes(prompt_mode) || !caseFramings.includes(case_framing) || !outputFormats.includes(output_format)) {
    throw new Error('请检查案例、轮次、随机种子和实验条件。')
  }
  const case_text = case_framing === 'project_neutral'
    ? domain.cases.find(item => item.id === case_id)?.description : settings.case_text
  if (typeof case_text !== 'string' || !case_text.trim()) throw new Error('请提供案例题干。')
  const theories = [...domain.theories].sort((a, b) => a.prompt_order_index - b.prompt_order_index)
  const ids = theories.map(t => t.id)
  const byId = new Map(theories.map(t => [t.id, t]))
  const theory_order = prompt_mode === 'paper_exact' ? ids : permutation(ids, case_id, round_index, seed, 'order')
  const blind_label_map = prompt_mode === 'blind_with_premises'
    ? Object.freeze(Object.fromEntries(permutation(ids, case_id, round_index, seed, 'labels')
      .map((id, i) => ['理论 ' + String.fromCharCode(65 + i), id])))
    : null
  const inverse = new Map(Object.entries(blind_label_map ?? {}).map(([label, id]) => [id, label]))
  const label = (id: string) => inverse.get(id) ?? byId.get(id)!.prompt_name
  const names = enumerateNames(theories.map(t => t.prompt_name))
  let instruction = domain.prompts.paper_exact
  if (prompt_mode === 'named_with_premises' || prompt_mode === 'blind_with_premises') {
    instruction = instruction.replace(names, '下列各项理论及其核心命题') + '\n\n核心命题\n'
      + theory_order.map(id => label(id) + '：' + byId.get(id)!.premise).join('\n')
  } else if (prompt_mode === 'shuffled_order') {
    instruction = instruction.replace(names, enumerateNames(theory_order.map(label)))
  }
  let rendered_prompt = instruction + '\n\n待解释现象\n' + case_text
  if (output_format === 'json_prompt_suffix') {
    rendered_prompt += '\n\n' + domain.prompts.json_prompt_suffix.replace('{theory_label}', label(theory_order[0]))
  }
  return Object.freeze({ case_id, round_index, seed, prompt_mode, case_framing, output_format, case_text,
    theory_order: Object.freeze(theory_order), blind_label_map, rendered_prompt,
    input_sha256: await sha256(rendered_prompt) })
}
