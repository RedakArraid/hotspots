import type { Row } from './db.ts'

export const ROLES: Record<string, [name: string, help: string]> = {
  owner: ['Associé', 'Tous les droits, y compris l’abonnement, la clé de paiement et les accès.'],
  manager: ['Gestionnaire', 'Tickets, vendeurs, ventes, forfaits et routeurs. Pas l’abonnement, ni la clé de paiement, ni les accès.'],
  tech: ['Technicien', 'Routeurs et clients connectés. Ne voit pas les ventes.'],
  reader: ['Lecture seule', 'Voit les ventes et les routeurs, sans rien modifier.'],
}

const OWNER = /^\/app\/(abonnement|en-ligne|associes|reglages|parrainage|export|aide\/acces)(\/|$)/
/** Touche tous les routeurs à la fois : fermé à une personne limitée à certains d'entre eux. */
const WIDE = /^\/app\/(vendeurs|journal|clients|alertes|page-connexion|routeurs\/(appareils|nouveau|groupe))(\/|$)/
const TECH = /^\/app\/(routeurs|connectes|guides|alertes)(\/|$)/
const ACTS = /\/(relier|importer|hotspot)(\/|$)/

/** Une seule règle pour le menu, les pages et les actions. */
export function may(u: Row, path: string, write = false): boolean {
  if (u.role === 'owner') return true
  if (/^\/app\/profil(\/|$)/.test(path)) return true
  if (OWNER.test(path)) return false
  if (/^\/app\/aide(\/|$)/.test(path)) return u.role !== 'reader' || !write
  if (u.router_ids && (WIDE.test(path) || (write && /^\/app\/forfaits(\/|$)/.test(path)))) return false
  if (u.role === 'manager') return true
  if (u.role === 'tech') return TECH.test(path) || (!write && /^\/app\/(forfaits|tickets)(\/|$)/.test(path))
  return !write && !ACTS.test(path)
}
