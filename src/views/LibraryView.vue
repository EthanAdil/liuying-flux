<script setup>
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import { collectFromDirectory } from '@/services/importer'
import ImageTile from '@/components/ImageTile.vue'

const store = useAppStore()
const { show } = useToast()

// 能力检测：移动端 webkitdirectory 不可用（Android Chrome 选目录会退化为单文件甚至崩溃，
// iOS 无效），showDirectoryPicker 在移动端也抛 NotSupportedError。故目录入口仅在可用时显示。
const isMobile = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(navigator.userAgent)
const canAuthDir = typeof navigator.showDirectoryPicker === 'function'

async function onFiles(e) {
  const files = Array.from(e.target.files || [])
  if (!files.length) return
  const r = await store.importPicked(files)
  show(`导入 ${r.imported} 张，重复 ${r.duplicated} 张，失败 ${r.failed} 张`)
  e.target.value = ''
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
</script>

<template>
  <div class="page" @dragover.prevent @drop.prevent="onDrop">
    <div class="card">
      <h2>导入图片</h2>
      <p class="muted">图片只保存在你的浏览器本地，不会上传。手机上请在相册里一次勾选多张导入。</p>
      <div class="row" style="flex-wrap: wrap">
        <!-- 文件框覆盖在按钮上：用户手势直接命中原生 input，避免移动端 hidden+click() 失效 -->
        <label class="btn pick-btn" :class="{ disabled: store.loading }">
          {{ store.loading ? '导入中…' : '选择图片（可多选）' }}
          <input type="file" accept="image/*" multiple :disabled="store.loading" @change="onFiles" />
        </label>
        <label v-if="!isMobile" class="btn ghost pick-btn">
          选择文件夹
          <input type="file" webkitdirectory directory multiple @change="onDirectory" />
        </label>
        <button v-if="canAuthDir" class="btn ghost" @click="grantDirectory">授权目录（批量）</button>
      </div>
      <p v-if="isMobile" class="muted" style="margin-top: 10px">
        手机浏览器不支持选择整个文件夹。请在相册/文件管理器中一次勾选多张图片导入。
      </p>
      <p class="muted" style="margin-top: 10px">
        共 {{ store.images.length }} 张图片 · {{ candidates() }} 张待确认配文
      </p>
    </div>

    <div class="grid">
      <ImageTile v-for="img in store.images" :key="img.id" :image="img" />
    </div>
    <div v-if="!store.images.length" class="empty muted">还没有图片，先导入一些吧。</div>
  </div>
</template>

<style scoped>
.page { height: 100%; overflow-y: auto; padding: 16px; }
.card { background: #16161a; border: 1px solid rgba(255,255,255,.07); border-radius: 14px; padding: 16px; margin-bottom: 16px; }
h2 { margin: 0 0 6px; font-size: 18px; }
.pick-btn { position: relative; overflow: hidden; display: inline-flex; align-items: center; }
.pick-btn.disabled { opacity: .5; pointer-events: none; }
.pick-btn input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: 8px; }
.empty { text-align: center; padding: 40px 0; }
</style>
