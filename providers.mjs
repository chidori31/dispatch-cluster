import { spawn } from 'node:child_process'
import { checkGeneration, readEvents, wantsStream } from './sse.mjs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
export const urls = {
  OpenAI: 'https://api.openai.com/v1/chat/completions',
  Responses: 'https://api.openai.com/v1/responses',
  Anthropic: 'https://api.anthropic.com/v1/messages',
  Gemini:
    'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  Groq: 'https://api.groq.com/openai/v1/chat/completions',
  OpenRouter: 'https://openrouter.ai/api/v1/chat/completions',
  'Z.ai': 'https://api.z.ai/api/paas/v4/chat/completions',
  Cohere: 'https://api.cohere.com/v2/chat',
  DeepSeek: 'https://api.deepseek.com/chat/completions',
  Mistral: 'https://api.mistral.ai/v1/chat/completions',
  Cloudflare: 'https://api.cloudflare.com/client/v4/accounts/',
  Tavily: 'https://api.tavily.com/search',
  Exa: 'https://api.exa.ai/search',
  Firecrawl: 'https://api.firecrawl.dev/v2/search',
  Compatible: '',
  CustomMessages: '',
  CustomResponses: '',
}
export const search = ['Tavily', 'Exa', 'Firecrawl']
export const custom = ['Compatible', 'CustomMessages', 'CustomResponses']
export const types = ['Codex', 'Ollama', ...Object.keys(urls)]
export function groqAlternate(agent) {
  if (agent?.type !== 'Groq') return
  if (agent.model === 'openai/gpt-oss-20b') return 'openai/gpt-oss-120b'
  if (agent.model === 'openai/gpt-oss-120b') return 'openai/gpt-oss-20b'
}

export function transientFailure(error) {
  if (/^HTTP (408|500|502|503|504)$/.test(error?.message)) return error.message
  if (error?.name === 'TimeoutError') return 'timeout'
  if (error?.message === 'Поток прерван до завершения') return 'stream'
  if (['ECONNRESET','ETIMEDOUT','UND_ERR_SOCKET','UND_ERR_CONNECT_TIMEOUT'].includes(error?.cause?.code))
    return 'network'
}
export function endpoint(a) {
  if (custom.includes(a.type)) {
    let u = new URL(a.url)
    if (
      u.username ||
      u.password ||
      u.search ||
      u.hash ||
      !['https:', 'http:'].includes(u.protocol) ||
      (u.protocol === 'http:' &&
        !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname))
    )
      throw Error('Нужен HTTPS или локальный HTTP без ключей в адресе')
    return u.href
  }
  if (a.type === 'Cloudflare') {
    if (
      !/^[a-f0-9]{32}$/i.test(a.url) ||
      !/^@cf\/[\w./-]+$/.test(a.model) ||
      a.model.includes('..')
    )
      throw Error('Укажите Account ID и модель @cf/')
    return urls.Cloudflare + a.url + '/ai/run/' + a.model
  }
  return urls[a.type] || ''
}
export function packet(a, j) {
  const p = a.type,
    t = j.prompt,
    m = a.model,
    limit = Number.isInteger(a.maxOutput) && a.maxOutput > 0
      ? Math.min(a.maxOutput, 4096) : 3000
  let data = {
    model: m,
    messages: [{ role: 'user', content: t }],
    max_tokens: limit,
  }
  if (['Responses', 'CustomResponses'].includes(p))
    data = { model: m, input: t, max_output_tokens: limit, store: false }
  if (p === 'OpenAI') {
    delete data.max_tokens
    data.max_completion_tokens = limit
  }
  if (p === 'Cloudflare') delete data.model
  if (p === 'Groq' && /^openai\/gpt-oss-(20|120)b$/.test(m)) {
    data.reasoning_format = 'hidden'
    if (a.think === 'off') data.reasoning_effort = 'low'
  }
  if (p === 'Exa')
    data = {
      query: t,
      objective:
        'Find authoritative primary sources for this technical question',
      contents: { highlights: true },
    }
  if (p === 'Tavily') data = { query: t, search_depth: 'basic', max_results: 4 }
  if (p === 'Firecrawl') data = { query: t, limit: 4 }
  return data
}
export async function cloud(a, j, key, signal, partial,
  idleMs = Number(process.env.DISPATCH_HTTP_IDLE_MS ?? 120000)) {
  if (!Number.isSafeInteger(idleMs) || idleMs < 1 || idleMs > 3600000)
    throw Error('Invalid DISPATCH_HTTP_IDLE_MS')
  const idle = new AbortController()
  const deadline = signal ? AbortSignal.any([signal, idle.signal]) : idle.signal
  const start = performance.now()
  let firstTextMs, timer
  function progress() {
    clearTimeout(timer)
    timer = setTimeout(() => idle.abort(new DOMException('Provider idle timeout', 'TimeoutError')), idleMs)
    timer.unref()
  }
  progress()
  try {
    const result = await requestCloud(a, j, key, deadline, partial && (text => {
      firstTextMs ??= performance.now() - start
      partial(text)
    }), progress)
    if (firstTextMs !== undefined) result.firstTextMs = firstTextMs
    return result
  } catch (error) {
    if (deadline.aborted) throw deadline.reason
    throw error
  } finally {
    clearTimeout(timer)
  }
}

