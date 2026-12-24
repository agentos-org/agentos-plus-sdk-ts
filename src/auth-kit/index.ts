import { createHash, randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { AgentOSApiError, endpoint, getData, getNullableData, readJson, type ClientOptions } from '../core/http.js'

export { AgentOSApiError }

export interface AuthOptions extends ClientOptions {
  clientId?: string
}

export interface AuthorizationRequest {
  url: string
  state: string
  codeVerifier: string
  redirectUri: string
}

export interface TokenSet {
  access_token: string
  refresh_token: string
  token_type: string
  expires_in: number
  scope?: string
  id_token?: string
}

export interface DeviceAuthorization {
  device_code: string
  user_code: string
  verification_uri: string
  verification_uri_complete: string
  interval?: number
  expires_in: number
  /** Local deadline in Unix milliseconds, including time spent before polling. */
  expiresAt: number
}

export interface UserInfo {
  sub: string
  account: string
  name: string
  email: string | null
  mobile: string | null
  avatarUrl: string | null
  roleCodes: string[]
  status: number
  pageList?: Array<{ id: string, name: string, description: string | null, path: string }>
  position?: string | null
  organization?: string | null
  department?: string | null
}

export class AuthKitClient {
  constructor(private readonly options: AuthOptions) {}

  private get clientId() {
    if (!this.options.clientId) throw new Error('An OAuth clientId is required')
    return this.options.clientId
  }

  getAuthorizationUrl({ redirectUri }: { redirectUri: string }): AuthorizationRequest {
    const state = randomBytes(32).toString('base64url')
    const codeVerifier = randomBytes(32).toString('base64url')
    const url = endpoint(this.options.baseUrl, '/oauth2/authorize')
    url.search = new URLSearchParams({
      client_id: this.clientId, response_type: 'code', redirect_uri: redirectUri,
      scope: 'openid profile email phone agentos.read agentos.write', state,
      code_challenge_method: 'S256', code_challenge: createHash('sha256').update(codeVerifier).digest('base64url'),
    }).toString()
    return { url: url.href, state, codeVerifier, redirectUri }
  }

  async exchangeCode(callbackUrl: string | URL, request: AuthorizationRequest) {
    const params = new URL(callbackUrl).searchParams
    if (!request.state || params.getAll('state').length !== 1 || params.get('state') !== request.state) {
      throw new Error('Invalid OAuth callback state')
    }
    const error = params.get('error')
    if (error) throw new Error('OAuth authorization failed: ' + error)
    const code = params.get('code')
    if (!code || params.getAll('code').length !== 1) throw new Error('Expected one OAuth authorization code')
    return this.token({ grant_type: 'authorization_code', code, redirect_uri: request.redirectUri,
      code_verifier: request.codeVerifier })
  }

  private async form(path: string, fields: Record<string, string>, signal?: AbortSignal) {
    const { data } = await readJson(endpoint(this.options.baseUrl, path), {
      method: 'POST', body: new URLSearchParams({ ...fields, client_id: this.clientId }),
      ...(signal && { signal }),
    })
    return data
  }

  private async token(fields: Record<string, string>, signal?: AbortSignal): Promise<TokenSet> {
    const data = await this.form('/oauth2/token', fields, signal)
    if (typeof data.access_token !== 'string' || !data.access_token ||
        typeof data.refresh_token !== 'string' || !data.refresh_token ||
        typeof data.token_type !== 'string' || data.token_type.toLowerCase() !== 'bearer' ||
        typeof data.expires_in !== 'number' || !(data.expires_in > 0)) {
      throw new Error('Invalid OAuth token response')
    }
    return {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      token_type: data.token_type,
      expires_in: data.expires_in,
      ...(typeof data.scope === 'string' && { scope: data.scope }),
      ...(typeof data.id_token === 'string' && { id_token: data.id_token }),
    }
  }

  refreshToken(refreshToken: string) {
    return this.token({ grant_type: 'refresh_token', refresh_token: refreshToken })
  }

  async requestDeviceCode(): Promise<DeviceAuthorization> {
    const started = Date.now()
    const data = await this.form('/oauth2/device_authorization', { scope: 'agentos.read agentos.write' })
    const { device_code, user_code, verification_uri, verification_uri_complete, expires_in, interval } = data
    if (typeof device_code !== 'string' || !device_code || typeof user_code !== 'string' || !user_code ||
        typeof verification_uri !== 'string' || !verification_uri ||
        typeof verification_uri_complete !== 'string' || !verification_uri_complete ||
        typeof expires_in !== 'number' ||
        !Number.isSafeInteger(expires_in) || expires_in <= 0 ||
        (interval !== undefined && (typeof interval !== 'number' || !Number.isSafeInteger(interval) || interval <= 0))) {
      throw new Error('Invalid OAuth device authorization')
    }
    return { device_code, user_code, verification_uri, verification_uri_complete, expires_in, interval,
      expiresAt: started + expires_in * 1000 }
  }

  async pollDeviceToken(device: DeviceAuthorization, signal?: AbortSignal): Promise<TokenSet> {
    const remaining = device.expiresAt - Date.now()
    const expired = () => new AgentOSApiError(400, 'expired_token', 'Device authorization expired')
    if (!(remaining > 0)) throw expired()
    signal?.throwIfAborted()
    const controller = new AbortController()
    const cancel = () => controller.abort(signal?.reason)
    signal?.addEventListener('abort', cancel, { once: true })
    const timer = setTimeout(() => controller.abort(expired()), remaining)
    let interval = (device.interval ?? 5) * 1000
    try {
      while (Date.now() < device.expiresAt) {
        await delay(interval, undefined, { signal: controller.signal })
        if (Date.now() >= device.expiresAt) throw expired()
        try {
          return await this.token({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
            device_code: device.device_code }, controller.signal)
        } catch (err) {
          if (!(err instanceof AgentOSApiError)) throw err
          if (err.code === 'slow_down') interval += 5000
          else if (err.code !== 'authorization_pending') throw err
        }
      }
      throw expired()
    } catch (err) {
      controller.signal.throwIfAborted()
      throw err
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
    }
  }

  getUserInfo() {
    return getData<UserInfo>(this.options, '/api/v1/auth/user/info')
  }

  async logout(): Promise<void> {
    await getNullableData(this.options, '/api/v1/auth/logout')
  }
}
