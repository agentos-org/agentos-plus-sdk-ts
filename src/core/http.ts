export interface ClientOptions {
  baseUrl: string
  /** Supply a getter to read the current token after refresh. */
  accessToken?: string | (() => string | Promise<string>)
}

export class AgentOSApiError extends Error {
  constructor(readonly status: number, readonly code: string | number, message: string) {
    super(message)
    this.name = 'AgentOSApiError'
  }
}

export function endpoint(baseUrl: string, path: string): URL {
  return new URL(baseUrl.replace(/\/+$/, '') + path)
}

export async function bearer(options: ClientOptions) {
  const token = typeof options.accessToken === 'function' ? await options.accessToken() : options.accessToken
  if (!token) throw new Error('An AgentOS access token is required')
  return token
}

export async function readJson(url: URL | string, init: RequestInit, httpErrorLabel?: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30000), ...init, redirect: 'error' })
  const body = await response.text()
  let json: unknown
  try {
    json = JSON.parse(body)
  } catch {
    // Gateways can return plain text on HTTP errors.
    json = null
  }
  const data = json && typeof json === 'object' ? json as Record<string, unknown> : null
  if (!response.ok || typeof data?.error === 'string') {
    const code = data?.error ?? data?.code
    const message = httpErrorLabel && !response.ok
      ? `${httpErrorLabel} (${response.status}): ${body}`
      : data?.error_description ?? data?.msg ?? data?.message ?? data?.error
    throw new AgentOSApiError(response.status, typeof code === 'string' || typeof code === 'number' ? code : response.status,
      typeof message === 'string' ? message : `HTTP ${response.status}`)
  }
  if (!data) throw new AgentOSApiError(response.status, 'INVALID_RESPONSE', 'Invalid AgentOS JSON response')
  return { data, status: response.status }
}

async function getEnvelope(options: ClientOptions, path: string, params: object = {}) {
  const url = endpoint(options.baseUrl, path)
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, String(value))
  }
  const { data, status } = await readJson(url, { headers: { Authorization: 'Bearer ' + await bearer(options) } })
  if (typeof data.code !== 'number') throw new AgentOSApiError(status, 'INVALID_RESPONSE', 'Invalid AgentOS response envelope')
  if (data.code !== 200) throw new AgentOSApiError(status, data.code, typeof data.msg === 'string' ? data.msg : 'AgentOS request failed')
  const result = data.data ?? null
  if (result !== null && (typeof result !== 'object' || Array.isArray(result))) {
    throw new AgentOSApiError(status, 'INVALID_RESPONSE', 'Expected an object in AgentOS response data')
  }
  return { result, status }
}

export async function getNullableData<T extends object>(options: ClientOptions, path: string): Promise<T | null> {
  const { result } = await getEnvelope(options, path)
  return result as T | null
}

export async function getData<T extends object>(options: ClientOptions, path: string, params?: object): Promise<T> {
  const { result, status } = await getEnvelope(options, path, params)
  if (result === null) throw new AgentOSApiError(status, 'INVALID_RESPONSE', 'Missing AgentOS response data')
  return result as T
}
