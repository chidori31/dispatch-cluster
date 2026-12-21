import test from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import { compareOffers, supplierReport } from '../supplier-report.mjs'

const request = {
  items: [{ sku: 'PART42', quantity: 2 }],
  suppliers: [
    { name: 'A', currency: 'RUB', catalog: { PART42: 1000 }, deliveryKopecks: 250 },
    { name: 'B', currency: 'RUB', catalog: { PART42: 1050 }, deliveryKopecks: 0 },
    { name: 'C', currency: 'RUB', catalog: {}, deliveryKopecks: 0 },
  ],
}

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
