<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import { useImageUrl } from '@/composables/useImageUrl'
import { collectFromDirectory } from '@/services/importer'
import ImageTile from '@/components/ImageTile.vue'

const store = useAppStore()
const { show } = useToast()

// 能力检测：移动端 webkitdirectory 不可用（Android Chrome 选目录会退化为单文件甚至崩溃，
// iOS 无效），showDirectoryPicker 在移动端也抛 NotSupportedError。故目录入口仅在可用时显示。
const isMobile = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(navigator.userAgent)
const canAuthDir = typeof navigator.showDirectoryPicker === 'function'

// 是否以「添加到桌面」的独立应用形态运行：此类容器的文件选择器由厂商实现，
// 部分机型（如 HyperOS）可能因缺少相册/媒体权限而不弹窗，需要给出排查提示。
const isStandalone =
  ['standalone', 'fullscreen', 'minimal-ui'].some(
    (mode) =>
      typeof window.matchMedia === 'function' &&
      window.matchMedia(`(display-mode: ${mode})`).matches,
  ) || window.navigator.standalone === true

const fileInput = ref(null)
const pickerStuck = ref(false)
let pickerTimer = 0

function clearPickerTimer() {
  if (pickerTimer) clearTimeout(pickerTimer)
  pickerTimer = 0
}

function pickFiles() {
  pickerStuck.value = false
  // 在用户手势中同步调用原生 input 的 click()，不依赖 label 转发或隐藏元素的合成点击，
  // 兼容多数 Android WebView / 厂商 PWA 容器
  fileInput.value?.click()
  clearPickerTimer()
  if (!isMobile && !isStandalone) return
  // 选择器弹出时页面会进入后台或失焦；3 秒后页面仍在前台则说明选择器没有弹出
  pickerTimer = setTimeout(() => {
    if (!document.hidden) pickerStuck.value = true
  }, 3000)
}

function onVisibilityChange() {
  if (document.hidden) clearPickerTimer()
}

// 部分容器以浮层方式打开选择器，页面不一定进入后台，但窗口会失焦
function onWindowBlur() {
  clearPickerTimer()
}

async function onFiles(e) {
  clearPickerTimer()
  pickerStuck.value = false
  const files = Array.from(e.target.files || [])
  e.target.value = ''
  if (!files.length) return
  const r = await store.importPicked(files)
  show(`导入 ${r.imported} 张，重复 ${r.duplicated} 张，失败 ${r.failed} 张`)
}

async function onDirectory(e) {
  const files = Array.from(e.target.files || [])
  if (!files.length) return
  const r = await store.importPicked(files)
  show(`导入 ${r.imported} 张，重复 ${r.duplicated} 张`)
  e.target.value = ''
}

async function grantDirectory() {
  const nav = navigator
  if (!nav.showDirectoryPicker) {
    show('当前浏览器不支持目录授权，请用多文件选择')
    return
  }
  try {
    const handle = await nav.showDirectoryPicker()
    const picked = await collectFromDirectory(handle)
    const r = await store.importPicked(picked.map((x) => x.file))
    show(`已从文件夹导入 ${r.imported} 张，重复 ${r.duplicated} 张`)
  } catch {
    // 用户取消
  }
}

function onDrop(e) {
  const files = Array.from(e.dataTransfer?.files || []).filter((f) => f.type.startsWith('image/'))
  if (files.length) store.importPicked(files).then((r) => show(`拖入导入 ${r.imported} 张`))
}

function candidates() {
  return store.images.filter((i) => i.captionStatus === 'candidate').length
}

// ---------- 图片管理 ----------
const showTrash = ref(false)
const active = ref(null)
const activeTags = ref([])
const draft = ref('')
const confirmAction = ref('') // '' | 'trash' | 'purge'：面板内的二次确认，避免原生弹窗
const isTrashActive = computed(() => !!active.value?.isDeleted)
const activePath = computed(() => active.value?.thumbMedium ?? '')
const { url: activeUrl } = useImageUrl(activePath)

const list = computed(() => (showTrash.value ? store.trash : store.images))

function findImage(id) {
  return store.images.find((i) => i.id === id) || store.trash.find((i) => i.id === id) || null
}

async function openDetail(img) {
  active.value = img
  draft.value = img.caption || img.captionCandidate || ''
  confirmAction.value = ''
  activeTags.value = await store.tagsForImage(img.id)
}

function closeDetail() {
  active.value = null
  confirmAction.value = ''
}

async function toggleTrash() {
  showTrash.value = !showTrash.value
  await store.loadTrash()
}

async function saveCaption() {
  if (!active.value) return
  await store.confirmCaption(active.value.id, draft.value)
  active.value = findImage(active.value.id)
  show('配文已保存')
}

