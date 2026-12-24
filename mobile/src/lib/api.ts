import { randomUUID } from 'expo-crypto'
import { endpoint } from './address'

/** `status` 0 : pas de réponse utilisable. La demande a pu arriver ou non. */
export class ApiError extends Error {
  readonly status: number
  constructor(message: string, status: number) { super(message); this.status = status }
  /** Le même envoi peut réussir plus tard. */
  get retry() { return this.status === 0 || this.status === 425 || this.status === 429 || this.status >= 500 }
}

export interface Call { form?: Record<string, string>; key?: string; timeout?: number }

export async function call<T>(server: string, token: string, path: string, { form, key, timeout = 20000 }: Call = {}): Promise<T> {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), timeout)
  try {
    const res = await fetch(endpoint(server, path), {
      method: form ? 'POST' : 'GET', signal: stop.signal, credentials: 'omit',
      headers: { accept: 'application/json', ...(token && { authorization: `Bearer ${token}` }), ...(key && { 'idempotency-key': key }), ...(form && { 'content-type': 'application/x-www-form-urlencoded' }) },
      body: form && Object.entries(form).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&'),
    })
    // Un Wi-Fi sans ticket répond à la place de la plateforme, avec sa page de connexion.
    if (!/json/.test(res.headers.get('content-type') ?? '')) throw new ApiError('Cette adresse ne répond pas comme la plateforme. Vérifiez l’adresse et votre accès à internet.', res.status >= 500 ? res.status : 0)
    const json = await res.json()
    if (!res.ok) throw new ApiError(json.error ?? 'Un problème est survenu.', res.status)
    return json as T
  } catch (e) {
    throw e instanceof ApiError ? e : new ApiError('Pas de réponse. Vérifiez votre connexion internet.', 0)
  } finally {
    clearTimeout(timer)
  }
}

export const newKey = () => randomUUID()
