import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { serverAddress, siteOf } from '../lib/address'
import { call } from '../lib/api'
import { useSession, type Role } from '../lib/session'
import { load, save } from '../lib/storage'
import { Button, Card, Choose, Field, Note, openLink, Screen, Segments, T, TopBar } from '../ui/kit'

interface Service { service: string; name: string; signup: boolean; contact: string; countries: { code: string; name: string; dial: string }[] }
/** Fixée à la construction de l'application, une fois la plateforme en ligne. Vide : chacun tape l'adresse. */
const BUILT_IN = process.env.EXPO_PUBLIC_SERVEUR ?? ''

export default function SignIn() {
  const { signIn, notice } = useSession()
  const [server, setServer] = useState(BUILT_IN)
  const [typed, setTyped] = useState('')
  const [service, setService] = useState<Service>()
  const [role, setRole] = useState<Role>('vendeur')
  const [form, setForm] = useState({ email: '', password: '', code: '', country: 'CI', phone: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }))

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError('')
    try { await fn() } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  const reach = async (address: string) => {
    const s = await call<Service>(address, '', '/api/v1', { timeout: 10000 })
    if (s.service !== 'wifizone') throw new Error('Cette adresse n’est pas celle de la plateforme.')
    setServer(address); setService(s); setTyped(address)
    await save('serveur', address)
  }

  useEffect(() => {
    void Promise.all([load<string>('serveur'), load<{ role: Role; email: string; country: string; phone: string }>('dernier')]).then(([address, last]) => {
      if (last) { setRole(last.role); setForm((f) => ({ ...f, email: last.email, country: last.country, phone: last.phone })) }
      const first = address ?? BUILT_IN
      setTyped(first)
      if (first) void run(() => reach(first))
    })
  }, [])

  const enter = () => run(async () => {
    await save('dernier', { role, email: form.email, country: form.country, phone: form.phone })
    await signIn(server, role, role === 'gerant' ? { email: form.email, password: form.password, code: form.code } : { country: form.country, phone: form.phone, password: form.password })
  })
  const password = <Field label="Mot de passe" value={form.password} onChangeText={set('password')} secureTextEntry autoCapitalize="none" autoComplete="current-password" textContentType="password" onSubmitEditing={enter} />

  return <Screen top={<TopBar title={service?.name ?? 'Wifizone'} sub="Vos tickets, vos vendeurs et votre caisse" />}>
    {notice ? <Note tone="wait">{notice}</Note> : null}
    {!service ? <Card title="Adresse de la plateforme">
      <Field label="Adresse" value={typed} onChangeText={setTyped} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="wifi.mondomaine.com" hint="Celle que vous ouvrez dans votre navigateur. Votre gérant peut vous la donner." onSubmitEditing={() => run(() => reach(serverAddress(typed)))} />
      {error ? <Note tone="bad">{error}</Note> : null}
      <Button label="Continuer" busy={busy} disabled={!typed.trim()} onPress={() => void run(async () => reach(serverAddress(typed)))} />
    </Card> : <>
      <Segments value={role} onChange={(v) => { setRole(v as Role); setError('') }} list={[{ value: 'vendeur', label: 'Je suis vendeur' }, { value: 'gerant', label: 'Je suis gérant' }]} />
      <Card>
        {role === 'gerant' ? <>
          <Field label="Adresse e-mail" value={form.email} onChangeText={set('email')} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="email" textContentType="username" />
          {password}
          <Field label="Code à 6 chiffres" value={form.code} onChangeText={set('code')} keyboardType="number-pad" maxLength={7} autoComplete="one-time-code" textContentType="oneTimeCode" hint="Seulement si vous avez activé la double vérification." />
        </> : <>
          <Choose label="Pays" value={form.country} onChange={set('country')} list={service.countries.map((x) => ({ value: x.code, label: `${x.name} (+${x.dial})` }))} />
          <Field label="Votre téléphone" value={form.phone} onChangeText={set('phone')} keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" />
          {password}
        </>}
        {error ? <Note tone="bad">{error}</Note> : null}
        <Button label="Se connecter" busy={busy} disabled={!form.password || !(role === 'gerant' ? form.email : form.phone)} onPress={enter} />
      </Card>
      <T muted small>{role === 'vendeur' ? 'Pas encore d’accès, ou mot de passe oublié ? Demandez un lien au gérant qui vous confie les tickets.' : 'Mot de passe oublié ou pas encore de compte ? Cela se fait sur le site.'}</T>
      <View style={{ gap: 10 }}>
        {role === 'gerant' ? <Button quiet label="Ouvrir le site" onPress={() => openLink(`${siteOf(server)}/connexion`)} /> : null}
        <Button quiet label="Changer d’adresse" onPress={() => { setService(undefined); setError('') }} />
      </View>
      <T muted small>{siteOf(server).replace(/^https?:\/\//, '')}</T>
    </>}
  </Screen>
}
