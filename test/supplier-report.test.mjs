import test from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import { compareOffers, supplierReport, reportFromRequest } from '../supplier-report.mjs'

const request = {
  items: [{ sku: 'PART42', quantity: 2 }],
  suppliers: [
    { name: 'A', currency: 'RUB', catalog: { PART42: 1000 }, deliveryKopecks: 250 },
    { name: 'B', currency: 'RUB', catalog: { PART42: 1050 }, deliveryKopecks: 0 },
    { name: 'C', currency: 'RUB', catalog: {}, deliveryKopecks: 0 },
  ],
}

test('Request binds each quantity to its own SKU and uses separate sales and supplier prices', async () => {
  const config = { catalog: { PART42: 1300, CASE7: 450 }, suppliers: [
    { ...request.suppliers[0], catalog: { PART42: 1000, CASE7: 300 } },
    request.suppliers[1],
  ] }
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(await reportFromRequest('PART42 × 2\r\nCASE7 x 3', config))
  assert.equal(book.getWorksheet('Черновик КП').getCell('C4').value, 39.5)
  assert.equal(book.getWorksheet('Сравнение').getCell('B2').value, 31.5)
  assert.equal(book.getWorksheet('Сравнение').getCell('E3').value, 'CASE7')
  for (const text of ['PART42 × 2 price 1', 'PART42 × 0', 'PART42 × 2\nPART42 × 3',
    'UNKNOWN × 1', 'PART42 × 1000001', 'PART42 × 1.5', ''])
    await assert.rejects(reportFromRequest(text, config))
})

test('Workbook ranks complete offers by delivered cost and excludes missing products', async () => {
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(await supplierReport(request))
  const summary = book.getWorksheet('Сравнение')
  assert.equal(summary.getCell('A2').value, 'B')
  assert.equal(summary.getCell('B2').value, 21)
  assert.equal(summary.getCell('D3').value, 1.5)
  assert.equal(summary.getCell('B4').value, null)
  assert.equal(summary.getCell('E4').value, 'PART42')
  assert.equal(book.getWorksheet('Позиции').getCell('D2').value, 10.5)
})

test('Reject mixed currency, fractional kopecks, repeated items and Excel precision loss', async () => {
  const supplier = request.suppliers[0]
  for (const override of [{ currency: 'EUR' }, { catalog: { PART42: 1.3 } }, { deliveryKopecks: -1 }])
    assert.throws(() => compareOffers({ ...request, suppliers: [{ ...supplier, ...override }] }))
  assert.throws(() => compareOffers({ ...request, items: [...request.items, ...request.items] }))
  await assert.rejects(supplierReport({ ...request, suppliers: [{ ...supplier,
    catalog: { PART42: Number.MAX_SAFE_INTEGER } }] }), /precision/)
})
