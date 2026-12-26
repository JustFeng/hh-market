const labels = {
  en: { market: 'Market', admin: 'Administration', language: '中文', switch: 'Switch to Chinese',
    dark: 'Use dark theme', light: 'Use light theme', docs: 'Docs' },
  'zh-CN': { market: '市场', admin: '管理后台', language: 'EN', switch: '切换到英文',
    dark: '切换为深色', light: '切换为浅色', docs: '文档' },
}

export function mountShell(root, { locale, theme, section, onLocale, onTheme }) {
  const doc = root.ownerDocument
  const page = doc.documentElement
  const header = doc.createElement('header')
  header.className = 'hh-masthead'
  // All dynamic content goes through DOM properties, including the caller's labels.
  header.innerHTML = `
    <div class="hh-wrap hh-bar">
      <span class="hh-brand"><img width="32" height="32" alt="">hi harness</span>
      <span class="hh-section"></span>
      <div class="hh-actions">
        <a class="hh-docs" href="https://github.com/JustFeng/hh-market#readme" rel="noreferrer"></a>
        <button type="button" class="hh-language"></button>
        <button type="button" class="hh-theme">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor"
               stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path class="hh-moon" d="M20.7 13.5A9 9 0 0 1 10.5 3.3a9 9 0 1 0 10.2 10.2Z"/>
            <g class="hh-sun"><circle cx="12" cy="12" r="4"/>
              <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>
            </g>
          </svg>
        </button>
      </div>
    </div>`
  const find = (selector) => header.querySelector(selector)
  find('img').src = new URL('../assets/brand.png', import.meta.url)
  const language = find('.hh-language')
  const color = find('.hh-theme')
  const media = matchMedia('(prefers-color-scheme: dark)')
  function render() {
    page.lang = locale
    page.dataset.theme = theme
    const t = labels[locale]
    find('.hh-section').textContent = section === 'admin' ? t.admin : t.market
    find('.hh-docs').textContent = t.docs
    language.textContent = t.language
    language.lang = locale === 'en' ? 'zh-CN' : 'en'
    language.setAttribute('aria-label', t.switch)
    color.title = t[theme === 'dark' ? 'light' : 'dark']
    color.setAttribute('aria-label', color.title)
  }
  function chooseTheme(next) {
    theme = next
    render()
    onTheme?.(theme)
  }
  function followSystem() {
    if (page.hasAttribute('data-system-theme')) chooseTheme(media.matches ? 'dark' : 'light')
  }
  const controller = new AbortController()
  const { signal } = controller
  media.addEventListener('change', followSystem, { signal })
  language.addEventListener('click', () => {
    locale = locale === 'en' ? 'zh-CN' : 'en'
    render()
    onLocale?.(locale)
  }, { signal })
  color.addEventListener('click', () => {
    const next = theme === 'dark' ? 'light' : 'dark'
    delete page.dataset.systemTheme
    try { localStorage.setItem('hi-harness-theme', next) } catch {
      // The current page can still switch without persistent storage.
    }
    chooseTheme(next)
  }, { signal })
  render()
  root.append(header)
  return () => {
    controller.abort()
    header.remove()
  }
}
