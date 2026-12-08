import { describe, expect, it, vi } from 'vitest'
import fixtures from '../../../data/test_fixtures/arena_fixtures.json'
import theories from '../../../data/theories.json'
import caseData from '../../../data/cases.json'
import baseline from '../../../data/paper_baseline.json'
import prompts from '../../../data/prompts.json'
import { freezeRound, sha256 } from '../prompts'
import { parserVersion, parseResponse } from '../parser'
import { exportSnapshot, importSnapshot } from '../snapshot'
import { aggregate, battleStats, chosen, tier } from '../stats'
import { endpointUrl, requestModel } from '../providers'
import type { Battle, Case, Domain, RankItem, RoundSettings } from '../types'

const domain: Domain = { theories, cases: caseData as Case[], baseline, prompts }
const ids = theories.map(t => t.id)
const blindFixture = fixtures.freeze
const example = (name: string) => fixtures.parsing.find(p => p.name === name)!.raw
const freeze = (settings: Partial<RoundSettings> = {}) => freezeRound(
  { case_id: 'A4', round_index: 0, seed: 42, prompt_mode: 'paper_exact',
    case_framing: 'project_neutral', output_format: 'free_text', ...settings }, domain)

describe('paper data', () => {
  it('matches all 240 cells and 36 independently published summaries', async () => {
    const values: number[] = []
    let cells = 0
    let summaries = 0
    for (const [i, table] of [domain.baseline.table_1, domain.baseline.table_2].entries()) {
      expect(table.source.page).toBe(10 + i)
      expect(table.source.table).toBe(1 + i)
      expect(Object.keys(table.rows)).toEqual(fixtures.paper_baseline.order[i])
      for (const row of Object.values(table.rows)) {
        expect(Object.keys(row.cases)).toEqual(Array.from({ length: 10 }, (_, j) => 'AB'[i] + (j + 1)))
        values.push(...Object.values(row.cases), row.published_summary)
        cells += Object.keys(row.cases).length
        summaries++
      }
    }
    expect(baseline.table_3.source.page).toBe(12)
    expect(Object.keys(baseline.table_3.published_summary)).toEqual(fixtures.paper_baseline.order[2])
    values.push(...Object.values(baseline.table_3.published_summary))
    summaries += Object.keys(baseline.table_3.published_summary).length
    expect([cells, summaries]).toEqual([fixtures.paper_baseline.case_cells, fixtures.paper_baseline.published_summaries])
    expect(values.every(v => v === Number(v.toFixed(2)))).toBe(true)
    expect(await sha256(JSON.stringify(values.map(v => Math.round(v * 100))))).toBe(fixtures.paper_baseline.pdf_values_sha256)
    expect(baseline.table_3.published_summary.structural_realism).toBe(5.15)
  })
  it.each(fixtures.tiers)('assigns tier $tier to $score', ({ score, tier: expected }) => expect(tier(score)).toBe(expected))
})

