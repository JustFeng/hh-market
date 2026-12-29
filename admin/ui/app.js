const $ = selector => document.querySelector(selector)
const t = JSON.parse(document.body.dataset.i18n)
const html = document.documentElement
const home = html.lang === 'en' ? '/admin/' : '/zh/admin/'
const login = $('#login')
const shell = $('#shell')
const notice = $('#notice')
const locale = $('#locale')
const theme = $('#theme')
const themeLabel = () => t[html.dataset.theme === 'dark' ? 'light' : 'dark']
function onTheme(value) {
  html.dataset.theme = value
  if (!shell.dataset.module) {
    try { localStorage.setItem('hi-harness-theme', value) } catch {
      // A blocked preference store only affects the next visit.
    }
  }
  theme.textContent = themeLabel()
}
function onLocale(value) {
  location.assign((value === 'en' ? '' : '/zh') + '/admin/' + (login ? 'login/' : '') + location.hash)
}
theme.textContent = themeLabel()
theme.onclick = () => onTheme(html.dataset.theme === 'dark' ? 'light' : 'dark')
locale.href += location.hash
if (shell.dataset.module) {
  const { mountShell } = await import(shell.dataset.module)
  shell.replaceChildren()
  const dispose = mountShell(shell, { section: 'admin', locale: html.lang, theme: html.dataset.theme, onTheme, onLocale })
  window.addEventListener('pagehide', event => { if (!event.persisted) dispose() })
}

function el(tag, text, className) {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  if (className) node.className = className
  return node
}

function errorText(error) {
  return t[error.message] || t.unavailable
}

let csrf
async function api(path, method = 'GET', data, headers = {}) {
  if (method !== 'GET') {
    headers['Content-Type'] = 'application/json'
    if (csrf) headers['X-CSRF-Token'] = csrf
  }
  const response = await fetch('/api/v1/' + path, {
    method, headers, body: JSON.stringify(data), cache: 'no-store', redirect: 'error',
  })
  const value = response.status === 204 ? {} : await response.json()
  if (response.status === 401 && !login) location.replace(home + 'login/')
  if (!response.ok) throw new Error(value.error.code)
  return { value, headers: response.headers }
}

if (login) {
  login.onsubmit = async event => {
    event.preventDefault()
    const field = login.elements.token
    const token = field.value
    field.value = ''
    event.submitter.disabled = true
    notice.textContent = t.loading
    try {
      await api('session', 'POST', { token })
      location.replace(home)
    } catch (error) {
      notice.textContent = errorText(error)
      field.focus()
      event.submitter.disabled = false
    }
  }
} else {
  try {
    csrf = (await api('session')).value.csrfToken
    $('#logout').onclick = async () => {
      try {
        await api('session', 'DELETE')
        location.replace(home + 'login/')
      } catch (error) { notice.textContent = errorText(error) }
    }
    start()
  } catch (error) { notice.textContent = errorText(error) }
}

