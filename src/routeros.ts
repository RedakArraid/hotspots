import { readFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { config, secure } from './config.ts'

const file = (name: string) => readFileSync(new URL(`../routeros/agent/${name}`, import.meta.url), 'utf8')
const tpl = {
  hotspot: file('hotspot.rsc'), install: file('install.rsc'), agent: file('wz-agent.rsc'), tick: file('wz-tick.rsc'), login: file('wz-login.rsc'),
  net: file('wz-net.rsc'), netOff: file('wz-net-off.rsc'), watch: file('wz-watch.rsc'),
}

/** Chaîne RouterOS entre guillemets, au format de /export. */
export const rosQuote = (s: string) =>
  `"${s.replace(/[\\"$]/g, '\\$&').replace(/\r?\n/g, '\\r\\n').replace(/\t/g, '\\t')}"`

/** Hôtes que le client doit joindre pour payer avant d'avoir internet. */
const PAYMENT_HOSTS: Record<string, string[]> = {
  pawapay: ['*.pawapay.io', '*.wave.com'],
  fedapay: ['*.fedapay.com'],
  paystack: ['*.paystack.com', '*.paystack.co', '*.wave.com'],
}

export interface Setup { ports: string[]; ssid: string }

export function installScript(routerToken: string, providers: string[], setup: Setup | null = null, far = false): string {
  const cert = secure ? 'check-certificate=yes' : ''
  const host = new URL(config.publicUrl).hostname
  const garden = [
    isIP(host)
      ? `/ip/hotspot/walled-garden/ip/add dst-address=${host} action=accept comment="wifizone"`
      : `/ip/hotspot/walled-garden/add dst-host=${host} comment="wifizone"`,
    ...providers.flatMap((p) => PAYMENT_HOSTS[p] ?? [])
      .map((h) => `/ip/hotspot/walled-garden/add dst-host=${h} comment="wifizone"`),
  ].join('\n')
  const fill = (s: string, v: Record<string, string>) => s.replace(/%%([A-Z]+)%%/g, (_, k) => v[k] ?? '')
  // La console RouterOS ne lit que l'ASCII de façon fiable.
  const ascii = (s: string) => s.normalize('NFD').replace(/[^\x20-\x7e\n]/g, '').replace(/[\\"$]/g, '')
  const base = setup ? fill(tpl.hotspot, { APP: ascii(config.appName), PORTS: setup.ports.length ? `{${setup.ports.map((p) => `"${ascii(p)}"`).join(';')}}` : `[:toarray ""]`, SSID: ascii(setup.ssid) }) : ''
  return base + fill(tpl.install, {
    APP: ascii(config.appName),
    LOGIN: rosQuote(tpl.login),
    TICK: rosQuote(tpl.tick),
    AGENT: rosQuote(fill(tpl.agent, { URL: config.publicUrl, TOKEN: routerToken, CERT: cert })),
    NET: rosQuote(tpl.net), NETOFF: rosQuote(tpl.netOff), WATCH: rosQuote(tpl.watch), FAR: far ? 'reglages' : '',
    GARDEN: garden,
  })
}

/** La ligne que le gérant colle dans le terminal de WinBox. */
export function installCommand(enrollToken: string): string {
  const cert = secure ? ' check-certificate=yes' : ''
  return `/tool/fetch url="${config.publicUrl}/i/${enrollToken}" dst-path=wz-install.rsc${cert}; /import wz-install.rsc; /file/remove wz-install.rsc`
}
