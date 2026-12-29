import { describe, expect, it } from 'vitest'
import {
  BACKUP_SCOPES,
  BACKUP_SCOPE_LIST,
  resolveBackupScope,
  scopeIncludesVideoFiles,
} from '@/services/backupScope'
import {
  listBackupFormats,
  registerBackupFormat,
  resolveBackupFormat,
} from '@/services/backupFormats'
import '@/services/backup'

describe('备份范围策略 BackupScope', () => {
  it('三种范围选项由策略表驱动，默认范围为元数据+图片且排除视频文件', () => {
    expect(BACKUP_SCOPE_LIST.map((s) => s.key)).toEqual(['metadata', 'images', 'all'])
    expect(BACKUP_SCOPES.images).toMatchObject({
      includeFiles: true,
      includeVideos: false,
      prefix: 'flux-backup',
    })
    expect(BACKUP_SCOPES.metadata.includeFiles).toBe(false)
    expect(BACKUP_SCOPES.all).toMatchObject({ includeFiles: true, includeVideos: true })
    expect(scopeIncludesVideoFiles('images')).toBe(false)
    expect(scopeIncludesVideoFiles('all')).toBe(true)
  })

  it('resolveBackupScope 兼容 scope 键与旧版 includeFiles/includeVideos 选项', () => {
    expect(resolveBackupScope('metadata').key).toBe('metadata')
    expect(resolveBackupScope('all').key).toBe('all')
    expect(resolveBackupScope('unknown').key).toBe('images')
    expect(resolveBackupScope({ includeFiles: false }).key).toBe('metadata')
    expect(resolveBackupScope({ includeFiles: true, includeVideos: false }).key).toBe('images')
    expect(resolveBackupScope({ includeFiles: true, includeVideos: true }).key).toBe('all')
    // 仅元数据时显式 includeVideos 也不包含视频文件
    expect(resolveBackupScope({ includeFiles: false, includeVideos: true }).key).toBe('metadata')
    expect(resolveBackupScope({}).key).toBe('images')
  })
})

describe('备份格式处理器注册表', () => {
  it('内置二进制容器与旧版 JSON 处理器按 detect 顺序分发', async () => {
    const ids = listBackupFormats().map((f) => f.id)
    expect(ids).toContain('fluxbackup-v2')
    expect(ids).toContain('json-v1')

    const magic = new TextEncoder().encode('FLUXBK2\n')
    const binaryHandler = resolveBackupFormat(null, magic)
    expect(binaryHandler?.id).toBe('fluxbackup-v2')

    const jsonHandler = resolveBackupFormat(null, new TextEncoder().encode('{"version":1}'))
    expect(jsonHandler?.id).toBe('json-v1')
  })

  it('注册校验与同 id 覆盖', () => {
    expect(() => registerBackupFormat({})).toThrow(/无效/)
    expect(() => registerBackupFormat({ id: 'x', detect: null, restore: async () => ({}) })).toThrow(/无效/)
    registerBackupFormat({
      id: 'test-format',
      label: '测试格式',
      detect: () => true,
      restore: async () => ({ ok: true }),
    })
    expect(listBackupFormats().map((f) => f.id)).toContain('test-format')
    // 覆盖已存在 id 时原位替换（不重复追加）
    const replaced = registerBackupFormat({
      id: 'test-format',
      label: '测试格式 v2',
      detect: () => true,
      restore: async () => ({ ok: 2 }),
    })
    expect(replaced.id).toBe('test-format')
    expect(listBackupFormats().filter((f) => f.id === 'test-format')).toHaveLength(1)
    expect(listBackupFormats().find((f) => f.id === 'test-format')?.label).toBe('测试格式 v2')
  })
})
