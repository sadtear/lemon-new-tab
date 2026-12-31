import { defineAsyncComponent } from 'vue'

import { ensureI18nNamespaces } from '@/shared/i18n'

import YiYan from '@newtab/components/YiYan.vue'

import type { PlatformAsyncComponents } from '../types'

export const platformAsyncComponents: PlatformAsyncComponents = {
  bookmarkBtn: null,
  yiyan: YiYan,
  bookmarkDialog: null,
  permissionDialog: null,
  syncRetirementDialog: null,
  bookmarkSidebarSettings: null,
  yiyanSettings: defineAsyncComponent(async () => {
    const [, mod] = await Promise.all([
      ensureI18nNamespaces('ext'),
      import('@newtab/components/SettingsPage/Settings/YiyanSettings.vue'),
    ])
    return mod
  }),
  webdavSyncSettings: defineAsyncComponent(async () => {
    const [, mod] = await Promise.all([
      ensureI18nNamespaces('webdav'),
      import('@newtab/components/SettingsPage/Settings/WebDavSyncSettings.vue'),
    ])
    return mod
  }),
  aboutExtensionPromoCard: defineAsyncComponent(
    () => import('@newtab/components/AboutExtensionPromoCard.vue'),
  ),
  webFaqLimitationsItem: defineAsyncComponent(
    () => import('@newtab/components/WebFaqLimitationsItem.vue'),
  ),
}
