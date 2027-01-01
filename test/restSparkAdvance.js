import { EventEmitter } from 'node:events'
import { it, expect, vi } from 'vitest'
import { showAdvanceBanners } from '../app/utils/advanceBanner.js'

it('keeps a single deadline across mixed displays, hotplug and cancellation', () => {
  vi.useFakeTimers()
  try {
    const screen = new EventEmitter()
    const wins = []
    class Banner extends EventEmitter {
      constructor (options) {
        super()
        this.options = options
        wins.push(this)
      }

      setIgnoreMouseEvents = vi.fn()
      setVisibleOnAllWorkspaces = vi.fn()
      setAlwaysOnTop = vi.fn()
      setBounds = vi.fn()
      showInactive = vi.fn()
      destroy = vi.fn()
      isDestroyed = () => false
      loadFile = async (_, { query }) => { this.query = query }
    }
    let displays = [-1920, 0, 1440].map((x, id) => ({ id, workArea: { x, y: id * 24, width: [1920, 1440, 2560][id] } }))
    const deadline = Date.now() + 30000
    const session = showAdvanceBanners({ screen, BrowserWindow: Banner, targets: () => displays, deadline })
    expect(wins.map(win => win.options.x)).toEqual([-368, 1072, 3632])
    for (const win of wins) {
      expect(win.query.deadline).toBe(String(deadline))
      expect(win.options.focusable).toBe(false)
      expect(win.setIgnoreMouseEvents).toHaveBeenCalledWith(true)
      expect(win.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, expect.objectContaining({ visibleOnFullScreen: true }))
    }
    displays = displays.slice(1)
    screen.emit('display-removed')
    wins[0].emit('ready-to-show')
    expect(wins[0].showInactive).not.toHaveBeenCalled()
    expect(wins[0].destroy).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(3000)
    displays.push({ id: 4, workArea: { x: 0, y: -900, width: 1440 } })
    screen.emit('display-added')
    expect(wins[3].options.y).toBe(-900)
    expect(wins[3].query.expires).toBe(wins[1].query.expires)
    vi.advanceTimersByTime(4000)
    session.close()
    expect(screen.eventNames()).toEqual([])
    for (const win of wins) expect(win.destroy).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
})

it('withdraws a loading banner before it can flash after pause', () => {
  const screen = new EventEmitter()
  const win = Object.assign(new EventEmitter(), {
    setIgnoreMouseEvents: vi.fn(),
    setVisibleOnAllWorkspaces: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    showInactive: vi.fn(),
    isDestroyed: () => false,
    destroy: vi.fn(),
    loadFile: async () => {}
  })
  const session = showAdvanceBanners({
    screen,
    BrowserWindow: function () { return win },
    targets: () => [{ id: 1, workArea: { x: 0, y: 24, width: 1280 } }],
    deadline: Date.now() + 30000
  })
  session.close()
  win.emit('ready-to-show')
  expect(win.showInactive).not.toHaveBeenCalled()
  expect(win.destroy).toHaveBeenCalledOnce()
  expect(screen.eventNames()).toEqual([])
})
