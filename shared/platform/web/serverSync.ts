import { getLocalValues, setLocalValues, subscribeLocalStorageChanges } from './storage'

const SYNC_STATUS_URL = '/api/sync/status'
const SYNC_DATA_URL = '/api/sync'
const LAST_VERSION_KEY = 'lemon-server-sync-version'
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

let serverSyncAvailable = false
let authRequired = false
let applyingFromServer = false
let pushTimer: ReturnType<typeof setTimeout> | undefined
let hooksAttached = false
let pullInFlight: Promise<boolean> | null = null

function getStoredPassword(): string {
  try {
    return localStorage.getItem(PASSWORD_KEY) ?? ''
  } catch {
    return ''
  }
}

function setStoredPassword(value: string): void {
  try {
    if (value) localStorage.setItem(PASSWORD_KEY, value)
    else localStorage.removeItem(PASSWORD_KEY)
  } catch {
    // 忽略存储受限。
  }
}

function getLastSyncedVersion(): number {
  try {
    const raw = Number(localStorage.getItem(LAST_VERSION_KEY) ?? '0')
    return Number.isInteger(raw) && raw > 0 ? raw : 0
  } catch {
    return 0
  }
}

function setLastSyncedVersion(version: number): void {
  try {
    localStorage.setItem(LAST_VERSION_KEY, String(version))
  } catch {
    // 忽略存储受限。
  }
}

function buildAuthHeaders(): Record<string, string> {
  const password = getStoredPassword()
  return password ? { Authorization: `Bearer ${password}` } : {}
}

function ensurePassword(): boolean {
  if (!authRequired || getStoredPassword()) return true
  if (typeof window === 'undefined') return false
  const input = window.prompt('请输入服务器同步密码')
  if (!input) return false
  setStoredPassword(input.trim())
  return true
}

async function fetchStatus(): Promise<SyncStatusResponse | null> {
  try {
    const response = await fetch(SYNC_STATUS_URL, { cache: 'no-store' })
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

async function pullFromServer(): Promise<boolean> {
  if (!serverSyncAvailable) return false
  if (pullInFlight) return pullInFlight
  pullInFlight = (async () => {
    const status = await fetchStatus()
    if (!status) return false
    authRequired = status.authRequired
    if (!status.hasData) return false
    if (status.version <= getLastSyncedVersion()) return false
    if (!ensurePassword()) return false
    const response = await fetch(SYNC_DATA_URL, {
      cache: 'no-store',
      headers: buildAuthHeaders(),
    })
    if (response.status === 401) {
      setStoredPassword('')
      return false
    }
    if (!response.ok) return false
    const payload = (await response.json()) as Partial<SyncDataResponse>
    if (!payload.ok || !payload.data || typeof payload.data !== 'object') return false
    const filtered: Record<string, unknown> = {}
    for (const key of SYNC_KEYS) {
      if (Object.hasOwn(payload.data, key) && payload.data[key] !== undefined) {
        filtered[key] = payload.data[key]
      }
    }
    applyingFromServer = true
    try {
      if (Object.keys(filtered).length > 0) {
        await setLocalValues(filtered)
      }
      if (typeof payload.version === 'number') {
        setLastSyncedVersion(payload.version)
      }
      return true
    } finally {
      applyingFromServer = false
    }
  })()
    .catch((error) => {
      console.warn('[server-sync] Pull failed:', error)
      return false
    })
    .finally(() => {
      pullInFlight = null
    })
  return pullInFlight
}

export async function pushToServerNow(): Promise<boolean> {
  if (!serverSyncAvailable || applyingFromServer) return false
  if (!ensurePassword()) return false
  try {
    const data = await getLocalValues([...SYNC_KEYS])
    const response = await fetch(SYNC_DATA_URL, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...buildAuthHeaders(),
      },
      body: JSON.stringify({ data }),
    })
    if (response.status === 401) {
      setStoredPassword('')
      return false
    }
    if (!response.ok) return false
    const result = (await response.json()) as { ok?: boolean; version?: number }
    if (result.ok && typeof result.version === 'number') {
      setLastSyncedVersion(result.version)
      return true
    }
    return false
  } catch (error) {
    console.warn('[server-sync] Push failed:', error)
    return false
  }
}

export function scheduleWebServerPush(): void {
  if (!serverSyncAvailable || applyingFromServer) return
  if (pushTimer !== undefined) clearTimeout(pushTimer)
  pushTimer = setTimeout(() => {
    pushTimer = undefined
    void pushToServerNow()
  }, PUSH_DEBOUNCE_MS)
}

function attachHooks(): void {
  if (hooksAttached || typeof window === 'undefined') return
  hooksAttached = true
  subscribeLocalStorageChanges((keys) => {
    if (applyingFromServer) return
    if (keys.some((key) => SYNC_KEY_SET.has(key))) {
      scheduleWebServerPush()
    }
  })
  window.addEventListener('online', () => {
    void pullFromServer()
  })
  window.addEventListener('focus', () => {
    void pullFromServer()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void pullFromServer()
  })
}

/**
 * 自动探测同源 `/api/sync/status`：
 * - 若部署在内置同步服务上：启动时以云端（服务器）为准拉取最新数据，并在本地变更后防抖自动上传。
 * - 若部署在纯静态空间上：静默跳过，保持原有行为不变。
 */
export async function initWebServerSync(): Promise<boolean> {
  if (typeof window === 'undefined') return false
  const status = await fetchStatus()
  if (!status) return false
  serverSyncAvailable = true
  authRequired = status.authRequired
  attachHooks()
  if (status.hasData) {
    if (status.version !== getLastSyncedVersion()) {
      await pullFromServer()
    }
    return true
  }
  const local = await getLocalValues(['quickLinks', 'notes', 'settings'])
  if (local.quickLinks || local.notes || local.settings) {
    await pushToServerNow()
  }
  return true
}
