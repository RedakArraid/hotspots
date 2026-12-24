export class Raw {
  readonly s: string
  constructor(s: string) { this.s = s }
  toString() { return this.s }
}

export const esc = (v: unknown) =>
  String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function render(v: unknown): string {
  if (v === null || v === undefined || v === false || v === true) return ''
  if (v instanceof Raw) return v.s
  if (Array.isArray(v)) return v.map(render).join('')
  return esc(v)
}

/** Gabarit HTML : toute valeur insérée est échappée, sauf un autre gabarit. */
export function html(parts: TemplateStringsArray, ...values: unknown[]): Raw {
  let out = parts[0]!
  for (let i = 0; i < values.length; i++) out += render(values[i]) + parts[i + 1]
  return new Raw(out)
}

export const raw = (s: string) => new Raw(s)
