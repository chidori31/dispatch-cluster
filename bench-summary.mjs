import { readFileSync } from 'node:fs'

const rows = readFileSync(process.argv[2], 'utf8')
  .trim()
  .split(/\r?\n/)
  .map((line) => JSON.parse(line))
const median = (values) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  return (
    (sorted[Math.floor((sorted.length - 1) / 2)] +
      sorted[Math.floor(sorted.length / 2)]) /
    2
  )
}
const summary = {}
const modes = process.argv[3]
  ? [process.argv[3]]
  : ['single', 'parallel', 'agent', 'router']
for (const mode of modes) {
  const sample = rows.filter((row) => row.mode === mode)
  if (sample.length !== 50 || new Set(sample.map((row) => row.id)).size !== 50)
    throw Error('Expected 50 distinct cases for ' + mode)
  const calls = sample.filter((row) => row.calls)
  const tools = sample.filter((row) => 'tool' in row)
  const attempts = calls.flatMap((row) => row.attempts ?? [row])
  summary[mode] = {
    attemptsByModel: Object.fromEntries(
      [...new Set(attempts.map((a) => a.model))].map((model) => [
        model,
        attempts.filter((a) => a.model === model).length,
      ]),
    ),
    total: sample.length,
    success: sample.filter((row) => row.success).length,
    correct: sample.filter((row) => row.correct).length,
    toolCalls: tools.length,
    toolSuccess: tools.filter((row) => row.tool).length,
    models: [
      ...new Set(
        calls.flatMap(
          (row) => row.attempts?.map((a) => a.model) ?? [row.model],
        ),
      ),
    ],
    calls: calls.reduce((sum, row) => sum + row.calls, 0),
    elapsedSeconds: Math.max(...sample.map((row) => row.end)) / 1000,
    medianTTFTms: median(calls.map((row) => row.ttft)),
    medianCallMs: median(calls.map((row) => row.ms)),
    medianTokensPerSecond: median(calls.map((row) => row.tps)),
    hostCPUmedian: median(calls.map((row) => row.cpu)),
    peakHostRamGB: Math.max(...calls.map((row) => row.ramGB)),
    medianGpuPercent: median(
      calls.map((row) => Number(row.gpu?.split(',')[0])),
    ),
    medianVramMiB: median(calls.map((row) => Number(row.gpu?.split(',')[1]))),
    failedIds: sample.filter((row) => !row.success).map((row) => row.id),
  }
}
console.log(JSON.stringify(summary, null, 2))
