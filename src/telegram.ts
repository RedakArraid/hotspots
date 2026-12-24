import { log } from './audit.ts'
import { config } from './config.ts'
import { many, one, pool, run } from './db.ts'
import { mailReady, sendMail } from './mail.ts'
import { sendWhatsapp, whatsappReady } from './whatsapp.ts'

async function api(method: string, body: object, timeoutMs = 15000): Promise<any> {
  const res = await fetch(`${config.telegramApi}/bot${config.telegramToken}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
  })
  const json: any = await res.json()
  if (!json.ok) throw Object.assign(new Error(`Telegram : ${json.description}`), { code: json.error_code })
  return json.result
}

let botName = ''
export async function telegramBot(): Promise<string> {
  if (!config.telegramToken) return ''
  if (!botName) botName = await api('getMe', {}, 4000).then((r) => r.username, () => '')
  return botName
}

export async function flushOutbox(): Promise<void> {
  for (const m of await many(pool, `select * from outbox where sent_at is null and next_try <= now() and attempts < 12
      and case when email is not null then $2::boolean when whatsapp is not null then $3::boolean else $1::boolean end order by id limit 25`, !!config.telegramToken, mailReady, whatsappReady)) {
    try {
      if (m.email) await sendMail(m.email, m.subject, m.text)
      else if (m.whatsapp) await sendWhatsapp(m.whatsapp, m.text)
      else await api('sendMessage', { chat_id: m.chat_id, text: m.text })
      await run(pool, 'update outbox set sent_at = now() where id = $1', m.id)
    } catch (e: any) {
      // 403 : le gérant a bloqué le robot. Inutile d'insister.
      if (e.code === 403 && m.chat_id) {
        await run(pool, 'update orgs set telegram_chat_id = null where telegram_chat_id = $1', m.chat_id)
        await run(pool, 'update platform set telegram_chat_id = null where telegram_chat_id = $1', m.chat_id)
        await run(pool, 'update outbox set attempts = 99 where id = $1', m.id)
      } else {
        await run(pool, `update outbox set attempts = attempts + 1, next_try = now() + make_interval(secs => 15 * power(2, least(attempts, 8))) where id = $1`, m.id)
      }
    }
  }
}

/** Reçoit « /start code » pour relier un compte. Une seule instance doit l'exécuter. */
export async function listen(signal: AbortSignal): Promise<void> {
  if (!config.telegramToken) return
  let offset = 0
  while (!signal.aborted) {
    try {
      for (const u of await api('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] }, 35000)) {
        offset = u.update_id + 1
        const chat = u.message?.chat?.id
        const code = /^\/start\s+([\w-]{10,64})$/.exec(u.message?.text ?? '')?.[1]
        if (!chat) continue
        const org = code && await one(pool, `update orgs set telegram_chat_id = $1, telegram_link_code = null
          where telegram_link_code = $2 returning id, name`, String(chat), code)
        const team = !org && code && await one(pool, `update platform set telegram_chat_id = $1, telegram_link_code = null
          where telegram_link_code = $2 returning id`, String(chat), code)
        if (org) await log(pool, org.id, 'Plateforme', 'Les alertes Telegram sont reliées.')
        await api('sendMessage', {
          chat_id: chat,
          text: org ? `✅ Les alertes de « ${org.name} » arriveront ici.` : team ? '✅ Les alertes de l’équipe arriveront ici.' : 'Ouvrez Réglages puis Alertes Telegram sur la plateforme, et suivez le lien affiché.',
        })
      }
    } catch (e: any) {
      if (!signal.aborted) {
        console.error('Telegram :', e.message)
        await new Promise((r) => setTimeout(r, 10000))
      }
    }
  }
}
