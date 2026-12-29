import { en, zh } from '../locales/market.js'

export function compatible(os, platform) {
  if (!platform || !os?.length) return true
  if (os.includes('!' + platform)) return false
  return !os.some(value => !value.startsWith('!')) || os.includes(platform)
}

export function filterCards(cards, params, locale, platforms) {
  const term = params.get('q')?.trim().toLowerCase()
  const sort = params.get('sort')
  const tag = params.get('tag')
  const collator = new Intl.Collator(locale)
  return cards.filter(card => {
    if (tag && !card.tags.includes(tag)) return false
    if (!compatible(platforms[card.id], params.get('platform'))) return false
    return !term || [
      card.author, ...card.tags.flatMap(key => [key, en[key], zh[key]]),
      ...Object.values(card.copy).flatMap(copy => [copy.title, copy.summary]),
    ].some(value => value?.toLowerCase().includes(term))
  }).sort((a, b) => {
    if (sort === 'name') return collator.compare(a.copy[locale].title, b.copy[locale].title)
    if (sort === 'recent') return Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
    return (a.pin ?? Infinity) - (b.pin ?? Infinity) || 0
  })
}

export const defaultPageSize = 12

export function pageNumber(value, fallback, max = Number.MAX_SAFE_INTEGER) {
  const number = Number(value)
  return /^\d+$/.test(value) && Number.isSafeInteger(number) && number > 0 && number <= max
    ? number : fallback
}

// Search and sort the complete signed indexes before taking a page.
export function catalogPage(cards, params, locale, platforms) {
  const pageSize = pageNumber(params.get('pageSize'), defaultPageSize, 100)
  const page = pageNumber(params.get('page'), 1)
  const matches = filterCards(cards, params, locale, platforms)
  const offset = (page - 1) * pageSize
  return { items: matches.slice(offset, offset + pageSize), page, pageSize, total: matches.length }
}
