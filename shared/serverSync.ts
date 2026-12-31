import { getLocalValues, setLocalValues, subscribeLocalStorageChanges } from '@platform/storage'

import { IS_WEB } from './platform/capabilities'

const SYNC_STATUS_PATH = '/api/sync/status'
const SYNC_DATA_PATH = '/api/sync'
const SERVER_URL_KEY = 'lemon-server-sync-url'
const ENABLED_KEY = 'lemon-server-sync-enabled'
const LAST_VERSION_KEY = 'lemon-server-sync-version'
const LAST_SYNCED_AT_KEY = 'lemon-server-sync-at'
const PASSWORD_KEY = 'lemon-server-sync-password'
const PUSH_DEBOUNCE_MS = 1500

const SYNC_KEYS = [
  'settings',
  'quickLinks',
  'notes',
  'todos',
  'pomodoro',
  'timer',
  'countdowns',
  'widgetLayout',
  'customSearchEngine',
  'uiPreferences',
  'blockedTopStites',
  'monetColors',
] as const

const SYNC_KEY_SET = new Set<string>(SYNC_KEYS)

interface SyncStatusResponse {
  ok: boolean
  hasData: boolean
  updatedAt: string | null
  version: number
  authRequired: boolean
}

interface SyncDataResponse {
  ok: boolean
  updatedAt: string
  version: number
  data: Record<string, unknown>
}

export interface ServerSyncUiState {
  available: boolean
  enabled: boolean
  serverUrl: string
  authRequired: boolean
  hasPassword: boolean
  hasData: boolean
  version: number
  updatedAt: string | null
  lastSyncedAt: string | null
}

let serverSyncAvailable = false
let authRequired = false
let applyingFromServer = false
let suppressPushUntil = 0
let lastAppliedJson = ''
let pushTimer: ReturnType<typeof setTimeout> | undefined
let hooksAttached = false
let pullInFlight: Promise<boolean> | null = null

function cancelPendingPush(): void {
  if (pushTimer !== undefined) {
    clearTimeout(pushTimer)
    pushTimer = undefined
  }
}

function isPushSuppressed(): boolean {
  return applyingFromServer || Date.now() < suppressPushUntil
}

function readStorage(key: string): string {
  try {
    return localStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
  } catch {
    // 忽略存储受限。
  }
}

export function normalizeServerUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return ''
    return parsed.toString().replace(/\/+$/, '')
  } catch {
    return ''
  }
}

export function getStoredServerUrl(): string {
  return readStorage(SERVER_URL_KEY)
}

export function setStoredServerUrl(value: string): void {
  writeStorage(SERVER_URL_KEY, normalizeServerUrl(value))
}

function resolveApiUrl(pathname: string, overrideServerUrl?: string): string | null {
  const rawBase = overrideServerUrl !== undefined ? overrideServerUrl : getStoredServerUrl()
  const base = normalizeServerUrl(rawBase)
  if (!base) {
    // 网页版默认走同源相对路径；扩展版必须显式配置服务器地址。
    return IS_WEB ? pathname : null
  }
  return `${base}${pathname}`
}

export function isServerSyncEnabled(): boolean {
  return readStorage(ENABLED_KEY) === '1'
}

function setServerSyncEnabled(enabled: boolean): void {
  writeStorage(ENABLED_KEY, enabled ? '1' : '')
}

function getStoredPassword(): string {
  return readStorage(PASSWORD_KEY)
}

function setStoredPassword(value: string): void {
  writeStorage(PASSWORD_KEY, value.trim())
}

function getLastSyncedVersion(): number {
  const raw = Number(readStorage(LAST_VERSION_KEY) || '0')
  return Number.isInteger(raw) && raw > 0 ? raw : 0
}

function setLastSyncedMeta(version: number, syncedAt = new Date().toISOString()): void {
  writeStorage(LAST_VERSION_KEY, String(version))
  writeStorage(LAST_SYNCED_AT_KEY, syncedAt)
}

function buildAuthHeaders(overridePassword?: string): Record<string, string> {
  const password = overridePassword !== undefined ? overridePassword.trim() : getStoredPassword()
  return password ? { Authorization: `Bearer ${password}` } : {}
}

async function fetchStatus(overrideServerUrl?: string): Promise<SyncStatusResponse | null> {
  const url = resolveApiUrl(SYNC_STATUS_PATH, overrideServerUrl)
  if (!url) return null
  try {
    const response = await fetch(url, { cache: 'no-store' })
    if (!response.ok) return null
    const contentType = response.headers.get('content-type') || ''
    if (!contentType.includes('application/json')) return null
    const data = (await response.json()) as Partial<SyncStatusResponse>
    if (!data.ok || typeof data.version !== 'number') return null
    return {
      ok: true,
      hasData: Boolean(data.hasData),
      updatedAt: data.updatedAt ?? null,
      version: data.version,
      authRequired: Boolean(data.authRequired),
    }
  } catch {
    return null
  }
}

