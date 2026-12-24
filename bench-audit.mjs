// Offline audit of bench50 logs. Never import the runner (it starts inference).
export function audit(sample) {
  const seen = new Set(), durations = [], first = [], fixed = [], regressed = []
  let retries = 0, tokensIn = 0, tokensOut = 0, measured = 0, calls = 0
  for (const row of sample) {
    const { id, expected, answer } = row
    const match = /SKU ([ABX]), quantity (\d+)$/.exec(row.prompt)
    if (!Number.isInteger(id) || id < 1 || id > 50 || seen.has(id) || !match ||
        !Number.isSafeInteger(row.calls) || row.calls < 0 ||
        !Number.isFinite(row.end) || row.end < 0)
      throw Error('Invalid case or duplicate ID')
    seen.add(id)
    const [, sku, quantity] = match
    if (sku !== (id % 5 === 0 ? 'X' : id % 2 ? 'A' : 'B') ||
        quantity !== String(id % 7 === 0 ? 0 : id))
      throw Error('Input does not match case ' + id)
    const label = sku === 'X' || Number(quantity) === 0 ? 'C' : 'D'
    if (expected !== label || row.correct !== (answer === label) ||
        (row.mode === 'agent' && row.success && label === 'D' && row.tool !== true) ||
        typeof row.success !== 'boolean' || (row.success && (!row.correct || row.error)))
      throw Error('Inconsistent outcome for case ' + id)
    const attempts = row.attempts ?? (row.calls ? [row] : [])
    if (!Array.isArray(attempts) || attempts.length !== row.calls ||
        (!row.error && row.calls && attempts.at(-1).answer !== answer))
      throw Error('Invalid attempts for case ' + id)
    if (!row.calls) {
      if (row.mode !== 'router' || label !== 'C') throw Error('Unexpected skipped inference')
      continue
    }
    calls += row.calls
    if (Number.isFinite(row.ms) && row.ms >= 0) durations.push(row.ms)
    if (Number.isFinite(row.ttft) && row.ttft >= 0) first.push(row.ttft)
    for (const attempt of attempts) {
      if ([attempt.inputTokens, attempt.outputTokens].every(n => Number.isSafeInteger(n) && n >= 0)) {
        measured++
        tokensIn += attempt.inputTokens
        tokensOut += attempt.outputTokens
      }
    }
    if (attempts.length > 1) {
      retries += attempts.length - 1
      if (attempts[0].answer !== label && row.correct) fixed.push(id)
      if (attempts[0].answer === label && !row.correct) regressed.push(id)
    }
  }
  if (seen.size !== 50) throw Error('Expected 50 cases')
  const p95 = values => values.sort((a,b) => a-b)[Math.ceil(values.length * .95)-1] ?? null
  return {
    p95TaskWithInferenceMs: p95(durations), timedTasks: durations.length,
    p95FirstTextMs: p95(first), firstTextSamples: first.length,
    retries, fixed: fixed.sort((a,b) => a-b), regressed: regressed.sort((a,b) => a-b),
    measuredCalls: measured,
    tokens: calls === measured && calls > 0 ? {input:tokensIn, output:tokensOut} : null,
  }
}
