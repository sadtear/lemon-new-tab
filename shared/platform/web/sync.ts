import { getDB } from '@/shared/storage/idb'
import { createSyncConflictDetails } from '@/shared/webdavSync/conflictDetails'
import { SyncCoordinator } from '@/shared/webdavSync/coordinator'
import {
  getOrCreateSyncState,
  getStoredConflict,
  hasPendingApply,
  normalizeLocalSyncState,
  patchSyncState,
  webDavSyncConfigStorage,
  webDavSyncStateStorage,
} from '@/shared/webdavSync/localState'
import type { WebDavSyncMessage } from '@/shared/webdavSync/messages'
import type { LocalSyncStateV1, SyncScopePreferences } from '@/shared/webdavSync/types'

import type {
  PlatformLocalSyncState,
  PlatformSyncPendingApply,
  SyncApplyResumeCheck,
  SyncNotificationCategory,
} from '../types'

import { initWebServerSync, scheduleWebServerPush } from '@/shared/serverSync'
import { finalizeBulkStorageReplace, runBulkStorageReplace } from './storage'

const PENDING_APPLY_KEY = 'pending-apply-v1'
const PENDING_IMPORT_FLAG_KEY = 'lemon-pending-import'

let periodicTimer: ReturnType<typeof setInterval> | undefined
let periodicIntervalMs = 0
let onlineListenerAttached = false
let stateWatcherAttached = false

const coordinator = new SyncCoordinator({
  isConfigured: async (trigger) => {
    const config = await webDavSyncConfigStorage.getValue()
    if (!config) return false
    const state = await getOrCreateSyncState()
    return Boolean(
      state.configured &&
      state.enabled &&
      Object.values(state.scope).some(Boolean) &&
      (config.rememberPassword || trigger === 'manual'),
    )
  },
  synchronize: async () => {
    const { synchronizeBrowser } = await import('@/shared/webdavSync/browserSync')
    await runBulkStorageReplace(() => synchronizeBrowser())
  },
})

function updatePeriodicTimer(state?: LocalSyncStateV1): void {
  const apply = (current: LocalSyncStateV1) => {
    const minutes = current.autoSyncIntervalMinutes ?? 0
    const nextMs =
      current.configured &&
      current.enabled &&
      Object.values(current.scope).some(Boolean) &&
      minutes >= 1
        ? minutes * 60_000
        : 0
    if (nextMs === periodicIntervalMs) return
    if (periodicTimer !== undefined) {
      clearInterval(periodicTimer)
      periodicTimer = undefined
    }
    periodicIntervalMs = nextMs
    if (nextMs > 0) {
      periodicTimer = setInterval(() => {
        void coordinator.trigger('natural')
      }, nextMs)
    }
  }
  if (state) {
    apply(state)
    return
  }
  void getOrCreateSyncState()
    .then(apply)
    .catch(() => undefined)
}

function ensureRuntimeHooks(): void {
  if (typeof window === 'undefined') return
  if (!onlineListenerAttached) {
    onlineListenerAttached = true
    window.addEventListener('online', () => {
      void coordinator.trigger('online')
    })
  }
  if (!stateWatcherAttached) {
    stateWatcherAttached = true
    webDavSyncStateStorage.watch((value) => {
      updatePeriodicTimer(normalizeLocalSyncState(value))
    })
  }
}

