import os from 'node:os'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { readFileSync, existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { models, generate } from './providers.mjs'
const run = promisify(execFile),
  win = process.platform === 'win32'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let prev
async function measure() {
  const cp = os
    .cpus()
    .reduce(
      ([idle, total], c) => [
        idle + c.times.idle,
        total + Object.values(c.times).reduce((a, b) => a + b, 0),
      ],
      [0, 0],
    )
  const cpu = prev
    ? Math.max(
        0,
        Math.round(
          100 * (1 - (cp[0] - prev[0]) / Math.max(1, cp[1] - prev[1])),
        ),
      )
    : null
  prev = cp
  const m = {
    cpu,
    free: Math.round((os.freemem() / 1073741824) * 10) / 10,
    ram: Math.round(os.totalmem() / 1073741824),
  }
  try {
    const r = await run(
      'nvidia-smi',
      [
        '--query-gpu=temperature.gpu,utilization.gpu,memory.used,memory.total,power.draw',
        '--format=csv,noheader,nounits',
      ],
      { timeout: 3000, windowsHide: true },
    )
    ;[m.temp, m.gpu, m.vram, m.max, m.watts] = r.stdout
      .split(/\r?\n/)[0]
      .split(',')
      .map(Number)
  } catch {}
  return m
}
export async function nodeLoop(beat, finish, file) {
  let task = null,
    partial = '',
    stats = {},
    tags = [],
    sample = 0,
    miner = null,
    lastContact = 0,
    cfg = {},
    status = 'off',
    checking = false,
    link = true,
    stopping = false
  try {
    cfg = JSON.parse(readFileSync(file, 'utf8'))
  } catch {}
  function stopMining() {
    if (!miner) return
    try {
      miner.kill()
    } catch {}
  }
  function halt() {
    stopMining()
    task?.abort.abort()
  }
  for (const s of ['SIGINT', 'SIGTERM'])
    process.on(s, () => {
      stopping = true
      halt()
      setTimeout(() => process.exit(), 500)
    })
  setInterval(() => {
    if (Date.now() - lastContact > 12000) halt()
  }, 1500).unref()
  async function mining(allowed) {
    if (
      !allowed ||
      !win ||
      cfg.enabled !== true ||
      !isAbsolute(cfg.exe || '') ||
      !existsSync(cfg.exe) ||
      !Array.isArray(cfg.args) ||
      !(
        Number.isFinite(cfg.eurKwh) &&
        cfg.eurKwh >= 0 &&
        Number.isFinite(cfg.watts) &&
        cfg.watts > 0 &&
        cfg.netRevenueDay > 0 &&
        cfg.netRevenueDay > (24 * cfg.watts * cfg.eurKwh) / 1000 &&
        Date.parse(cfg.validUntil) > Date.now()
      ) ||
      !(stats.temp > 0 && stats.temp < Math.min(cfg.maxTemp || 72, 78)) ||
      stats.free < 3
    ) {
      stopMining()
      status = cfg.enabled ? 'paused' : 'off'
      return
    }
    if (checking) return
    checking = true
    try {
      const ps = await run(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          readFileSync(new URL('./idle.ps1', import.meta.url), 'utf8'),
        ],
        { timeout: 6500, windowsHide: true },
      )
      if (
        Number(ps.stdout.trim()) < Math.max(300, cfg.idleSeconds || 600) ||
        !Number.isFinite(Number(ps.stdout.trim())) ||
        task ||
        stopping ||
        Date.now() - lastContact > 9000
      ) {
        stopMining()
        status = 'paused'
        return
      }
      if (
        !miner &&
        Number.isFinite(stats.gpu) &&
        Number.isFinite(stats.cpu) &&
        stats.gpu < 15 &&
        stats.cpu < 35
      ) {
        miner = spawn(cfg.exe, cfg.args, { windowsHide: true, stdio: 'ignore' })
        miner.on('exit', () => {
          miner = null
          status = 'paused'
        })
        miner.on('error', () => {
          miner = null
          status = 'error'
        })
      }
      status = miner ? 'running' : 'paused'
    } catch {
      stopMining()
      status = 'paused'
    } finally {
      checking = false
    }
  }
  let lastMining = 0
  while (!stopping) {
    try {
      if (Date.now() > sample) {
        ;[stats, tags] = await Promise.all([measure(), models()])
        sample = Date.now() + 10000
      }
      const r = await beat({
        stats,
        tags,
        token: task?.token,
        partial,
        mining: status,
      })
      lastContact = Date.now()
      if (!link) {
        console.log('Connected')
        link = true
      }
      if (task && r.cancel) task.abort.abort()
      if (!r.mine || r.task || task) {
        lastMining = 0
        await mining(false)
      } else if (Date.now() > lastMining) {
        lastMining = Date.now() + 12000
        await mining(true)
      }
      if (!task && r.task) {
        const t = (task = { ...r.task, abort: new AbortController() })
        partial = ''
        ;(async () => {
          let result
          try {
            if (miner) await wait(800)
            if (miner) throw Error('Майнер не остановлен')
            result = await generate(
              t,
              AbortSignal.any([t.abort.signal, AbortSignal.timeout(3600000)]),
              (v) => (partial = v),
            )
          } catch (e) {
            result = {
              error: e.name === 'TimeoutError' ? 'Таймаут Ollama' : e.message,
            }
          }
          for (let i = 0; i < 3; i++) {
            try {
              await finish({ token: t.token, ...result })
              break
            } catch {
              await wait(1200)
            }
          }
          partial = ''
          task = null
        })()
      }
    } catch {
      halt()
      if (link)
        console.log('Connection unavailable. Check address and worker key.')
      link = false
    }
    await wait(task ? 1200 : 2300)
  }
}
