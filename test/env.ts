// Chargé en premier : une base neuve et des services extérieurs simulés.
import { createServer, type IncomingMessage } from 'node:http'
import { createServer as createTcp, type AddressInfo } from 'node:net'
import pg from 'pg'

const admin = process.env.TEST_DATABASE_URL || 'postgres://wz:wz@127.0.0.1:5432/postgres'
const name = `wz_test_${process.pid}_${Date.now()}`
const root = new pg.Client({ connectionString: admin })
await root.connect()
await root.query(`create database ${name}`)

const read = async (req: IncomingMessage) => { let s = ''; for await (const c of req) s += c; return s }

/** pawaPay simulé, selon la documentation de l'API v2. */
export const pawa = { deposits: new Map<string, any>(), pages: [] as any[], down: false, calls: 0 }
const pawaServer = createServer(async (req, res) => {
  const body = await read(req)
  pawa.calls++
  const send = (status: number, json: object) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)) }
  if (pawa.down) return send(503, {})
  if (req.headers.authorization !== 'Bearer cle-valable') return send(401, { failureReason: { failureCode: 'AUTHENTICATION_ERROR' } })
  if (req.method === 'POST' && req.url === '/v2/paymentpage') {
    const p = JSON.parse(body)
    pawa.pages.push(p)
    return send(200, { redirectUrl: `https://sandbox.paywith.pawapay.io/?token=${p.depositId}` })
  }
  const d = pawa.deposits.get(req.url!.split('/').at(-1)!)
  return send(200, d ? { status: 'FOUND', data: d } : { status: 'NOT_FOUND' })
})

/** FedaPay et Paystack simulés, selon leur documentation. */
export const others = new Map<string, any>()
const othersServer = createServer(async (req, res) => {
  const body = JSON.parse(await read(req) || '{}')
  const send = (status: number, json: object) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)) }
  const path = req.url!, last = path.split('/').at(-1)!
  if (!['Bearer cle-valable', 'Bearer sk_test_ok'].includes(req.headers.authorization!)) return send(401, {})
  if (path === '/v1/transactions') { others.set(body.merchant_reference, { ...body, id: 7, status: 'pending', created_at: new Date() }); return send(201, { 'v1/transaction': { id: 7 } }) }
  if (path === '/v1/transactions/7/token') return send(200, { token: 'x', url: 'https://checkout.exemple/7' })
  if (path === '/transaction/initialize') { others.set(body.reference, { ...body, amount: Number(body.amount), status: 'abandoned' }); return send(200, { status: true, data: { authorization_url: 'https://checkout.exemple/p' } }) }
  if (path.startsWith('/transaction?')) return send(200, { data: [] })
  const t = others.get(last)
  return t ? send(200, path.startsWith('/v1') ? { 'v1/transaction': t } : { status: true, data: t }) : send(404, {})
})