export async function getServerSyncUiState(overrideServerUrl?: string): Promise<ServerSyncUiState> {
  const serverUrl =
    overrideServerUrl !== undefined
      ? normalizeServerUrl(overrideServerUrl)
      : getStoredServerUrl()
  const status = await fetchStatus(serverUrl)
  serverSyncAvailable = Boolean(status)
  authRequired = Boolean(status?.authRequired)
  return {
    available: serverSyncAvailable,
    enabled: serverSyncAvailable && isServerSyncEnabled(),
    serverUrl,
    authRequired,
    hasPassword: Boolean(getStoredPassword()),
    hasData: Boolean(status?.hasData),
    version: status?.version ?? 0,
    updatedAt: status?.updatedAt ?? null,
    lastSyncedAt: readStorage(LAST_SYNCED_AT_KEY) || null,
  }
}

async function applyPayloadData(data: Record<string, unknown>, version?: number): Promise<void> {
  const filtered: Record<string, unknown> = {}
  for (const key of SYNC_KEYS) {
    if (Object.hasOwn(data, key) && data[key] !== undefined) {
      filtered[key] = data[key]
    }
  }
  cancelPendingPush()
  applyingFromServer = true
  // browser.storage.onChanged 与 IndexedDB queueMicrotask watcher 都在 await 返回之后异步触发，
  // 因此需要冷却窗口防止刚拉下来的云端快照被误判为本地修改再回推覆盖服务器。
  suppressPushUntil = Date.now() + 2500
  try {
    if (Object.keys(filtered).length > 0) {
      await setLocalValues(filtered)
      lastAppliedJson = JSON.stringify(filtered)
    }
    if (typeof version === 'number') {
      setLastSyncedMeta(version)
    }
  } finally {
    applyingFromServer = false
    suppressPushUntil = Date.now() + 2500
  }
}

async function pullFromServer(force = false): Promise<{ ok: boolean; error?: string }> {
  if (!serverSyncAvailable || (!force && !isServerSyncEnabled())) {
    return { ok: false, error: 'disabled' }
  }
  if (pullInFlight) {
    return { ok: await pullInFlight }
  }
  let errorCode: string | undefined
  pullInFlight = (async () => {
    const status = await fetchStatus()
    if (!status) {
      errorCode = 'unavailable'
      return false
    }
    authRequired = status.authRequired
    if (!status.hasData) return true
    if (!force && status.version <= getLastSyncedVersion()) return true
    if (authRequired && !getStoredPassword()) {
      errorCode = 'unauthorized'
      return false
    }
    const url = resolveApiUrl(SYNC_DATA_PATH)
    if (!url) {
      errorCode = 'unavailable'
      return false
    }
    const response = await fetch(url, {
      cache: 'no-store',
      headers: buildAuthHeaders(),
    })
    if (response.status === 401) {
      setStoredPassword('')
      errorCode = 'unauthorized'
      return false
    }
    if (!response.ok) {
      errorCode = 'failed'
      return false
    }
    const payload = (await response.json()) as Partial<SyncDataResponse>
    if (!payload.ok || !payload.data || typeof payload.data !== 'object') {
      errorCode = 'failed'
      return false
    }
    await applyPayloadData(payload.data, payload.version)
    return true
  })()
    .catch((error) => {
      console.warn('[server-sync] Pull failed:', error)
      errorCode = 'failed'
      return false
    })
    .finally(() => {
      pullInFlight = null
    })
  const ok = await pullInFlight
  return ok ? { ok: true } : { ok: false, error: errorCode ?? 'failed' }
}

export async function pushToServerNow(
  force = false,
  overridePassword?: string,
  overrideServerUrl?: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!serverSyncAvailable || (!force && (isPushSuppressed() || !isServerSyncEnabled()))) {
    return { ok: false, error: 'disabled' }
  }
  const url = resolveApiUrl(SYNC_DATA_PATH, overrideServerUrl)
  if (!url) return { ok: false, error: 'unavailable' }
  const password = overridePassword !== undefined ? overridePassword.trim() : getStoredPassword()
  if (authRequired && !password) return { ok: false, error: 'unauthorized' }
  try {
    const data = await getLocalValues([...SYNC_KEYS])
    const serialized = JSON.stringify(data)
    if (!force && serialized === lastAppliedJson) {
      return { ok: true }
    }
    const response = await fetch(url, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...buildAuthHeaders(overridePassword),
      },
      body: JSON.stringify({ data }),
    })
    if (response.status === 401) {
      if (overridePassword === undefined) setStoredPassword('')
      return { ok: false, error: 'unauthorized' }
    }
    if (!response.ok) return { ok: false, error: 'failed' }
    const result = (await response.json()) as { ok?: boolean; version?: number }
    if (result.ok && typeof result.version === 'number') {
      lastAppliedJson = serialized
      setLastSyncedMeta(result.version)
      return { ok: true }
    }
    return { ok: false, error: 'failed' }
  } catch (error) {
    console.warn('[server-sync] Push failed:', error)
    return { ok: false, error: 'failed' }
  }
}