function start() {
  const filters = $('#filters')
  const results = $('#results')
  const more = $('#more')
  const pager = el('div', undefined, 'pagination')
  const previous = el('button', t.previous)
  const nextPage = el('button', t.next)
  const progress = el('span')
  progress.setAttribute('role', 'status')
  const size = el('select')
  size.name = 'pageSize'
  size.setAttribute('aria-label', t.pageSize)
  for (const n of [1, 10, 30, 50, 100]) size.add(new Option(n, n))
  size.value = '30'
  size.onchange = () => go(1)
  previous.onclick = () => go(Number(query.get('page')) - 1)
  nextPage.onclick = () => go(Number(query.get('page')) + 1)
  const label = el('label', t.pageSize)
  label.append(size)
  pager.append(label, previous, progress, nextPage)
  results.after(pager)
  function go(page) {
    query.set('page', String(page))
    query.set('pageSize', size.value)
    load()
  }
  const dialog = $('dialog')
  const change = $('#change')
  const sources = document.body.dataset.sources.split(',').filter(Boolean)
  const kinds = ['idea', 'pet', 'theme', 'plugin']
  const pending = new Map()
  let tab, next, generation = 0, query, stats

  function show() {
    tab = location.hash.slice(1)
    if (!['runs', 'items', 'stats'].includes(tab)) tab = 'runs'
    locale.hash = tab
    for (const link of document.querySelectorAll('main nav a')) {
      if (link.hash === '#' + tab) link.setAttribute('aria-current', 'page')
      else link.removeAttribute('aria-current')
    }
    filters.replaceChildren()
    notice.textContent = ''
    const form = el('form', undefined, 'tools')
    function field(name, label, choices, type = 'search') {
      const wrap = el('label', t[label])
      const input = el(choices ? 'select' : 'input')
      input.name = name
      if (choices) {
        input.add(new Option(t[name === 'kind' ? 'allKinds' : 'allSources'], ''))
        for (const key of choices) input.add(new Option(name === 'kind' ? t[key] : key, key))
      } else input.type = type
      wrap.append(input)
      form.append(wrap)
    }
    if (tab !== 'stats') field('sourceId', 'source', sources)
    if (tab !== 'runs') field('kind', 'kind', kinds)
    if (tab === 'items') field('q', 'search')
    if (tab === 'stats') {
      field('id', 'id')
      field('from', 'from', null, 'date')
      field('to', 'to', null, 'date')
      filters.append(el('p', t.summary))
    }
    form.append(el('button', t[tab === 'runs' ? 'refresh' : 'filter'], tab === 'runs' ? '' : 'primary'))
    if (tab === 'runs') {
      for (const mode of ['check', 'publish']) {
        const button = el('button', t[mode], mode === 'publish' ? 'primary' : '')
        button.type = 'button'
        button.onclick = async () => {
          const sourceId = form.elements.sourceId.value
          const payload = sourceId ? { sourceId, mode } : { mode }
          button.disabled = true
          try {
            const { value } = await api('sync', 'POST', payload, { 'Idempotency-Key': crypto.randomUUID() })
            if (!form.isConnected) return
            form.requestSubmit()
            notice.textContent = t.sent + ' · ' + value.runId
          } catch (error) { notice.textContent = errorText(error) }
          finally { button.disabled = false }
        }
        form.append(button)
      }
    }
    form.onsubmit = event => {
      event.preventDefault()
      notice.textContent = ''
      query = new URLSearchParams()
      for (const [key, value] of new FormData(form)) if (value) query.set(key, value)
      if (tab === 'items') go(1)
      else load()
    }
    filters.append(form)
    form.requestSubmit()
  }

  async function load(append = false) {
    const current = ++generation
    const params = new URLSearchParams(query)
    if (append) params.set('cursor', next)
    else results.replaceChildren(el('p', t.loading))
    more.hidden = pager.hidden = true
    try {
      const path = tab === 'stats' ? 'stats/summary' : tab
      const { value, headers } = await api(path + '?' + params)
      if (generation !== current) return
      next = value.nextCursor
      if (!append) results.replaceChildren()
      if (!value.items.length && !append) results.append(el('p', t.empty))
      else if (tab === 'stats') {
        if (!append) stats = statsTable(results)
        stats(value.items, !next)
      }
      else if (tab === 'runs') value.items.forEach(run => results.append(runRow(run)))
      else {
        const head = headers.get('X-Governance-Commit')
        const active = headers.get('X-Active-Governance')
        const revision = headers.get('X-Active-Revision')
        const expires = headers.get('X-Active-Expires')
        if (!append && expires) results.append(el('p', t.expires + ' · ' + expires))
        const checks = new Map()
        for (const item of value.items) {
          const row = el('article')
          const description = el('div')
          description.append(el('strong', item.id), el('p', [
            item.version, t.review + ' · ' + t[item.review], t.policy + ' · ' + t[item.visibility],
            ...(item.pin ? [t.pin + ' ' + item.pin] : []),
          ].join('   /   ')))
          const state = el('small', t.awaiting)
          const request = pending.get(item.id)
          const run = request?.runId || item.lastRunId
          if (head === active && revision && Date.parse(expires) > Date.now() &&
              (!request || (request.commit === head && request.etag === item.etag))) {
            if (!checks.has(run)) checks.set(run, api('runs/' + run))
            checks.get(run).then(({ value }) => {
              if (value.governanceCommit === head && value.revision === revision && value.state === 'passed') {
                state.textContent = t.active
                pending.delete(item.id)
              }
            }).catch(error => { state.textContent = t.awaiting + ' · ' + errorText(error) })
          }
          description.append(state)
          const manage = el('button', t.manage)
          manage.onclick = () => edit(item)
          row.append(description, manage)
          results.append(row)
        }
      }
      if (tab === 'items') {
        const { page, pageSize, total } = value
        const pages = Math.max(1, Math.ceil(total / pageSize))
        if (page > pages) return go(pages)
        progress.textContent = page + ' / ' + pages + ' · ' + total + ' ' + (total === 1 ? t.result : t.results)
        previous.disabled = page <= 1
        nextPage.disabled = page >= pages
        pager.hidden = !total
      } else more.hidden = !next
    } catch (error) {
      if (generation !== current) return
      if (!append) results.replaceChildren()
      more.hidden = !append
      notice.textContent = errorText(error)
    }
  }

  function edit(item) {
    change.reset()
    $('#target').textContent = item.id
    const warning = $('dialog [role=alert]')
    warning.textContent = ''
    const { action, reason, pin } = change.elements
    const actions = []
    if (item.visibility === 'normal') actions.push('hide')
    else actions.push('restore')
    if (item.visibility !== 'withdrawn') actions.push('withdraw')
    actions.push(item.pin ? 'unpin' : 'pin')
    action.replaceChildren(...actions.map(key => new Option(t[key], key)))
    action.onchange = () => {
      pin.disabled = pin.parentElement.hidden = action.value !== 'pin'
      pin.required = !pin.disabled
    }
    action.onchange()
    let previous, key
    change.onsubmit = async event => {
      event.preventDefault()
      const visibility = { hide: 'hidden', restore: 'normal', withdraw: 'withdrawn' }[action.value] || item.visibility
      const order = action.value === 'pin' ? pin.valueAsNumber : action.value === 'unpin' ? null : item.pin
      const payload = { visibility, pin: order, reason: reason.value.trim() }
      if (!payload.reason) { warning.textContent = t.invalid_request; return }
      if (previous !== JSON.stringify(payload)) key = crypto.randomUUID()
      previous = JSON.stringify(payload)
      event.submitter.disabled = true
      try {
        const { value, headers } = await api('overrides/' + item.id, 'PUT', payload,
          { 'If-Match': item.etag, 'Idempotency-Key': key })
        pending.set(item.id, { ...value, commit: headers.get('X-Governance-Commit') })
        dialog.close()
        notice.textContent = t.pendingNotice + ' · ' + value.runId
        load()
      } catch (error) { warning.textContent = errorText(error) }
      finally { event.submitter.disabled = false }
    }
    dialog.showModal()
  }
  $('#cancel').onclick = () => dialog.close()
  more.onclick = () => load(true)
  window.addEventListener('hashchange', show)
  show()
}

