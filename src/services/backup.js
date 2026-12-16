import { db, getDB } from './db'
import { readFile, writeFile } from './storage'

async function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

async function dataUrlToBlob(url) {
  return (await fetch(url)).blob()
}

export async function exportBackup() {
  const [images, tags, events] = await Promise.all([
    db.allImages(),
    db.allTags(),
    db.allEvents(),
  ])
  const database = await getDB()
  const imageTags = await database.getAll('imageTags')
  const settings = await database.getAll('settings')

  const files = []
  for (const img of images) {
    for (const path of [img.fileHandle, img.thumbSmall, img.thumbMedium]) {
      if (!path) continue
      try {
        files.push({ path, data: await blobToDataUrl(await readFile(path)) })
      } catch {
        /* 缺失文件跳过 */
      }
    }
  }
  return { version: 1, exportedAt: Date.now(), images, tags, imageTags, events, settings, files }
}

export async function downloadBackup() {
  const payload = await exportBackup()
  const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `flux-backup-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(url)
}

export async function restoreBackup(file) {
  const payload = JSON.parse(await file.text())
  if (payload.version !== 1) throw new Error('不支持的备份版本')

  for (const f of payload.files) {
    await writeFile(f.path, await dataUrlToBlob(f.data))
  }
  const database = await getDB()
  const tx = database.transaction(
    ['images', 'tags', 'imageTags', 'events', 'settings'],
    'readwrite',
  )
  for (const img of payload.images) await tx.objectStore('images').put(img)
  for (const tag of payload.tags) await tx.objectStore('tags').put(tag)
  for (const rel of payload.imageTags) await tx.objectStore('imageTags').put(rel)
  for (const ev of payload.events) await tx.objectStore('events').put(ev)
  for (const s of payload.settings) await tx.objectStore('settings').put(s)
  await tx.done

  return { images: payload.images.length, tags: payload.tags.length }
}
