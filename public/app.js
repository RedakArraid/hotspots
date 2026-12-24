// Chaque page fonctionne sans ce fichier, sauf la copie et les mises à jour automatiques.
document.addEventListener('click', async (e) => {
  const t = e.target.closest('button, a')
  if (!t) return
  if (t.dataset.copy) {
    const src = document.querySelector(t.dataset.copy)
    const before = t.textContent
    try { await navigator.clipboard.writeText(src.textContent); t.textContent = 'Copié' } catch {
      getSelection().selectAllChildren(src); t.textContent = 'Sélectionné : faites Ctrl+C'
    }
    setTimeout(() => { t.textContent = before }, 2500)
  }
  if ('print' in t.dataset) window.print()
  if ('menu' in t.dataset) t.setAttribute('aria-expanded', String(document.body.classList.toggle('menu')))
  if ('back' in t.dataset && history.length > 1) { e.preventDefault(); history.back() }
})

document.addEventListener('submit', (e) => {
  const ask = e.submitter?.dataset.ask ?? (e.submitter?.hasAttribute('formaction') ? '' : e.target.dataset.confirm)
  if (ask && !confirm(ask)) return e.preventDefault()
  // Évite un double lot ou un double encaissement sur une connexion lente.
  if (e.target.method === 'post') setTimeout(() => { for (const b of e.target.querySelectorAll('button')) b.disabled = true })
})
addEventListener('pageshow', (e) => { if (e.persisted) for (const b of document.querySelectorAll('form button')) b.disabled = false })

for (const form of document.querySelectorAll('[data-select]')) {
  const boxes = [...form.querySelectorAll('[name=ids]')]
  const all = form.querySelector('[data-all]')
  const button = form.querySelector('.selection button')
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