export async function sendWebDavSyncMessage<T>(message: WebDavSyncMessage): Promise<T> {
  ensureRuntimeHooks()
  const handle = async (): Promise<unknown> => {
    switch (message.type) {
      case 'webdav-sync:data-changed':
        notifySyncDataChanged()
        return undefined
      case 'webdav-sync:get-state':
        return getOrCreateSyncState()
      case 'webdav-sync:preview-connection': {
        const { previewBrowserWebDavSetup } = await import('@/shared/webdavSync/browserSetup')
        return previewBrowserWebDavSetup(message.input)
      }
      case 'webdav-sync:connect': {
        const { connectBrowserWebDav } = await import('@/shared/webdavSync/browserSetup')
        return coordinator.runExclusive(() => connectBrowserWebDav(message.input, message.expected))
      }
      case 'webdav-sync:disconnect': {
        const { disconnectBrowserWebDav } = await import('@/shared/webdavSync/browserManagement')
        return coordinator.runExclusive(() =>
          disconnectBrowserWebDav({
            deleteRemote: message.deleteRemote,
            confirmationText: message.confirmationText,
            deleteDirectory: message.deleteDirectory,
          }),
        )
      }
      case 'webdav-sync:get-conflict': {
        const stored = await getStoredConflict()
        return stored ? createSyncConflictDetails(stored) : null
      }
      case 'webdav-sync:list-history': {
        const { listBrowserSyncHistory } = await import('@/shared/webdavSync/browserManagement')
        return coordinator.runExclusive(listBrowserSyncHistory, false)
      }
      case 'webdav-sync:preview-history': {
        const { previewBrowserSyncHistory } = await import('@/shared/webdavSync/browserManagement')
        return coordinator.runExclusive(() => previewBrowserSyncHistory(message.revisionId), false)
      }
      case 'webdav-sync:list-devices': {
        const { listBrowserSyncDevices } = await import('@/shared/webdavSync/browserManagement')
        return coordinator.runExclusive(listBrowserSyncDevices, false)
      }
      case 'webdav-sync:inspect-storage': {
        const { inspectBrowserSyncStorage } = await import('@/shared/webdavSync/browserManagement')
        return coordinator.runExclusive(inspectBrowserSyncStorage, false)
      }
      case 'webdav-sync:cleanup-orphans': {
        const { cleanupBrowserSyncOrphans } = await import('@/shared/webdavSync/browserManagement')
        return coordinator.runExclusive(() => cleanupBrowserSyncOrphans(message.paths))
      }
      case 'webdav-sync:remove-remote-wallpapers': {
        const { removeBrowserRemoteWallpapers } =
          await import('@/shared/webdavSync/browserManagement')
        return coordinator.runExclusive(removeBrowserRemoteWallpapers)
      }
      case 'webdav-sync:inspect-corruption': {
        const { inspectBrowserSyncCorruption } =
          await import('@/shared/webdavSync/browserManagement')
        return coordinator.runExclusive(inspectBrowserSyncCorruption, false)
      }
      case 'webdav-sync:download-corruption': {
        const { downloadBrowserCorruptedPayload } =
          await import('@/shared/webdavSync/browserManagement')
        return coordinator.runExclusive(
          () =>
            downloadBrowserCorruptedPayload({
              revisionId: message.revisionId,
              actualPayloadHash: message.actualPayloadHash,
            }),
          false,
        )
      }
      case 'webdav-sync:delete-corruption': {
        const { deleteBrowserCorruptedRevision } =
          await import('@/shared/webdavSync/browserManagement')
        return coordinator.runExclusive(() =>
          deleteBrowserCorruptedRevision({
            revisionId: message.revisionId,
            actualPayloadHash: message.actualPayloadHash,
          }),
        )
      }
      case 'webdav-sync:resume-apply': {
        if (!(await hasPendingApply())) return undefined
        const { resumePendingBrowserApply } = await import('@/shared/webdavSync/browserData')
        await coordinator.runExclusive(async () => {
          try {
            await resumePendingBrowserApply()
          } catch (error) {
            const { recordSyncFailure } = await import('@/shared/webdavSync/browserSync')
            await recordSyncFailure(error)
          }
        })
        return undefined
      }
      case 'webdav-sync:unlock-encryption': {
        const { unlockBrowserEncryption } = await import('@/shared/webdavSync/browserSetup')
        const state = await coordinator.runExclusive(() =>
          unlockBrowserEncryption(message.password),
        )
        await coordinator.trigger('manual')
        return state
      }
      case 'webdav-sync:resolve-conflict': {
        const { resolveBrowserSyncConflict } = await import('@/shared/webdavSync/browserSync')
        return coordinator.runExclusive(() => resolveBrowserSyncConflict(message.resolutions))
      }
      case 'webdav-sync:restore-history': {
        const { restoreBrowserSyncHistory } = await import('@/shared/webdavSync/browserManagement')
        return coordinator.runExclusive(() =>
          restoreBrowserSyncHistory(message.revisionId, message.expected),
        )
      }
      case 'webdav-sync:repair-corruption': {
        const { repairBrowserSyncCorruption } =
          await import('@/shared/webdavSync/browserManagement')
        return coordinator.runExclusive(() => repairBrowserSyncCorruption(message))
      }
      case 'webdav-sync:update-preferences': {
        const { updateBrowserSyncPreferences } =
          await import('@/shared/webdavSync/browserManagement')
        return coordinator.runExclusive(
          () =>
            updateBrowserSyncPreferences({
              enabled: message.enabled,
              scope: message.scope,
              autoSyncIntervalMinutes: message.autoSyncIntervalMinutes,
              conflictPolicy: message.conflictPolicy,
            }),
          message.conflictPolicy === 'prefer-remote',
        )
      }
      case 'webdav-sync:update-credentials': {
        const { updateBrowserWebDavCredentials } =
          await import('@/shared/webdavSync/browserManagement')
        return coordinator.runExclusive(() => updateBrowserWebDavCredentials(message))
      }
      case 'webdav-sync:immediate': {
        const state = await getOrCreateSyncState()
        if (state.pauseReason === 'storage-full') {
          await patchSyncState({ paused: false, pauseReason: undefined })
        }
        await coordinator.trigger('manual')
        return getOrCreateSyncState()
      }
      case 'webdav-sync:online':
        await coordinator.trigger('online')
        return getOrCreateSyncState()
      case 'webdav-sync:natural':
        await coordinator.trigger('natural')
        return getOrCreateSyncState()
      default: {
        const _exhaustive: never = message
        return _exhaustive
      }
    }
  }
  return (await handle()) as T
}

