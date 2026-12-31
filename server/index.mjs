import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const STATIC_DIR = path.resolve(process.env.STATIC_DIR || path.join(ROOT_DIR, '.output', 'web'))
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT_DIR, 'data'))
const DATA_FILE = path.join(DATA_DIR, 'sync-data.json')
const HOST = process.env.HOST || '0.0.0.0'
const PORT = Number(process.env.PORT || 3456)
const SYNC_PASSWORD = (process.env.SYNC_PASSWORD || '').trim()
const MAX_BODY_BYTES = Number(process.env.MAX_SYNC_BYTES || 32 * 1024 * 1024)

const MIME_TYPES = {
  '.avif': 'image/avif',
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Sync-Password',
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...CORS_HEADERS,
  })
  res.end(body)
}

function readStoredSnapshot() {
  if (!existsSync(DATA_FILE)) return null
  try {
    const parsed = JSON.parse(readFileSync(DATA_FILE, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || typeof parsed.data !== 'object') return null
    return {
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      version: Number.isInteger(parsed.version) ? parsed.version : 1,
      data: parsed.data,
    }
  } catch (error) {
    console.error('[lemon-server] Failed to read sync-data.json:', error)
    return null
  }
}

function writeStoredSnapshot(data) {
  mkdirSync(DATA_DIR, { recursive: true })
  const current = readStoredSnapshot()
  const next = {
    updatedAt: new Date().toISOString(),
    version: (current?.version ?? 0) + 1,
    data,
  }
  const tmpFile = `${DATA_FILE}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmpFile, JSON.stringify(next), 'utf8')
  renameSync(tmpFile, DATA_FILE)
  return { updatedAt: next.updatedAt, version: next.version }
}

function isAuthorized(req) {
  if (!SYNC_PASSWORD) return true
  const authHeader = req.headers.authorization || ''
  const customHeader = req.headers['x-sync-password'] || ''
  const provided = authHeader.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : String(customHeader).trim()
  if (!provided) return false
  const expectedBuf = Buffer.from(SYNC_PASSWORD, 'utf8')
  const providedBuf = Buffer.from(provided, 'utf8')
  if (expectedBuf.length !== providedBuf.length) return false
  return timingSafeEqual(expectedBuf, providedBuf)
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

async function handleApi(req, res, pathname) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS_HEADERS)
    res.end()
    return
  }

  if (pathname === '/api/sync/status' && req.method === 'GET') {
    const snapshot = readStoredSnapshot()
    sendJson(res, 200, {
      ok: true,
      hasData: Boolean(snapshot),
      updatedAt: snapshot?.updatedAt ?? null,
      version: snapshot?.version ?? 0,
      authRequired: Boolean(SYNC_PASSWORD),
    })
    return
  }

  if (pathname === '/api/sync') {
    if (!isAuthorized(req)) {
      sendJson(res, 401, { ok: false, error: 'unauthorized' })
      return
    }
    if (req.method === 'GET') {
      const snapshot = readStoredSnapshot()
      if (!snapshot) {
        sendJson(res, 404, { ok: false, error: 'not-found' })
        return
      }
      sendJson(res, 200, { ok: true, ...snapshot })
      return
    }
    if (req.method === 'PUT' || req.method === 'POST') {
      try {
        const raw = await readRequestBody(req)
        const parsed = JSON.parse(raw)
        const data =
          parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.data
            ? parsed.data
            : parsed
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          sendJson(res, 400, { ok: false, error: 'invalid-payload' })
          return
        }
        const saved = writeStoredSnapshot(data)
        sendJson(res, 200, { ok: true, ...saved })
      } catch (error) {
        if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
          sendJson(res, 413, { ok: false, error: 'payload-too-large' })
          return
        }
        sendJson(res, 400, { ok: false, error: 'invalid-json' })
      }
      return
    }
  }

  sendJson(res, 404, { ok: false, error: 'not-found' })
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405)
    res.end()
    return
  }
  const safePath = path.normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '')
  let filePath = path.join(STATIC_DIR, safePath === '/' ? 'index.html' : safePath)
  if (!filePath.startsWith(STATIC_DIR)) {
    res.writeHead(403)
    res.end()
    return
  }
  if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
    filePath = path.join(STATIC_DIR, 'index.html')
  }
  if (!existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Web build not found. Run `pnpm build:web` first.')
    return
  }

  const ext = path.extname(filePath).toLowerCase()
  const contentType = MIME_TYPES[ext] || 'application/octet-stream'
  const rel = path.relative(STATIC_DIR, filePath).replace(/\\/g, '/')
  const cacheControl =
    rel === 'index.html' || rel === 'sw.js'
      ? 'no-cache'
      : rel.startsWith('assets/')
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=3600'

  const content = readFileSync(filePath)
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
    'Content-Length': content.byteLength,
  })
  if (req.method === 'HEAD') res.end()
  else res.end(content)
}

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
  if (url.pathname.startsWith('/api/sync')) {
    void handleApi(req, res, url.pathname)
    return
  }
  serveStatic(req, res, url.pathname)
})

server.listen(PORT, HOST, () => {
  console.log(
    `[lemon-server] Serving ${STATIC_DIR} on http://${HOST}:${PORT} (data: ${DATA_FILE}, auth: ${SYNC_PASSWORD ? 'enabled' : 'disabled'})`,
  )
})
