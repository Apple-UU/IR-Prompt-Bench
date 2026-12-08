import type { AttemptRaw, RoundInput } from './types'

export const openRouter = 'https://openrouter.ai/api/v1/chat/completions'

export function endpointUrl(value: string) {
  try {
    const url = new URL(value.trim())
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
      && !/[\s\\?#]/.test(value.trim())) return url
  } catch {
    return null
  }
  return null
}

export function redact(value: string, key: string) {
  return key ? value.replaceAll(key, '[已移除密钥]') : value
}

const httpError = (status: number) => {
  if (status === 401 || status === 403) return 'auth'
  if (status === 429) return 'rate_limit'
  return status >= 500 ? 'server' : 'http_' + status
}

type ResponseFields = Pick<AttemptRaw, 'raw_response' | 'reported_model' | 'error'>

export async function requestModel(endpoint: URL, key: string, model: string, input: RoundInput,
  sampling: AttemptRaw['sampling_params'], timeout: number, controller: AbortController,
  responseFormat: Record<string, unknown>): Promise<ResponseFields> {
  const failure = (error: string): ResponseFields => ({ raw_response: '', reported_model: null, error })
  let expired = false
  const timer = setTimeout(() => {
    expired = true
    controller.abort()
  }, timeout * 1000)
  try {
    const body = { model, messages: [{ role: 'user', content: input.rendered_prompt }], ...sampling, stream: false,
      ...(input.output_format === 'api_structured_json' ? { response_format: responseFormat } : {}) }
    const response = await fetch(endpoint, {
      method: 'POST', signal: controller.signal, redirect: 'error', credentials: 'omit',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    if (!response.ok) return failure(httpError(response.status))
    const payload = await response.json()
    const choice = payload?.choices?.[0]
    const raw = choice?.message?.content
    const truncated = choice?.finish_reason === 'length'
    if (typeof raw !== 'string') return failure(truncated ? 'truncated' : 'invalid_response')
    return { raw_response: redact(raw, key), reported_model: typeof payload.model === 'string' ? redact(payload.model, key) : null,
      error: truncated ? 'truncated' : null }
  } catch (error) {
    if (controller.signal.aborted) return failure(expired ? 'timeout' : 'cancelled')
    return failure(error instanceof SyntaxError ? 'invalid_response' : 'network')
  } finally {
    clearTimeout(timer)
  }
}
