import type { FastifyReply, FastifyRequest } from 'fastify'
import { config, secure } from './config.ts'
import type { Row } from './db.ts'
import { esc, html, raw, type Raw } from './html.ts'

const VERSION = Date.now().toString(36)

export function flash(reply: FastifyReply, message: string): void {
  reply.setCookie('wz_flash', message, { path: '/', httpOnly: true, sameSite: 'lax', secure, maxAge: 60 })
}

/** Page HTML complète, sans menu. */
export function shell(title: string, main: Raw, bodyClass = '', theme = 'auto'): string {
  const t = ['light', 'dark', 'auto'].includes(theme) ? theme : 'auto'
  return `<!doctype html><html lang="fr" data-theme="${t}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#1e2870">
<title>${esc(title)} · ${esc(config.appName)}</title>
<link rel="manifest" href="/public/manifest.json">
<link rel="icon" href="/public/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/public/style.css?${VERSION}">
<script src="/public/app.js?${VERSION}" defer></script></head>
<body class="${bodyClass}">${main}</body></html>`
}

const ICON: Record<string, string> = {
  home: 'M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  ticket: 'M3 7h18v3.5a1.8 1.8 0 0 0 0 3V17H3v-3.5a1.8 1.8 0 0 0 0-3zM14 7v2m0 2v2m0 2v2',
  vendor: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4.400 3.600-7 8-7s8 2.600 8 7',
  users: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  live: 'M5 12.55a11 11 0 0 1 14.08 0M8.53 16.11a6 6 0 0 1 6.95 0M12 20h.01M1.42 9a16 16 0 0 1 21.16 0',
  sales: 'M4 20V11m6 9V4m6 16v-7m5 7H2',
  router: 'M4 14h16v6H4zM8 17h.01M12 14v-3M8.500 7.500a5 5 0 0 1 7 0M6 5a8.500 8.500 0 0 1 12 0',
  plan: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.500 2',
  online: 'M3 6h18v12H3zM3 10h18M7 15h3',
  log: 'M6 3h12v18H6zM9 8h6M9 12h6M9 16h4',
  help: 'M4 5h16v11H9l-5 4zM9 10h6',
  gear: 'M4 7h9m5 0h2M4 17h2m5 0h9M15.500 9.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5zM8.500 19.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z',
  menu: 'M4 7h16M4 12h16M4 17h16',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0',
  wallet: 'M3 7a2 2 0 0 1 2-2h14v4H5a2 2 0 0 1-2-2zM3 7v10a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-6H3M16 14h.01',
  gift: 'M20 12v10H4V12M2 7h20v5H2zM12 22V7M12 7H7.5a2.5 2.5 0 1 1 0-5C11 2 12 7 12 7zM12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z',
  wrench: 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  play: 'M6 4l14 8-14 8V4z',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.35-4.35',
  plus: 'M12 5v14M5 12h14',
}
export const icon = (name: string) =>
  raw(`<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON[name] ?? ICON.home}"/></svg>`)

type NavItem = [string, string, string]
type SectionDef = { key: string; nav: NavItem; tabs: [string, string][] }

const ORG_SECTIONS: SectionDef[] = [
  { key: 'home', nav: ['/app', 'Tableau de bord', 'home'], tabs: [] },
  {
    key: 'tickets',
    nav: ['/app/tickets', 'Tickets', 'ticket'],
    tabs: [
      ['/app/tickets', 'Tickets'],
      ['/app/comptes-clients', 'Comptes clients'],
      ['/app/clients-connectes', 'Clients connectés'],
      ['/app/forfaits', 'Forfaits'],
    ],
  },
  {
    key: 'sales',
    nav: ['/app/ventes', 'Ventes', 'sales'],
    tabs: [
      ['/app/ventes', 'Toutes les ventes'],
      ['/app/en-ligne', 'Vente en ligne'],
      ['/app/exports', 'Exports'],
    ],
  },
  {
    key: 'routers',
    nav: ['/app/routeurs', 'Routeurs', 'router'],
    tabs: [
      ['/app/routeurs', 'Mes routeurs'],
      ['/app/routeurs/appareils', 'Appareils bloqués'],
      ['/app/services', 'Services'],
    ],
  },
  {
    key: 'team',
    nav: ['/app/vendeurs', 'Équipe', 'vendor'],
    tabs: [
      ['/app/vendeurs', 'Vendeurs'],
      ['/app/associes', 'Associés'],
    ],
  },
  {
    key: 'account',
    nav: ['/app/credit', 'Mon compte', 'wallet'],
    tabs: [
      ['/app/credit', 'Mon crédit'],
      ['/app/parrainage', 'Parrainage'],
      ['/app/reglages', 'Réglages'],
      ['/app/journal', 'Journal'],
    ],
  },
  {
    key: 'help',
    nav: ['/app/aide', 'Aide', 'help'],
    tabs: [
      ['/app/aide', 'Assistance'],
      ['/app/guides', 'Guides'],
    ],
  },
]

