import { isPlainRecord } from '../json.ts'
import { isValidUrl } from '../url.ts'

export interface InfinityImportedLink {
  title: string
  url: string
}

export interface InfinityImportedFolder {
  name: string
  links: InfinityImportedLink[]
}

export interface InfinityImportResult {
  defaultLinks: InfinityImportedLink[]
  folders: InfinityImportedFolder[]
  totalLinks: number
}

function toValidLink(item: unknown): InfinityImportedLink | null {
  if (!isPlainRecord(item)) return null
  if (item.type !== 'web') return null
  const rawUrl = typeof item.target === 'string' ? item.target.trim() : ''
  if (!rawUrl || !isValidUrl(rawUrl)) return null
  let title = typeof item.name === 'string' ? item.name.trim() : ''
  if (!title) {
    try {
      title = new URL(rawUrl).hostname
    } catch {
      title = rawUrl
    }
  }
  return { title, url: rawUrl }
}

/** 检测 JSON 对象是否为 Infinity 新标签页导出的备份格式。 */
export function isInfinityBackupPayload(value: unknown): boolean {
  if (!isPlainRecord(value)) return false
  const { data } = value
  if (!isPlainRecord(data)) return false
  const { site } = data
  if (!isPlainRecord(site)) return false
  return Array.isArray(site.sites)
}

/** 解析 Infinity 备份中的网址与文件夹，仅保留有效网页链接并忽略内置应用/设置/壁纸。 */
export function parseInfinityBackup(value: unknown): InfinityImportResult {
  if (!isInfinityBackupPayload(value)) {
    throw new Error('Invalid Infinity backup format')
  }
  const pages = ((value as Record<string, unknown>).data as Record<string, unknown>).site as Record<
    string,
    unknown
  >
  const sites = pages.sites as unknown[]
  const defaultLinks: InfinityImportedLink[] = []
  const folders: InfinityImportedFolder[] = []

  const collectFolderLinks = (children: unknown[], out: InfinityImportedLink[]) => {
    for (const child of children) {
      if (!isPlainRecord(child)) continue
      if (Array.isArray(child.children)) {
        collectFolderLinks(child.children, out)
        continue
      }
      const link = toValidLink(child)
      if (link) out.push(link)
    }
  }

  for (const page of sites) {
    if (!Array.isArray(page)) continue
    for (const item of page) {
      if (!isPlainRecord(item)) continue
      if (Array.isArray(item.children)) {
        const links: InfinityImportedLink[] = []
        collectFolderLinks(item.children, links)
        if (links.length > 0) {
          const name = typeof item.name === 'string' ? item.name.trim() : ''
          folders.push({ name, links })
        }
        continue
      }
      const link = toValidLink(item)
      if (link) defaultLinks.push(link)
    }
  }

  const totalLinks =
    defaultLinks.length + folders.reduce((sum, folder) => sum + folder.links.length, 0)
  return { defaultLinks, folders, totalLinks }
}
