import type { FastifyInstance, FastifyRequest } from 'fastify'
import { log } from '../audit.ts'
import { mustBeActive, requireOrg } from '../auth.ts'
import { timezones } from '../countries.ts'
import { sha256, token } from '../crypto.ts'
import { many, one, pool, run, tx, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { duration, plural, roughly, volume, when } from '../format.ts'
import { html, raw } from '../html.ts'
import { body, found, id, ids, mac, query, text } from '../input.ts'
import { badge, empty, field, flash, options, page } from '../layout.ts'
import { giveBack } from '../credit.ts'
import { AGENT_VERSION, push, pushAll } from '../ops.ts'
import { installCommand } from '../routeros.ts'
import { stateBadge } from './dashboard.ts'

export const getRouter = async (req: FastifyRequest) => found(await one(pool,
  'select * from routers where id = $1 and org_id = $2 and deleted_at is null and ($3::bigint[] is null or id = any($3))', id((req.params as { id: string }).id), req.org.id, req.scope))

const PORTS = Array.from({ length: 13 }, (_, i) => `ether${i + 1}`)

const online = (r: Row) => {
  if (r.state !== 'online') throw new UserError('Le routeur est hors ligne. Attendez son retour pour lui envoyer cet ordre.')
}

const form = (org: Row, r: Partial<Row> = {}) => html`<form method="post" class="form card">
  ${field('Nom du routeur', html`<input name="name" value="${r.name ?? ''}" required maxlength="60" placeholder="Maquis du carrefour">`)}
  ${field('Lieu', html`<input name="place" value="${r.place ?? ''}" maxlength="120">`, 'Facultatif : quartier ou ville.')}
  ${field('Fuseau horaire', html`<select name="timezone">${options(timezones.map((z) => [z, z.replaceAll('_', ' ')]), r.timezone ?? org.timezone)}</select>`, 'Il fixe l’heure à laquelle commence une nouvelle journée de vente.')}
  <button class="btn">Enregistrer</button></form>`

const read = (req: FastifyRequest) => {
  const b = body(req)
  const timezone = String(b.timezone)
  if (!timezones.includes(timezone)) throw new UserError('Choisissez un fuseau horaire dans la liste.')
  return [text(b, 'name', 'Nom du routeur', 60), text(b, 'place', 'Lieu', 120, false), timezone] as const
}

/** Nouvelle ligne d'installation, valable 24 h et une seule fois. */
async function enroll(routerId: number): Promise<string> {
  const t = token(18)
  await run(pool, `update routers set enroll_hash = $2, enroll_expires = now() + interval '24 hours' where id = $1`, routerId, sha256(t))
  return t
}

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/routeurs', async (req, reply) => {
    const list = await many(pool, 'select * from routers where org_id = $1 and deleted_at is null and ($2::bigint[] is null or id = any($2)) order by name', req.org.id, req.scope)
    const add = html`<a class="btn" href="/app/routeurs/nouveau">Ajouter un routeur</a>`
    return page(req, reply, 'Routeurs', list.length ? html`<section class="card"><ul class="rows">${list.map((r) => html`<li>
      <div><a href="/app/routeurs/${r.id}"><b>${r.name}</b></a><small>${[r.place, r.board, r.state === 'online' && plural(r.active_count, 'client connecté', 'clients connectés')].filter(Boolean).join(' · ')}</small></div>${stateBadge(r)}</li>`)}</ul></section>
      ${req.scope ? '' : html`<p><a href="/app/routeurs/appareils">Appareils bloqués ou toujours autorisés</a></p>`}
      ${list.length > 1 && !req.scope ? html`<details class="card"><summary>Agir sur plusieurs routeurs</summary><form method="post" action="/app/routeurs/groupe" class="form" data-confirm="Envoyer cet ordre aux routeurs cochés ?"><div class="checks wide">${list.filter((r) => r.state !== 'pending').map((r) => html`<label class="check"><input type="checkbox" name="ids" value="${r.id}" checked><span>${r.name}</span></label>`)}</div>
        ${field('Ordre', html`<select name="op">${options([['L', 'Renvoyer les pages de connexion'], ['R', 'Redémarrer'], ['V', 'Mettre à jour RouterOS']])}</select>`, 'Un redémarrage ou une mise à jour coupe les clients quelques minutes. Un routeur hors ligne est laissé de côté.')}<button class="btn quiet">Envoyer</button></form></details>` : ''}`
      : empty('Aucun routeur', 'Ajoutez votre premier routeur MikroTik. Il suffit de coller une ligne dans WinBox.', add), list.length ? add : undefined)
  })

  app.post('/app/routeurs/groupe', async (req, reply) => {
    const b = body(req)
    const op = String(b.op)
    const what: Record<string, string> = { L: 'Pages de connexion renvoyées', R: 'Redémarrage demandé', V: 'Mise à jour de RouterOS demandée' }
    if (!Object.hasOwn(what, op)) throw new UserError('Choisissez un ordre.')
    const list = await many(pool, `select id, name, state, agent from routers where org_id = $1 and id = any($2::bigint[]) and deleted_at is null and state <> 'pending'`, req.org.id, ids(b.ids))
    const ready = list.filter((r) => op === 'L' || (r.state === 'online' && (op !== 'V' || r.agent >= 2)))
    if (!ready.length) throw new UserError('Aucun des routeurs cochés ne peut recevoir cet ordre maintenant.')
    for (const r of ready) await push(pool, r.id, `${op}|`)
    await log(pool, req.org.id, req.user.email, `${what[op]} : ${ready.map((r) => r.name).join(', ')}.`)
    flash(reply, `Ordre envoyé à ${plural(ready.length, 'routeur')}${ready.length < list.length ? `, ${list.length - ready.length} laissé(s) de côté` : ''}.`)
    return reply.redirect('/app/routeurs')
  })

  app.get('/app/routeurs/nouveau', async (req, reply) => page(req, reply, 'Ajouter un routeur', form(req.org)))

  app.post('/app/routeurs/nouveau', async (req, reply) => {
    mustBeActive(req.org)
    const [name, place, timezone] = read(req)
    const n = (await one(pool, 'select count(*) n from routers where org_id = $1 and deleted_at is null', req.org.id))!.n
    if (n >= req.org.max_routers) throw new UserError(`Votre compte est limité à ${plural(req.org.max_routers, 'routeur')}. Demandez une augmentation depuis la page Aide.`)
    const r = (await one(pool, 'insert into routers (org_id, name, place, timezone, slug) values ($1, $2, $3, $4, $5) returning id',
      req.org.id, name, place, timezone, token(9)))!
    await log(pool, req.org.id, req.user.email, `Routeur « ${name} » ajouté.`)
    return reply.redirect(`/app/routeurs/${r.id}/relier`)
  })

  app.get('/app/routeurs/appareils', async (req, reply) => {
    const list = await many(pool, 'select * from devices where org_id = $1 order by created_at desc', req.org.id)
    return page(req, reply, 'Appareils', html`
      <p>Un appareil bloqué n’a plus accès au Wi-Fi client. Un appareil autorisé passe sans ticket : une caisse, une imprimante, votre téléphone. La règle vaut sur tous vos routeurs. Un téléphone peut changer d’adresse MAC : un blocage n’est donc pas une garantie.</p>
      ${list.length ? html`<section class="card"><ul class="rows">${list.map((d) => html`<li><div><b class="code">${d.mac}</b><small>${d.note}</small></div>
        <div class="btns">${d.allowed ? badge('ok', 'Toujours autorisé') : badge('bad', 'Bloqué')}<form method="post" action="/app/routeurs/appareils/${d.id}/debloquer"><button class="btn quiet">Retirer</button></form></div></li>`)}</ul></section>` : ''}
      <form method="post" class="form card"><h2>Ajouter un appareil</h2>
        ${field('Règle', html`<select name="allowed">${options([['', 'Bloquer'], ['1', 'Toujours autoriser, sans ticket']])}</select>`)}
        ${field('Adresse MAC', html`<input name="mac" required placeholder="6C:3B:6B:12:34:56" class="code">`)}
        ${field('Note', html`<input name="note" maxlength="120">`, 'Facultatif : pour vous en souvenir.')}
        <button class="btn">Enregistrer</button></form>`)
  })

  app.post('/app/routeurs/appareils', async (req, reply) => {
    const b = body(req)
    const m = mac(text(b, 'mac', 'Adresse MAC', 30))
    const allowed = b.allowed === '1'
    await tx(async (db) => {
      await run(db, 'insert into devices (org_id, mac, note, allowed) values ($1, $2, $3, $4) on conflict (org_id, mac) do update set note = excluded.note, allowed = excluded.allowed', req.org.id, m, text(b, 'note', 'Note', 120, false), allowed)
      await pushAll(db, req.org.id, `${allowed ? 'G' : 'B'}|${m}|`)
      await log(db, req.org.id, req.user.email, `Appareil ${m} ${allowed ? 'toujours autorisé' : 'bloqué'} sur tous les routeurs.`)
    })
    flash(reply, `L’appareil ${m} est ${allowed ? 'autorisé' : 'bloqué'}. Vos routeurs l’appliquent dans la minute.`)
    return reply.redirect('/app/routeurs/appareils')
  })

  app.post('/app/routeurs/appareils/:id/debloquer', async (req, reply) => {
    await tx(async (db) => {
      const d = found(await one(db, 'delete from devices where id = $1 and org_id = $2 returning mac', id((req.params as any).id), req.org.id))
      await pushAll(db, req.org.id, `U|${d.mac}|`)
      await log(db, req.org.id, req.user.email, `Appareil ${d.mac} : règle retirée.`)
    })
    flash(reply, 'Règle retirée.')
    return reply.redirect('/app/routeurs/appareils')
  })

  app.post('/app/routeurs/:id/hotspot', async (req, reply) => {
    const r = await getRouter(req)
    const b = body(req)
    const ports = [b.ports ?? []].flat().filter((p) => PORTS.includes(p))
    const ssid = text(b, 'ssid', 'Nom du Wi-Fi', 32, false)
    if (!/^[\w .'-]*$/.test(ssid)) throw new UserError('Le nom du Wi-Fi contient des lettres sans accent, des chiffres, des espaces, des points ou des tirets.')
    if (!ports.length && !ssid) throw new UserError('Choisissez au moins un port, ou le Wi-Fi intégré.')
    await run(pool, 'update routers set setup = $2 where id = $1', r.id, JSON.stringify({ ports, ssid }))
    return reply.redirect(`/app/routeurs/${r.id}/relier`)
  })
  app.post('/app/routeurs/:id/hotspot/annuler', async (req, reply) => {
    const r = await getRouter(req)
    await run(pool, 'update routers set setup = null where id = $1', r.id)
    return reply.redirect(`/app/routeurs/${r.id}/relier`)
  })

  app.get('/app/routeurs/:id/relier', async (req, reply) => {
    const r = await getRouter(req)
    if (query(req).hotspot) {
      return page(req, reply, `Créer le hotspot de ${r.name}`, html`<form method="post" action="/app/routeurs/${r.id}/hotspot" class="form card">
        <p>La ligne d’installation créera aussi le réseau des clients : adresses, pare-feu, page de connexion. Votre réseau privé reste séparé.</p>
        <fieldset><legend>Où est branchée la borne Wi-Fi des clients ?</legend><div class="checks">${PORTS.map((p) => html`<label class="check"><input type="checkbox" name="ports" value="${p}" ${r.setup?.ports.includes(p) ? raw('checked') : ''}><span>${p}</span></label>`)}</div>
          <small>Le port d’arrivée d’internet, souvent ether1, ne convient pas. N’utilisez pas non plus le port de l’ordinateur qui sert à l’installation.</small></fieldset>
        ${field('Nom du Wi-Fi intégré', html`<input name="ssid" maxlength="32" value="${r.setup?.ssid ?? ''}" placeholder="WIFI ZONE">`, 'Seulement si le routeur a son propre Wi-Fi, comme un hAP. Il servira alors uniquement aux clients. Laissez vide si vous utilisez une borne.')}
        <button class="btn">Continuer</button></form>
        <p class="muted">Un RB5009 avec un hAP ax3 ? Le dossier <code>routeros/base</code> contient leur configuration complète, à suivre dans <code>docs/ROUTEUR.md</code>.</p>`)
    }
    const cmd = installCommand(await enroll(r.id))
    return page(req, reply, `Relier ${r.name}`, html`<section class="card" data-wait="/app/routeurs/${r.id}/etat" data-since="${r.last_seen?.getTime() ?? 0}">
      <ol class="guide">
        <li>Sur un ordinateur relié au routeur, ouvrez WinBox puis <b>New Terminal</b>. Il faut RouterOS 7.19 ou plus récent.${r.setup ? html` Sur un modèle récent, tapez d’abord <code>/system/device-mode/print</code> : si <code>hotspot</code> est à <code>no</code>, tapez <code>/system/device-mode/update hotspot=yes</code> puis débranchez et rebranchez l’alimentation dans les 5 minutes.` : ' Le hotspot doit déjà être en place.'}</li>
        <li>Collez cette ligne et validez.<pre class="cmd"><code>${cmd}</code></pre><button type="button" class="btn quiet" data-copy=".cmd code">Copier la ligne</button></li>
        <li>Gardez cette page ouverte. Elle change dès que le routeur répond, en moins d’une minute.</li>
      </ol>
      <p class="waiting" role="status">En attente du routeur…</p></section>
      <p class="muted">Cette ligne sert une seule fois et expire dans 24 heures. Elle donne accès à ce routeur : ne la partagez pas.</p>
      ${r.setup ? html`<section class="card"><p>Cette ligne crée aussi le hotspot${r.setup.ports.length ? ` sur ${r.setup.ports.join(', ')}` : ''}${r.setup.ssid ? `, avec le Wi-Fi intégré « ${r.setup.ssid} »` : ''}. Si un hotspot existe déjà, il est gardé tel quel.</p><div class="btns"><a class="btn quiet" href="?hotspot=1">Changer</a><form method="post" action="/app/routeurs/${r.id}/hotspot/annuler"><button class="linkish">Ne pas créer de hotspot</button></form></div></section>`
      : html`<section class="card"><p>Le routeur n’a pas encore de hotspot ? La plateforme peut le créer en même temps.</p><a class="btn quiet" href="?hotspot=1">Créer aussi le hotspot</a></section>`}
      <section class="card"><h2>Réglages à distance ${r.far_wanted ? badge('ok', 'Autorisés par cette ligne') : badge('off', 'Non autorisés')}</h2><p>Permet de changer d’ici le nom du Wi-Fi, d’ajouter une deuxième connexion internet et de créer des comptes MikroTik. Sans cela, la plateforme ne gère que les tickets et le hotspot. Pour changer d’avis plus tard, il faut coller une nouvelle ligne sur le routeur.</p>
        <form method="post" action="/app/routeurs/${r.id}/relier/distance"><input type="hidden" name="on" value="${r.far_wanted ? 0 : 1}"><button class="btn quiet">${r.far_wanted ? 'Ne pas autoriser' : 'Autoriser'}</button></form></section>`)
  })

  app.get('/app/routeurs/:id/etat', async (req, reply) => {
    const r = await getRouter(req)
    return reply.send({ online: r.state === 'online', seen: r.last_seen?.getTime() ?? 0, url: `/app/routeurs/${r.id}` })
  })

  app.get('/app/routeurs/:id', async (req, reply) => {
    const r = await getRouter(req)
    if (r.state === 'pending') return reply.redirect(`/app/routeurs/${r.id}/relier`)
    const [events, ops, failed, lost] = await Promise.all([
      many(pool, 'select * from router_events where router_id = $1 order by at desc limit 12', r.id),
      one(pool, 'select count(*) n from router_ops where router_id = $1 and acked_at is null', r.id),
      many(pool, `select line, acked_at from router_ops where router_id = $1 and failed and acked_at > now() - interval '1 day' order by id desc limit 5`, r.id),
      one(pool, `select count(*) n, coalesce(sum(gap_s), 0)::bigint s from router_events where router_id = $1 and kind = 'online' and gap_s > 0 and at > now() - interval '30 days'`, r.id),
    ])
    const act = (path: string, label: string, cls = 'quiet', confirm = '') => html`<form method="post" action="/app/routeurs/${r.id}/${path}" ${confirm ? html`data-confirm="${confirm}"` : ''}><button class="btn ${cls}">${label}</button></form>`
    return page(req, reply, r.name, html`
      <div data-refresh>
      ${r.state === 'offline' ? html`<p class="note bad">Sans réponse depuis ${roughly((Date.now() - r.last_seen) / 1000)}. Les tickets déjà actifs continuent si le routeur est allumé. Les nouveaux tickets partiront dès son retour.</p>` : ''}
      ${r.state === 'online' && !r.clock_ok ? html`<p class="note wait">L’heure du routeur n’est pas encore confirmée. Le décompte des nouveaux tickets démarrera ensuite. Si ce message reste, vérifiez System puis NTP Client.</p>` : ''}
      ${r.agent < AGENT_VERSION && r.state === 'online' ? html`<p class="note wait">Les scripts de ce routeur sont anciens. <a href="/app/routeurs/${r.id}/relier">Reliez-le à nouveau</a> pour profiter des dernières fonctions. Vos tickets sont gardés.</p>` : ''}
      ${ops!.n ? html`<p class="note wait">${plural(ops!.n, 'ordre en attente', 'ordres en attente')} d’envoi au routeur.</p>` : ''}
      ${failed.length ? html`<p class="note bad">Le routeur a refusé ${plural(failed.length, 'ordre récent', 'ordres récents')}. Le détail est dans son journal : tapez <code>/log/print where message~"wifizone"</code>.</p>` : ''}
      <section class="card"><dl class="facts">
        <div><dt>État</dt><dd>${stateBadge(r)}</dd></div><div><dt>Depuis</dt><dd>${when(r.state_since, r.timezone)}</dd></div>
        <div><dt>Modèle</dt><dd>${r.board}</dd></div><div><dt>RouterOS</dt><dd>${r.version}</dd></div>
        <div><dt>Allumé depuis</dt><dd>${r.state === 'online' ? roughly(r.uptime_s) : 'Inconnu'}</dd></div><div><dt>Lieu</dt><dd>${r.place || 'Non précisé'}</dd></div></dl></section>
      <section class="card"><h2>Clients connectés <span class="muted">${r.active_count}</span></h2>
        ${r.active_list.length ? html`<div class="scroll"><table><thead><tr><th>Ticket</th><th>Appareil</th><th>Connecté depuis</th><th class="n">Reçu</th><th class="n">Envoyé</th><th></th></tr></thead><tbody>
        ${r.active_list.map((a: Row) => html`<tr><td class="code"><a href="/app/tickets?q=${a.code}">${a.code}</a></td><td class="code">${a.mac}</td><td>${duration(a.s)}</td><td class="n">${volume(a.down)}</td><td class="n">${volume(a.up)}</td>
          <td class="acts"><form method="post" action="/app/routeurs/${r.id}/deconnecter"><input type="hidden" name="code" value="${a.code}"><button class="linkish">Déconnecter</button></form>
          ${a.mac ? html`<form method="post" action="/app/routeurs/appareils" data-confirm="Bloquer ${a.mac} sur tous vos routeurs ?"><input type="hidden" name="mac" value="${a.mac}"><input type="hidden" name="note" value="Bloqué depuis ${r.name}, ticket ${a.code}"><button class="linkish bad">Bloquer</button></form>` : ''}</td></tr>`)}</tbody></table></div>
          ${r.active_count > r.active_list.length ? html`<p class="muted">Seuls les ${r.active_list.length} premiers sont affichés.</p>` : ''}` : html`<p class="muted">Personne n’est connecté en ce moment.</p>`}</section>
      <section class="card"><h2>Coupures et redémarrages</h2>${lost!.n ? html`<p>30 derniers jours : ${plural(lost!.n, 'coupure')}, ${roughly(lost!.s)} au total.</p>` : ''}${events.length ? html`<ul class="rows">${events.map((e) => html`<li><span>${e.kind === 'offline' ? 'Hors ligne' : e.kind === 'restart' ? 'Redémarrage' : 'En ligne'}${e.kind === 'online' && e.gap_s ? ` après ${roughly(e.gap_s)}` : ''}${e.credited ? html`<small> · temps rendu à ${plural(e.credited, 'client')}</small>` : ''}</span><div class="btns">${e.kind === 'online' && e.gap_s >= 60 && e.credited === null && Date.now() - e.at < 3 * 86400000 ? html`<form method="post" action="/app/routeurs/${r.id}/rendre" data-confirm="Prolonger de ${roughly(e.gap_s)} au plus les tickets en cours pendant cette coupure ?"><input type="hidden" name="event" value="${e.id}"><button class="linkish">Rendre le temps</button></form>` : ''}<small>${when(e.at, r.timezone)}</small></div></li>`)}</ul>` : ''}</section>
      </div>
      <section class="card"><h2>Actions</h2><div class="btns">
        <a class="btn quiet" href="/p/${r.slug}">Voir la page client</a>
        <a class="btn quiet" href="/app/routeurs/${r.id}/modifier">Modifier</a>
        ${act('pages', 'Renvoyer les pages de connexion')}
        <a class="btn quiet" href="/app/routeurs/${r.id}/distance">Réglages à distance</a>
        <a class="btn quiet" href="/app/routeurs/${r.id}/diagnostic">Diagnostic</a>
        ${act('redemarrer', 'Redémarrer', 'quiet', `Redémarrer ${r.name} ? Les clients seront coupés environ deux minutes.`)}
        <a class="btn quiet" href="/app/routeurs/${r.id}/importer">Importer depuis MikhMon</a>
        <a class="btn quiet" href="/app/routeurs/${r.id}/relier">Relier à nouveau</a>
        ${act('retirer', 'Retirer ce routeur', 'danger', `Retirer ${r.name} ? Ses tickets non utilisés seront supprimés. Les ventes restent dans l’historique.`)}
      </div><p class="muted">« Relier à nouveau » sert après une remise à zéro ou un changement d’appareil : les tickets y sont recréés.</p></section>`)
  })

  app.get('/app/routeurs/:id/diagnostic', async (req, reply) => {
    const r = await getRouter(req)
    const [ops, failed, cuts, prov] = await Promise.all([
      one(pool, 'select count(*) n, min(created_at) oldest from router_ops where router_id = $1 and acked_at is null', r.id),
      one(pool, `select count(*) n from router_ops where router_id = $1 and failed and acked_at > now() - interval '7 days'`, r.id),
      one(pool, `select count(*) n from router_events where router_id = $1 and kind in ('online','restart') and gap_s > 0 and at > now() - interval '7 days'`, r.id),
      one(pool, 'select count(*) n from tickets where router_id = $1 and status = $2 and synced_at is null', r.id, 'new'),
    ])
    const [major, minor] = (/^(\d+)\.(\d+)/.exec(r.version ?? '') ?? [0, 0, 0]).slice(1).map(Number) as [number, number]
    const relink = html`<a href="/app/routeurs/${r.id}/relier">Relier à nouveau</a>`
    const checks: [boolean, string, unknown][] = [
      [r.state === 'online', 'Liaison avec la plateforme', r.state === 'online' ? 'Le routeur répond.' : html`Sans réponse depuis ${r.last_seen ? roughly((Date.now() - r.last_seen) / 1000) : 'toujours'}. Vérifiez le courant, puis internet : dans WinBox, <code>/ping 1.1.1.1 count=4</code>. Si le ping passe, essayez ${relink}.`],
      [major > 7 || (major === 7 && minor >= 19), 'Version de RouterOS', major ? `${r.version}. Il faut 7.19 ou plus récent.` : 'Inconnue.'],
      [r.agent >= AGENT_VERSION, 'Scripts de la plateforme', r.agent >= AGENT_VERSION ? 'À jour.' : html`Anciens : ${relink}.`],
      [!!r.clock_ok, 'Heure', r.clock_ok ? 'Confirmée.' : html`Pas confirmée : le décompte des tickets attend. Dans WinBox, <code>/system/ntp/client/print</code> doit afficher <code>synchronized</code>. Le port UDP 123 doit être ouvert vers internet.`],
      [!!r.login_host, 'Hotspot', r.login_host ? `Page de connexion : ${r.login_host}` : html`Aucun hotspot actif n’a été trouvé. ${relink} et choisissez « Créer aussi le hotspot ».`],
      [!ops!.n || Date.now() - ops!.oldest < 10 * 60000, 'Ordres en attente', ops!.n ? `${plural(ops!.n, 'ordre')}, le plus ancien depuis ${roughly((Date.now() - ops!.oldest) / 1000)}.` : 'Aucun.'],
      [!failed!.n, 'Ordres refusés', failed!.n ? html`${failed!.n} en 7 jours. Le motif est dans <code>/log/print where message~"wifizone"</code>.` : 'Aucun en 7 jours.'],
      [!prov!.n, 'Tickets reçus', prov!.n ? `${plural(prov!.n, 'ticket pas encore arrivé', 'tickets pas encore arrivés')} sur le routeur.` : 'Tous les tickets sont sur le routeur.'],
      [cuts!.n < 4, 'Stabilité', cuts!.n ? `${plural(cuts!.n, 'coupure ou redémarrage', 'coupures ou redémarrages')} en 7 jours.${cuts!.n >= 4 ? ' Vérifiez l’alimentation, la multiprise et le câble internet.' : ''}` : 'Aucune coupure en 7 jours.'],
    ]
    const bad = checks.filter((c) => !c[0]).length
    return page(req, reply, `Diagnostic de ${r.name}`, html`<p>${bad ? `${plural(bad, 'point')} à regarder.` : 'Tout va bien de notre côté.'} Dernier échange : ${when(r.last_seen, r.timezone) || 'jamais'}.</p>
      <section class="card"><ul class="rows">${checks.map(([ok, label, text]) => html`<li><div><b>${label}</b><small>${text}</small></div>${ok ? badge('ok', 'Bon') : badge('bad', 'À voir')}</li>`)}</ul></section>
      <section class="card"><h2>Mettre à jour RouterOS</h2><p>Installe la dernière version stable de MikroTik, puis redémarre. Comptez 5 minutes sans Wi-Fi. Faites-le quand il y a peu de clients, et jamais pendant un orage ou un délestage : une coupure de courant à ce moment peut bloquer le routeur.</p>
        <form method="post" action="/app/routeurs/${r.id}/mettre-a-jour" data-confirm="Mettre à jour ${r.name} maintenant ? Les clients seront coupés environ 5 minutes."><button class="btn quiet">Mettre à jour maintenant</button></form></section>
      <p><a href="/app/routeurs/${r.id}">Revenir au routeur</a></p>`)
  })
  app.post('/app/routeurs/:id/mettre-a-jour', async (req, reply) => {
    const r = await getRouter(req)
    online(r)
    if (r.agent < 2) throw new UserError('Reliez d’abord ce routeur à nouveau : ses scripts sont trop anciens.')
    await push(pool, r.id, 'V|')
    await log(pool, req.org.id, req.user.email, `Mise à jour de RouterOS demandée sur « ${r.name} ».`)
    flash(reply, 'Mise à jour demandée. S’il existe une version plus récente, le routeur redémarre dans quelques minutes.')
    return reply.redirect(`/app/routeurs/${r.id}`)
  })

  app.get('/app/routeurs/:id/modifier', async (req, reply) => {
    const r = await getRouter(req)
    return page(req, reply, `Modifier ${r.name}`, form(req.org, r))
  })
  app.post('/app/routeurs/:id/modifier', async (req, reply) => {
    const r = await getRouter(req)
    await run(pool, 'update routers set name = $2, place = $3, timezone = $4 where id = $1', r.id, ...read(req))
    await log(pool, req.org.id, req.user.email, `Routeur « ${r.name} » modifié.`)
    flash(reply, 'Routeur modifié.')
    return reply.redirect(`/app/routeurs/${r.id}`)
  })

  app.post('/app/routeurs/:id/deconnecter', async (req, reply) => {
    const r = await getRouter(req)
    online(r)
    const code = text(body(req), 'code', 'Ticket', 64)
    if (!/^[\w.@:-]+$/.test(code)) throw new UserError('Code inconnu.')
    await push(pool, r.id, `K|${code}|`)
    await log(pool, req.org.id, req.user.email, `Ticket ${code} déconnecté de « ${r.name} ».`)
    flash(reply, `Le ticket ${code} sera déconnecté dans la minute. Le client peut se reconnecter tant que son ticket est valable.`)
    return reply.redirect(`/app/routeurs/${r.id}`)
  })
  app.post('/app/routeurs/:id/rendre', async (req, reply) => {
    const r = await getRouter(req)
    const n = await tx((db) => giveBack(db, r, id(body(req).event), req.user.email))
    if (n === null) throw new UserError('Le temps de cette coupure a déjà été rendu, ou elle date de plus de 3 jours.')
    flash(reply, n ? `${plural(n, 'ticket prolongé', 'tickets prolongés')}. Le routeur l’applique dans la minute.` : 'Aucun ticket n’était en cours pendant cette coupure.')
    return reply.redirect(`/app/routeurs/${r.id}`)
  })
  app.post('/app/routeurs/:id/pages', async (req, reply) => {
    const r = await getRouter(req)
    await push(pool, r.id, 'L|')
    flash(reply, 'Les pages de connexion seront mises à jour au prochain échange.')
    return reply.redirect(`/app/routeurs/${r.id}`)
  })
  app.post('/app/routeurs/:id/redemarrer', async (req, reply) => {
    const r = await getRouter(req)
    online(r)
    await push(pool, r.id, 'R|')
    await log(pool, req.org.id, req.user.email, `Redémarrage de « ${r.name} » demandé.`)
    flash(reply, 'Redémarrage demandé. Le routeur revient en ligne après environ deux minutes.')
    return reply.redirect(`/app/routeurs/${r.id}`)
  })
  app.post('/app/routeurs/:id/retirer', async (req, reply) => {
    const r = await getRouter(req)
    await tx(async (db) => {
      await run(db, `update routers set deleted_at = now(), token_hash = null, enroll_hash = null, active_count = 0, active_list = '[]' where id = $1`, r.id)
      // Un ticket valable partout suit un autre routeur du compte, s'il en reste un.
      await run(db, `update tickets set router_id = o.id from (select id from routers where org_id = $2 and deleted_at is null order by id limit 1) o
        where router_id = $1 and everywhere and status = 'new'`, r.id, req.org.id)
      await run(db, `update tickets set status = 'deleted' where router_id = $1 and status = 'new' and payment_id is null`, r.id)
      await run(db, 'delete from router_ops where router_id = $1', r.id)
      await log(db, req.org.id, req.user.email, `Routeur « ${r.name} » retiré.`)
    })
    flash(reply, `${r.name} est retiré. Pour nettoyer le routeur lui-même, importez routeros/uninstall.rsc.`)
    return reply.redirect('/app/routeurs')
  })
}

