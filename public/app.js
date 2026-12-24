// Chaque page fonctionne sans ce fichier, sauf la copie et les mises à jour automatiques.

// Une version précédente gardait des pages sur l'appareil.
navigator.serviceWorker?.getRegistrations().then((list) => list.forEach((r) => r.unregister()))

document.addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return
  const tag = document.activeElement?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return
  const input = document.querySelector('[data-quick-search]')
  if (input) { e.preventDefault(); input.focus(); input.select?.() }
})

document.addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || document.activeElement?.matches('input, textarea, select')) return
  const search = document.querySelector('[data-quick-search]')
  if (search) { e.preventDefault(); search.focus() }
})

document.addEventListener('click', async (e) => {
  const t = e.target.closest('button, a')
  if (!t) return
  if (t.dataset.setInput) {
    const target = t.closest('form')?.querySelector(`[name="${t.dataset.setInput}"]`)
    if (target) { target.value = t.dataset.setValue ?? ''; target.dispatchEvent(new Event('input', { bubbles: true })); target.focus() }
    return
  }
  if (t.dataset.copy || t.dataset.copyText) {
    const val = t.dataset.copyText ?? document.querySelector(t.dataset.copy)?.textContent ?? ''
    const before = t.textContent
    try { await navigator.clipboard.writeText(val); t.textContent = 'Copié' } catch {
      const src = t.dataset.copy && document.querySelector(t.dataset.copy)
      if (src) { getSelection().selectAllChildren(src); t.textContent = 'Sélectionné : faites Ctrl+C' }
      else { prompt('Copiez ce texte :', val) }
    }
    setTimeout(() => { t.textContent = before }, 2200)
  }
  if ('print' in t.dataset) window.print()
  if ('menu' in t.dataset) t.setAttribute('aria-expanded', String(document.body.classList.toggle('menu')))
  if ('back' in t.dataset && history.length > 1) { e.preventDefault(); history.back() }
})

document.addEventListener('change', (e) => {
  const sel = e.target.closest('[data-speed-preset]')
  if (!sel) return
  const map = { standard: ['2', '5'], fast: ['5', '10'], unlimited: ['100', '100'] }
  const pair = map[sel.value]
  if (!pair) return
  const form = sel.closest('form')
  if (!form) return
  const up = form.querySelector('[name="up"]')
  const down = form.querySelector('[name="down"]')
  if (up && down) { up.value = pair[0]; down.value = pair[1] }
})

// Un lien vers un guide ou un réglage l'ouvre.
const target = document.getElementById(location.hash.slice(1))
if (target?.tagName === 'DETAILS') { target.open = true; target.scrollIntoView() }

// Vitesse prédéfinie : remplit les deux champs, qui restent modifiables.
document.querySelector('[data-speed-preset]')?.addEventListener('change', (e) => {
  const [down, up] = e.target.value.split('/')
  if (up) { e.target.form.elements.down.value = down; e.target.form.elements.up.value = up }
})

document.addEventListener('submit', (e) => {
  const ask = e.submitter?.dataset.ask ?? (e.submitter?.hasAttribute('formaction') ? '' : e.target.dataset.confirm)
  if (ask && !confirm(ask)) return e.preventDefault()
  // Évite un double lot ou un double encaissement sur une connexion lente.
  if (e.target.method === 'post' && !e.submitter?.hasAttribute('formtarget')) setTimeout(() => { for (const b of e.target.querySelectorAll('button')) b.disabled = true })
})
addEventListener('pageshow', (e) => { if (e.persisted) for (const b of document.querySelectorAll('form button')) b.disabled = false })

for (const form of document.querySelectorAll('[data-select]')) {
  const boxes = [...form.querySelectorAll('[name=ids]')]
  const all = form.querySelector('[data-all]')
  const button = form.querySelector('.selection button')
  if (!all || !button) continue
  const label = button.textContent
  const update = () => {
    const n = boxes.filter((b) => b.checked).length
    button.disabled = !n
    button.textContent = n ? `${label} (${n})` : label
    all.checked = n > 0 && n === boxes.length
    all.indeterminate = n > 0 && n < boxes.length
  }
  all.addEventListener('change', () => { boxes.forEach((b) => { b.checked = all.checked }); update() })
  form.addEventListener('change', update)
  update()
}

// Logo : réduit dans le navigateur, puis envoyé avec le formulaire.
document.querySelector('[data-logo]')?.addEventListener('change', async (e) => {
  const file = e.target.files[0]
  if (!file) return
  const hidden = e.target.form.elements.logo
  const img = await createImageBitmap(file).catch(() => null)
  if (!img) { e.target.setCustomValidity('Cette image ne peut pas être lue.'); e.target.reportValidity(); return }
  e.target.setCustomValidity('')
  for (const [size, type] of [[400, 'image/png'], [240, 'image/png'], [240, 'image/jpeg'], [160, 'image/jpeg']]) {
    const k = Math.min(1, size / Math.max(img.width, img.height))
    const c = Object.assign(document.createElement('canvas'), { width: Math.max(1, img.width * k), height: Math.max(1, img.height * k) })
    const ctx = c.getContext('2d')
    if (type === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height) }
    ctx.drawImage(img, 0, 0, c.width, c.height)
    hidden.value = c.toDataURL(type, 0.8)
    if (hidden.value.length < 55000) break
  }
  e.target.form.querySelector('[formtarget]').click()
})
document.querySelector('[data-nologo]')?.addEventListener('click', (e) => { e.target.form.elements.logo.value = ''; e.target.form.querySelector('[formtarget]').click(); e.target.remove() })

const every = (ms, fn) => { const run = async () => { if (!document.hidden) await fn().catch(() => {}); setTimeout(run, ms) }; setTimeout(run, ms) }

const live = document.querySelector('[data-refresh]')
if (live) every(15000, async () => {
  if (live.contains(document.activeElement) && document.activeElement !== document.body) return
  const res = await fetch(location.href)
  if (!res.ok || res.redirected) return
  const next = new DOMParser().parseFromString(await res.text(), 'text/html').querySelector('[data-refresh]')
  if (next) live.replaceChildren(...next.childNodes)
})

const wait = document.querySelector('[data-wait]')
if (wait) every(3000, async () => {
  const s = await (await fetch(wait.dataset.wait)).json()
  if (s.online && s.seen > Number(wait.dataset.since)) location.href = s.url
})

const poll = document.querySelector('[data-poll]')
if (poll) every(4000, async () => {
  const s = await (await fetch(poll.dataset.poll)).json()
  if (s.state !== poll.dataset.state) location.reload()
})

// Sur un écran étroit, l'onglet ouvert reste visible dans la rangée.
{
  const row = document.querySelector('.section-tabs'), open = row?.querySelector('[aria-current]')
  if (open) row.scrollLeft = open.offsetLeft - row.offsetLeft - (row.clientWidth - open.offsetWidth) / 2
}
