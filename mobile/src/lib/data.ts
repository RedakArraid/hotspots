import { useFocusEffect } from 'expo-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { ApiError, newKey } from './api'
import { useSession } from './session'
import { CACHE, load, save } from './storage'

export interface Data<T> { data: T | undefined; at: number; error: ApiError | null; busy: boolean; refresh: () => Promise<void> }
interface Stored<T> { data: T; at: number }

/** Lit une adresse à l'arrivée sur l'écran, puis régulièrement. Montre d'abord ce qui a été lu la dernière fois. */
export function useData<T>(path: string | null, { every = 30, keep = true } = {}): Data<T> {
  const { api } = useSession()
  const [state, setState] = useState<{ path: string | null; data?: T; at: number; error: ApiError | null }>({ path, at: 0, error: null })
  const [busy, setBusy] = useState(false)
  const wanted = useRef(path)
  useEffect(() => { wanted.current = path }, [path])

  const refresh = useCallback(async () => {
    if (!path) return
    setBusy(true)
    try {
      const data = await api<T>(path)
      const at = Date.now()
      if (wanted.current === path) setState({ path, data, at, error: null })
      if (keep) await save(CACHE + path, { data, at } satisfies Stored<T>)
    } catch (e) {
      if (wanted.current === path) setState((s) => ({ ...(s.path === path ? s : { at: 0 }), path, error: e as ApiError }))
    } finally {
      if (wanted.current === path) setBusy(false)
    }
  }, [api, path, keep])

  useEffect(() => {
    if (!path || !keep) return
    void load<Stored<T>>(CACHE + path).then((old) => {
      if (old && wanted.current === path) setState((s) => (s.path === path && s.data !== undefined ? s : { path, ...old, error: s.path === path ? s.error : null }))
    })
  }, [path, keep])

  useFocusEffect(useCallback(() => {
    void refresh()
    const timer = setInterval(() => { if (AppState.currentState === 'active') void refresh() }, every * 1000)
    const back = AppState.addEventListener('change', (s) => { if (s === 'active') void refresh() })
    return () => { clearInterval(timer); back.remove() }
  }, [refresh, every]))

  const mine = state.path === path
  return { data: mine ? state.data : undefined, at: mine ? state.at : 0, error: mine ? state.error : null, busy, refresh }
}

export interface Done { url: string; message: string }

/**
 * Envoie une action. Si la réponse se perd, le même envoi garde la même clé :
 * la plateforme ne le compte qu'une fois. Un envoi différent reçoit une autre clé.
 */
export function useAction() {
  const { api } = useSession()
  const last = useRef<{ what: string; key: string } | null>(null)
  const running = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const send = useCallback(async <T = Done>(path: string, form: Record<string, string> = {}): Promise<T | undefined> => {
    if (running.current) return undefined
    running.current = true
    setBusy(true)
    setError('')
    const what = path + JSON.stringify(form)
    if (last.current?.what !== what) last.current = { what, key: newKey() }
    try {
      const done = await api<T>(path, { form, key: last.current.key })
      last.current = null
      return done
    } catch (e) {
      const err = e as ApiError
      if (err.retry) setError('Pas de réponse claire de la plateforme. Recommencez sans rien changer : l’opération ne sera comptée qu’une fois.')
      else { last.current = null; setError(err.message) }
      return undefined
    } finally {
      running.current = false
      setBusy(false)
    }
  }, [api])
  return { send, busy, error, setError }
}