function runRow(run) {
  const details = el('details')
  const summary = el('summary')
  summary.append(el('strong', t[run.state]), el('span', run.sourceId || t.allSources),
    el('code', run.runId))
  const counts = el('div', undefined, 'counts')
  for (const [key, value] of Object.entries(run.counts)) counts.append(el('span', t[key] + ' ' + value))
  details.append(summary, counts)
  for (const key of ['commit', 'governanceCommit', 'revision']) {
    if (run[key]) details.append(el('p', t[key] + ' · ' + run[key]))
  }
  if (run.issues.length) details.append(el('strong', t.issues))
  for (const issue of run.issues) details.append(el('p', [issue.id, issue.file, issue.pointer, t[issue.code] || issue.code].filter(Boolean).join(' · ')))
  return details
}

function statsTable(root) {
  const keys = ['day', 'id', 'version', 'downloads', 'installs', 'updates']
  const table = el('table')
  const header = table.createTHead().insertRow()
  keys.forEach(key => header.append(el('th', t[key])))
  const body = table.createTBody()
  root.append(table)
  let total
  let versions = 0
  function add(item, sum = false) {
    const row = body.insertRow()
    if (sum) row.className = 'total'
    for (const key of keys) {
      const cell = row.insertCell()
      cell.dataset.label = t[key]
      cell.textContent = item[key]
    }
  }
  // Rows for one day and item are contiguous. Defer a subtotal until the group is complete.
  return (items, last) => {
    for (const item of items) {
      if (!total || total.day !== item.day || total.id !== item.id) {
        if (versions > 1) add(total, true)
        total = { day: item.day, id: item.id, version: t.total, downloads: 0, installs: 0, updates: 0 }
        versions = 0
      }
      versions++
      for (const name of ['downloads', 'installs', 'updates']) total[name] += item[name]
      add(item)
    }
    if (last && versions > 1) add(total, true)
  }
}