async function toggleFav() {
  if (!active.value) return
  await store.toggleFavorite(active.value.id)
  active.value = findImage(active.value.id)
}

async function toggleTag(tagId) {
  if (!active.value) return
  const next = activeTags.value.includes(tagId)
    ? activeTags.value.filter((t) => t !== tagId)
    : [...activeTags.value, tagId]
  activeTags.value = next
  await store.setImageTags(active.value.id, next)
}

async function moveToTrash() {
  if (!active.value) return
  if (confirmAction.value !== 'trash') {
    confirmAction.value = 'trash'
    return
  }
  await store.softDelete(active.value.id)
  active.value = null
  confirmAction.value = ''
  show('已移入回收站')
}

async function restore() {
  if (!active.value) return
  await store.restoreImage(active.value.id)
  active.value = null
  confirmAction.value = ''
  show('已恢复')
}

async function purge() {
  if (!active.value) return
  if (confirmAction.value !== 'purge') {
    confirmAction.value = 'purge'
    return
  }
  await store.purgeImage(active.value.id)
  active.value = null
  confirmAction.value = ''
  show('已彻底删除')
}

function fmtSize(bytes) {
  if (!bytes) return '—'
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`
}

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('blur', onWindowBlur)
  store.loadTrash()
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('blur', onWindowBlur)
  clearPickerTimer()
})
</script>

<template>
  <div class="page" @dragover.prevent @drop.prevent="onDrop">
    <div class="card">
      <h2>导入图片</h2>
      <p class="muted">图片只保存在你的浏览器本地，不会上传。手机上请在相册里一次勾选多张导入。</p>
      <div class="row" style="flex-wrap: wrap">
        <button class="btn" :disabled="store.loading" @click="pickFiles">
          {{ store.loading ? '导入中…' : '选择图片（可多选）' }}
        </button>
        <!-- 保持渲染、剪切为 1px：由按钮在用户手势中触发原生 input，兼容独立应用容器 -->
        <input
          ref="fileInput"
          class="file-input"
          type="file"
          accept="image/*"
          multiple
          :disabled="store.loading"
          @change="onFiles"
        />
        <label v-if="!isMobile" class="btn ghost pick-btn">
          选择文件夹
          <input type="file" webkitdirectory directory multiple @change="onDirectory" />
        </label>
        <button v-if="canAuthDir" class="btn ghost" @click="grantDirectory">授权目录（批量）</button>
      </div>
      <p v-if="isMobile" class="muted" style="margin-top: 10px">
        手机浏览器不支持选择整个文件夹。请在相册/文件管理器中一次勾选多张图片导入。
      </p>
      <p v-if="pickerStuck" class="warn">
        点击后没有弹出选择文件窗口：当前浏览器 / 桌面版可能缺少相册、媒体权限。桌面版请长按桌面图标 →
        应用信息 → 权限，允许「照片和视频」后重试；也可改用 Chrome / Edge 打开本站导入
        （数据只保存在对应浏览器内）。
      </p>
      <p class="muted" style="margin-top: 10px">
        共 {{ store.images.length }} 张图片 · {{ candidates() }} 张待确认配文
        <button class="trash-link" @click="toggleTrash">
          {{ showTrash ? '← 返回图片列表' : `回收站（${store.trash.length}）` }}
        </button>
      </p>
    </div>

    <div class="grid">
      <div v-for="img in list" :key="img.id" class="cell" @click="openDetail(img)">
        <ImageTile :image="img" />
        <span v-if="showTrash" class="deleted-badge">已删除</span>
      </div>
    </div>
    <div v-if="!list.length" class="empty muted">
      {{ showTrash ? '回收站是空的。' : '还没有图片，先导入一些吧。' }}
    </div>

    <!-- 图片管理面板 -->
    <div v-if="active" class="sheet-mask" @click.self="closeDetail">
      <div class="sheet">
        <div class="sheet-head">
          <span class="sheet-title">{{ isTrashActive ? '回收站中的图片' : '图片管理' }}</span>
          <button class="close" aria-label="关闭" @click="closeDetail">✕</button>
        </div>

        <img v-if="activeUrl" :src="activeUrl" class="preview" :alt="active.originalName" />
        <p class="muted meta">
          {{ active.originalName }} · {{ active.width }}×{{ active.height }} · {{ fmtSize(active.size) }}
        </p>

        <template v-if="!isTrashActive">
          <textarea v-model="draft" rows="3" placeholder="写点配文…"></textarea>
          <div class="row" style="flex-wrap: wrap; margin-top: 8px">
            <button class="btn sm" @click="saveCaption">保存配文</button>
            <button class="btn sm ghost" @click="toggleFav">
              {{ active.isFavorite ? '♥ 已喜欢' : '♡ 喜欢' }}
            </button>
            <span v-if="active.captionStatus === 'candidate'" class="candidate-tip">候选配文待确认</span>
          </div>

          <div class="section-title">标签</div>
          <div v-if="store.tags.length" class="chips">
            <button
              v-for="t in store.tags"
              :key="t.id"
              class="chip"
              :class="{ on: activeTags.includes(t.id) }"
              @click="toggleTag(t.id)"
            ># {{ t.name }}</button>
          </div>
          <p v-else class="muted meta">还没有标签，去「标签」页创建。</p>

          <div v-if="confirmAction === 'trash'" class="confirm-bar">
            <span>确定删除？可在回收站恢复。</span>
            <div class="row">
              <button class="btn sm" @click="moveToTrash">确定删除</button>
              <button class="btn sm ghost" @click="confirmAction = ''">取消</button>
            </div>
          </div>
          <button v-else class="btn danger" style="margin-top: 16px; width: 100%" @click="moveToTrash">
            删除（移入回收站）
          </button>
        </template>

        <template v-else>
          <button class="btn" style="width: 100%" @click="restore">恢复图片</button>
          <div v-if="confirmAction === 'purge'" class="confirm-bar">
            <span>彻底删除后不可恢复（含原图与缩略图）。</span>
            <div class="row">
              <button class="btn sm danger" @click="purge">确定彻底删除</button>
              <button class="btn sm ghost" @click="confirmAction = ''">取消</button>
            </div>
          </div>
          <button v-else class="btn danger" style="margin-top: 8px; width: 100%" @click="purge">
            彻底删除（不可恢复）
          </button>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.page { height: 100%; overflow-y: auto; padding: 16px; }
.card { background: #16161a; border: 1px solid rgba(255,255,255,.07); border-radius: 14px; padding: 16px; margin-bottom: 16px; }
h2 { margin: 0 0 6px; font-size: 18px; }
.pick-btn { position: relative; overflow: hidden; display: inline-flex; align-items: center; }
.pick-btn.disabled { opacity: .5; pointer-events: none; }
.pick-btn input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.file-input { position: absolute; width: 1px; height: 1px; padding: 0; margin: 0; border: 0; opacity: 0; pointer-events: none; }
.warn {
  margin: 10px 0 0; font-size: 12px; line-height: 1.6; color: #ffcf7a;
  background: rgba(255, 176, 32, .1); border: 1px solid rgba(255, 176, 32, .35);
  border-radius: 10px; padding: 8px 10px;
}
.trash-link { background: none; border: none; color: #9ad; font-size: 12px; padding: 0; margin-left: 8px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: 8px; }
.cell { position: relative; cursor: pointer; }
.deleted-badge {
  position: absolute; top: 6px; left: 6px; font-size: 10px; color: #ffb3c1;
  background: rgba(0,0,0,.72); padding: 2px 6px; border-radius: 6px;
}
.empty { text-align: center; padding: 40px 0; }

.sheet-mask { position: fixed; inset: 0; z-index: 60; background: rgba(0,0,0,.7); display: flex; align-items: flex-end; justify-content: center; }
.sheet {
  width: 100%; max-width: 560px; max-height: 88vh; overflow-y: auto;
  background: #16161a; border-radius: 16px 16px 0 0;
  padding: 16px 16px calc(20px + env(safe-area-inset-bottom));
}
.sheet-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
.sheet-title { font-weight: 600; }
.close { background: rgba(255,255,255,.1); border: none; border-radius: 50%; width: 30px; height: 30px; color: #fff; }
.preview { width: 100%; max-height: 42vh; object-fit: contain; background: #0b0b0d; border-radius: 10px; display: block; }
.meta { font-size: 12px; margin: 10px 0; }
.section-title { margin: 14px 0 8px; font-size: 13px; color: #bbb; }
.candidate-tip { font-size: 11px; color: #ff9aab; }
.confirm-bar {
  margin-top: 12px; padding: 10px 12px; border-radius: 10px;
  background: rgba(255,59,92,.1); border: 1px solid rgba(255,59,92,.35);
  display: flex; flex-direction: column; gap: 8px; font-size: 13px; color: #ffc2cc;
}
.sheet textarea {
  width: 100%; background: #1e1e24; border: 1px solid rgba(255,255,255,.1);
  border-radius: 10px; color: #fff; padding: 10px 12px; resize: vertical; font: inherit;
}
.btn.danger { background: #2a161a; color: #ff7288; border: 1px solid rgba(255,59,92,.45); }
</style>
