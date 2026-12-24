import type { FastifyReply, FastifyRequest } from 'fastify'
import { may, trim } from './access.ts'
import { config, secure } from './config.ts'
import type { Row } from './db.ts'
import { esc, html, raw, type Raw } from './html.ts'

const VERSION = Date.now().toString(36)

export function flash(reply: FastifyReply, message: string): void {
  reply.said = message
  reply.setCookie('wz_flash', message, { path: '/', httpOnly: true, sameSite: 'lax', secure, maxAge: 60 })
}

/** Un tableau d'au moins quatre colonnes devient une suite de fiches sur un téléphone : chaque case y porte le nom de sa colonne. */
const stack = (s: string) => s.replace(/<table>(\s*<thead>.*?<\/thead>)(.*?)<\/table>/gs, (all, head: string, rest: string) => {
  const names = [...head.matchAll(/<th\b[^>]*>(.*?)<\/th>/gs)].map((m) => m[1]!.replace(/<[^>]*>/g, '').trim())
  if (names.length < 4) return all
  return `<table class="stack">${head}${rest.replace(/<tr\b[^>]*>.*?<\/tr>/gs, (tr) => {
    let i = 0
    return tr.replace(/<td\b/g, () => { const name = names[i++]; return name ? `<td data-label="${name.replaceAll('"', '&#34;')}"` : '<td' })
  })}</table>`
})

/** Page HTML complète, sans menu. */
export function shell(title: string, main: Raw, bodyClass = '', theme = 'auto'): string {
  return `<!doctype html><html lang="fr" data-theme="${theme}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#1e2870">
<title>${esc(title)} · ${esc(config.appName)}</title>
<link rel="manifest" href="/public/manifest.json">
<link rel="icon" href="/public/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/public/style.css?${VERSION}">
<script src="/public/app.js?${VERSION}" defer></script></head>
<body class="${bodyClass}">${stack(String(main))}</body></html>`
}

const ICON: Record<string, string> = {
  home: 'M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  ticket: 'M3 7h18v3.5a1.8 1.8 0 0 0 0 3V17H3v-3.5a1.8 1.8 0 0 0 0-3zM14 7v2m0 2v2m0 2v2',
  vendor: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4.400 3.600-7 8-7s8 2.600 8 7',
  sales: 'M4 20V11m6 9V4m6 16v-7m5 7H2',
  router: 'M4 14h16v6H4zM8 17h.01M12 14v-3M8.500 7.500a5 5 0 0 1 7 0M6 5a8.500 8.500 0 0 1 12 0',
  plan: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.500 2',
  online: 'M3 6h18v12H3zM3 10h18M7 15h3',
  log: 'M6 3h12v18H6zM9 8h6M9 12h6M9 16h4',
  bill: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  help: 'M4 5h16v11H9l-5 4zM9 10h6',
  gear: 'M4 7h9m5 0h2M4 17h2m5 0h9M15.500 9.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5zM8.500 19.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z',
  heart: 'M12 20s-7.500-4.600-7.500-10A4.200 4.200 0 0 1 12 7.400 4.200 4.200 0 0 1 19.500 10c0 5.400-7.500 10-7.500 10z',
  live: 'M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM8.500 15.500a5 5 0 0 1 0-7m7 0a5 5 0 0 1 0 7M5.600 18.400a9 9 0 0 1 0-12.800m12.800 0a9 9 0 0 1 0 12.800',
  team: 'M9 11a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7zM2.500 20c0-3.600 2.900-6 6.500-6s6.500 2.400 6.500 6M16 4.500a3.500 3.500 0 0 1 0 6.500M18 14.500c2.200.8 3.500 2.800 3.500 5.500',
  bell: 'M6 16v-5a6 6 0 0 1 12 0v5l1.500 2h-15zM10 21h4',
  page: 'M7 3h10v18H7zM10 8h4M9.500 12h5v3h-5z',
  menu: 'M4 7h16M4 12h16M4 17h16',
  wallet: 'M3 7a2 2 0 0 1 2-2h14v4H5a2 2 0 0 1-2-2zM3 7v10a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-6H3M16 14h.01',
  play: 'M6 4l14 8-14 8V4z',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.350-4.350',
  plus: 'M12 5v14M5 12h14',
}
export const icon = (name: string) =>
  raw(`<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON[name]}"/></svg>`)

