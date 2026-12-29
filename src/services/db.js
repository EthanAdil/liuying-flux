// 数据访问兼容外观：底层连接/迁移在 repositories/idb.js，领域读写按仓储拆分。
// 保留原 db 对象方法名，供既有调用方与测试平滑使用；新代码可直接依赖具体仓储。

import { eventRepo } from '@/repositories/eventRepo'
import { mediaRepo } from '@/repositories/mediaRepo'
import { settingRepo } from '@/repositories/settingRepo'
import { tagRepo } from '@/repositories/tagRepo'

export { DB_NAME, DB_VERSION, EVENT_RETENTION_DAYS, getDB } from '@/repositories/idb'

export const db = {
  ...mediaRepo,
  ...tagRepo,
  ...eventRepo,
  ...settingRepo,
}
