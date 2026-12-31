<script setup lang="ts">
import { useTranslation } from 'i18next-vue'
import CloudDoneRound from '~icons/ic/round-cloud-done'
import CloudDownloadRound from '~icons/ic/round-cloud-download'
import CloudOffRound from '~icons/ic/round-cloud-off'
import CloudUploadRound from '~icons/ic/round-cloud-upload'
import LockRound from '~icons/ic/round-lock'
import RefreshRound from '~icons/ic/round-refresh'

import { IS_WEB } from '@/shared/platform/capabilities'
import {
  disableServerSync,
  enableServerSync,
  getServerSyncUiState,
  normalizeServerUrl,
  pullServerSyncNow,
  pushServerSyncNow,
  setStoredServerUrl,
  type ServerSyncUiState,
} from '@/shared/serverSync'

const { t } = useTranslation('webdav')

const loading = ref(true)
const working = ref(false)
const passwordDialogVisible = ref(false)
const passwordInput = ref('')
const serverUrlInput = ref('')
const state = ref<ServerSyncUiState>({
  available: false,
  enabled: false,
  serverUrl: '',
  authRequired: false,
  hasPassword: false,
  hasData: false,
  version: 0,
  updatedAt: null,
  lastSyncedAt: null,
})

const needsServerUrl = computed(() => !IS_WEB && !state.value.serverUrl)

const statusTag = computed(() => {
  if (needsServerUrl.value) return { label: t('serverSync.status.unconfigured'), type: 'info' as const }
  if (!state.value.available) return { label: t('serverSync.status.unavailable'), type: 'info' as const }
  if (!state.value.enabled) return { label: t('serverSync.status.disabled'), type: 'info' as const }
  return { label: t('serverSync.status.enabled'), type: 'success' as const }
})

const formattedLastSynced = computed(() =>
  state.value.lastSyncedAt
    ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
        new Date(state.value.lastSyncedAt),
      )
    : t('never'),
)

const formattedCloudUpdated = computed(() =>
  state.value.updatedAt
    ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
        new Date(state.value.updatedAt),
      )
    : t('never'),
)

async function refresh(overrideUrl?: string) {
  loading.value = true
  try {
    state.value = await getServerSyncUiState(overrideUrl)
    serverUrlInput.value = state.value.serverUrl
  } finally {
    loading.value = false
  }
}

async function doEnable(password?: string, overrideUrl?: string) {
  working.value = true
  try {
    const result = await enableServerSync(password, overrideUrl)
    state.value = result.state
    serverUrlInput.value = result.state.serverUrl
    if (result.ok) {
      passwordDialogVisible.value = false
      passwordInput.value = ''
      ElMessage.success(t('serverSync.messages.enabled'))
      location.reload()
      return
    }
    if (result.error === 'unauthorized') {
      passwordDialogVisible.value = true
      if (password !== undefined) {
        ElMessage.error(t('serverSync.messages.wrongPassword'))
      }
      return
    }
    if (result.error === 'unavailable') {
      ElMessage.error(t('serverSync.messages.unavailable'))
      return
    }
    ElMessage.error(t('serverSync.messages.failed'))
  } finally {
    working.value = false
  }
}

async function connectWithServerUrl() {
  const normalized = normalizeServerUrl(serverUrlInput.value)
  if (!normalized) {
    ElMessage.warning(t('serverSync.serverUrlRequired'))
    return
  }
  setStoredServerUrl(normalized)
  await doEnable(undefined, normalized)
}

function handleToggle(value: boolean | string | number) {
  const next = Boolean(value)
  if (!next) {
    disableServerSync()
    void refresh()
    ElMessage.info(t('serverSync.messages.disabled'))
    return
  }
  if (!IS_WEB) {
    const normalized = normalizeServerUrl(serverUrlInput.value)
    if (!normalized) {
      ElMessage.warning(t('serverSync.serverUrlRequired'))
      return
    }
    setStoredServerUrl(normalized)
    void doEnable(undefined, normalized)
    return
  }
  if (!state.value.available) {
    ElMessage.warning(t('serverSync.messages.unavailable'))
    return
  }
  if (state.value.authRequired && !state.value.hasPassword) {
    passwordInput.value = ''
    passwordDialogVisible.value = true
    return
  }
  void doEnable()
}

async function handlePull() {
  working.value = true
  try {
    const result = await pullServerSyncNow()
    state.value = result.state
    if (result.ok) {
      ElMessage.success(t('serverSync.messages.pulled'))
      location.reload()
    } else if (result.error === 'unauthorized') {
      passwordDialogVisible.value = true
      ElMessage.error(t('serverSync.messages.wrongPassword'))
    } else {
      ElMessage.error(t('serverSync.messages.failed'))
    }
  } finally {
    working.value = false
  }
}