const TEAM_NAV: NavItem[] = [
  ['/equipe', 'Comptes', 'vendor'],
  ['/equipe/versements', 'Versements', 'wallet'],
  ['/equipe/aide', 'Demandes', 'help'],
  ['/equipe/securite', 'Sécurité', 'gear'],
]

const VENDOR_NAV: NavItem[] = [
  ['/vendeur', 'Tableau de bord', 'home'],
  ['/vendeur/tickets', 'Mes tickets', 'ticket'],
  ['/vendeur/ventes', 'Mes ventes', 'sales'],
  ['/vendeur/versements', 'Mes versements', 'wallet'],
]

const matchPath = (path: string, href: string) =>
  path === href || (href !== '/app' && href !== '/vendeur' && href !== '/equipe' && path.startsWith(`${href}/`))

function findOrgSection(path: string): { section?: SectionDef; tab?: string } {
  let best: { section: SectionDef; tab: string; len: number } | undefined
  for (const s of ORG_SECTIONS) {
    if (s.tabs.length === 0) {
      if (path === s.nav[0]) return { section: s, tab: s.nav[0] }
      continue
    }
    for (const [href] of s.tabs) {
      if (matchPath(path, href) && (!best || href.length > best.len)) {
        best = { section: s, tab: href, len: href.length }
      }
    }
  }
  return best ? { section: best.section, tab: best.tab } : {}
}

function daysLeftUntil(paidUntil: string | null | undefined): number | null {
  if (!paidUntil) return null
  const today = new Date()
  today.setUTCHours(0, 0, 0, 0)
  const target = new Date(`${paidUntil}T00:00:00Z`)
  return Math.round((target.getTime() - today.getTime()) / 86400000)
}

function formatShortDay(iso: string): string {
  const [, m, d] = iso.split('-')
  return `${d}/${m}`
}