/** 网页端启动前恢复被中断的本地导入，并按需触发后台 WebDAV 同步。 */
export async function prepareStartupSync(): Promise<void> {
  ensureRuntimeHooks()
  let hasImportFlag = false
  try {
    hasImportFlag =
      typeof localStorage !== 'undefined' && localStorage.getItem(PENDING_IMPORT_FLAG_KEY) === '1'
  } catch {
    hasImportFlag = true
  }
  if (hasImportFlag) {
    try {
      const db = await getDB()
      const pendingKey = await db.getKey('webdavSync', PENDING_APPLY_KEY)
      if (!pendingKey) {
        try {
          if (typeof localStorage !== 'undefined') localStorage.removeItem(PENDING_IMPORT_FLAG_KEY)
        } catch {
          // 忽略清理失败。
        }
      } else {
        const { resumePendingBrowserApply } = await import('@/shared/webdavSync/browserData')
        await runBulkStorageReplace(() =>
          resumePendingBrowserApply(() => finalizeBulkStorageReplace({ suspendCurrentTab: false })),
        )
      }
    } catch (error) {
      console.error('[web-import] Failed to resume pending local import:', error)
    }
  }
  updatePeriodicTimer()
  await initWebServerSync()
  void coordinator.trigger('startup')
}

export function notifySyncDataChanged(): void {
  ensureRuntimeHooks()
  scheduleWebServerPush()
  void getOrCreateSyncState()
    .then((state) => {
      if (
        state.configured &&
        state.enabled &&
        state.pending?.phase !== 'applying-local' &&
        Object.values(state.scope).some(Boolean)
      ) {
        coordinator.dataChanged()
      }
    })
    .catch(() => undefined)
}

export async function getPlatformSyncState(): Promise<PlatformLocalSyncState | null> {
  return getOrCreateSyncState()
}

export async function disconnectPlatformSync(
  deleteRemote: boolean,
  confirmationText?: string,
  deleteDirectory = false,
): Promise<void> {
  const { disconnectBrowserWebDav } = await import('@/shared/webdavSync/browserManagement')
  await coordinator.runExclusive(() =>
    disconnectBrowserWebDav({ deleteRemote, confirmationText, deleteDirectory }),
  )
}

export async function shouldIncludeSyncWallpapersInNoteCheck(): Promise<boolean> {
  const state = normalizeLocalSyncState(await webDavSyncStateStorage.getValue())
  return Boolean(state.configured && state.scope.wallpapers)
}

export async function recordAppliedSyncSnapshotIfPending(
  pending: PlatformSyncPendingApply,
): Promise<void> {
  const { setAppliedSyncSnapshot } = await import('@/shared/webdavSync/localState')
  if ((await getOrCreateSyncState()).pending?.operationId === pending.operationId) {
    await setAppliedSyncSnapshot({
      operationId: pending.operationId,
      revisionId: pending.revisionId,
      snapshot: pending.snapshot,
    })
  }
}

export async function checkRemoteSyncApplyResumable(
  scope: SyncScopePreferences,
): Promise<SyncApplyResumeCheck> {
  const { jsonEquals } = await import('@/shared/json')
  const state = await getOrCreateSyncState()
  if (!state.configured || !state.enabled) return { action: 'skip' }
  if (!jsonEquals(state.scope, scope)) return { action: 'discard' }
  return { action: 'resume' }
}

export async function isSyncApplyingLocal(): Promise<boolean> {
  const state = normalizeLocalSyncState(await webDavSyncStateStorage.getValue())
  return state.pending?.phase === 'applying-local'
}

export function watchSyncApplyingLocal(onChange: (applying: boolean) => void): () => void {
  return webDavSyncStateStorage.watch((value) => {
    const state = normalizeLocalSyncState(value)
    onChange(state.pending?.phase === 'applying-local')
  })
}

export async function getSyncNotificationCategory(): Promise<SyncNotificationCategory | undefined> {
  const state = normalizeLocalSyncState(await webDavSyncStateStorage.getValue())
  if (!state.configured) return undefined
  if (state.pauseReason === 'conflict') return 'conflict'
  if (state.pauseReason === 'corrupted-remote') return 'corrupted'
  if (state.lastError?.category === 'server') return 'server'
  return undefined
}

export function subscribeSyncNotificationChanges(onChange: () => void): () => void {
  return webDavSyncStateStorage.watch(() => onChange())
}

export async function getLocalWebDavSyncState(): Promise<PlatformLocalSyncState> {
  return normalizeLocalSyncState(await webDavSyncStateStorage.getValue())
}

export function watchLocalWebDavSyncState(
  onChange: (state: PlatformLocalSyncState) => void,
): () => void {
  return webDavSyncStateStorage.watch((value) => {
    onChange(normalizeLocalSyncState(value))
  })
}