async function handlePush() {
  working.value = true
  try {
    const result = await pushServerSyncNow()
    state.value = result.state
    if (result.ok) {
      ElMessage.success(t('serverSync.messages.pushed'))
    } else if (result.error === 'unauthorized') {
      passwordDialogVisible.value = true
      ElMessage.error(t('serverSync.messages.wrongPassword'))
    } else {
      ElMessage.error(t('serverSync.messages.failed'))
    }
  } finally {
    working.value = false
  }
}

function submitPassword() {
  if (!passwordInput.value.trim()) {
    ElMessage.warning(t('serverSync.passwordRequired'))
    return
  }
  void doEnable(passwordInput.value.trim(), IS_WEB ? undefined : serverUrlInput.value)
}

onMounted(() => void refresh())
</script>

<template>
  <section
    v-loading="loading"
    data-setting-id="webdav.serverSync"
    class="sync-status-card settings-section--wide"
  >
    <component :is="state.enabled ? CloudDoneRound : CloudOffRound" class="sync-status-card__icon" />
    <div class="sync-status-card__body">
      <div
        class="sync-status-card__heading"
        style="display: flex; flex-wrap: wrap; gap: 6px; align-items: center"
      >
        <div>{{ t('serverSync.title') }}</div>
        <el-tag :type="statusTag.type" size="small" effect="light">
          {{ statusTag.label }}
        </el-tag>
        <el-tag v-if="state.authRequired" size="small" effect="plain">
          <el-icon><lock-round /></el-icon>
          {{ t('serverSync.passwordProtected') }}
        </el-tag>
      </div>
      <p>{{ t('serverSync.description') }}</p>
      <div v-if="!IS_WEB" style="display: flex; gap: 8px; align-items: center; margin-top: 6px">
        <el-input
          v-model="serverUrlInput"
          size="small"
          style="max-width: 280px"
          :placeholder="t('serverSync.serverUrlPlaceholder')"
          @keydown.enter.prevent="connectWithServerUrl"
        />
        <el-button
          v-if="!state.enabled"
          size="small"
          type="primary"
          :loading="working"
          @click="connectWithServerUrl"
        >
          {{ t('serverSync.connect') }}
        </el-button>
      </div>
      <p v-if="state.available">
        {{
          t('serverSync.meta', {
            version: state.version,
            cloudTime: formattedCloudUpdated,
            localTime: formattedLastSynced,
          })
        }}
      </p>
      <p v-else-if="IS_WEB">{{ t('serverSync.unavailableHint') }}</p>
    </div>
    <div class="sync-status-card__actions">
      <el-button
        :icon="RefreshRound"
        circle
        :aria-label="t('refresh')"
        :disabled="working"
        @click="refresh(IS_WEB ? undefined : serverUrlInput)"
      />
      <el-switch
        :model-value="state.enabled"
        :loading="working"
        :disabled="IS_WEB && !state.available"
        @change="handleToggle"
      />
      <template v-if="state.enabled">
        <el-button size="small" :icon="CloudDownloadRound" :loading="working" @click="handlePull">
          {{ t('serverSync.pullNow') }}
        </el-button>
        <el-button
          size="small"
          type="primary"
          :icon="CloudUploadRound"
          :loading="working"
          @click="handlePush"
        >
          {{ t('serverSync.pushNow') }}
        </el-button>
        <el-button
          v-if="state.authRequired"
          size="small"
          :icon="LockRound"
          @click="
            passwordInput = '';
            passwordDialogVisible = true
          "
        >
          {{ t('serverSync.changePassword') }}
        </el-button>
      </template>
    </div>

    <el-dialog
      v-model="passwordDialogVisible"
      :title="t('serverSync.passwordDialogTitle')"
      width="min(420px, 92vw)"
      append-to-body
      @closed="passwordInput = ''"
    >
      <el-form label-position="top" @submit.prevent="submitPassword">
        <el-form-item :label="t('serverSync.passwordLabel')">
          <el-input
            v-model="passwordInput"
            type="password"
            show-password
            autofocus
            :placeholder="t('serverSync.passwordPlaceholder')"
            @keydown.enter.prevent="submitPassword"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="passwordDialogVisible = false">{{ t('serverSync.cancel') }}</el-button>
        <el-button type="primary" :loading="working" @click="submitPassword">
          {{ t('serverSync.verifyAndEnable') }}
        </el-button>
      </template>
    </el-dialog>
  </section>
</template>