export function page(req: FastifyRequest, reply: FastifyReply, title: string, content: Raw, action?: Raw): string {
  const message = req.cookies.wz_flash
  if (message) reply.clearCookie('wz_flash', { path: '/' })
  const isVendor = req.user?.role === 'vendor'
  const team = !req.org && !isVendor
  const path = req.url.split('?')[0]!
  const orgMatch = !team && !isVendor ? findOrgSection(path) : {}
  const navItems: NavItem[] = team ? TEAM_NAV : isVendor ? VENDOR_NAV : ORG_SECTIONS.map((s) => s.nav)
  const simpleCurrent = team || isVendor
    ? navItems.filter(([href]) => matchPath(path, href)).sort((a, b) => b[0].length - a[0].length)[0]?.[0]
    : orgMatch.section?.nav[0]
  const link = ([href, label, ic]: NavItem) =>
    html`<a href="${href}" ${href === simpleCurrent ? raw('aria-current="page"') : ''}>${icon(ic)}<span>${label}</span></a>`

  const org: Row | undefined = req.org
  const theme = org?.theme ?? 'auto'
  const unread = Number(org?.unread_notifs ?? 0)
  const daysLeft = org && !isVendor ? daysLeftUntil(org.paid_until) : null
  const expiringSoon = org && !org.suspended && !org.unpaid && daysLeft !== null && daysLeft >= 0 && daysLeft <= 10
  const homeHref = team ? '/equipe' : isVendor ? '/vendeur' : '/app'

  const mobileTabs: NavItem[] = team || isVendor
    ? navItems.slice(0, 4)
    : [
        ['/app', 'Accueil', 'home'],
        ['/app/tickets', 'Tickets', 'ticket'],
        ['/app/clients-connectes', 'Connectés', 'live'],
        ['/app/ventes', 'Ventes', 'sales'],
      ]
  const sectionTabs = orgMatch.section && orgMatch.section.tabs.length > 1 ? orgMatch.section.tabs : []

  reply.type('text/html; charset=utf-8').header('cache-control', 'no-store')
  return shell(title, html`
<a class="skip" href="#main">Aller au contenu</a>
<header class="side">
  <a class="brand" href="${homeHref}"><span class="brand-mark">${icon('live')}</span><span>${config.appName}</span></a>
  <nav class="links" aria-label="Menu principal">${navItems.map(link)}</nav>
  <div class="who">
    <div class="who-name"><b>${req.user?.name ?? org?.name ?? 'Équipe'}</b><small>${isVendor ? 'Vendeur' : org?.name ?? 'Équipe'}</small></div>
    ${org && req.user?.is_super ? html`<a href="/equipe">Espace équipe</a>` : ''}
    <form method="post" action="/deconnexion"><button class="linkish">Se déconnecter</button></form>
  </div>
</header>
<nav class="tabs" aria-label="Menu mobile">
  ${mobileTabs.map(([href, label, ic]) => {
    const active = href === simpleCurrent || (href === '/app/clients-connectes' && matchPath(path, href))
    return html`<a href="${href}" ${active ? raw('aria-current="page"') : ''}>${icon(ic)}<span>${label}</span></a>`
  })}
  <button type="button" data-menu aria-expanded="false">${icon('menu')}<span>Menu</span></button>
</nav>
<main id="main">
  ${!team && !isVendor ? html`<div class="topbar">
    <form method="get" action="/app/recherche" class="top-search" role="search">
      ${icon('search')}
      <input name="q" type="search" placeholder="Chercher un code, MAC, vendeur… (/)" aria-label="Recherche rapide" data-quick-search>
    </form>
    <div class="topbar-right">
      <a class="btn small top-cta" href="/app/tickets/nouveau">${icon('plus')}<span>Tickets</span></a>
      <a class="bell" href="/app/notifications" aria-label="Notifications">${icon('bell')}${unread > 0 ? html`<span class="dot">${unread > 99 ? '99+' : unread}</span>` : ''}</a>
    </div>
  </div>` : ''}
  ${sectionTabs.length ? html`<nav class="section-tabs" aria-label="Sous-menu">${sectionTabs.map(([href, label]) =>
    html`<a href="${href}" ${href === orgMatch.tab ? raw('aria-current="page"') : ''}>${label}</a>`)}</nav>` : ''}
  ${expiringSoon ? html`<div class="credit-banner" role="status">
    <span>Il vous reste <b>${daysLeft === 0 ? 'moins d’un jour' : `${daysLeft} jour${daysLeft > 1 ? 's' : ''}`}</b> de crédit (jusqu’au ${formatShortDay(org!.paid_until)} inclus).</span>
    <a class="btn quiet small" href="/app/credit">Recharger</a>
  </div>` : ''}
  ${org?.suspended ? html`<p class="note bad">Ce compte est suspendu. Les tickets déjà vendus fonctionnent, mais vous ne pouvez pas en créer.</p>` : ''}
  ${org?.unpaid && !org.suspended ? html`<p class="note bad">Votre abonnement est terminé. Les tickets déjà créés fonctionnent. <a href="/app/credit">Recharger mon crédit</a></p>` : ''}
  ${message ? html`<p class="note ok" role="status">${message}</p>` : ''}
  <div class="head"><h1>${title}</h1>${action ?? ''}</div>
  ${content}
</main>`, 'app', theme)
}

export const guideLink = (slug: string, minutes: number) =>
  html`<a class="guide-pill" href="/app/guides#${slug}">${icon('play')}<span>Voir le guide · ${minutes} min</span></a>`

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
