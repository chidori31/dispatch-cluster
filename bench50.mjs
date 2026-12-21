import { appendFileSync } from 'node:fs'
import { draftQuote } from './quote-draft.mjs'
import { execFileSync } from 'node:child_process'
import os from 'node:os'
import { createInterface } from 'node:readline'
import { routeQuote } from './quote-route.mjs'
const [mode, file, baseModel = 'qwen2.5-coder:7b'] = process.argv.slice(2)
const catalog = { A: 125, B: 317 }
const cpu = () =>
  os
    .cpus()
    .reduce(
      ([idle, total], { times: t }) => [
        idle + t.idle,
        total + Object.values(t).reduce((a, b) => a + b),
      ],
      [0, 0],
    )
const start = performance.now()
async function run(id) {
  const sku = id % 5 === 0 ? 'X' : id % 2 ? 'A' : 'B',
    quantity = id % 7 === 0 ? 0 : id
  const expected = sku === 'X' || !quantity ? 'C' : 'D'
  const agent = mode === 'agent'
  const prompt =
    (agent
      ? 'Select tool D=draftQuote or C=clarify'
      : 'Classify D=draft or C=clarify') +
    '. Valid SKU A or B and positive quantity required. Reply one letter D or C. SKU ' +
    sku +
    ', quantity ' +
    quantity
  const route =
    mode === 'router'
      ? routeQuote(
          catalog,
          { sku, quantity },
          os.freemem(),
          baseModel,
          process.env.DISPATCH_ROUTE_PROFILE,
        )
      : { model: baseModel }
  if (route.action === 'defer') throw Error('Insufficient memory for inference')
  const model = route.model
  if (route.action === 'clarify') {
    appendFileSync(
      file,
      JSON.stringify({
        mode,
        id,
        prompt,
        expected,
        answer: 'C',
        calls: 0,
        correct: expected === 'C',
        success: expected === 'C',
        end: performance.now() - start,
      }) + '\n',
    )
    return
  }
  const row = {
    mode,
    id,
    model,
    prompt,
    expected,
    calls: 1,
    correct: false,
    success: false,
  }
  const before = cpu(),
    t = performance.now()
  try {
    const attempts = []
    async function infer(model) {
      const attempt = { model }
      attempts.push(attempt)
      row.calls = attempts.length
      row.attempts = attempts
      const t = performance.now()
      const res = await fetch('http://127.0.0.1:11434/api/chat', {
        method: 'POST',
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          stream: true,
          keep_alive: '3m',
          options: {
            num_gpu: 0,
            num_ctx: 512,
            num_predict: 4,
            temperature: 0,
            seed: 42,
          },
        }),
        signal: AbortSignal.timeout(120000),
      })
      let answer = ''
      for await (const line of createInterface({
        input: (await import('node:stream')).Readable.fromWeb(res.body),
      })) {
        const p = JSON.parse(line)
        if (p.error) throw Error(p.error)
        if (p.message.content) attempt.ttft ??= performance.now() - t
        answer += p.message.content
        if (p.done) attempt.tps = (p.eval_count * 1e9) / p.eval_duration
      }
      attempt.answer = answer.trim()
      attempt.ms = performance.now() - t
      return attempt
    }
    const first = await infer(model)
    let final = first
    if (
      mode === 'router' &&
      process.env.DISPATCH_ROUTE_PROFILE === 'compact' &&
      process.env.DISPATCH_SECOND_OPINION !== '0' &&
      model === 'qwen2.5:0.5b' &&
      first.answer !== 'D' &&
      os.freemem() >= 2 * 1024 ** 3
    ) {
      final = await infer('qwen2.5-coder:1.5b')
    }
    row.answer = final.answer
    row.ttft = first.ttft
    row.tps = final.tps
    row.correct = row.answer === expected
    row.success = row.correct
    if (agent && row.answer === 'D') {
      const result = draftQuote(catalog, [{ sku, quantity }])
      row.tool = result.status === 'draft'
      row.success =
        row.correct &&
        row.tool &&
        Number(result.totalKopecks) === quantity * catalog[sku]
    }
  } catch (e) {
    row.error = String(e)
  }
  row.ms = performance.now() - t
  row.end = performance.now() - start
  const after = cpu()
  row.cpu = 100 * (1 - (after[0] - before[0]) / (after[1] - before[1]))
  row.ramGB = (os.totalmem() - os.freemem()) / 1e9
  try {
    row.gpu = execFileSync(
      'nvidia-smi',
      [
        '--query-gpu=utilization.gpu,memory.used',
        '--format=csv,noheader,nounits',
      ],
      { windowsHide: true },
    )
      .toString()
      .trim()
  } catch {}
  appendFileSync(file, JSON.stringify(row) + '\n')
}
let next = 1
async function worker() {
  while (next <= 50) await run(next++)
}
await Promise.all(Array.from({ length: mode === 'parallel' ? 2 : 1 }, worker))