describe('shared round and parser fixtures', () => {
  it('freezes the exact wording and attaches no JSON instructions in free text', async () => {
    const input = await freeze()
    expect(prompts.paper_exact).toBe(fixtures.paper_exact)
    expect(input.rendered_prompt).toBe(fixtures.paper_exact + '\n\n待解释现象\n' + input.case_text)
    expect(input.theory_order).toEqual(ids)
  })
  it('independently permutes labels and preserves the paired premise text', async () => {
    const settings = blindFixture.settings as RoundSettings
    const blind = await freeze(settings)
    const named = await freeze({ ...settings, prompt_mode: 'named_with_premises' })
    expect(await freeze(settings)).toEqual(blind)
    expect(blind.theory_order).toEqual(blindFixture.theory_order)
    expect(blind.input_sha256).toBe(blindFixture.input_sha256)
    expect(blind.blind_label_map).toEqual(blindFixture.blind_label_map)
    expect(Object.fromEntries(Object.entries(blind.blind_label_map!).map(([k,v]) => [v,k]))).toEqual(blindFixture.inverse)
    expect(Object.values(blind.blind_label_map!)).not.toEqual(blind.theory_order)
    expect(Object.isFrozen(blind.blind_label_map)).toBe(true)
    expect(Object.isFrozen(blind.theory_order)).toBe(true)
    expect(named.theory_order).toEqual(blind.theory_order)
    for (const t of theories) {
      expect(blind.rendered_prompt).toContain('：' + t.premise)
      expect(named.rendered_prompt).toContain(t.prompt_name + '：' + t.premise)
      expect(blind.rendered_prompt).not.toContain(t.prompt_name)
    }
  })
  it.each(fixtures.parsing)('parses $name with strict validity', item => {
    const parsed = parseResponse(item.raw, theories, item.blind ? blindFixture.blind_label_map : null, item.truncated)
    expect(parsed.status, JSON.stringify(parsed.diagnostics)).toBe(item.status)
    expect(parsed.diagnostics).toEqual(expect.arrayContaining(item.diagnostics))
  })
  it('retains the explanation and marks a missing rationale', () => {
    const ranked = parseResponse(example('intro_and_final'), theories, null).rankings[0]
    expect(ranked.explanation).toBe('示例段落')
    expect(ranked.missing_rationale).toBe(true)
  })
  it.each(fixtures.stats)('computes concordance for rho $spearman', item => {
    const rows = (order: string[]): RankItem[] => order.map((theory, i) => ({ theory, rank: i + 1,
      explanation: '', discrepancy: '', rationale: '', missing_rationale: true }))
    expect(battleStats([rows(item.left), rows(item.right)], ids)).toMatchObject({
      spearman: item.spearman, kendall_w: item.kendall_w, top1: item.top1,
    })
  })
})

async function fixtureRound(): Promise<Battle> {
  const input = await freeze()
  return { input, participants: fixtures.round_trip.models.map((model_id, i) => {
    const raw_response = example(fixtures.round_trip.parser_examples[i])
    return { model_id, attempts: [{ model_id, raw_response, reported_model: null,
      provider: 'local', sampling_params: {}, source: i === 0 ? 'manual_paste' : 'cli_benchmark',
      error: null, parser_version: parserVersion, timestamp: fixtures.round_trip.timestamp, input_sha256: input.input_sha256,
      parsed: parseResponse(raw_response, theories, null) }] }
  }) }
}

describe('snapshot and aggregation', () => {
  it('round-trips ranks, raw answers and original provenance with deterministic export', async () => {
    const battle = await fixtureRound()
    const serialized = exportSnapshot([battle], ids)
    const snapshot = await importSnapshot(serialized, ids)
    const imported = snapshot.rounds[0]
    expect(imported).toEqual(battle)
    expect(imported.participants.map(p => p.attempts[0].source)).toEqual(fixtures.round_trip.sources)
    const stats = (b: Battle) => battleStats(b.participants.map(p => chosen(p)!.rankings), ids)
    expect(stats(imported)).toEqual(stats(battle))
    expect(exportSnapshot(snapshot.rounds, ids)).toBe(serialized)
    await expect(importSnapshot(serialized.replace(battle.input.input_sha256, 'f'.repeat(64)), ids)).rejects.toThrow()
  })
  it('rejects tampered inputs and leaves unrecognized secret fields out of exports', async () => {
    const battle = await fixtureRound()
    const tampered = { ...battle, input: { ...battle.input, rendered_prompt: battle.input.rendered_prompt + ' ' } }
    await expect(importSnapshot(exportSnapshot([tampered], ids), ids)).rejects.toThrow('摘要')
    const unsafe = { ...battle, key: 'secret-fixture' }
    expect(exportSnapshot([unsafe], ids)).not.toContain('secret-fixture')
    expect(() => exportSnapshot([battle], ids, 'fixture-a')).toThrow()
  })
  it('limits aggregation to shared cases and shows null SD for one valid round', async () => {
    const entry = await fixtureRound()
    const next = { ...entry, input: await freeze({ case_id: 'A1' }), participants: [
      entry.participants[0], { ...entry.participants[1], attempts: [] },
    ] }
    const summary = aggregate([entry, next], ids)[0]
    expect(summary.acrossCases.map(r => [r.valid_rounds, r.covered_cases, r.total_cases])).toEqual([[1,1,2],[1,1,2]])
    expect(summary.byCase[0].scores[ids[0]]).toEqual({mean: 1, sd: null})
  })
})

