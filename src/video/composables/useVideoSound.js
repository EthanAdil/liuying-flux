import { ref, watch } from 'vue'

export const VIDEO_SOUND_KEY = 'flux.video.sound.v1'

function readMuted() {
  try {
    return localStorage.getItem(VIDEO_SOUND_KEY) !== 'unmuted'
  } catch {
    return true
  }
}

// 模块级共享：刷图混合流与视频详情复用同一静音偏好，切下一个视频不重置
const muted = ref(readMuted())

if (typeof window !== 'undefined') {
  watch(muted, (value) => {
    try {
      localStorage.setItem(VIDEO_SOUND_KEY, value ? 'muted' : 'unmuted')
    } catch {
      /* 忽略隐私模式下的存储失败 */
    }
  })
}

/** 全局视频静音偏好（首次默认静音以允许自动起播；用户取消静音后跨视频与页面保持） */
export function useVideoSound() {
  function setMuted(value) {
    muted.value = !!value
  }

  return { muted, setMuted }
}
