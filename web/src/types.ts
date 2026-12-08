export const promptModes = ['paper_exact', 'shuffled_order', 'named_with_premises', 'blind_with_premises'] as const
export const caseFramings = ['project_neutral', 'paper_original', 'user_custom', 'user_local_original'] as const
export type PromptVariantKey = 'neutral' | 'original'
export const outputFormats = ['free_text', 'json_prompt_suffix', 'api_structured_json'] as const

export interface Conditions {
  prompt_mode: typeof promptModes[number]
  case_framing: typeof caseFramings[number]
  output_format: typeof outputFormats[number]
}
export interface RoundSettings extends Conditions {
  case_id: string
  case_text?: string
  round_index: number
  seed: number
}
export interface RoundInput extends Readonly<RoundSettings> {
  readonly case_text: string
  readonly theory_order: readonly string[]
  readonly blind_label_map: Readonly<Record<string, string>> | null
  readonly rendered_prompt: string
  readonly input_sha256: string
}
export interface Theory {
  id: string
  name: string
  prompt_name: string
  prompt_order_index: number
  aliases: string[]
  macro_paradigm: string
  scholar_background: string
  analytical_focus: string
  classification_source: Record<string, string>
  premise: string
}
export interface Source { title: string; url?: string; locator?: string; page?: number; table?: number }
export interface Case {
  id: string
  group: 'A' | 'B'
  title: string
  domain: string
  nature: string
  era: string
  description: string
  paper_description?: string
  time_cutoff: string
  framing_notes: string
  factual_sources: Source[]
}
export interface Prompts { source: Source; paper_exact: string; json_prompt_suffix: string; api_response_format: Record<string, unknown> }
export interface GroupTable {
  source: Source
  rows: Record<string, { cases: Record<string, number>; published_summary: number }>
}
export interface Baseline {
  table_1: GroupTable
  table_2: GroupTable
  table_3: { source: Source; published_summary: Record<string, number> }
}
export interface Domain { theories: Theory[]; cases: Case[]; prompts: Prompts; baseline: Baseline }
export interface ModelCaseRankItem {
  theory: string
  rank: number
  rationale: string
}
export interface ModelRunSummary {
  model_id: string
  display_name: string
  provider: string
  color: string
  evaluated_at: string
  valid_rounds: number
  covered_cases: number
  total_cases: number
  spearman_vs_paper: number | null
  top1_theory: string
  case_top1s: Record<string, string>
  theory_means: Record<string, number>
  by_case: Record<string, ModelCaseRankItem[]>
}
export interface CasePanelStats {
  kendall_w: number
  top1_agree: number
  top1_pairs: number
  max_spread: { theory: string; min_rank: number; max_rank: number; spread: number }
  pairwise_spearman: Record<string, number>
}
export interface BenchmarkVariantData {
  label: string
  updated_at: string | null
  condition: Conditions
  evaluated_cases: string[]
  paper_subset_means: Record<string, number>
  ensemble_means: Record<string, number>
  overall_pairwise_spearman: Record<string, number>
  case_stats: Record<string, CasePanelStats>
  models: ModelRunSummary[]
}
export interface BenchmarkRuns {
  updated_at: string | null
  condition: Conditions
  evaluated_cases: string[]
  paper_subset_means: Record<string, number>
  ensemble_means: Record<string, number>
  overall_pairwise_spearman: Record<string, number>
  case_stats: Record<string, CasePanelStats>
  models: ModelRunSummary[]
  variants?: Partial<Record<PromptVariantKey, BenchmarkVariantData>>
}
export interface RankItem {
  theory: string
  rank: number
  explanation: string
  discrepancy: string
  rationale: string
  missing_rationale: boolean
}
export interface Parsed {
  status: 'valid' | 'needs_review'
  rankings: RankItem[]
  diagnostics: string[]
  parser_version: string
}
export const sources = ['api_live', 'cli_benchmark', 'manual_paste', 'imported_json'] as const
export interface AttemptRaw {
  parser_version: string
  model_id: string
  reported_model: string | null
  provider: string
  sampling_params: { temperature?: number; max_tokens?: number }
  timestamp: string
  source: typeof sources[number]
  raw_response: string
  input_sha256: string
  error: string | null
}
export interface Attempt extends AttemptRaw { parsed?: Parsed }
export interface ManualReview extends Parsed { manually_edited: true }
export interface Participant { model_id: string; attempts: Attempt[]; manual_review?: ManualReview }
export interface Battle { input: RoundInput; participants: Participant[] }
export interface Snapshot { schema_version: 1; rounds: Battle[] }
