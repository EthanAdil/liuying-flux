import { webcrypto } from 'node:crypto'
import 'fake-indexeddb/auto'

if (!globalThis.crypto?.subtle) {
  globalThis.crypto = webcrypto
}

if (typeof globalThis.atob === 'undefined') {
  globalThis.atob = (input) => Buffer.from(input, 'base64').toString('binary')
}
