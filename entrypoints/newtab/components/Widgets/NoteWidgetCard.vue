<script setup lang="ts">
import { useTranslation } from 'i18next-vue'
import AddRound from '~icons/ic/round-add'
import ListRound from '~icons/ic/round-format-list-bulleted'
import PushPinRound from '~icons/ic/round-push-pin'
import StickyNote2Round from '~icons/ic/round-sticky-note-2'

import { createRandomId } from '@/shared/id'
import {
  getNoteTitle,
  listNotes,
  NoteSaveError,
  noteStorage,
  saveNote,
  type NoteRecord,
} from '@/shared/notes'

import { showMessage } from '@newtab/shared/feedback'

import WidgetCardShell, { type WidgetCardMode } from './WidgetCardShell.vue'

withDefaults(defineProps<{ mode?: WidgetCardMode }>(), { mode: 'desktop' })

const emit = defineEmits<{
  dragStart: [event: PointerEvent]
  collapse: []
  close: []
  back: []
  openFull: []
}>()

const { t } = useTranslation()

const notes = ref<NoteRecord[]>([])
const activeNoteId = ref<string | null>(null)
const viewMode = ref<'editor' | 'list'>('editor')
const draftTitle = ref('')
const draftMarkdown = ref('')
const loadedNote = ref<NoteRecord | null>(null)
let saveTimer: ReturnType<typeof setTimeout> | undefined
let dirty = false
let unwatch: (() => void) | null = null

const activeNote = computed(() =>
  activeNoteId.value ? (notes.value.find((note) => note.id === activeNoteId.value) ?? null) : null,
)

function syncDraftFromNote(note: NoteRecord | null) {
  loadedNote.value = note ? { ...note } : null
  draftTitle.value = note?.title ?? ''
  draftMarkdown.value = note?.markdown ?? ''
  dirty = false
}

async function reloadNotes(keepSelection = true) {
  const list = await listNotes()
  notes.value = list
  const nextId =
    keepSelection && activeNoteId.value && list.some((item) => item.id === activeNoteId.value)
      ? activeNoteId.value
      : (list[0]?.id ?? null)
  activeNoteId.value = nextId
  const target = nextId ? (list.find((item) => item.id === nextId) ?? null) : null
  if (!dirty || !target || target.id !== loadedNote.value?.id) {
    syncDraftFromNote(target)
  }
}

async function flushSave() {
  if (saveTimer !== undefined) {
    clearTimeout(saveTimer)
    saveTimer = undefined
  }
  if (!dirty || !loadedNote.value) return
  const before = loadedNote.value
  const payload: NoteRecord = {
    ...before,
    title: draftTitle.value,
    markdown: draftMarkdown.value,
  }
  dirty = false
  try {
    const saved = await saveNote(payload, before)
    loadedNote.value = saved
    const index = notes.value.findIndex((item) => item.id === saved.id)
    if (index >= 0) notes.value.splice(index, 1, saved)
  } catch (error) {
    if (error instanceof NoteSaveError && (error.code === 'conflict' || error.code === 'deleted')) {
      await reloadNotes(true)
      return
    }
    dirty = true
    void showMessage.error(t('note.saveFailed'))
  }
}

function scheduleSave() {
  dirty = true
  if (saveTimer !== undefined) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = undefined
    void flushSave()
  }, 500)
}

async function handleCreateNote() {
  await flushSave()
  const now = new Date().toISOString()
  const created: NoteRecord = {
    id: createRandomId(),
    markdown: '',
    createdAt: now,
    updatedAt: now,
  }
  try {
    const saved = await saveNote(created)
    notes.value = [saved, ...notes.value]
    activeNoteId.value = saved.id
    syncDraftFromNote(saved)
    viewMode.value = 'editor'
  } catch {
    void showMessage.error(t('note.saveFailed'))
  }
}

async function selectNote(id: string) {
  await flushSave()
  activeNoteId.value = id
  const target = notes.value.find((item) => item.id === id) ?? null
  syncDraftFromNote(target)
  viewMode.value = 'editor'
}

async function toggleViewMode() {
  if (viewMode.value === 'editor') {
    await flushSave()
    viewMode.value = 'list'
  } else {
    viewMode.value = 'editor'
  }
}

function noteDisplayTitle(note: NoteRecord) {
  return getNoteTitle(note) || t('note.untitled')
}

function notePreviewText(note: NoteRecord) {
  const lines = note.markdown
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const title = note.title?.trim()
  const body = title ? lines[0] : (lines[1] ?? lines[0])
  return body ? body.slice(0, 48) : t('note.emptyContent')
}

onMounted(() => {
  void reloadNotes(false)
  unwatch = noteStorage.watch(() => {
    void reloadNotes(true)
  })
})

onBeforeUnmount(() => {
  unwatch?.()
  unwatch = null
  void flushSave()
})
</script>

<template>
  <widget-card-shell
    :mode="mode"
    :title="t('builtinApps.note')"
    @drag-start="emit('dragStart', $event)"
    @collapse="emit('collapse')"
    @close="emit('close')"
    @back="emit('back')"
    @open-full="emit('openFull')"
  >
    <template #icon><sticky-note-2-round /></template>
    <template #meta>
      <span class="lemon-widget-badge">{{ notes.length }}</span>
    </template>
    <template #header-actions>
      <button
        v-if="notes.length > 0"
        type="button"
        class="lemon-widget-text-btn"
        :aria-label="
          viewMode === 'editor' ? t('widgets.note.showList') : t('widgets.note.showEditor')
        "
        @click="toggleViewMode"
      >
        <el-icon :size="13"><list-round /></el-icon>
      </button>
      <button
        type="button"
        class="lemon-widget-text-btn"
        :aria-label="t('note.new')"
        @click="handleCreateNote"
      >
        <el-icon :size="13"><add-round /></el-icon>
      </button>
    </template>

    <div v-if="notes.length === 0" class="lemon-note-empty">
      <span>{{ t('widgets.note.empty') }}</span>
      <button type="button" class="lemon-note-empty-btn" @click="handleCreateNote">
        {{ t('note.new') }}
      </button>
    </div>

    <div v-else-if="viewMode === 'list'" class="lemon-note-list">
      <button
        v-for="item in notes"
        :key="item.id"
        type="button"
        class="lemon-note-row"
        :class="{ 'lemon-note-row--active': item.id === activeNoteId }"
        @click="selectNote(item.id)"
      >
        <div class="lemon-note-row-title">
          <el-icon v-if="item.pinned" :size="12" class="lemon-note-pin-icon">
            <push-pin-round />
          </el-icon>
          <span>{{ noteDisplayTitle(item) }}</span>
        </div>
        <div class="lemon-note-row-preview">{{ notePreviewText(item) }}</div>
      </button>
    </div>

    <div v-else-if="activeNote" class="lemon-note-editor">
      <input
        v-model="draftTitle"
        type="text"
        class="lemon-note-title-input"
        :placeholder="t('note.untitled')"
        :aria-label="t('note.untitled')"
        @input="scheduleSave"
        @blur="flushSave"
      />
      <textarea
        v-model="draftMarkdown"
        class="lemon-note-textarea"
        :placeholder="t('widgets.note.placeholder')"
        :aria-label="t('builtinApps.note')"
        @input="scheduleSave"
        @blur="flushSave"
      />
    </div>
  </widget-card-shell>
</template>
