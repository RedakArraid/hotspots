import type { FastifyInstance, FastifyRequest } from 'fastify'
import { log } from '../audit.ts'
import { mustBeActive, requireOrg } from '../auth.ts'
import { config, secure } from '../config.ts'
import { seal, ticketCode } from '../crypto.ts'
import { one, pool, run, tx, type Db, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { plural, when } from '../format.ts'
import { html, raw } from '../html.ts'
import { body, text } from '../input.ts'
import { badge, field, flash, guideLink, options, page } from '../layout.ts'
import { AGENT_VERSION, askInventory, push } from '../ops.ts'
import { getRouter } from './routers.ts'

const ROLE: Record<string, string> = { internet: 'connexion principale', clients: 'réservé aux clients', adresse: 'sert à un réseau', pont: 'réseau local', libre: 'libre', net2: 'deuxième connexion' }
const MODE: Record<string, [string, string]> = {
  s: ['Secours', 'La deuxième connexion prend le relais quand la première tombe.'],
  p: ['Partage', 'Les clients sont répartis entre les deux connexions. Si l’une tombe, tous passent par l’autre.'],
}
/** Plateforme d'essai sur un ordinateur du même réseau : la liaison ne passe pas par internet. */
const NEARBY = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/
const hex = (s: string) => Buffer.from(s, 'utf8').toString('hex').toUpperCase()

/** Un seul changement de réseau à la fois : le retour automatique ne garde qu'un ancien réglage. */
async function change(db: Db, r: Row, line: string, secret = false): Promise<void> {
  await one(db, 'select id from routers where id = $1 for update', r.id)
  if (await one(db, `select 1 from router_ops where router_id = $1 and acked_at is null and line ~ '^!?[WN][|]'`, r.id)) throw new UserError('Un changement est déjà en route vers ce routeur. Attendez sa réponse.')
  await push(db, r.id, secret ? `!${line[0]}|${seal(line)}` : line)
  await askInventory(db, r.id)
}

/** Wi-Fi, deuxième connexion internet et comptes MikroTik, réglés sans être sur place. */
export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  /** Le routeur doit être en ligne, à jour, et avoir accepté ces réglages lors de sa liaison. */
  const ready = async (req: FastifyRequest) => {
    mustBeActive(req.org)
    const r = await getRouter(req)
    if (!r.far || r.agent < AGENT_VERSION) throw new UserError('Ce routeur n’accepte pas les réglages à distance. Reliez-le à nouveau en les autorisant.')
    if (r.state !== 'online') throw new UserError('Le routeur est hors ligne. Attendez son retour.')
    return r
  }
  const typedSecret = (b: Row, label: string, required: boolean) => {
    const v = text(b, 'password', label, 63, required)
    if (v && (v.length < 8 || !/^[\x21-\x7e]+$/.test(v))) throw new UserError(`« ${label} » : 8 à 63 caractères, sans espace ni accent.`)
    // Une liaison sans HTTPS laisserait lire ce mot de passe en chemin.
    if (v && !secure && !NEARBY.test(new URL(config.publicUrl).hostname)) throw new UserError('Un mot de passe ne part vers un routeur que si la plateforme est en https.')
    return v
  }

  app.post('/app/routeurs/:id/relier/distance', async (req, reply) => {
    const r = await getRouter(req)
    const on = body(req).on === '1'
    await run(pool, 'update routers set far_wanted = $2 where id = $1', r.id, on)
    await log(pool, req.org.id, req.user.email, `Réglages à distance ${on ? 'demandés' : 'refusés'} pour « ${r.name} », au prochain collage de la ligne.`)
    return reply.redirect(`/app/routeurs/${r.id}/relier`)
  })

  app.get('/app/routeurs/:id/distance', async (req, reply) => {
    const r = await getRouter(req)
    if (!r.far || r.agent < AGENT_VERSION) {
      return page(req, reply, `Réglages à distance de ${r.name}`, html`${guideLink('distance')}<section class="card"><h2>Pas encore autorisés</h2><p>Renommez le Wi-Fi, branchez une deuxième connexion internet et gérez les comptes MikroTik sans vous déplacer.</p>
        <p>Ce choix se fait sur le routeur lui-même : ${config.appName} ne peut pas l’activer seul.</p>
        <div class="btns"><form method="post" action="/app/routeurs/${r.id}/relier/distance"><input type="hidden" name="on" value="1"><button class="btn">Autoriser et relier à nouveau</button></form></div></section><p><a href="/app/routeurs/${r.id}">Revenir au routeur</a></p>`)
    }
    if (!r.inventory && r.state === 'online' && !req.org.demo) await askInventory(pool, r.id)
    const inv: Row = r.inventory ?? { wifi: [], ports: [], users: [] }
    const pending = await one(pool, `select 1 from router_ops where router_id = $1 and acked_at is null and line ~ '^(!?[WNA]|J)[|]'`, r.id)
    // Les deux bandes d'un même réseau portent le même nom : elles changent ensemble.
    const wifis = [...new Set<string>(inv.wifi.map((w: Row) => w.ssid))].map((ssid) => ({ ssid, all: inv.wifi.filter((w: Row) => w.ssid === ssid) as Row[] }))
    const [main, second, used] = r.net_state.split(',').map((x: string) => x === '1')
    const base = `/app/routeurs/${r.id}/distance`
    const ports = inv.ports.filter((p: Row) => ['libre', 'pont'].includes(p.role))
    return page(req, reply, `Réglages à distance de ${r.name}`, html`${guideLink('distance')}
      ${r.state !== 'online' ? html`<p class="note bad">Le routeur est hors ligne. Ces réglages attendent son retour.</p>` : pending ? html`<p class="note wait">Un ordre est en route. Rechargez cette page dans une minute.</p>` : ''}
      <div class="btns lead-in"><form method="post" action="${base}/lire"><button class="btn quiet">Lire à nouveau le routeur</button></form>${r.inventory_at ? html`<small class="muted">Lu le ${when(r.inventory_at, r.timezone)}</small>` : ''}</div>
      <section class="card" id="wifi"><h2>Wi-Fi</h2>${wifis.length ? wifis.map((w) => html`<details><summary>${w.ssid} ${w.all[0]!.protected ? '' : badge('off', 'Réseau ouvert')}</summary><form method="post" action="${base}/wifi" class="form"><input type="hidden" name="old" value="${w.ssid}">
          ${field('Nom du Wi-Fi', html`<input name="ssid" maxlength="32" required value="${w.ssid}">`, plural(w.all.length, 'émetteur changé', 'émetteurs changés'))}
          ${w.all.every((x) => x.protected) ? field('Nouveau mot de passe', html`<input name="password" type="password" autocomplete="new-password" minlength="8" maxlength="63">`, 'Vide : le mot de passe ne change pas.') : html`<p class="muted">Ce réseau est ouvert : c’est la page de connexion qui protège l’accès. Il ne peut donc pas recevoir de mot de passe.</p>`}
          <button class="btn">Changer ce Wi-Fi</button><p class="muted">Tous les appareils reliés seront déconnectés. Ils devront choisir le nouveau nom.</p></form></details>`)
        : html`<p class="muted">${r.inventory ? 'Aucun Wi-Fi géré par ce routeur. Une borne reliée par câble se règle sur la borne. Les anciens pilotes « wireless » ne sont pas pris en charge.' : 'Le routeur n’a pas encore envoyé cette liste.'}</p>`}</section>
      <section class="card" id="internet"><h2>Deuxième connexion internet ${r.net2 ? r.net_state ? badge(second ? 'ok' : 'bad', used ? 'Utilisée en ce moment' : second ? 'Prête' : 'Ne répond pas') : badge('wait', 'Mise en place') : badge('off', 'Aucune')}</h2>
        ${r.net2 ? html`<dl class="facts"><div><dt>Port</dt><dd>${r.net2.port}</dd></div><div><dt>Mode</dt><dd>${MODE[r.net2.mode]![0]}</dd></div>${r.net_state ? html`<div><dt>Connexion principale</dt><dd>${main ? 'Fonctionne' : 'Coupée'}</dd></div><div><dt>Deuxième connexion</dt><dd>${second ? 'Fonctionne' : 'Coupée'}</dd></div>` : ''}</dl>
          <form method="post" action="${base}/internet" data-confirm="Retirer la deuxième connexion ? Le port ${r.net2.port} retrouve son rôle d’avant."><input type="hidden" name="mode" value=""><button class="btn danger">Retirer</button></form>`
        : ports.length ? html`<p>Branchez une autre box ou un modem 4G sur un port, puis choisissez-le ici. La box doit donner les adresses automatiquement (DHCP), ce que font presque toutes. Si vos deux box ont la même adresse, par exemple 192.168.1.1, changez de préférence celle de la deuxième.</p>
          <form method="post" action="${base}/internet" class="form" data-confirm="Ce port ne servira plus au réseau local. Continuer ?">${field('Port de la deuxième box', html`<select name="port">${options(ports.map((p: Row) => [p.name, `${p.name}, ${ROLE[p.role]}, ${p.running ? 'câble branché' : 'rien de branché'}${p.seen > 1 ? `, ${p.seen} appareils vus` : ''}`]))}</select>`, 'Pas le port de votre borne Wi-Fi ni celui de votre ordinateur.')}
          ${field('Utilisation', html`<select name="mode">${options(Object.entries(MODE).map(([k, [name]]) => [k, name]), 's')}</select>`, `${Object.values(MODE).map(([name, help]) => `${name} : ${help[0]!.toLowerCase()}${help.slice(1)}`).join(' ')}`)}<button class="btn">Mettre en place</button></form>`
          : html`<p class="muted">${r.inventory ? 'Aucun port n’est disponible sur ce routeur.' : 'Le routeur n’a pas encore envoyé la liste de ses ports.'}</p>`}
        <p class="muted after">Le routeur teste chaque connexion toutes les 30 secondes, même sans la plateforme.</p></section>
      ${req.user.role === 'owner' ? html`<section class="card" id="comptes"><h2>Comptes MikroTik</h2><p>Pour ouvrir WinBox sur place. La plateforme ne modifie que les comptes qu’elle a créés, jamais le vôtre, et ne crée pas de compte à droits complets.</p>
        ${inv.users.length ? html`<ul class="rows">${inv.users.map((u: Row) => html`<li><div><b class="code">${u.name}</b><small>${({ full: 'Droits complets', write: 'Peut modifier', read: 'Lecture seule' } as Row)[u.group] ?? u.group}${u.off ? ' · désactivé' : ''}</small></div>${u.ours ? html`<div class="btns"><form method="post" action="${base}/comptes"><input type="hidden" name="act" value="="><input type="hidden" name="name" value="${u.name}"><button class="btn quiet small">Nouveau mot de passe</button></form><form method="post" action="${base}/comptes" data-confirm="Supprimer le compte ${u.name} de ce routeur ?"><input type="hidden" name="act" value="-"><input type="hidden" name="name" value="${u.name}"><button class="linkish bad">Supprimer</button></form></div>` : html`<small>Géré sur place</small>`}</li>`)}</ul>` : ''}
        <form method="post" action="${base}/comptes" class="form"><h2>Créer un compte</h2><input type="hidden" name="act" value="+">${field('Identifiant', html`<input name="name" required minlength="3" maxlength="20" pattern="[a-z0-9._\\-]+" autocapitalize="none" placeholder="technicien">`, 'Lettres minuscules, chiffres, points et tirets.')}
          ${field('Droits', html`<select name="group">${options([['read', 'Lecture seule'], ['write', 'Peut modifier le routeur']])}</select>`)}<button class="btn">Créer le compte</button><p class="muted">Le mot de passe est choisi par la plateforme et affiché une seule fois.</p></form></section>` : ''}
      <section class="card"><h2>Si un changement coupe la liaison</h2><p>Après un changement de Wi-Fi ou d’internet, le routeur attend une réponse de la plateforme. Sans réponse en cinq minutes environ, il remet l’ancien réglage tout seul.</p></section>
      <p><a href="/app/routeurs/${r.id}">Revenir au routeur</a></p>`)
  })

  app.post('/app/routeurs/:id/distance/lire', async (req, reply) => {
    const r = await ready(req)
    await askInventory(pool, r.id)
    flash(reply, 'Demande envoyée. Rechargez la page dans une minute.')
    return reply.redirect(`/app/routeurs/${r.id}/distance`)
  })

  app.post('/app/routeurs/:id/distance/wifi', async (req, reply) => {
    const r = await ready(req)
    const b = body(req)
    const old = String(b.old ?? '')
    const ssid = text(b, 'ssid', 'Nom du Wi-Fi', 32)
    if (Buffer.byteLength(ssid) > 32) throw new UserError('Ce nom est trop long. Une lettre accentuée compte double : 32 au plus.')
    if (/[\x00-\x1f\x7f]/.test(ssid)) throw new UserError('Ce nom contient un caractère interdit.')
    const list: Row[] = (r.inventory?.wifi ?? []).filter((w: Row) => w.ssid === old)
    if (!list.length) throw new UserError('Ce Wi-Fi n’existe plus sur le routeur. Lisez à nouveau le routeur.')
    const password = typedSecret(b as Row, 'Nouveau mot de passe', false)
    if (password && !list.every((w) => w.protected)) throw new UserError('Ce réseau est ouvert : il ne peut pas recevoir de mot de passe.')
    if (ssid === old && !password) throw new UserError('Rien n’a changé.')
    await tx(async (db) => {
      await change(db, r, `W|${hex(ssid)}|${password && hex(password)}|${list.map((w) => w.name).join(',')}|`, true)
      await log(db, req.org.id, req.user.email, `Wi-Fi « ${old} » de « ${r.name} »${ssid === old ? '' : ` renommé « ${ssid} »`}${password ? `${ssid === old ? '' : ','} mot de passe changé` : ''}.`)
    })
    flash(reply, 'Changement envoyé. Le routeur l’applique dans la minute.')
    return reply.redirect(`/app/routeurs/${r.id}/distance`)
  })

  app.post('/app/routeurs/:id/distance/internet', async (req, reply) => {
    const r = await ready(req)
    const b = body(req)
    const mode = String(b.mode ?? '')
    if (mode && !Object.hasOwn(MODE, mode)) throw new UserError('Choisissez une utilisation dans la liste.')
    const port = String(b.port ?? '')
    if (mode && !(r.inventory?.ports ?? []).some((p: Row) => p.name === port && ['libre', 'pont'].includes(p.role))) throw new UserError('Ce port ne peut pas recevoir une box. Lisez à nouveau le routeur.')
    await tx(async (db) => {
      await change(db, r, mode ? `N|${mode}|${port}|` : 'N||')
      await run(db, `update routers set net2 = $2, net_state = '' where id = $1`, r.id, mode ? JSON.stringify({ mode, port }) : null)
      await log(db, req.org.id, req.user.email, mode ? `Deuxième connexion internet sur « ${r.name} », port ${port}, en ${MODE[mode]![0].toLowerCase()}.` : `Deuxième connexion internet retirée de « ${r.name} ».`)
    })
    flash(reply, mode ? 'Mise en place demandée. Comptez une à deux minutes.' : 'Retrait demandé.')
    return reply.redirect(`/app/routeurs/${r.id}/distance#internet`)
  })

  app.post('/app/routeurs/:id/distance/comptes', async (req, reply) => {
    const r = await ready(req)
    const b = body(req)
    const act = String(b.act)
    const name = text(b, 'name', 'Identifiant', 20)
    if (!/^[a-z0-9][a-z0-9._-]{2,19}$/.test(name)) throw new UserError('L’identifiant contient 3 à 20 lettres minuscules, chiffres, points ou tirets.')
    if (!['+', '=', '-'].includes(act)) throw new UserError('Choisissez une action.')
    const group = b.group === 'write' ? 'write' : 'read'
    const known = (r.inventory?.users ?? []).find((u: Row) => u.name === name)
    if (act === '+' ? known : !known?.ours) throw new UserError(act === '+' ? 'Ce compte existe déjà sur le routeur.' : 'Ce compte n’a pas été créé par la plateforme.')
    const password = act === '-' ? '' : typedSecret({ password: ticketCode(14) }, 'Mot de passe', true)
    await tx(async (db) => {
      await push(db, r.id, `!A|${seal(`A|${act}|${name}|${hex(password)}|${group}|`)}`)
      await askInventory(db, r.id)
      await log(db, req.org.id, req.user.email, `Compte MikroTik « ${name} » ${act === '+' ? 'créé' : act === '=' ? ': nouveau mot de passe' : 'supprimé'} sur « ${r.name} ».`)
    })
    if (act === '-') {
      flash(reply, `Le compte ${name} sera supprimé dans la minute.`)
      return reply.redirect(`/app/routeurs/${r.id}/distance#comptes`)
    }
    return page(req, reply, 'Compte MikroTik', html`<section class="card"><p>Notez ce mot de passe maintenant : il ne sera plus affiché. Il marche dans la minute, sur « ${r.name} » seulement.</p><dl class="facts"><div><dt>Identifiant</dt><dd class="code">${name}</dd></div><div><dt>Mot de passe</dt><dd class="code" id="secret">${password}</dd></div></dl>
      <button class="btn quiet" type="button" data-copy="#secret">Copier le mot de passe</button></section><p><a href="/app/routeurs/${r.id}/distance#comptes">Revenir aux réglages</a></p>`)
  })
}
