/**
 * Routeur simulé : rejoue ce que font wz-agent, wz-tick et wz-login,
 * avec une horloge réglable. Sert aux tests et à la démonstration.
 */
interface User { profile: string; seconds: number; bytes: number; comment: string; disabled: boolean; password: string; mac: string }

class Refused extends Error {}

export class RouterSim {
  readonly url: string
  token = ''
  users = new Map<string, User>()
  profiles = new Map<string, string>()
  blocked = new Set<string>()
  allowed = new Set<string>()
  /** Profils réservés au premier téléphone. */
  locked = new Set<string>()
  active = new Map<string, { mac: string; since: number }>()
  pages = 0
  reboots = 0
  batch = ''
  failed = ''
  uptime = 5000
  agent = 4
  /** Réglages à distance, permis par la ligne d'installation. */
  far = false
  wifi = new Map([['wifi1', { ssid: 'Maison', password: 'ancien-secret' }], ['wifi2', { ssid: 'Maison', password: 'ancien-secret' }], ['clients1', { ssid: 'WIFI ZONE', password: '' }]])
  accounts = new Map([['admin', { group: 'full', ours: false, password: '' }]])
  net2 = ''
  net = ''
  private inventory = false
  /** Décalage de l'horloge, en secondes. */
  shift = 0
  /** Perd la prochaine réponse, comme une coupure réseau en plein échange. */
  dropNext = false

  constructor(url: string) { this.url = url }
  now() { return Math.floor(Date.now() / 1000) + this.shift }

  async install(command: string): Promise<void> {
    const script = await (await fetch(/url="([^"]+)"/.exec(command)![1]!)).text()
    if (script.startsWith(':error')) throw new Error(script)
    this.far = script.includes('comment="reglages"')
    this.token = /X-Router-Token: ([\w-]+)/.exec(script)![1]!
  }

  login(code: string, mac: string): boolean {
    const u = this.users.get(code)
    if (this.shut()) return false
    if (!u || u.disabled || this.blocked.has(mac) || (u.mac && u.mac !== mac)) return false
    if (this.locked.has(u.profile)) u.mac = mac
    if (u.comment.startsWith('wz,N,')) u.comment = `wz,A,${this.now() + Number(u.comment.slice(5))},${this.now()},${mac}`
    this.active.set(code, { mac, since: this.now() })
    return true
  }

  /** Plages de fermeture reçues, en minutes UTC plus 1000. */
  hours = ''
  shut(): boolean {
    const m = 1000 + Math.floor(this.now() % 86400 / 60)
    return this.hours.split(',').filter(Boolean).some((r) => m >= Number(r.slice(0, 4)) && m < Number(r.slice(5, 9)))
  }

