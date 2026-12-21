export function routeQuote(
  catalog,
  item,
  availableBytes,
  fallback,
  profile = 'default',
) {
  if (
    !Object.hasOwn(catalog, item.sku) ||
    !Number.isSafeInteger(item.quantity) ||
    item.quantity < 1
  )
    return { action: 'clarify' }
  if (profile === 'compact') {
    if (availableBytes < 1024 ** 3) return { action: 'defer' }
    const useCoder = item.quantity >= 25 && availableBytes >= 2 * 1024 ** 3
    return {
      action: 'infer',
      model: useCoder ? 'qwen2.5-coder:1.5b' : 'qwen2.5:0.5b',
    }
  }
  // Allow the larger local model only with room for weights, context and OS.
  if (item.quantity >= 25 && availableBytes >= 21 * 1024 ** 3)
    return { action: 'infer', model: 'devstral-small-2:24b' }
  return { action: 'infer', model: fallback }
}
