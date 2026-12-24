import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'

export async function readAttempt(res, attempt, t) {
  let answer = '', complete = false
  if (!res.ok) {
    await res.body?.cancel()
    throw Error('HTTP ' + res.status)
  }
  if (!res.body) throw Error('Incomplete benchmark stream')
  const input = Readable.fromWeb(res.body)
  try {
    for await (const line of createInterface({input, crlfDelay: Infinity})) {
      let p
      try { p = JSON.parse(line) } catch { throw Error('Invalid benchmark frame') }
      if (p.error) throw Error('Benchmark provider error')
      if (p.message?.content) {
        attempt.ttft ??= performance.now() - t
        answer += p.message.content
      }
      if (p.done === true) {
        complete = true
        attempt.inputTokens = p.prompt_eval_count
        attempt.outputTokens = p.eval_count
        if (p.eval_duration > 0 && Number.isSafeInteger(p.eval_count) && p.eval_count >= 0)
          attempt.tps = (p.eval_count * 1e9) / p.eval_duration
        break
      }
    }
  } finally {
    input.destroy()
  }
  if (!complete) throw Error('Incomplete benchmark stream')
  attempt.answer = answer.trim()
}