type Item = [href: string, label: string, icon: string]
/** Menu du gérant : sept entrées, chacune avec ses onglets. Une personne ne voit que ce que son accès permet. */
const SECTIONS: { label: string; icon: string; tabs: [href: string, label: string][] }[] = [
  { label: 'Accueil', icon: 'home', tabs: [['/app', 'Accueil'], ['/app/alertes', 'Alertes']] },
  { label: 'Tickets', icon: 'ticket', tabs: [['/app/tickets', 'Tickets'], ['/app/clients', 'Clients réguliers'], ['/app/connectes', 'Connectés'], ['/app/forfaits', 'Forfaits']] },
  { label: 'Ventes', icon: 'sales', tabs: [['/app/ventes', 'Toutes les ventes'], ['/app/ventes/analyse', 'Analyse'], ['/app/en-ligne', 'Vente en ligne']] },
  { label: 'Routeurs', icon: 'router', tabs: [['/app/routeurs', 'Mes routeurs'], ['/app/routeurs/appareils', 'Appareils'], ['/app/page-connexion', 'Page de connexion'], ['/app/services', 'Services']] },
  { label: 'Équipe', icon: 'team', tabs: [['/app/vendeurs', 'Vendeurs'], ['/app/associes', 'Associés']] },
  { label: 'Mon compte', icon: 'wallet', tabs: [['/app/abonnement', 'Abonnement'], ['/app/parrainage', 'Parrainage'], ['/app/reglages', 'Réglages'], ['/app/journal', 'Journal'], ['/app/profil', 'Mon accès']] },
  { label: 'Aide', icon: 'help', tabs: [['/app/aide', 'Assistance'], ['/app/guides', 'Guides']] },
]
const TEAM_NAV: Item[] = [['/equipe', 'Accueil', 'home'], ['/equipe/comptes', 'Comptes', 'vendor'], ['/equipe/aide', 'Demandes', 'help'], ['/equipe/collegues', 'Collègues', 'team'], ['/equipe/plateforme', 'Plateforme', 'plan'], ['/equipe/securite', 'Sécurité', 'gear']]

const longest = (path: string, hrefs: string[]) => hrefs.filter((h) => path === h || (h !== '/app' && h !== '/equipe' && path.startsWith(`${h}/`))).sort((a, b) => b.length - a.length)[0]

