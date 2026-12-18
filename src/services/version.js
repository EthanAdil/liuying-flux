// 构建时由 vite.config.js 注入，用于判断页面与本地缓存是否属于同一版本
export const APP_VERSION = __APP_VERSION__
export const BUILD_ID = __BUILD_ID__
export const BUILD_SHORT = String(BUILD_ID).slice(0, 16)
