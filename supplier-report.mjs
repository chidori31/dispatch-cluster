import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import ExcelJS from 'exceljs'
import { draftQuote } from './quote-draft.mjs'

export function compareOffers({ items, suppliers }) {
  if (!Array.isArray(items) || !items.length || items.length > 40 ||
      items.some(item => typeof item?.sku !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(item.sku) ||
        !Number.isSafeInteger(item.quantity) || item.quantity < 1) ||
      new Set(items.map(item => item.sku)).size !== items.length)
    throw Error('Expected distinct SKUs and positive integer quantities')
  if (!Array.isArray(suppliers) || !suppliers.length || suppliers.length > 100)
    throw Error('Expected 1–100 suppliers')
  const names = new Set()
  return suppliers.map(({ name, catalog, deliveryKopecks, currency }) => {
    if (typeof name !== 'string' || !name.trim() || name.length > 100 || names.has(name.trim()) ||
        currency !== 'RUB' || !Number.isSafeInteger(deliveryKopecks) || deliveryKopecks < 0 ||
        !catalog || typeof catalog !== 'object' || Array.isArray(catalog))
      throw Error('Invalid supplier or delivery terms')
    names.add(name.trim())
    const quote = draftQuote(catalog, items)
    const missing = items.filter(item => !Object.hasOwn(catalog, item.sku)).map(item => item.sku)
    const total = missing.length ? null : BigInt(quote.totalKopecks) + BigInt(deliveryKopecks)
    return { name: name.trim(), missing, catalog, deliveryKopecks, total }
  }).sort((a, b) => {
    if (a.total === b.total) return a.name.localeCompare(b.name, 'ru')
    if (a.total === null) return 1
    if (b.total === null) return -1
    return a.total < b.total ? -1 : 1
  })
}

function rubles(kopecks) {
  if (kopecks == null) return null
  if (kopecks > 999999999999999n) throw Error('Amount exceeds Excel precision')
  return Number(kopecks) / 100
}

export async function reportFromRequest(text, { catalog, suppliers }) {
  if (typeof text !== 'string' || text.length > 4000 || !catalog ||
      typeof catalog !== 'object' || Array.isArray(catalog)) throw Error('Invalid request or catalog')
  const items = text.trim().split(/\r?\n/).map((line, i) => {
    const match = /^([A-Za-z0-9_-]{1,64})\s+[×*x]\s+([1-9]\d{0,6})$/u.exec(line.trim())
    if (!match || Number(match[2]) > 1000000) throw Error('Clarify request line ' + (i + 1))
    return { sku: match[1], quantity: Number(match[2]) }
  })
  const draft = draftQuote(catalog, items)
  if (draft.status !== 'draft') throw Error('Unknown catalog lines ' + draft.missing.join(', '))
  return workbook({ items, suppliers }, draft)
}

export async function supplierReport(input) {
  return workbook(input)
}

async function workbook(input, draft) {
  const offers = compareOffers(input)
  const book = new ExcelJS.Workbook()
  function sheet(title, columns, money) {
    const page = book.addWorksheet(title, { views: [{ state: 'frozen', ySplit: 1 }] })
    page.columns = columns.map(header => ({ header, width: 26 }))
    for (const index of money) page.getColumn(index).numFmt = '#,##0.00 "₽"'
    page.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }
    page.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF174163' } }
    page.getRow(1).height = 24
    return page
  }
  const summary = sheet('Сравнение', ['Поставщик', 'Итого с доставкой', 'Доставка', 'Разница с минимумом',
    'Отсутствующие позиции'], [2, 3, 4])
  const details = sheet('Позиции', ['Поставщик', 'Артикул', 'Количество', 'Цена', 'Сумма'], [4, 5])
  for (const offer of offers) {
    const delta = offer.total === null ? null : offer.total - offers[0].total
    const row = summary.addRow([offer.name, rubles(offer.total), rubles(offer.deliveryKopecks),
      rubles(delta), offer.missing.join(', ')])
    if (delta === 0n) row.font = { bold: true, color: { argb: 'FF126445' } }
    for (const { sku, quantity } of input.items) {
      const price = Object.hasOwn(offer.catalog, sku) ? BigInt(offer.catalog[sku]) : null
      details.addRow([offer.name, sku, quantity, rubles(price), rubles(price === null ? null : price * BigInt(quantity))])
    }
  }
  if (draft) {
    const page = sheet('Черновик КП', ['Артикул', 'Количество', 'Сумма'], [3])
    for (const line of draft.lines)
      page.addRow([line.sku, line.quantity, rubles(BigInt(line.subtotalKopecks))])
    page.addRow(['Итого', null, rubles(BigInt(draft.totalKopecks))])
  }
  return book.xlsx.writeBuffer()
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , source, target, request] = process.argv
  if (!source || !target?.endsWith('.xlsx') || process.argv.length > 5)
    throw Error('Usage: node supplier-report.mjs input.json report.xlsx [request.txt]')
  const config = JSON.parse(readFileSync(source, 'utf8'))
  const buffer = request === undefined ? await supplierReport(config)
    : await reportFromRequest(readFileSync(request, 'utf8'), config)
  writeFileSync(target, buffer, { flag: 'wx' })
}
