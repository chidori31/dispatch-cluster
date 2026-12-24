const protocols = {
  OpenAI: 'chat', Compatible: 'chat', DeepSeek: 'chat', Groq: 'chat',
  Responses: 'responses', CustomResponses: 'responses',
  Anthropic: 'messages', CustomMessages: 'messages',
}

export function wantsStream(type) {
  return Object.hasOwn(protocols, type)
}

// Some APIs return HTTP 200 and partial text even when the generation failed.
// Never pass that text to downstream jobs or put provider error details in logs.
export function checkGeneration(data, type, terminal = true) {
  const response = protocols[type] === 'responses'
  const status = data.status
  const reason = data.choices?.[0]?.finish_reason ?? data.delta?.stop_reason ??
    data.stop_reason ?? data.finish_reason
  if (data.error || data.success === false ||
      ['content_filter', 'refusal', 'error', 'ERROR'].includes(reason) ||
      (response && (data.incomplete_details?.reason === 'content_filter' ||
        ['failed', 'cancelled'].includes(status) ||
        (terminal && status != null && !['completed', 'incomplete'].includes(status)))))
    throw Error('Провайдер не завершил ответ')
}

export async function readEvents(body, type, partial, progress = () => {}) {
  const protocol = protocols[type]
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let buffer = '', text = '', size = 0, cut = false, input, output
  let preview = 0
  for await (const bytes of body) {
    size += bytes.length
    if (size > 2 ** 20) throw Error('Ответ превышает 1 MiB')
    buffer += decoder.decode(bytes, { stream: true })
    const frames = buffer.split(/\r?\n\r?\n/)
    buffer = frames.pop()
    for (const frame of frames) {
      const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trimStart()).join('\n')
      if (!data) continue
      let event = {}
      let done = protocol === 'chat' && data === '[DONE]'
      if (!done) {
        try {
          event = JSON.parse(data)
        } catch {
          throw Error('Некорректный JSON SSE')
        }
        if (!event || event.error || ['error', 'response.failed'].includes(event.type))
          throw Error('Ошибка потока провайдера')
        checkGeneration(event, type, false)
        if (protocol === 'responses') {
          if (event.type === 'response.cancelled') throw Error('Провайдер не завершил ответ')
          if (event.response) checkGeneration(event.response, type,
            ['response.completed', 'response.incomplete'].includes(event.type))
        }
      }
      const usage = event.usage ?? event.message?.usage ?? event.response?.usage ??
        (type === 'Groq' ? event.x_groq?.usage : undefined)
      input = usage?.prompt_tokens ?? usage?.input_tokens ?? input
      output = usage?.completion_tokens ?? usage?.output_tokens ?? output
      let delta
      if (protocol === 'chat') {
        const choice = event.choices?.[0]
        delta = choice?.delta?.content
        cut ||= choice?.finish_reason === 'length'
      } else if (protocol === 'messages') {
        if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta')
          delta = event.delta.text
        cut ||= event.delta?.stop_reason === 'max_tokens'
        done = event.type === 'message_stop'
      } else if (protocol === 'responses') {
        if (event.type === 'response.output_text.delta') delta = event.delta
        cut ||= event.type === 'response.incomplete' || event.response?.status === 'incomplete'
        done = cut || event.type === 'response.completed'
      }
      if (typeof delta === 'string' && delta) {
        progress()
        text += delta
        if (Date.now() >= preview && text.length <= 32000) {
          partial(text)
          preview = Date.now() + 50
        }
      }
      if (done) {
        if (!text.trim()) throw Error('Нет текстового ответа')
        return { text, input, output, cut }
      }
    }
  }
  throw Error('Поток прерван до завершения')
}
