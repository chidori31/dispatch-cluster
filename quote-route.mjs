export function routeQuote(catalog, item, availableBytes, fallback) {
  if (
    !Object.hasOwn(catalog, item.sku) ||
    !Number.isSafeInteger(item.quantity) ||
    item.quantity < 1
  )
    return { action: 'clarify' }
  // Allow the larger local model only with room for weights, context and OS.
  if (item.quantity >= 25 && availableBytes >= 21 * 1024 ** 3)
    return { action: 'infer', model: 'devstral-small-2:24b' }
  return { action: 'infer', model: fallback }
}
