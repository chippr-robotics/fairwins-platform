import { vi } from 'vitest'
import { __resetRuntimeForTests } from '../../../lib/native/runtime'

/** Run `fn` as if inside the iOS shell: Capacitor's own check is this handler. */
export async function inIosApp(fn) {
  vi.stubGlobal('webkit', { messageHandlers: { bridge: { postMessage() {} } } })
  __resetRuntimeForTests()
  try {
    return await fn()
  } finally {
    delete window.webkit
    __resetRuntimeForTests()
  }
}