export function page(req: FastifyRequest, reply: FastifyReply, title: string, content: Raw, action?: Raw): string {
  const message = req.cookies.wz_flash
  if (message) reply.clearCookie('wz_flash', { path: '/' })
  const team = !req.org
  const org: Row | undefined = req.org
  const path = req.url.split('?')[0]!
  const can = (href: string, write = false) => may(req.user, href, write)
  const mine = (part: Raw) => team ? part : raw(trim(req.user, path, part.s))
  const sections = team ? [] : SECTIONS.map((s) => ({ ...s, tabs: s.tabs.filter(([href]) => can(href)) })).filter((s) => s.tabs.length)
  const tab = longest(path, sections.flatMap((s) => s.tabs.map(([href]) => href)))
  const section = sections.find((s) => s.tabs.some(([href]) => href === tab))
  const nav: Item[] = team ? TEAM_NAV : sections.map((s) => [s.tabs[0]![0], s.tabs.length > 1 ? s.label : s.tabs[0]![1], s.icon])
  const current = team ? longest(path, nav.map(([href]) => href)) : section?.tabs[0]![0]
  const count = (cls: string) => req.unseen ? html`<b class="${cls}">${req.unseen > 99 ? '99+' : req.unseen}</b>` : ''
  const link = ([href, label, ic]: Item) =>
    html`<a href="${href}" ${href === current ? raw('aria-current="page"') : ''}>${icon(ic)}<span>${label}</span>${href === '/equipe/aide' ? count('count') : ''}</a>`
  // En bas de l'écran d'un téléphone : les quatre pages les plus utiles, puis le menu.
  const quick = (team ? nav.filter(([, label]) => ['Accueil', 'Comptes', 'Demandes', 'Collègues'].includes(label))
    : ([['/app', 'Accueil', 'home'], ['/app/tickets', 'Tickets', 'ticket'], ['/app/connectes', 'Connectés', 'live'], ['/app/ventes', 'Ventes', 'sales'], ['/app/routeurs', 'Routeurs', 'router']] as Item[]).filter(([href]) => can(href))).slice(0, 4)
  const here = longest(path, quick.map(([href]) => href))
  reply.type('text/html; charset=utf-8').header('cache-control', 'no-store')
  return shell(title, html`
<a class="skip" href="#main">Aller au contenu</a>
<header class="side">
  <a class="brand" href="${team ? '/equipe' : '/app'}"><span class="brand-mark">${icon('live')}</span><span>${config.appName}</span></a>
  <nav class="links" aria-label="Menu principal">${nav.map(link)}</nav>
  <div class="who"><div class="who-name"><b>${org ? html`<a href="/app/profil">${req.user.name}</a>` : req.user.name}</b><small>${org?.name ?? 'Équipe'}</small></div>
    ${org && req.user.is_super ? html`<a href="/equipe">Espace équipe</a>` : ''}
    <form method="post" action="/deconnexion"><button class="linkish">Se déconnecter</button></form></div>
</header>
<nav class="tabs" aria-label="Menu mobile">
  ${quick.map(([href, label, ic]) => html`<a href="${href}" ${href === here ? raw('aria-current="page"') : ''}>${icon(ic)}<span>${label}</span></a>`)}
  <button type="button" data-menu aria-expanded="false">${icon('menu')}<span>Menu</span></button>
</nav>
<main id="main">
  ${team ? '' : html`<div class="topbar">
    <form method="get" action="/app/recherche" class="top-search" role="search">${icon('search')}<input name="q" type="search" placeholder="Code, client, vendeur, routeur…" aria-label="Chercher partout" title="Touche / pour chercher" data-quick-search></form>
    <div class="topbar-right">${can('/app/tickets/nouveau', true) ? html`<a class="btn small top-cta" href="/app/tickets/nouveau" aria-label="Créer des tickets">${icon('plus')}<span>Tickets</span></a>` : ''}
      ${can('/app/alertes') ? html`<a class="bell" href="/app/alertes" aria-label="Alertes">${icon('bell')}${count('count')}</a>` : ''}</div></div>`}
  ${section && section.tabs.length > 1 ? html`<nav class="section-tabs" aria-label="${section.label}">${section.tabs.map(([href, label]) => html`<a href="${href}" ${href === tab ? raw('aria-current="page"') : ''}>${label}</a>`)}</nav>` : ''}
  ${org && req.user.is_super ? html`<p class="note wait">Vous êtes dans le compte de ${org.name}, avec son accord. Chaque action est notée dans son journal. <a href="/equipe">Revenir à l’équipe</a></p>` : ''}
  ${org?.demo ? html`<p class="note wait">Démonstration : routeurs, clients et ventes sont inventés, et rien n’est enregistré. <a href="/inscription">Créer mon compte</a></p>` : ''}
  ${org?.suspended ? html`<p class="note bad">Ce compte est suspendu. Les tickets déjà vendus fonctionnent, mais vous ne pouvez pas en créer.</p>` : ''}
  ${org?.unpaid && !org.suspended ? html`<p class="note bad">Votre abonnement est terminé. Les tickets déjà créés fonctionnent. La vente en ligne est arrêtée.${can('/app/abonnement') ? html` <a href="/app/abonnement">Renouveler</a>` : ''}</p>` : ''}
  ${org && !org.unpaid && !org.suspended && org.left_d !== null && org.left_d <= 7 && can('/app/abonnement') ? html`<div class="credit-banner"><span>Votre abonnement se termine ${org.left_d === 0 ? 'ce soir' : org.left_d === 1 ? 'demain' : `dans ${org.left_d} jours`}.</span><a class="btn quiet small" href="/app/abonnement">Renouveler</a></div>` : ''}
  ${message ? html`<p class="note ok" role="status">${message}</p>` : ''}
  <div class="head"><h1>${title}</h1>${mine(action ?? raw(''))}</div>
  ${mine(content)}
</main>`, 'app', req.user.theme)
}

export const guideLink = (slug: string) => html`<a class="guide-pill" href="/app/guides#${slug}">${icon('play')}<span>Voir le guide</span></a>`

export const field = (label: string, control: Raw, hint?: string | Raw) =>
  html`<label class="field"><span>${label}</span>${control}${hint ? html`<small>${hint}</small>` : ''}</label>`

export const options = (list: [string | number, string][], selected?: unknown) =>
  list.map(([v, l]) => html`<option value="${v}" ${String(v) === String(selected ?? '') ? raw('selected') : ''}>${l}</option>`)

export const badge = (kind: 'ok' | 'bad' | 'wait' | 'off', label: string) => html`<span class="badge ${kind}">${label}</span>`

export const empty = (title: string, help: string, action?: Raw) =>
  html`<div class="empty"><h2>${title}</h2><p>${help}</p>${action ?? ''}</div>`

export const pager = (base: URLSearchParams, pageNo: number, more: boolean) => {
  if (pageNo === 1 && !more) return ''
  const to = (n: number) => { const p = new URLSearchParams(base); p.set('page', String(n)); return `?${p}` }
  return html`<nav class="pager" aria-label="Pages">${pageNo > 1 ? html`<a class="btn quiet" href="${to(pageNo - 1)}">Précédents</a>` : ''}
    ${more ? html`<a class="btn quiet" href="${to(pageNo + 1)}">Suivants</a>` : ''}</nav>`
}