export const telegram = { sent: [] as { chat_id: string; text: string }[], updates: [] as any[], whatsapp: [] as any[] }
const telegramServer = createServer(async (req, res) => {
  const body = JSON.parse(await read(req) || '{}')
  let result: unknown = true
  if (req.url!.endsWith('/getMe')) result = { username: 'essai_bot' }
  if (req.url === '/wa/123/messages') telegram.whatsapp.push(body)
  if (req.url!.endsWith('/sendMessage')) telegram.sent.push(body)
  if (req.url!.endsWith('/getUpdates')) { result = telegram.updates.splice(0); await new Promise((r) => setTimeout(r, 50)) }
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ ok: true, result }))
})
/** Serveur de messagerie simulé : garde le texte des messages reçus. */
export const mails: { to: string; text: string }[] = []
const smtpServer = createTcp((s) => {
  let data = '', inBody = false, to = ''
  s.write('220 essai\r\n')
  s.on('error', () => {})
  s.on('data', (d) => {
    data += d
    for (let i = data.indexOf(inBody ? '\r\n.\r\n' : '\r\n'); i >= 0; i = data.indexOf(inBody ? '\r\n.\r\n' : '\r\n')) {
      const part = data.slice(0, i)
      data = data.slice(i + (inBody ? 5 : 2))
      if (inBody) {
        const [head = '', ...rest] = part.split('\r\n\r\n')
        const body = rest.join('\n')
        mails.push({ to, text: /base64/i.test(head) ? Buffer.from(body, 'base64').toString() : body.replace(/=\r\n/g, '').replace(/(=[0-9A-F]{2})+/g, (x) => decodeURIComponent(x.replaceAll('=', '%'))) })
        inBody = false
        s.write('250 ok\r\n')
        continue
      }
      if (/^RCPT/i.test(part)) to = /<(.*)>/.exec(part)![1]!
      inBody = /^DATA/i.test(part)
      s.write(inBody ? '354 ok\r\n' : /^QUIT/i.test(part) ? '221 ok\r\n' : '250 ok\r\n')
    }
  })
})
await new Promise<void>((r) => smtpServer.listen(0, '127.0.0.1', r))
const listen = async (s: ReturnType<typeof createServer>) => {
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`
}
const port = 20000 + (process.pid % 20000)
Object.assign(process.env, {
  APP_KEY: '11'.repeat(32), PUBLIC_URL: `http://127.0.0.1:${port}`, PORT: String(port),
  DATABASE_URL: admin.replace(/\/[^/]*$/, `/${name}`),
  PAWAPAY_SANDBOX_API: await listen(pawaServer), PAWAPAY_LIVE_API: `http://127.0.0.1:${(pawaServer.address() as AddressInfo).port}`, TELEGRAM_API: await listen(telegramServer), TELEGRAM_BOT_TOKEN: 'essai',
  FEDAPAY_SANDBOX_API: await listen(othersServer), PAYSTACK_API: `http://127.0.0.1:${(othersServer.address() as AddressInfo).port}`, FEDAPAY_LIVE_API: `http://127.0.0.1:${(othersServer.address() as AddressInfo).port}`,
  WHATSAPP_TOKEN: 'essai', WHATSAPP_PHONE_ID: '123', WHATSAPP_TEMPLATE: 'alerte', WHATSAPP_API: `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}/wa`,
  SMTP_URL: `smtp://127.0.0.1:${(smtpServer.address() as AddressInfo).port}`, MAIL_FROM: 'Wifizone <essai@exemple.ci>',
})

export const { build } = await import('../src/server.ts')
export const { pool, migrate, one, many, run, tx } = await import('../src/db.ts')
await migrate()
export const app = await build()
export const url = await app.listen({ port, host: '127.0.0.1' })

export async function finish(): Promise<void> {
  await app.close()
  await pool.end()
  othersServer.close(); othersServer.closeAllConnections(); pawaServer.close(); telegramServer.close(); smtpServer.close()
  pawaServer.closeAllConnections(); telegramServer.closeAllConnections()
  await root.query(`drop database ${name} with (force)`)
  await root.end()
}

/** Navigateur minimal : garde les cookies, suit les redirections, envoie l'origine. */
export class Browser {
  cookies = new Map<string, string>()
  async go(path: string, form?: Record<string, string | string[]>, origin = url): Promise<{ status: number; url: string; text: string }> {
    const body = form && new URLSearchParams(Object.entries(form).flatMap(([k, v]) => [v].flat().map((x) => [k, x] as [string, string])))
    let res = await this.send(path, { method: form ? 'POST' : 'GET', body, headers: form ? { origin } : {} })
    for (let i = 0; i < 5 && res.headers.get('location')?.startsWith('/'); i++) {
      path = res.headers.get('location')!
      res = await this.send(path, {})
    }
    return { status: res.status, url: res.headers.get('location') ?? path, text: await res.text() }
  }
  private async send(path: string, init: RequestInit): Promise<Response> {
    const cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    const res = await fetch(new URL(path, url), { ...init, redirect: 'manual', headers: { ...init.headers as Record<string, string>, cookie } })
    for (const c of res.headers.getSetCookie()) {
      const [, k, v] = /^([^=]+)=([^;]*)/.exec(c)!
      if (v && !/Max-Age=0|1970/.test(c)) this.cookies.set(k!, v)
      else this.cookies.delete(k!)
    }
    return res
  }
}

export async function signup(email: string, country = 'CI', org = 'Zone Test'): Promise<Browser> {
  const b = new Browser()
  const r = await b.go('/inscription', { org, country, name: 'Awa', email, password: 'motdepasse-solide', terms: '1' })
  if (r.url !== '/app') throw new Error(`inscription : ${r.text}`)
  return b
}