describe('BYOK transport', () => {
  it.each([[401,'auth'], [403,'auth'], [429,'rate_limit'], [503,'server']] as const)('maps HTTP %s to %s', async (status, error) => {
    const stub = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('', { status }))
    try {
      const result = await requestModel(endpointUrl('https://example.test/chat')!, 'test-key', 'test-model', await freeze(), {}, 1, new AbortController(), prompts.api_response_format)
      expect(result.error).toBe(error)
    } finally {
      stub.mockRestore()
    }
  })
  it('preserves truncated text, redacts echoed keys and sends frozen message verbatim', async () => {
    const input = await freeze()
    const stub = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
      model: 'test-model', choices: [{finish_reason:'length', message:{content: 'abc test-key def'}}],
    }))
    try {
      const result = await requestModel(endpointUrl('https://example.test/chat')!, 'test-key', 'test-model', input, {}, 1, new AbortController(), prompts.api_response_format)
      const options = stub.mock.calls[0][1]!
      expect(JSON.parse(String(options.body)).messages).toEqual([{role:'user',content:input.rendered_prompt}])
      expect(options.redirect).toBe('error')
      expect(result).toMatchObject({error:'truncated',raw_response:'abc [已移除密钥] def'})
    } finally {
      stub.mockRestore()
    }
  })
  it('uses a shared JSON Schema and cancels only the selected model', async () => {
    const endpoint = endpointUrl('https://example.test/chat')!
    const input = await freeze({ output_format: 'api_structured_json' })
    expect(input.rendered_prompt).toBe((await freeze()).rendered_prompt)
    const stub = vi.spyOn(globalThis, 'fetch').mockImplementationOnce((_url, options) =>
      new Promise((_resolve, reject) => options!.signal!.addEventListener('abort',
        () => reject(new DOMException('Aborted', 'AbortError')), { once: true })))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'fixture answer' } }] }))
    const first = new AbortController()
    const second = new AbortController()
    try {
      const jobs = [first, second].map((controller,i) =>
        requestModel(endpoint, 'test-key', 'fixture-' + i, input, {}, 1, controller, prompts.api_response_format))
      first.abort()
      const results = await Promise.all(jobs)
      expect(results[0].error).toBe('cancelled')
      expect(results[1]).toMatchObject({ error: null, raw_response: 'fixture answer' })
      expect(second.signal.aborted).toBe(false)
      const bodies = stub.mock.calls.map(([,options]) => JSON.parse(String(options!.body)))
      expect(bodies[0].messages).toEqual(bodies[1].messages)
      expect(bodies[0].response_format).toEqual(prompts.api_response_format)
    } finally {
      stub.mockRestore()
    }
  })
  it('separates network failures from independent timeouts', async () => {
    const endpoint = endpointUrl('https://example.test/chat')!
    const input = await freeze()
    const stub = vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('transport failure'))
      .mockImplementationOnce((_url, options) => new Promise((_resolve, reject) =>
        options!.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })))
    try {
      const request = (timeout: number) =>
        requestModel(endpoint, 'test-key', 'fixture-model', input, {}, timeout, new AbortController(), prompts.api_response_format)
      expect((await request(1)).error).toBe('network')
      expect((await request(0.01)).error).toBe('timeout')
    } finally {
      stub.mockRestore()
    }
  })

})
