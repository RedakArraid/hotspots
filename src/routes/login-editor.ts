import type { FastifyInstance } from 'fastify'
import { log } from '../audit.ts'
import { requireOrg } from '../auth.ts'
import { many, one, pool, run, tx } from '../db.ts'
import { plural, when } from '../format.ts'
import { html, raw } from '../html.ts'
import { found, id } from '../input.ts'
import { field, flash, page } from '../layout.ts'
import { DEFAULT, preview, readLook, renderPage, type Look } from '../loginpage.ts'
import { pushAll } from '../ops.ts'

/** Éditeur de la page que le client voit en rejoignant le Wi-Fi. */
export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/page-connexion', async (req, reply) => {
    const look: Look = req.org.page
    const [versions, n] = await Promise.all([many(pool, 'select id, author, at from page_versions where org_id = $1 order by id desc limit 10', req.org.id), one(pool, 'select count(*) n from routers where org_id = $1 and deleted_at is null and token_hash is not null', req.org.id)])
    return page(req, reply, 'Page de connexion', html`<p>C’est la page que vos clients voient en rejoignant le Wi-Fi. Le téléphone et le message viennent de vos <a href="/app/reglages">réglages</a>.</p>
      <div class="two editor"><form method="post" class="form card">
        ${field('Titre', html`<input name="title" maxlength="60" value="${look.title ?? ''}" placeholder="${req.org.name}">`)}
        ${field('Annonce', html`<input name="notice" maxlength="200" value="${look.notice ?? ''}" placeholder="Double durée ce samedi">`, 'Facultatif : mise en avant sous le titre.')}
        <fieldset class="pair"><legend>Couleurs</legend><label>Fond<input type="color" name="bg" value="${look.bg ?? DEFAULT.bg}"></label><label>Bouton<input type="color" name="button" value="${look.button ?? DEFAULT.button}"></label></fieldset>
        ${field('Logo', html`<input type="file" accept="image/png,image/jpeg,image/webp" data-logo>`, 'Réduit automatiquement avant l’envoi.')}<input type="hidden" name="logo" value="${look.logo ?? ''}">
        ${look.logo ? html`<button type="button" class="linkish" data-nologo>Retirer le logo</button>` : ''}
        <label class="check"><input type="checkbox" name="plans" value="1" ${look.plans ? raw('checked') : ''}><span>Afficher mes forfaits et leurs prix</span></label>
        <div class="btns"><button class="btn quiet" formaction="/app/page-connexion/apercu" formtarget="apercu">Voir l’aperçu</button><button class="btn">Publier</button></div>
        <p class="muted">${n!.n ? `« Publier » met à jour ${plural(n!.n, 'routeur relié', 'routeurs reliés')} dans la minute.` : 'Vos routeurs recevront cette page dès qu’ils seront reliés.'}</p></form>
      <iframe name="apercu" src="/app/page-connexion/apercu" title="Aperçu de la page de connexion"></iframe></div>
      ${versions.length > 1 ? html`<section class="card"><h2>Versions précédentes</h2><ul class="rows">${versions.slice(1).map((v) => html`<li><div>${when(v.at, req.org.timezone)}<small>${v.author}</small></div><div class="btns"><a class="btn quiet" target="apercu" href="/app/page-connexion/apercu?version=${v.id}">Voir</a><form method="post" action="/app/page-connexion/versions/${v.id}" data-confirm="Remettre cette version en ligne ?"><button class="btn quiet">Remettre en ligne</button></form></div></li>`)}</ul></section>` : ''}`)
  })

  const version = async (orgId: number, v: unknown) => found(await one(pool, 'select page from page_versions where id = $1 and org_id = $2', id(v), orgId)).page as Look
  const show = async (reply: any, org: any, look: Look) => reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(preview((await renderPage('login.html', org, 'apercu', look))!))
  app.get('/app/page-connexion/apercu', async (req, reply) => {
    const v = (req.query as any).version
    return show(reply, req.org, v ? await version(req.org.id, v) : req.org.page)
  })
  app.post('/app/page-connexion/apercu', async (req, reply) => show(reply, req.org, readLook(req)))

  const publish = async (req: any, look: Look, what: string) => tx(async (db) => {
    await run(db, 'update orgs set page = $2 where id = $1', req.org.id, JSON.stringify(look))
    await run(db, 'insert into page_versions (org_id, page, author) values ($1, $2, $3)', req.org.id, JSON.stringify(look), req.user.name)
    await run(db, 'delete from page_versions where org_id = $1 and id not in (select id from page_versions where org_id = $1 order by id desc limit 10)', req.org.id)
    await pushAll(db, req.org.id, 'L|')
    await log(db, req.org.id, req.user.email, what)
  })
  app.post('/app/page-connexion', async (req, reply) => {
    await publish(req, readLook(req), 'Page de connexion modifiée.')
    flash(reply, 'Page publiée. Vos routeurs la reçoivent dans la minute.')
    return reply.redirect('/app/page-connexion')
  })
  app.post('/app/page-connexion/versions/:id', async (req, reply) => {
    await publish(req, await version(req.org.id, (req.params as any).id), 'Ancienne page de connexion remise en ligne.')
    flash(reply, 'Cette version est de nouveau en ligne.')
    return reply.redirect('/app/page-connexion')
  })
}
