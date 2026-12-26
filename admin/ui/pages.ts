import { existsSync, readFileSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { extname } from 'node:path'
import en from './locales/en.json' with { type: 'json' }
import zh from './locales/zh-CN.json' with { type: 'json' }
import { ApiError } from '../api/errors.ts'

const web = new URL('../../web/', import.meta.url)
const shell = ['shell/index.js', 'shell/index.mjs'].find(name => existsSync(new URL(name, web)))
const types: Record<string, string> = {
  '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.png': 'image/png',
  '.webp': 'image/webp', '.woff2': 'font/woff2',
}

function asset(res: ServerResponse, path: string) {
  let url
  if (/^\/admin\/(app\.js|theme\.js|admin\.css)$/.test(path)) {
    url = new URL(path.slice(7), import.meta.url)
  } else if (/^\/(?:web\/)?(?:shell\/[a-zA-Z0-9_-]+\.(?:css|m?js)|assets\/(?:brand\.png|favicon\.png|hi\.png|hi-avatar\.webp|inter-latin\.woff2))$/.test(path)) {
    url = new URL(path.replace(/^\/(?:web\/)?/, ''), web)
  }
  if (!url || !existsSync(url)) throw new ApiError(404)
  res.setHeader('Content-Type', types[extname(url.pathname)]!)
  res.end(readFileSync(url))
}

export function renderAdmin(res: ServerResponse, path: string, sources: string[]) {
  if (!/^\/(?:zh\/)?admin\/(?:login\/)?$/.test(path)) return asset(res, path)
  const chinese = path.startsWith('/zh/')
  const login = path.endsWith('/login/')
  const t = chinese ? zh : en
  const title = login ? t.login : t.admin
  const brand = `<img src="/assets/brand.png" width="30" height="30" alt="">hi harness`
  const button = (key: keyof typeof en) => `<a href="#${key}">${t[key]}</a>`
  const form = `<form id="login" method="post" action="/api/v1/session">
    <p>${t.intro}</p>
    <label>${t.token}<input name="token" type="password" required autocomplete="off" autocapitalize="off" spellcheck="false"></label>
    <button class="primary">${t.login}</button>
  </form>`
  const consoleView = `<nav aria-label="${t.admin}">${button('runs')}${button('items')}${button('stats')}</nav>
    <section id="filters"></section>
    <section id="results"></section>
    <button id="more" hidden>${t.more}</button>
    <dialog aria-labelledby="target">
      <form id="change" method="dialog">
        <h2 id="target"></h2>
        <label>${t.action}<select name="action"></select></label>
        <label hidden>${t.pinOrder}<input name="pin" type="number" min="1" max="9007199254740991" value="1"></label>
        <label>${t.reason}<textarea name="reason" required maxlength="500" rows="3"></textarea></label>
        <p>${t.public}</p>
        <div role="alert"></div>
        <footer><button type="button" id="cancel">${t.cancel}</button><button class="primary">${t.confirm}</button></footer>
      </form>
    </dialog>`
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.end(`<!doctype html>
<html lang="${chinese ? 'zh-CN' : 'en'}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} · hi harness</title>
  <link rel="icon" href="/assets/favicon.png">
  <script src="${existsSync(new URL('shell/theme.js', web)) ? '/web/shell/theme.js' : '/admin/theme.js'}"></script>
  <link rel="stylesheet" href="/admin/admin.css">
  ${existsSync(new URL('shell/tokens.css', web)) ? '<link rel="stylesheet" href="/web/shell/tokens.css">' : ''}
  <script type="module" src="/admin/app.js"></script>
</head>
<body data-i18n="${JSON.stringify(t).replaceAll('&', '&amp;').replaceAll('"', '&quot;')}" data-sources="${sources.join(',')}">
  <div id="shell" data-module="${shell ? '/web/' + shell : ''}">
    <header class="fallback"><strong>${brand}</strong>
    <a href="${chinese ? path.slice(3) : '/zh' + path}" id="locale">${chinese ? 'English' : '简体中文'}</a>
    <button id="theme" type="button"></button></header>
  </div>
  <main class="${login ? 'login' : 'console'}">
    <div class="heading"><h1>${title}</h1>${login ? '<img src="/assets/hi.png" alt="" width="80" height="80">' : `<button id="logout">${t.logout}</button>`}</div>
    <div id="notice" role="status"></div>
    ${login ? form : consoleView}
  </main>
</body></html>`)
}
