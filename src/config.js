// Vite 注入的 base（本地 '/'，GitHub Pages 项目站点 '/<仓库名>/'）
const BASE = import.meta.env.BASE_URL || '/'

// 保证以 '/' 结尾，便于拼接静态资源路径
export const BASE_URL = BASE.endsWith('/') ? BASE : BASE + '/'
