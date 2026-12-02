window.createWorkbenchBridge = function createWorkbenchBridge({ onContextChanged, onVisibilityVisible } = {}) {
  const pending = new Map()
  let rpcId = 0
  let hostContext = {}

  const send = (message) => window.parent.postMessage({ jsonrpc: '2.0', ...message }, '*')

  function applyHostTheme(ctx) {
    if (!ctx || typeof ctx !== 'object') return
    const root = document.documentElement
    if (ctx.theme === 'dark' || ctx.theme === 'light') {
      root.dataset.theme = ctx.theme
      root.style.colorScheme = ctx.theme
    } else if (!root.dataset.theme && window.matchMedia) {
      root.dataset.theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    }
    const styles = ctx.styles?.variables
    if (styles && typeof styles === 'object') {
      for (const [k, v] of Object.entries(styles)) {
        if (typeof k === 'string' && k.startsWith('--') && typeof v === 'string') {
          root.style.setProperty(k, v)
        }
      }
    }
  }

  window.addEventListener('message', ({ data, source }) => {
    if (source !== window.parent || data?.jsonrpc !== '2.0') return
    if (data.id !== undefined && pending.has(data.id)) {
      pending.get(data.id)(data)
      return
    }
    if (data.method === 'ui/notifications/host-context-changed') {
      hostContext = { ...hostContext, ...(data.params ?? {}) }
      applyHostTheme(hostContext)
      onContextChanged?.(hostContext)
    }
  })

  if (typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') onVisibilityVisible?.()
    })
  }

  function request(method, params, timeout = 45000) {
    const id = ++rpcId
    return new Promise((resolve, reject) => {
      const finish = (response) => {
        clearTimeout(watch)
        pending.delete(id)
        if (response?.error || !response) {
          reject(new Error(response?.error?.message || 'The chat host did not complete the request.'))
        } else {
          resolve(response.result)
        }
      }
      const watch = setTimeout(() => finish(), timeout)
      pending.set(id, finish)
      send({ id, method, params })
    })
  }

  async function call(name, args = {}, timeout = 45000) {
    const result = await request('tools/call', { name, arguments: args }, timeout)
    if (result?.isError || !result?.structuredContent) {
      const err = new Error(result?.structuredContent?.status || 'The SSH tool did not return data.')
      err.code = result?.structuredContent?.status
      err.details = result?.structuredContent
      throw err
    }
    return result.structuredContent
  }

  async function initialize(version) {
    const handshake = await request('ui/initialize', {
      appInfo: { name: 'SSH Workbench', version: version || '2.0.0' },
      appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] },
      protocolVersion: '2026-01-26',
    })
    hostContext = handshake?.hostContext ?? {}
    applyHostTheme(hostContext)
    send({ method: 'ui/notifications/initialized' })
    return {
      hostContext,
      hostCapabilities: handshake?.hostCapabilities ?? {},
    }
  }

  return {
    send,
    request,
    call,
    initialize,
    getHostContext: () => hostContext,
    applyHostTheme,
  }
}
