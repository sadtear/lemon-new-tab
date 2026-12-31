import { defineAsyncComponent } from 'vue'

import { ensureI18nNamespaces } from '@/shared/i18n'

import type { PlatformAsyncComponents } from '../types'

export const platformAsyncComponents: PlatformAsyncComponents = {
  bookmarkBtn: null,
  yiyan: null,
  bookmarkDialog: null,
  permissionDialog: null,
  syncRetirementDialog: null,
  bookmarkSidebarSettings: null,
  yiyanSettings: null,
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
