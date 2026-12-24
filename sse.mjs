const protocols = {
  OpenAI: 'chat', Compatible: 'chat', DeepSeek: 'chat',
  Responses: 'responses', CustomResponses: 'responses',
  Anthropic: 'messages', CustomMessages: 'messages',
}

export function wantsStream(type) {
  return Object.hasOwn(protocols, type)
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
      }
      const usage = event.usage ?? event.message?.usage ?? event.response?.usage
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
        cut ||= event.type === 'response.incomplete'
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
