<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import { useImageUrl } from '@/composables/useImageUrl'
import CaptionOverlay from '@/components/CaptionOverlay.vue'
import ImageActions from '@/components/ImageActions.vue'

const store = useAppStore()
const { show } = useToast()

const activeId = ref(null)
const activeImage = computed(
  () => store.images.find((i) => i.id === activeId.value) ?? null,
)
const activeTags = ref([])
const activePath = computed(() => activeImage.value?.thumbMedium ?? '')
const { url } = useImageUrl(activePath)

const total = computed(() => store.images.length)
const position = computed(() => store.feed.indexOf(activeId.value ?? -1) + 1)
const feedModeLabel = computed(() => (store.feedMode === 'personal' ? '个性推荐' : '随机刷图'))
const enteredAt = ref(Date.now())

async function loadTags() {
  if (activeId.value == null) {
    activeTags.value = []
    return
  }
  activeTags.value = await store.tagsForImage(activeId.value)
}

async function advance() {
  if (activeId.value != null) {
    const dwell = Date.now() - enteredAt.value
    await store.recordEvent({
      imageId: activeId.value,
      type: dwell < 1000 ? 'skip' : 'view',
      dwellMs: dwell,
      createdAt: Date.now(),
    })
  }
  const next = store.nextImage()
  if (next === undefined) {
    show('已经刷完一轮，重新洗牌')
    await store.resetFeed()
    const again = store.nextImage()
    if (again === undefined) {
      show('还没有图片，去「资源」页导入吧')
      return
    }
    activeId.value = again
  } else {
    activeId.value = next
  }
  enteredAt.value = Date.now()
  await loadTags()
}

async function goBack() {
  const idx = store.feed.indexOf(activeId.value ?? -1)
  if (idx > 0) {
    activeId.value = store.feed[idx - 1]
    enteredAt.value = Date.now()
    await loadTags()
  }
}

async function onKey(e) {
  if (e.key === 'ArrowDown' || e.key === 'PageDown') await advance()
  if (e.key === 'ArrowUp' || e.key === 'PageUp') await goBack()
}

let wheelLock = 0
async function onWheel(e) {
  const now = Date.now()
  if (now - wheelLock < 500 || Math.abs(e.deltaY) < 12) return
  wheelLock = now
  if (e.deltaY > 0) await advance()
  else await goBack()
}

let startX = 0
let startY = 0
let startTime = 0
let touchLock = 0
function onTouchStart(e) {
  const t = e.touches[0]
  startX = t.clientX
  startY = t.clientY
  startTime = Date.now()
}
async function onTouchEnd(e) {
  const t = e.changedTouches[0]
  const dx = t.clientX - startX
  const dy = t.clientY - startY
  const dt = Math.max(1, Date.now() - startTime)
  const now = Date.now()
  if (now - touchLock < 380) return
  // 横向位移占优：交给系统处理（含 iOS 左侧返回手势），不切图
  if (Math.abs(dx) > Math.abs(dy)) return
  const threshold = Math.min(90, Math.max(40, window.innerHeight * 0.08))
  const isFlick = Math.abs(dy) / dt > 0.45 && Math.abs(dy) > 24
  if (Math.abs(dy) < threshold && !isFlick) return
  touchLock = now
  if (dy < 0) await advance()
  else await goBack()
}

async function setTags(ids) {
  if (activeId.value == null) return
  await store.setImageTags(activeId.value, ids)
  activeTags.value = ids
}

async function confirmCaption(text) {
  if (activeId.value == null) return
  await store.confirmCaption(activeId.value, text)
  show('配文已保存')
}

async function toggleFav() {
  if (activeImage.value) {
    await store.toggleFavorite(activeImage.value.id)
  }
}

async function toggleMode() {
  await store.resetFeed(store.feedMode === 'random' ? 'personal' : 'random')
  activeId.value = store.nextImage() ?? null
  enteredAt.value = Date.now()
  await loadTags()
  show(store.feedMode === 'random' ? '随机模式' : '个性模式')
}

onMounted(async () => {
  window.addEventListener('keydown', onKey)
  const pending = store.consumePendingFeed()
  if (pending !== null) {
    activeId.value = pending
  } else {
    await store.resetFeed('random')
    activeId.value = store.nextImage() ?? null
  }
  await loadTags()
})
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
watch(() => store.images.length, async () => {
  if (activeId.value == null && store.images.length) {
    await store.resetFeed()
    activeId.value = store.nextImage() ?? null
    await loadTags()
  }
})
</script>

<template>
  <div
    class="feed"
    @wheel.prevent="onWheel"
    @touchstart.passive="onTouchStart"
    @touchend.passive="onTouchEnd"
  >
    <template v-if="activeImage">
      <img v-if="url" :src="url" class="photo" :alt="activeImage.caption || activeImage.originalName" />
      <div class="gradient"></div>

      <div class="topbar">
        <span class="mode" @click="toggleMode">{{ feedModeLabel }}</span>
        <span class="progress">{{ position }} / {{ total }}</span>
      </div>

      <CaptionOverlay :image="activeImage" @confirm="confirmCaption" />

      <ImageActions
        :image="activeImage"
        :tag-ids="activeTags"
        :all-tags="store.tags"
        @toggle-fav="toggleFav"
        @set-tags="setTags"
      />

      <button class="next" @click="advance" aria-label="下一张">↓</button>
    </template>
    <div v-else class="empty">
      <div class="empty-logo">流影 Flux</div>
      <p>还没有图片</p>
      <p class="muted">去「资源」页导入图片，开始你的刷图之旅</p>
      <button class="btn" @click="$router.push('/library')">去导入</button>
    </div>
  </div>
</template>

<style scoped>
.feed { position: relative; height: 100%; background: #000; overflow: hidden; user-select: none; }
.photo { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
.gradient { position: absolute; inset: 0; pointer-events: none; background: linear-gradient(180deg, rgba(0,0,0,.55) 0%, transparent 22%, transparent 62%, rgba(0,0,0,.78) 100%); }
.topbar { position: absolute; top: 0; left: 0; right: 0; display: flex; justify-content: space-between; padding: 14px 16px; font-size: 13px; z-index: 3; }
.mode { background: rgba(255,255,255,.12); padding: 4px 10px; border-radius: 999px; backdrop-filter: blur(6px); }
.progress { color: #ddd; }
.next { position: absolute; right: 16px; bottom: 26px; z-index: 4; width: 44px; height: 44px; border-radius: 50%; border: none; background: rgba(255,255,255,.14); backdrop-filter: blur(6px); font-size: 20px; }
.empty { height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; text-align: center; padding: 24px; }
.empty-logo { font-size: 34px; font-weight: 800; letter-spacing: 2px; }
</style>
