import { useRouter } from 'expo-router'
import { useState } from 'react'
import { duration, money, plural } from '../../../lib/format'
import { useAction } from '../../../lib/data'
import { useVendor } from '../../../lib/vendor'
import { Button, Card, Choose, Note, Screen, T, TopBar } from '../../../ui/kit'
import { PlanTicket } from '../../../ui/ticket'

export default function Sell() {
  const v = useVendor()
  const router = useRouter()
  const [selling, setSelling] = useState('')
  const [problem, setProblem] = useState('')
  const make = useAction()
  const [chosen, setChosen] = useState({ plan: '', router: '' })
  const d = v.data
  const show = (id: number) => router.push({ pathname: '/vendeur/ticket/[id]', params: { id: String(id) } })

  const plan = d?.plans.find((p) => String(p.id) === chosen.plan) ?? d?.plans[0]
  const site = d?.routers.find((r) => String(r.id) === chosen.router) ?? d?.routers[0]
  const create = async () => {
    const done = await make.send('/vendeur/creer', { plan: String(plan!.id), router: String(site!.id) })
    if (!done) return
    await v.refresh()
    show(Number(/\d+$/.exec(done.url)![0]))
  }

  return <Screen from={v} top={<TopBar title="Vendre un ticket" sub={d?.org.name} />}>
    {v.refused.map((p) => <Card key={p.key}><Note tone="bad">{`Le ticket ${p.ticket.code}, vendu sans réseau, a été refusé. ${p.refused}`}</Note><T>Si le client revient, donnez-lui un autre ticket.</T><Button quiet label="J’ai compris" onPress={() => v.forget(p.key)} /></Card>)}
    {v.waiting ? <Note tone="wait">{`${plural(v.waiting, 'opération attend', 'opérations attendent')} le retour du réseau. Vous pouvez continuer à vendre.`}</Note> : null}
    {problem ? <Note tone="bad">{problem}</Note> : null}
    {d ? <>
      {v.groups.map((g) => <PlanTicket key={g.id} price={money(g.price, d.org)} name={g.plan} line={[g.plan !== duration(g.duration_s) && duration(g.duration_s), g.router].filter(Boolean).join(' · ')} left={`${g.left} en main`} busy={selling === g.id} disabled={!!selling}
        onPress={async () => { setSelling(g.id); setProblem(''); try { show(await v.sell(g)) } catch (e) { setProblem((e as Error).message) } finally { setSelling('') } }} />)}
      {!v.groups.length ? <T>{d.vendor.can_create ? 'Vous n’avez pas de ticket en main. Créez-en un ci-dessous.' : 'Vous n’avez plus de ticket en main. Demandez un nouveau lot à votre gérant.'}</T> : null}
      {d.vendor.can_create && plan && site ? <Card title="Créer un ticket">
        <Choose label="Forfait" value={String(plan.id)} onChange={(x) => setChosen((s) => ({ ...s, plan: x }))} list={d.plans.map((p) => ({ value: String(p.id), label: `${p.name}, ${money(p.price, d.org)}`, sub: p.name === duration(p.duration_s) ? undefined : duration(p.duration_s) }))} />
        {d.routers.length > 1 ? <Choose label="Site" value={String(site.id)} onChange={(x) => setChosen((s) => ({ ...s, router: x }))} list={d.routers.map((r) => ({ value: String(r.id), label: r.name }))} /> : null}
        {make.error ? <Note tone="bad">{make.error}</Note> : null}
        <Button label="Créer et vendre" busy={make.busy} onPress={() => void create()} />
        <T muted small>{`Il faut du réseau pour créer un ticket.${d.vendor.daily_limit ? ` ${d.created_today} créés sur ${d.vendor.daily_limit} permis aujourd’hui.` : ''}`}</T>
      </Card> : null}
    </> : null}
  </Screen>
}
