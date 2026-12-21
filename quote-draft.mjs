import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function draftQuote(catalog, items) {
  if (!Array.isArray(items) || items.length === 0)
    return { status: 'clarification', missing: ['items'] }
  const lines = []
  const missing = []
  let totalKopecks = 0n
  for (const [index, item] of items.entries()) {
    if (!item || typeof item.sku !== 'string' || !Object.hasOwn(catalog, item.sku) ||
        !Number.isSafeInteger(item.quantity) || item.quantity < 1) {
      missing.push(index + 1)
      continue
    }
    const price = catalog[item.sku]
    if (!Number.isSafeInteger(price) || price < 0) throw Error('Invalid catalog price')
    const subtotal = BigInt(price) * BigInt(item.quantity)
    totalKopecks += subtotal
    lines.push({ sku: item.sku, quantity: item.quantity, subtotalKopecks: String(subtotal) })
  }
  if (missing.length) return { status: 'clarification', missing }
  return { status: 'draft', currency: 'RUB', totalKopecks: String(totalKopecks), lines }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { catalog, items } = JSON.parse(readFileSync(0, 'utf8'))
  console.log(JSON.stringify(draftQuote(catalog, items)))
}