  tick(): void {
    if (this.shut()) this.active.clear()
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
        ['wz1', this.batch, this.failed, '7.25.3 (stable)', 'RB5009UG+S+IN', this.uptime, 1, 'wifizone.lan', this.active.size, this.agent, this.far ? 1 : 0, this.net].join('|'),
        ...this.readImport(),
        ...this.readInventory(),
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
      for (const line of lines.slice(1, -2)) {
        try { this.apply(line.split('|')) } catch (e) {
          if (!(e instanceof Refused)) throw e
          this.failed += `${line.split('|')[0]},`
        }
      }
      if (!this.batch && reported.length < 100 && this.importFrom < 0 && !this.inventory) return
    }
  }

  /** Tickets d'un autre outil, déjà sur le routeur, et profils au format MikhMon. */
  foreign = new Map<string, { password: string; profile: string; limit?: number; uptime?: number; comment: string }>()
  foreignProfiles = new Map<string, { rate: string; shared: number; meta: string }>()
  private importFrom = -1
  private readImport(): string[] {
    const from = this.importFrom
    if (from < 0) return []
    this.importFrom = -1
    const all = [...this.foreign].filter(([c]) => !this.users.get(c)?.comment.startsWith('wz,'))
    return [
      ...(from ? [] : [...this.foreignProfiles].map(([n, p]) => `Q|${n}|${p.rate}|${p.shared}|${p.meta}`)),
      ...all.slice(from, from + 100).map(([n, u]) => `U|${n}|${u.password}|${u.profile}|${u.limit ?? 0}||0|${u.uptime ?? 0}|${u.comment}`),
      `N|${from}|${all.length}`,
    ]
  }

  private readInventory(): string[] {
    if (!this.inventory) return []
    this.inventory = false
    const hex = (s: string) => Buffer.from(s).toString('hex').toUpperCase()
    return [...[...this.wifi].map(([n, w]) => `W|${n}|${w.password ? 1 : 0}|0|${hex(w.ssid)}`),
      ...['ether1', 'ether2', 'ether3'].map((p, i) => `E|${p}|${p === this.net2 ? 'net2' : ['internet', 'clients', 'libre'][i]}|1|0`),
      ...[...this.accounts].map(([n, a]) => `A|${n}|${a.group}|${a.ours ? 1 : 0}|0`), 'Z|']
  }

  private apply([, op, x = '', ...v]: string[]): void {
    const u = this.users.get(x)
    if (op === 'P') { this.profiles.set(x, `${v[0]} ${v[1]}`); if (v[2] === '1') this.locked.add(x) }
    if ((op === 'T' && !u) || op === 'E') {
      const [profile = '', seconds, bytes, end, start, password, mac = '', off] = v
      if (!this.profiles.has(profile)) throw new Error(`profil ${profile} absent`)
      let comment = end ? `wz,R,${end},${start},${mac}` : `wz,N,${seconds}`
      if (!end && u && /^wz,[AR],/.test(u.comment)) comment = u.comment
      this.users.set(x, { profile, seconds: Number(seconds), bytes: Number(bytes), comment, disabled: off === '1', password: u?.password || this.foreign.get(x)?.password || password || x, mac: mac || u?.mac || '' })
    }
    if (op === 'J') this.inventory = true
    if (('WA'.includes(op!) || (op === 'N' && x)) && !this.far) throw new Refused()
    const text = (h = '') => Buffer.from(h, 'hex').toString('utf8')
    if (op === 'W') for (const n of v[1]!.split(',')) this.wifi.set(n, { ssid: text(x), password: v[0] ? text(v[0]) : this.wifi.get(n)!.password })
    if (op === 'N') { this.net2 = v[0] ?? ''; this.net = x && '1,1,0' }
    if (op === 'A') {
      const had = this.accounts.get(v[0]!)
      if (had && !had.ours) throw new Refused()
      if (x === '-') this.accounts.delete(v[0]!)
      else this.accounts.set(v[0]!, { group: had?.group ?? v[2]!, ours: true, password: text(v[1]) })
    }
    if (op === 'M') this.importFrom = Number(x)
    if (op === 'S' && u && !u.comment.startsWith('wz,X')) u.disabled = v[0] === '1'
    if (op === 'F' && u) u.mac = ''
    if (op === 'F' || (op === 'S' && v[0] === '1')) this.active.delete(x)
    if ((op === 'D' || op === 'C') && u?.comment.startsWith('wz,N,')) this.users.delete(x)
    if (op === 'C' && u && /^wz,[AR],/.test(u.comment)) { u.disabled = true; u.comment = `wz,X${u.comment.slice(4)}` }
    if (op === 'C' || op === 'K') this.active.delete(x)
    if (op === 'B') { this.blocked.add(x); for (const [c, a] of this.active) if (a.mac === x) this.active.delete(c) }
    if (op === 'U' || op === 'G') this.blocked.delete(x)
    if (op === 'G') this.allowed.add(x)
    if (op === 'U' || op === 'B') this.allowed.delete(x)
    if (op === 'H') this.hours = x
    if (op === 'L') this.pages++
    if (op === 'R') { this.reboots++; this.uptime = 10 }
  }
}
