{
  let saved
  try { saved = localStorage.getItem('hi-harness-theme') } catch {
    // Use the system preference when storage is disabled.
  }
  document.documentElement.dataset.theme = ['dark', 'light'].includes(saved)
    ? saved : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}
