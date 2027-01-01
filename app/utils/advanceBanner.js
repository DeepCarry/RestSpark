// Electron display work areas and window bounds are both in logical points.
export function bannerBounds ({ workArea }) {
  const width = Math.min(368, workArea.width)
  return { x: workArea.x + workArea.width - width, y: workArea.y, width, height: 112 }
}

export function showAdvanceBanners ({ screen, BrowserWindow, targets, page, title, body, deadline, onError }) {
  const windows = new Map()
  const expires = Math.min(deadline, Date.now() + 7000)
  const events = ['display-added', 'display-removed', 'display-metrics-changed']
  let closed = false
  function remove (id) {
    const win = windows.get(id)
    windows.delete(id)
    if (win && !win.isDestroyed()) win.destroy()
  }
  function refresh () {
    if (closed) return
    const displays = targets()
    for (const id of windows.keys()) {
      if (!displays.some(display => display.id === id)) remove(id)
    }
    for (const display of displays) {
      const id = display.id
      const bounds = bannerBounds(display)
      try {
        if (windows.has(id)) {
          windows.get(id).setBounds(bounds)
          continue
        }
        const win = new BrowserWindow({
          ...bounds,
          show: false,
          frame: false,
          transparent: true,
          hasShadow: false,
          focusable: false,
          resizable: false,
          fullscreenable: false,
          skipTaskbar: true,
          webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false }
        })
        windows.set(id, win)
        win.setIgnoreMouseEvents(true)
        win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
        win.setAlwaysOnTop(true, 'pop-up-menu')
        win.once('ready-to-show', () => {
          if (windows.get(id) === win && !win.isDestroyed() && Date.now() < expires) win.showInactive()
        })
        win.loadFile(page, { query: { title, body, deadline: String(deadline), expires: String(expires) } }).catch(error => {
          if (windows.get(id) !== win) return
          remove(id)
          onError(error)
        })
      } catch (error) {
        remove(id)
        onError(error)
      }
    }
  }
  function close () {
    closed = true
    clearTimeout(timer)
    for (const event of events) screen.off(event, refresh)
    for (const id of windows.keys()) remove(id)
  }
  const timer = setTimeout(close, Math.max(0, expires - Date.now()))
  for (const event of events) screen.on(event, refresh)
  refresh()
  return { close, refresh }
}
