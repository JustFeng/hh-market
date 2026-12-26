// Load as a blocking script before CSS, including on direct detail visits.
;(() => {
  const valid = (value) => value === 'light' || value === 'dark'
  let selected = new URLSearchParams(location.search).get('theme')
  try {
    if (valid(selected)) localStorage.setItem('hi-harness-theme', selected)
    else selected = localStorage.getItem('hi-harness-theme')
  } catch {
    // Privacy settings can disable preference storage.
  }
  const root = document.documentElement
  root.dataset.theme = valid(selected)
    ? selected
    : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  if (!valid(selected)) root.dataset.systemTheme = ''
})()
