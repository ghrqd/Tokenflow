import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { isNativeModel } from '../server/models.mjs'

export const scheme = 'tokenflow'
const origin = scheme + '://app'
export const dashboard = origin + '/index.html'

// Never decode a request into an arbitrary file path. Only the entry point,
// two icons and Vite assets have routes. No queries, fragments or credentials.
const asset = /^(?:index\.html|icon\.png|mark\.svg|assets\/(?:index-[\w-]+\.(?:js|css)|[\w-]+\.woff2))$/
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png',
}

export function allowedRequest({ url, method }) {
  return method === 'GET' && url.startsWith(origin + '/') && asset.test(url.slice(origin.length + 1))
}

export function secureSession(settings, dist) {
  settings.setPermissionCheckHandler(() => false)
  settings.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  settings.setDevicePermissionHandler(() => false)
  settings.setDisplayMediaRequestHandler((_request, callback) => callback(null))
  settings.on('will-download', event => event.preventDefault())
  settings.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !allowedRequest(details) }))
  settings.protocol.handle(scheme, async request => {
    if (!allowedRequest(request)) return new Response(null, { status: 403 })
    const name = request.url.slice(origin.length + 1)
    try {
      const body = await readFile(join(dist, name))
      return new Response(body, { headers: {
        'Content-Type': mime[extname(name)], 'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store', 'X-DNS-Prefetch-Control': 'off',
        'Content-Security-Policy': "frame-ancestors 'none'",
      } })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
}

export function trustedSender(event, contents) {
  const frame = event.senderFrame
  return event.sender === contents && !!frame && frame === contents.mainFrame &&
    frame.origin === origin && frame.url === dashboard
}

// Reconstruct supported rates in both directions. Never pass arbitrary data
// from the settings file to the page or write arbitrary IPC objects to disk.
export const ratesLimit = 1024 * 1024
export function cleanRates(value) {
  if (!Array.isArray(value) || value.length > 10000) throw Error('Invalid rates.')
  const result = value.map(item => {
    if (!item || !isNativeModel(item)) throw Error('Invalid model.')
    const rate = {}
    for (const field of ['input', 'cached', 'output', 'write', 'write1h']) {
      const n = item.rate?.[field]
      if (!Number.isFinite(n) || n < 0 || n > 1e6) throw Error('Invalid rate.')
      rate[field] = n
    }
    return { tool: item.tool, model: item.model, rate }
  })
  if (Buffer.byteLength(JSON.stringify(result)) > ratesLimit) throw Error('Rates too large.')
  return result
}
