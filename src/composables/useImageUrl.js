import { onBeforeUnmount, ref, watch } from 'vue'
import { fileUrl } from '@/services/storage'

export function useImageUrl(path) {
  const url = ref('')
  let revoked = ''
  let seq = 0

  async function load(p) {
    const my = ++seq
    if (!p) {
      url.value = ''
      return
    }
    try {
      const u = await fileUrl(p)
      if (my !== seq) {
        URL.revokeObjectURL(u)
        return
      }
      if (revoked) URL.revokeObjectURL(revoked)
      revoked = u
      url.value = u
    } catch {
      if (my === seq) url.value = ''
    }
  }

  watch(path, (p) => load(p), { immediate: true })
  onBeforeUnmount(() => {
    if (revoked) URL.revokeObjectURL(revoked)
  })

  return { url }
}
