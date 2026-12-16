import * as exifr from 'exifr'

async function fromMeta(file) {
  try {
    const tags = await exifr.parse(file, {
      pick: ['ImageDescription', 'XPTitle', 'XPComment', 'Caption-Abstract', 'Keywords'],
    })
    if (!tags) return ''
    const pick = tags.ImageDescription || tags.XPTitle || tags.XPComment || tags['Caption-Abstract']
    if (typeof pick === 'string' && pick.trim()) return pick.trim()
    const kw = tags.Keywords
    if (Array.isArray(kw) && kw.length) return kw.join('、')
    if (typeof kw === 'string' && kw.trim()) return kw.trim()
  } catch {
    /* 元数据不可读时忽略 */
  }
  return ''
}

function fromFilename(name) {
  return (
    name
      .replace(/\.[^.]+$/, '')
      .replace(/[_-]+/g, ' ')
      .replace(/\b(?:IMG|DSC|DCIM|PHOTO|Screenshot|Screen\s?Shot)\b/gi, ' ')
      .replace(/\d{6,}/g, ' ')
      .replace(/\b\d{4}[-.]?\d{1,2}[-.]?\d{1,2}\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

export async function generateCaption(file, filename) {
  const meta = await fromMeta(file)
  if (meta) return { text: meta, source: 'meta' }
  const name = fromFilename(filename)
  if (name) return { text: name, source: 'filename' }
  return null
}

export async function readTakenAt(file) {
  try {
    const date = await exifr.parse(file, { pick: ['DateTimeOriginal', 'CreateDate'] })
    const d = date?.DateTimeOriginal || date?.CreateDate
    return d instanceof Date && !Number.isNaN(d.getTime()) ? d.getTime() : null
  } catch {
    return null
  }
}
