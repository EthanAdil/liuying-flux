import { computed, nextTick, ref } from 'vue'
import { defineStore } from 'pinia'
import { BASE_URL } from '@/config'
import { APP_VERSION, BUILD_ID } from '@/services/version'
import { useToast } from '@/composables/useToast'

const K = {
  lastId: 'flux.update.lastId',
  lastAttempt: 'flux.update.lastAttempt',
  lastAttemptId: 'flux.update.lastAttemptId',
  attempt: 'flux.update.attempt',
  failures: 'flux.update.failures',
  lockDate: 'flux.update.lockDate',
  snapshot: 'flux.update.snapshot',
  build: 'flux.buildId',
}

const DEFAULTS = {
  enabled: true,
  delaySeconds: 30,
  dedupeWindowMinutes: 10,
  maxFailuresPerDay: 3,
  criticalRoutes: [],
  criticalGuards: ['editing', 'importing', 'restoring', 'tag-editing'],
}

function pad(n) {
  return String(n).padStart(2, '0')
}

function todayKey() {
  const d = new Date()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function globMatch(pattern, path) {
  if (!pattern) return false
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  try {
    return new RegExp(`^${escaped}$`).test(path)
  } catch {
    return false
  }
}

function readJson(storage, key) {
  try {
    return JSON.parse(storage.getItem(key) || 'null')
  } catch {
    return null
  }
}

export const useUpdateStore = defineStore('update', () => {
  const { show } = useToast()

  const status = ref('idle') // idle | available | scheduled | critical | applying | failed | locked
  const pendingId = ref('')
  const countdown = ref(0)
  const failures = ref(Number(localStorage.getItem(K.failures) || 0))
  const locked = ref(localStorage.getItem(K.lockDate) === todayKey())
  const route = ref('')
  const guards = ref([])
  const config = ref({ ...DEFAULTS })
  const lastError = ref('')
  const checking = ref(false)

  let tickTimer = 0
  let checkTimer = 0
  let lastCheck = 0
  let deferredId = ''
  let registration = null
  let booted = false

  const isCritical = computed(() => {
    const c = config.value
    const byGuard = guards.value.some((g) => c.criticalGuards.includes(g))
    const byRoute = c.criticalRoutes.some((p) => globMatch(p, route.value))
    return byGuard || byRoute
  })

  const hasPending = computed(() => !!pendingId.value)

  function clearTimer() {
    if (tickTimer) {
      clearInterval(tickTimer)
      tickTimer = 0
    }
  }

  function setStatus(next) {
    status.value = next
  }

  function addGuard(key) {
    if (!key || guards.value.includes(key)) return
    guards.value = [...guards.value, key]
    if (isCritical.value && (status.value === 'scheduled' || status.value === 'available')) {
      clearTimer()
      countdown.value = 0
      setStatus('critical')
    }
  }

  function removeGuard(key) {
    guards.value = guards.value.filter((g) => g !== key)
    if (!isCritical.value && status.value === 'critical' && pendingId.value) {
      // 关键流程结束后给一个短暂的缓冲，再进入刷新倒计时
      schedule(5)
    }
  }

  function setRoute(path) {
    route.value = path || ''
  }

  async function loadConfig() {
    try {
      const res = await fetch(`${BASE_URL}update-config.json?t=${Date.now()}`, {
        cache: 'no-store',
      })
      if (!res.ok) return
      const data = await res.json()
      config.value = {
        ...DEFAULTS,
        ...data,
        delaySeconds: Math.min(30, Math.max(0, Number(data.delaySeconds) || 0)),
        dedupeWindowMinutes: Math.max(1, Number(data.dedupeWindowMinutes) || DEFAULTS.dedupeWindowMinutes),
        maxFailuresPerDay: Math.max(1, Number(data.maxFailuresPerDay) || DEFAULTS.maxFailuresPerDay),
        criticalRoutes: Array.isArray(data.criticalRoutes) ? data.criticalRoutes : [],
        criticalGuards: Array.isArray(data.criticalGuards)
          ? data.criticalGuards
          : DEFAULTS.criticalGuards,
      }
    } catch {
      // 配置中心不可用时使用默认值
    }
  }

  async function getRegistration() {
    if (!('serviceWorker' in navigator)) return null
    try {
      return await navigator.serviceWorker.getRegistration(BASE_URL)
    } catch {
      return null
    }
  }

  function markAvailable(id, force = false) {
    if (!id || status.value === 'applying') return
    if (!config.value.enabled && !force) return
    if (locked.value) {
      pendingId.value = id
      setStatus('locked')
      return
    }
    if (id === localStorage.getItem(K.lastId)) return
    // 已经处于待刷新流程时保持原状态；被“稍后”暂时收起时允许重新唤起
    if (id === pendingId.value && status.value !== 'idle') return
    if (id === deferredId && !force) return

    const dedupe = config.value.dedupeWindowMinutes * 60_000
    const lastAt = Number(localStorage.getItem(K.lastAttempt) || 0)
    const lastAttemptId = localStorage.getItem(K.lastAttemptId)
    // 同一 updateId + 时间窗口才去重；不同版本可以立即刷新
    if (!force && lastAttemptId === id && lastAt && Date.now() - lastAt < dedupe) return

    pendingId.value = id
    if (isCritical.value) {
      clearTimer()
      countdown.value = 0
      setStatus('critical')
    } else {
      schedule(config.value.delaySeconds)
    }
  }

  function schedule(seconds = config.value.delaySeconds) {
    clearTimer()
    if (!pendingId.value) return
    if (locked.value) {
      setStatus('locked')
      return
    }
    if (isCritical.value) {
      setStatus('critical')
      return
    }
    // 已经在后台：直接走无感刷新，用户回来时就是新版本
    if (document.hidden) {
      apply(true)
      return
    }
    countdown.value = Math.max(0, Number(seconds) || 0)
    setStatus('scheduled')
    if (countdown.value <= 0) {
      apply(true)
      return
    }
    tickTimer = setInterval(() => {
      // 页面在后台时暂停倒计时，交给 visibilitychange 的静默刷新
      if (document.hidden) return
      countdown.value -= 1
      if (countdown.value <= 0) {
        clearTimer()
        apply(true)
      }
    }, 1000)
  }

  function saveSnapshot() {
    try {
      const page = document.querySelector('.page')
      sessionStorage.setItem(
        K.snapshot,
        JSON.stringify({
          hash: location.hash,
          scroll: page ? page.scrollTop : 0,
          at: Date.now(),
        }),
      )
    } catch {
      // 忽略快照失败
    }
  }

  async function restoreSnapshot() {
    const snap = readJson(sessionStorage, K.snapshot)
    if (!snap?.at || Date.now() - snap.at > 10 * 60_000) return
    sessionStorage.removeItem(K.snapshot)
    if (snap.hash && snap.hash !== location.hash) return
    await nextTick()
    await nextTick()
    const page = document.querySelector('.page')
    if (page) page.scrollTop = Number(snap.scroll) || 0
  }

  function cleanupUrl() {
    try {
      const url = new URL(location.href)
      if (!url.searchParams.has('_u') && !url.searchParams.has('_r')) return
      url.searchParams.delete('_u')
      url.searchParams.delete('_r')
      history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
    } catch {
      // 忽略 URL 清理失败
    }
  }

  function recordFailure(message) {
    failures.value += 1
    localStorage.setItem(K.failures, String(failures.value))
    lastError.value = message
    if (failures.value >= config.value.maxFailuresPerDay) {
      localStorage.setItem(K.lockDate, todayKey())
      locked.value = true
      clearTimer()
      setStatus('locked')
    } else {
      // 保留 pending，展示失败提示，用户可手动重试
      setStatus('failed')
    }
  }

  function apply(auto = false) {
    if (!pendingId.value || status.value === 'applying') return
    if (auto && (isCritical.value || locked.value)) {
      setStatus(locked.value ? 'locked' : 'critical')
      return
    }
    if (!navigator.onLine) {
      setStatus('available')
      show('当前网络不可用，联网后再刷新')
      return
    }

    clearTimer()
    setStatus('applying')
    const target = pendingId.value
    localStorage.setItem(K.lastAttempt, String(Date.now()))
    localStorage.setItem(K.lastAttemptId, target)
    localStorage.setItem(K.attempt, JSON.stringify({ target, at: Date.now() }))
    saveSnapshot()

    // 8 秒内没有完成跳转则视为刷新失败，页面保持旧版本可继续使用
    window.setTimeout(() => {
      if (status.value !== 'applying') return
      recordFailure('刷新超时')
      if (status.value !== 'locked') setStatus('failed')
      show('更新未完成，已保留当前版本')
    }, 8000)

    try {
      const url = new URL(location.href)
      url.searchParams.set('_u', target)
      location.replace(url.toString())
    } catch (e) {
      recordFailure(e instanceof Error ? e.message : '刷新失败')
      setStatus('failed')
    }
  }

  function defer() {
    deferredId = pendingId.value
    clearTimer()
    setStatus('idle')
  }

  async function checkRemote({ manual = false } = {}) {
    if (import.meta.env.DEV) {
      if (manual) show('开发环境不检查更新')
      return
    }
    if (checking.value) return
    if (!manual && !config.value.enabled) return
    if (!navigator.onLine) {
      if (manual) show('当前处于离线状态')
      return
    }

    checking.value = true
    try {
      const res = await fetch(`${BASE_URL}version.json?t=${Date.now()}`, { cache: 'no-store' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      if (data.buildId && data.buildId !== BUILD_ID) {
        if (manual) {
          deferredId = ''
          markAvailable(data.buildId, true)
          show('发现新版本')
        } else {
          markAvailable(data.buildId)
        }
      } else {
        // 已是当前版本：清理可能的过期待刷新状态
        if (pendingId.value) {
          pendingId.value = ''
          setStatus('idle')
        }
        if (manual) show('当前已是最新版本')
      }
    } catch {
      if (manual) show('检查更新失败，请稍后再试')
    } finally {
      checking.value = false
      lastCheck = Date.now()
      registration = registration || (await getRegistration())
      registration?.update().catch(() => undefined)
    }
  }

  async function checkNow() {
    await loadConfig()
    deferredId = ''
    await checkRemote({ manual: true })
  }

  async function repair() {
    try {
      if ('caches' in window) {
        const keys = await caches.keys()
        await Promise.all(keys.map((key) => caches.delete(key)))
      }
      if (navigator.serviceWorker?.getRegistrations) {
        const regs = await navigator.serviceWorker.getRegistrations()
        await Promise.all(regs.map((reg) => reg.unregister()))
      }
      localStorage.removeItem(K.attempt)
      localStorage.removeItem(K.failures)
      localStorage.removeItem(K.lockDate)
      localStorage.removeItem(K.lastAttempt)
      localStorage.removeItem(K.lastAttemptId)
      failures.value = 0
      locked.value = false
      pendingId.value = ''
      lastError.value = ''
      setStatus('idle')
      const url = new URL(location.href)
      url.searchParams.set('_r', Date.now().toString(36))
      location.replace(url.toString())
    } catch {
      show('修复失败，请手动清除站点缓存后重试')
    }
  }

  function onVisibility() {
    if (document.hidden) {
      // 退到后台时执行无感刷新：关键流程中不执行
      if (
        pendingId.value &&
        !locked.value &&
        !isCritical.value &&
        (status.value === 'available' || status.value === 'scheduled')
      ) {
        apply(true)
      }
      return
    }
    if (status.value === 'scheduled' && isCritical.value) {
      clearTimer()
      setStatus('critical')
    }
    if (Date.now() - lastCheck > 5 * 60_000) checkRemote({ manual: false })
  }

  function onOnline() {
    if (pendingId.value && status.value === 'available') schedule(config.value.delaySeconds)
    checkRemote({ manual: false })
  }

  async function boot() {
    if (booted) return
    booted = true
    await loadConfig()

    let updated = false
    const attempt = readJson(localStorage, K.attempt)
    if (attempt?.target) {
      if (attempt.target === BUILD_ID) {
        localStorage.removeItem(K.attempt)
        localStorage.setItem(K.lastId, BUILD_ID)
        localStorage.setItem(K.failures, '0')
        localStorage.removeItem(K.lockDate)
        failures.value = 0
        locked.value = false
        updated = true
      } else if (Date.now() - (attempt.at || 0) < 5 * 60_000) {
        localStorage.removeItem(K.attempt)
        // 刷新后仍是旧版本：保留目标，便于用户手动重试或再次提示
        pendingId.value = attempt.target
        recordFailure('刷新后仍是旧版本')
      } else {
        localStorage.removeItem(K.attempt)
      }
    }

    const lastBuild = localStorage.getItem(K.build)
    localStorage.setItem(K.build, BUILD_ID)
    if (!attempt && lastBuild && lastBuild !== BUILD_ID) updated = true

    cleanupUrl()
    if (updated) show(`已更新到 v${APP_VERSION}`)
    if (locked.value) lastError.value = '自动刷新已暂停'

    await restoreSnapshot()
    registration = await getRegistration()
    checkRemote({ manual: false })
    checkTimer = window.setInterval(() => checkRemote({ manual: false }), 30 * 60_000)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('online', onOnline)
  }

  function dispose() {
    clearTimer()
    if (checkTimer) clearInterval(checkTimer)
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('online', onOnline)
  }

  return {
    status,
    pendingId,
    countdown,
    failures,
    locked,
    route,
    guards,
    config,
    lastError,
    checking,
    isCritical,
    hasPending,
    version: APP_VERSION,
    buildId: BUILD_ID,
    boot,
    setRoute,
    addGuard,
    removeGuard,
    markAvailable,
    schedule,
    apply,
    defer,
    checkNow,
    repair,
    dispose,
  }
})
