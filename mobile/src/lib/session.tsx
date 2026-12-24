import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ApiError, call, newKey, type Call } from './api'
import { clearCache, load, save, secret } from './storage'

export type Role = 'gerant' | 'vendeur'
interface Session { server: string; role: Role; token: string }
interface Value {
  ready: boolean
  session: Session | null
  /** Raison de la dernière déconnexion subie. */
  notice: string
  api: <T>(path: string, options?: Call) => Promise<T>
  signIn: (server: string, role: Role, form: Record<string, string>) => Promise<void>
  signOut: () => Promise<void>
}

const Context = createContext<Value>(null as never)
export const useSession = () => use(Context)

const KEY = 'session'
async function deviceId(): Promise<string> {
  const known = await load<string>('appareil')
  if (known) return known
  const made = newKey()
  await save('appareil', made)
  return made
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false)
  const [session, setSession] = useState<Session | null>(null)
  const [notice, setNotice] = useState('')
  const current = useRef<Session | null>(null)

  const put = useCallback(async (s: Session | null) => {
    current.current = s
    if (s) await secret.set(KEY, JSON.stringify(s))
    else { await secret.remove(KEY); await clearCache() }
    setSession(s)
  }, [])

  useEffect(() => {
    secret.get(KEY).then((s) => { if (s) { current.current = JSON.parse(s); setSession(current.current) } }).catch(() => {}).finally(() => setReady(true))
  }, [])

  const api = useCallback(async <T,>(path: string, options?: Call): Promise<T> => {
    const s = current.current
    if (!s) throw new ApiError('Reconnectez-vous.', 401)
    try {
      return await call<T>(s.server, s.token, path, options)
    } catch (e) {
      if (e instanceof ApiError && e.status === 401 && current.current === s) {
        setNotice('Votre session est terminée. Reconnectez-vous.')
        await put(null)
      }
      throw e
    }
  }, [put])

  const signIn = useCallback(async (server: string, role: Role, form: Record<string, string>) => {
    const path = role === 'gerant' ? '/api/v1/connexion' : '/api/v1/vendeur/connexion'
    const { token } = await call<{ token: string }>(server, '', path, { form: { ...form, device: await deviceId() } })
    await clearCache()
    setNotice('')
    await put({ server, role, token })
  }, [put])

  const signOut = useCallback(async () => {
    const s = current.current
    setNotice('')
    await put(null)
    if (s) await call(s.server, s.token, '/api/v1/deconnexion', { form: {}, timeout: 8000 }).catch(() => {})
  }, [put])

  const value = useMemo(() => ({ ready, session, notice, api, signIn, signOut }), [ready, session, notice, api, signIn, signOut])
  return <Context value={value}>{children}</Context>
}
