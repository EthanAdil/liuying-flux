// P3-01 PWA 清单中的系统分享接收声明（纯数据，供 vite.config.js 与运行时共用）
export const SHARE_ACTION = 'share-target'

export const SHARE_TARGET_MANIFEST = {
  action: SHARE_ACTION,
  method: 'POST',
  enctype: 'multipart/form-data',
  params: {
    files: [
      {
        name: 'files',
        accept: [
          'image/*',
          'video/*',
          '.jpg',
          '.jpeg',
          '.png',
          '.gif',
          '.webp',
          '.heic',
          '.heif',
          '.mp4',
          '.webm',
          '.mov',
          '.m4v',
        ],
      },
    ],
  },
}
