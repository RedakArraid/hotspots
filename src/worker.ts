import { detectOffline } from './agent.ts'
import { refreshBill, remind } from './billing.ts'
import { demoTick } from './demo.ts'
import { syncHours } from './closures.ts'
import { config } from './config.ts'
import { pool, run, tx } from './db.ts'
import { recheckPayments } from './payments.ts'
import { stockAlerts } from './stock.ts'
import { flushOutbox, listen } from './telegram.ts'

/** Tâches de fond. Une tâche lente ou en erreur n'arrête pas les autres. */
export function startWorker(): () => void {
  const stop = new AbortController()
  const timers: NodeJS.Timeout[] = []
  const every = (seconds: number, name: string, fn: () => Promise<unknown>) => {
    let busy = false
    timers.push(setInterval(async () => {
      if (busy) return
      busy = true
      try { await fn() } catch (e) { console.error(`${name} :`, (e as Error).message) } finally { busy = false }
    }, seconds * 1000))
  }
  every(20, 'Routeurs hors ligne', async () => {
    // Après un arrêt de la plateforme, laisser aux routeurs le temps de se signaler.
    if (process.uptime() > config.offlineAfterS) await tx((db) => detectOffline(db, config.offlineAfterS))
  })
  every(5, 'Envoi des alertes', flushOutbox)
  every(30, 'Vérification des paiements', () => recheckPayments())
  every(60, 'Vérification des abonnements', () => recheckPayments('bills', refreshBill))
  every(600, 'Rappels d’abonnement', () => tx(remind))
  every(60, 'Tickets terminés', () => run(pool, `update tickets set status = 'expired' where status = 'active' and expires_at < now() - interval '2 minutes'`))
  every(300, 'Fermetures programmées', () => tx((db) => syncHours(db)))
  every(900, 'Stock de tickets', stockAlerts)
  every(60, 'Démonstration', demoTick)
  every(3600, 'Nettoyage', async () => {
    await run(pool, 'delete from sessions where expires_at < now()')
    await run(pool, 'delete from vendor_sessions where expires_at < now()')
    await run(pool, 'delete from vendor_invites where expires_at < now()')
    await run(pool, 'delete from user_invites where expires_at < now()')
    await run(pool, 'delete from password_resets where expires_at < now()')
    await run(pool, `delete from app_requests where at < now() - interval '60 days'`)
    await run(pool, `delete from router_ops where acked_at < now() - interval '7 days'`)
    await run(pool, `delete from outbox where created_at < now() - interval '30 days'`)
    // Données personnelles : effacées passé le délai annoncé dans la politique de confidentialité.
    await run(pool, `update tickets set mac = null where mac is not null and coalesce(expires_at, created_at) < now() - make_interval(months => $1)`, config.keepMonths)
    await run(pool, `update payments set mac = null, payer_last4 = null where (mac is not null or payer_last4 is not null) and created_at < now() - make_interval(months => $1)`, config.keepMonths)
    await run(pool, `delete from notices where at < now() - interval '90 days'`)
    await run(pool, `delete from router_hours where hour < now() - interval '1 year'`)
    await run(pool, `delete from router_events where at < now() - interval '1 year'`)
  })
  void listen(stop.signal)
  return () => { stop.abort(); timers.forEach(clearInterval) }
}
