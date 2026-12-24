import type { Row } from './db.ts'

export const ROLES: Record<string, [name: string, help: string]> = {
  owner: ['Associé', 'Tous les droits, y compris l’abonnement, la clé de paiement et les accès.'],
  manager: ['Gestionnaire', 'Tickets, vendeurs, ventes, forfaits et routeurs. Pas l’abonnement, ni la clé de paiement, ni les accès.'],
  tech: ['Technicien', 'Routeurs et clients connectés. Ne voit pas les ventes.'],
  reader: ['Lecture seule', 'Voit les ventes et les routeurs, sans rien modifier.'],
}

const OWNER = /^\/app\/(abonnement|en-ligne|associes|reglages|parrainage|export|premiers-pas|aide\/acces|routeurs\/\d+\/distance\/comptes)(\/|$)/
/** Touche tous les routeurs à la fois : fermé à une personne limitée à certains d'entre eux. */
const WIDE = /^\/app\/(vendeurs|journal|clients|alertes|page-connexion|services|routeurs\/(appareils|nouveau|groupe))(\/|$)/
const TECH = /^\/app\/(routeurs|connectes|guides|alertes)(\/|$)/
const ACTS = /\/(relier|importer|hotspot|nouveau|modifier)(\/|$)/

/** Une seule règle pour le menu, les pages et les actions. */
export function may(u: Row, path: string, write = false): boolean {
  if (u.role === 'owner') return true
  // Un formulaire de création ou de modification ne sert à rien sans le droit d'enregistrer.
  write ||= ACTS.test(path)
  // La recherche ne montre que ce que la personne peut ouvrir.
  if (/^\/app\/(profil|recherche)(\/|$)/.test(path)) return true
  if (OWNER.test(path)) return false
  if (/^\/app\/aide(\/|$)/.test(path)) return u.role !== 'reader' || !write
  if (u.router_ids && (WIDE.test(path) || (write && /^\/app\/forfaits(\/|$)/.test(path)))) return false
  if (u.role === 'manager') return true
  if (u.role === 'tech') return TECH.test(path) || (!write && /^\/app\/(forfaits|tickets)(\/|$)/.test(path))
  return !write
}

/** Retire d'une page ce que la personne ne peut pas ouvrir ou envoyer : aucun bouton ne mène à un refus. */
export function trim(u: Row, here: string, page: string): string {
  if (u.role === 'owner' || !u.org_id) return page
  return page
    .replace(/<a\b([^>]*?)\bhref="(\/app[^"#?]*)([^"]*)"([^>]*)>(.*?)<\/a>/gs, (all, before, path, _rest, after, label) => may(u, path) ? all : /\bbtn\b/.test(before + after) ? '' : label)
    .replace(/<form\b([^>]*)>.*?<\/form>/gs, (all, attrs) => !/method="post"/.test(attrs) || may(u, /action="(\/app[^"?]*)/.exec(attrs)?.[1] ?? here, true) ? all : all.replace(/<button\b(?![^>]*type="button")[^>]*>.*?<\/button>/gs, '').replace('</form>', /class="form/.test(attrs) ? '<p class="muted">Votre accès ne permet pas de modifier.</p></form>' : '</form>'))
}