async function requestCloud(a, j, key, signal, partial, progress) {
  const p = a.type,
    headers = { 'content-type': 'application/json' }
  if (key) headers.Authorization = 'Bearer ' + key
  if (['Anthropic', 'CustomMessages', 'Exa'].includes(p)) {
    delete headers.Authorization
    if (key) headers['x-api-key'] = key
    if (p !== 'Exa') headers['anthropic-version'] = '2023-06-01'
  }
  const data = packet(a, j)
  if (partial && wantsStream(p)) {
    data.stream = true
    headers.Accept = 'text/event-stream, application/json'
    if (p === 'OpenAI') data.stream_options = { include_usage: true }
  }
  const r = await fetch(endpoint(a), {
    headers,
    method: 'POST',
    redirect: 'error',
    body: JSON.stringify(data),
    signal,
  })
  if (!r.ok) {
    await r.body?.cancel()
    throw Error('HTTP ' + r.status)
  }
  progress()
  if (data.stream && /^text\/event-stream\b/i.test(r.headers.get('content-type')))
    return readEvents(r.body, p, partial, progress)
  const chunks = []
  let size = 0
  for await (const chunk of r.body ?? []) {
    progress()
    size += chunk.length
    if (size > 2 ** 20) throw Error('Ответ превышает 1 MiB')
    chunks.push(chunk)
  }
  let d
  try {
    d = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw Error('Некорректный JSON провайдера')
  }
  if (!d || typeof d !== 'object') throw Error('Нет текстового ответа')
  checkGeneration(d, p)
  const u = d.usage?.tokens ?? d.usage ?? d.result?.usage ?? {}
  let text =
    d.choices?.[0]?.message?.content ??
    d.result?.response ??
    d.message?.content?.[0]?.text ??
    d.content?.find?.((c) => c.type === 'text')?.text ??
    d.output
      ?.flatMap?.((i) => i.content || [])
      .filter((c) => c.type === 'output_text')
      .map((c) => c.text)
      .join('\n')
  if (search.includes(p))
    text = (d.results ?? d.data?.web ?? [])
      .slice(0, 5)
      .map((x) =>
        [
          x.title,
          x.url,
          (x.content || x.description || x.highlights?.join(' ') || '').slice(
            0,
            1200,
          ),
        ].join('\n'),
      )
      .join('\n\n')
  if (typeof text !== 'string' || !text.trim()) throw Error('Нет текстового ответа')
  return {
    text,
    input: u.prompt_tokens ?? u.input_tokens,
    output: u.completion_tokens ?? u.output_tokens,
    cut:
      d.stop_reason === 'max_tokens' || d.finish_reason === 'MAX_TOKENS' ||
      d.status === 'incomplete' || d.choices?.[0]?.finish_reason === 'length',
  }
}
const oll = 'http://127.0.0.1:11434'
export async function models() {
  try {
    return (
      await (
        await fetch(oll + '/api/tags', {
          redirect: 'error',
          signal: AbortSignal.timeout(2500),
        })
      ).json()
    ).models
      .map((m) => m.name)
      .filter((m) => !m.includes('cloud'))
  } catch {
    return []
  }
}
export async function generate(task, signal, partial) {
  const r = await fetch(oll + '/api/chat', {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: task.model,
      stream: true,
      keep_alive: 0,
      ...(task.think === 'on' ? { think: true } : task.think === 'off' ? { think: false } : {}),
      options: {
        num_ctx: task.ctx,
        num_predict: Math.min(task.maxOutput || 4096, task.ctx / 2),
        ...(process.env.DISPATCH_OLLAMA_CPU === '1' ? { num_gpu: 0 } : {}),
      },
      ...(task.format ? { format: task.format } : {}),
      messages: [
        ...(task.system ? [{ role: 'system', content: task.system }] : []),
        { role: 'user', content: task.prompt },
      ],
    }),
  })
  if (!r.ok) throw Error('Ollama HTTP ' + r.status)
  let buf = '',
    text = '',
    last
  for await (const part of r.body.pipeThrough(new TextDecoderStream())) {
    buf += part
    let lines = buf.split('\n')
    buf = lines.pop()
    for (const line of lines.filter(Boolean)) {
      last = JSON.parse(line)
      if (last.error) throw Error('Ошибка генерации Ollama')
      text += last.message?.content || ''
    }
    partial(text.slice(0, 30000))
  }
  if (buf.trim()) {
    last = JSON.parse(buf)
    text += last.message?.content || ''
  }
  if (!last?.done || !text.trim())
    throw Error('Пустой ответ или поток оборвался')
  return {
    text,
    input: last.prompt_eval_count,
    output: last.eval_count,
    cut: last.done_reason === 'length',
  }
}
export function codex(j, signal, partial, project, write) {
  return new Promise((resolve, reject) => {
    const win = process.platform === 'win32'
    const native =
      win && process.env.LOCALAPPDATA
        ? join(process.env.LOCALAPPDATA, 'Programs', 'codex', 'codex.exe')
        : ''
    const mode = write && j.stage !== 'plan' ? 'workspace-write' : 'read-only'
    const args = [
      '-a', 'never',
      'exec',
      '--json',
      '--sandbox',
      mode,
      '--skip-git-repo-check',
      '-',
    ]
    const useCmd = win && !existsSync(native)
    const child = spawn(
      useCmd ? 'cmd.exe' : win ? native : 'codex',
      useCmd ? ['/d', '/s', '/c', 'codex ' + args.join(' ')] : args,
      { cwd: project, windowsHide: true, detached: !win },
    )
    let buf = '',
      text = '',
      err = '',
      usage = {}
    const stop = () => {
      try {
        if (win && child.pid)
          spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], {
            windowsHide: true,
          })
        else if (child.pid) process.kill(-child.pid, 'SIGTERM')
      } catch {}
    }
    signal.addEventListener('abort', stop, { once: true })
    child.on('error', () =>
      reject(Error('Проверьте Codex CLI и папку проекта')),
    )
    child.stderr.on('data', (x) => (err = (err + x).slice(-5000)))
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (x) => {
      buf += x
      let lines = buf.split('\n')
      buf = lines.pop()
      for (let line of lines) {
        try {
          let e = JSON.parse(line)
          if (e.type === 'item.completed' && e.item?.type === 'agent_message') {
            text = e.item.text
            partial(text)
          }
          if (e.type === 'turn.completed') usage = e.usage || {}
          if (['error', 'turn.failed'].includes(e.type))
            err += JSON.stringify(e)
        } catch {}
      }
    })
    child.on('close', (code) => {
      signal.removeEventListener('abort', stop)
      if (code !== 0 || !text)
        return reject(
          Error(
            /usage.limit|quota|rate.limit|limit reached|429|out of credits/i.test(
              err,
            )
              ? 'Лимит Codex'
              : 'Ошибка Codex CLI. Проверьте codex login status и доступ к проекту.',
          ),
        )
      resolve({ text, input: usage.input_tokens, output: usage.output_tokens })
    })
    child.stdin.on('error', () => {})
    child.stdin.end(j.prompt)
  })
}