export function scheduleWebServerPush(): void {
  if (!serverSyncAvailable || isPushSuppressed() || !isServerSyncEnabled()) return
  cancelPendingPush()
  pushTimer = setTimeout(() => {
    pushTimer = undefined
    void pushToServerNow()
  }, PUSH_DEBOUNCE_MS)
}

function attachHooks(): void {
  if (hooksAttached || typeof window === 'undefined') return
  hooksAttached = true
  subscribeLocalStorageChanges((keys) => {
    if (isPushSuppressed() || !isServerSyncEnabled()) return
    if (keys.some((key) => SYNC_KEY_SET.has(key))) {
      scheduleWebServerPush()
    }
  })
  window.addEventListener('online', () => {
    if (isServerSyncEnabled()) void pullFromServer()
  })
  window.addEventListener('focus', () => {
    if (isServerSyncEnabled()) void pullFromServer()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isServerSyncEnabled()) {
      void pullFromServer()
    }
  })
}

/**
 * 手动开启服务器同步（网页版默认同源；扩展版需传入服务器地址如 https://lemon.zeroo.vip）：
 * - 服务器有数据时立即以云端为准拉取
 * - 服务器为空时自动上传当前本机数据
 */
export async function enableServerSync(
  password?: string,
  overrideServerUrl?: string,
): Promise<{
  ok: boolean
  error?: 'unauthorized' | 'unavailable' | 'failed'
  state: ServerSyncUiState
}> {
  const targetUrl =
    overrideServerUrl !== undefined
      ? normalizeServerUrl(overrideServerUrl)
      : getStoredServerUrl()
  const status = await fetchStatus(targetUrl)
  if (!status) {
    return { ok: false, error: 'unavailable', state: await getServerSyncUiState(targetUrl) }
  }
  serverSyncAvailable = true
  authRequired = status.authRequired
  const candidate = (password ?? getStoredPassword()).trim()
  if (authRequired && !candidate) {
    if (targetUrl) setStoredServerUrl(targetUrl)
    return { ok: false, error: 'unauthorized', state: await getServerSyncUiState(targetUrl) }
  }

  const dataUrl = resolveApiUrl(SYNC_DATA_PATH, targetUrl)
  if (!dataUrl) {
    return { ok: false, error: 'unavailable', state: await getServerSyncUiState(targetUrl) }
  }

  try {
    const response = await fetch(dataUrl, {
      cache: 'no-store',
      headers: buildAuthHeaders(candidate),
    })
    if (response.status === 401) {
      return { ok: false, error: 'unauthorized', state: await getServerSyncUiState(targetUrl) }
    }
    if (response.status === 404) {
      if (targetUrl) setStoredServerUrl(targetUrl)
      setStoredPassword(candidate)
      setServerSyncEnabled(true)
      attachHooks()
      const pushed = await pushToServerNow(true, candidate, targetUrl)
      if (!pushed.ok) {
        setServerSyncEnabled(false)
        return {
          ok: false,
          error: pushed.error === 'unauthorized' ? 'unauthorized' : 'failed',
          state: await getServerSyncUiState(targetUrl),
        }
      }
      return { ok: true, state: await getServerSyncUiState(targetUrl) }
    }
    if (!response.ok) {
      return { ok: false, error: 'failed', state: await getServerSyncUiState(targetUrl) }
    }
    const payload = (await response.json()) as Partial<SyncDataResponse>
    if (!payload.ok || !payload.data || typeof payload.data !== 'object') {
      return { ok: false, error: 'failed', state: await getServerSyncUiState(targetUrl) }
    }
    if (targetUrl) setStoredServerUrl(targetUrl)
    setStoredPassword(candidate)
    setServerSyncEnabled(true)
    attachHooks()
    await applyPayloadData(payload.data, payload.version)
    return { ok: true, state: await getServerSyncUiState(targetUrl) }
  } catch (error) {
    console.warn('[server-sync] Enable failed:', error)
    return { ok: false, error: 'failed', state: await getServerSyncUiState(targetUrl) }
  }
}

export function disableServerSync(): void {
  if (pushTimer !== undefined) {
    clearTimeout(pushTimer)
    pushTimer = undefined
  }
  setServerSyncEnabled(false)
  setStoredPassword('')
}

export async function pullServerSyncNow(): Promise<{
  ok: boolean
  error?: string
  state: ServerSyncUiState
}> {
  const res = await pullFromServer(true)
  return { ...res, state: await getServerSyncUiState() }
}

export async function pushServerSyncNow(): Promise<{
  ok: boolean
  error?: string
  state: ServerSyncUiState
}> {
  const res = await pushToServerNow(true)
  return { ...res, state: await getServerSyncUiState() }
}

/**
 * 启动探测：仅在用户已手动开启服务器同步时才自动拉取与监听变更。
 */
export async function initWebServerSync(): Promise<boolean> {
  if (typeof window === 'undefined') return false
  const status = await fetchStatus()
  if (!status) return false
  serverSyncAvailable = true
  authRequired = status.authRequired
  attachHooks()
  if (!isServerSyncEnabled()) return true
  if (status.hasData && status.version > getLastSyncedVersion()) {
    await pullFromServer()
  }
  return true
}
