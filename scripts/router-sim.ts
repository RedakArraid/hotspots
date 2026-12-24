/**
 * Routeur simulé : rejoue ce que font wz-agent, wz-tick et wz-login,
 * avec une horloge réglable. Sert aux tests et à la démonstration.
 */
interface User { profile: string; seconds: number; bytes: number; comment: string; disabled: boolean; password?: string; mac?: string }

export class RouterSim {
  readonly url: string
  token = ''
  users = new Map<string, User>()
  profiles = new Map<string, string>()
  blocked = new Set<string>()
  active = new Map<string, { mac: string; since: number }>()
  pages = 0
  reboots = 0
  batch = ''
  failed = ''
  uptime = 5000
  /** Décalage de l'horloge, en secondes. */
  shift = 0
  /** Perd la prochaine réponse, comme une coupure réseau en plein échange. */
  dropNext = false

  constructor(url: string) { this.url = url }
  now() { return Math.floor(Date.now() / 1000) + this.shift }

  async install(command: string): Promise<void> {
    const script = await (await fetch(/url="([^"]+)"/.exec(command)![1]!)).text()
    if (script.startsWith(':error')) throw new Error(script)
    this.token = /X-Router-Token: ([\w-]+)/.exec(script)![1]!
  }

  login(code: string, mac: string): boolean {
    const u = this.users.get(code)
    if (!u || u.disabled || this.blocked.has(mac)) return false
    if (u.mac && u.mac !== mac) return false
    if (u.comment.startsWith('wz,N,')) {
      if (this.profiles.get(u.profile)?.endsWith(' lock')) u.mac = mac
      u.comment = `wz,A,${this.now() + Number(u.comment.slice(5))},${this.now()},${mac}`
    }
    this.active.set(code, { mac, since: this.now() })
    return true
  }

  tick(): void {
    for (const [code, u] of this.users) {
      if (/^wz,[AR],/.test(u.comment) && Number(u.comment.slice(5, 15)) <= this.now()) {
        u.disabled = true
        u.comment = `wz,X${u.comment.slice(4)}`
        this.active.delete(code)
      }
    }
  }

  async sync(): Promise<void> {
    for (let turn = 0; turn < 60; turn++) {
      const reported = [...this.users].filter(([, u]) => /^wz,[AX],/.test(u.comment)).slice(0, 100).map(([c, u]) => [c, u.comment] as const)
      const body = [
        ['wz1', this.batch, this.failed, '7.25.3 (stable)', 'RB5009UG+S+IN', this.uptime, 1, 'wifizone.lan', this.active.size].join('|'),
        ...reported.map(([c, comment]) => `C|${c}|${comment}`),
        ...[...this.active].map(([c, a]) => `S|${c}|${a.mac}|10.20.0.9|${this.now() - a.since}|1048576|20971520`), '',
      ].join('\n')
      const res = await fetch(`${this.url}/agent`, { method: 'POST', headers: { 'content-type': 'text/plain', 'x-router-token': this.token }, body })
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`)
      const lines = (await res.text()).split('\n')
      if (this.dropNext) { this.dropNext = false; return }
      if (lines.at(-2) !== 'end') throw new Error('réponse incomplète')
      this.failed = ''
      for (const [c, comment] of reported) {
        const u = this.users.get(c)!
        if (u.comment[3] === 'A') u.comment = `wz,R${u.comment.slice(4)}`
        else if (comment[3] === 'X') this.users.delete(c)
      }
      this.batch = lines[0]!.split('|')[3]!
      for (const line of lines.slice(1, -2)) this.apply(line.split('|'))
      if (!this.batch && reported.length < 100) return
    }
  }

  private apply([, op, x = '', ...v]: string[]): void {
    const u = this.users.get(x)
    if (op === 'P') this.profiles.set(x, `${v[0]} ${v[1]}${v[2] === '1' ? ' lock' : ''}`)
    if (op === 'T' && !u) {
      if (!this.profiles.has(v[0]!)) throw new Error(`profil ${v[0]} absent`)
      this.users.set(x, { profile: v[0]!, seconds: Number(v[1]), bytes: Number(v[2]), comment: v[3] ? `wz,R,${v[3]},${v[4]},` : `wz,N,${v[1]}`, disabled: false })
    }
    if (op === 'A') {
      if (!this.profiles.has(v[1]!)) throw new Error(`profil ${v[1]} absent`)
      this.users.set(x, { profile: v[1]!, password: v[0]!, seconds: 0, bytes: Number(v[2]), comment: `wz,C,${v[3] ?? ''},`, disabled: false })
    }
    if (op === 'X') {
      if (u?.comment.startsWith('wz,C,')) this.users.delete(x)
      this.active.delete(x)
    }
    if ((op === 'D' || op === 'C') && u?.comment.startsWith('wz,N,')) this.users.delete(x)
    if (op === 'C' && u && /^wz,[AR],/.test(u.comment)) { u.disabled = true; u.comment = `wz,X${u.comment.slice(4)}` }
    if (op === 'C' || op === 'K') this.active.delete(x)
    if (op === 'B') { this.blocked.add(x); for (const [c, a] of this.active) if (a.mac === x) this.active.delete(c) }
    if (op === 'U') this.blocked.delete(x)
    if (op === 'L') this.pages++
    if (op === 'R') { this.reboots++; this.uptime = 10 }
  }
}
