// Matching Electron runtime, isolated profile, production ASAR in QA VM.
import { app, BrowserWindow, Tray, nativeTheme, screen } from 'electron'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
const root = resolve(process.env.QA_APP || 'Rest Spark.app', 'Contents/Resources/app.asar/app')
const profile = mkdtempSync('/tmp/rs-popover-')
app.setPath('userData', profile)
app.setPath('logs', profile)
const language = process.env.QA_LANG || 'zh-CN'
const old = process.env.QA_BEFORE
const deadline = new Date()
deadline.setDate(deadline.getDate() + 1)
deadline.setHours(6, 0, 0, 0)
writeFileSync(profile + '/config.json', JSON.stringify({
  isFirstRun: false,
  language,
  manualPauseUntil: +deadline,
  _migratedOpenAtLogin: true,
  openAtLogin: false,
  naturalBreaks: false,
  silentNotifications: true,
  monitorDnd: true,
  disableAppUpdateFeatures: true
}))
const { default: Dnd } = await import(root + '/utils/dndManager.js')
let focus = null
Dnd.prototype._doNotDisturb = async () => focus
let tray
const listen = Tray.prototype.on
Tray.prototype.on = function (...args) {
  tray = this
  return listen.apply(this, args)
}
app.getLoginItemSettings = () => ({ openAtLogin: false })
app.setLoginItemSettings = () => { throw new Error('unexpected login change') }
const find = page => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/' + page + '.html'))
async function wait (fn, label) {
  for (let i = 0; i < 200; i++) {
    if (await fn()) return
    await delay(100)
  }
  throw new Error(label)
}
await import(root + '/main.js')
app.whenReady().then(async () => {
  await wait(() => tray && find('process'), 'startup')
  await delay(600)
  nativeTheme.themeSource = 'light'
  const setToolTip = tray.setToolTip.bind(tray)
  let tooltip
  tray.setToolTip = value => {
    tooltip = value
    return setToolTip(value)
  }
  app.focus({ steal: true })
  tray.emit('click')
  await wait(() => find('tray-popover')?.isVisible(), 'tray')
  const panel = find('tray-popover')
  const run = code => panel.webContents.executeJavaScript(code)
  const check = code => wait(() => {
    assert.ok(panel.isVisible(), 'Tray hidden while waiting for ' + code)
    return run(code)
  }, code)
  const click = id => run('document.getElementById("' + id + '").click()')
  const capture = async (win, name) => {
    assert.ok(win.isVisible(), name + ' hidden before capture')
    const image = await win.webContents.capturePage()
    assert.ok(!image.isEmpty() && win.isVisible(), name + ' missing frame')
    const pixels = image.toBitmap()
    if (win === panel && !old) {
      // Sample the flat left inset away from the transparent corner radius.
      const { width, height } = image.getSize()
      const scale = Math.sqrt(pixels.length / (4 * width * height))
      const offset = Math.floor(height * scale / 2) * Math.round(width * scale) + Math.round(8 * scale)
      assert.equal(pixels[offset * 4 + 3], 255, name + ' background must block underlying windows')
    }
    let min = 255
    let max = 0
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] < 200) continue
      min = Math.min(min, pixels[i])
      max = Math.max(max, pixels[i])
    }
    assert.ok(max - min > 32, name + ' blank capture')
    writeFileSync((old ? 'before' : language + '-' + name) + '.png', image.toPNG())
  }
  const measure = async (name, condition) => {
    await check(condition)
    await delay(320)
    const data = await run(`(() => {
      const surface = document.querySelector('main')
      const bottom = document.querySelector('#options').hidden ? '#summary' : '#cancel'
      const bounds = document.querySelector(bottom).getBoundingClientRect()
      const buttons = [...document.querySelectorAll('button')].filter(b => b.offsetWidth)
      return { width: innerWidth, height: innerHeight, content: surface.scrollHeight,
        extra: Math.max(surface.scrollHeight - surface.clientHeight, document.documentElement.scrollHeight - innerHeight),
        horizontal: Math.max(surface.scrollWidth - surface.clientWidth, document.documentElement.scrollWidth - innerWidth),
        bottom: innerHeight - bounds.bottom,
        badButton: buttons.some(b => b.offsetHeight < 24 || b.getBoundingClientRect().bottom > innerHeight || b.scrollWidth > b.clientWidth),
        focus: !document.querySelector('#focus-unavailable').hidden }
    })()`)
    console.log(language, name, JSON.stringify(data))
    await capture(panel, name)
    if (old) return
    assert.equal(tooltip, '', name + ' must suppress native tooltip')
    assert.equal(data.extra, 0)
    assert.equal(data.horizontal, 0)
    assert.equal(data.badButton, false)
    assert.ok(data.bottom >= 12 && data.bottom <= 18)
    assert.ok(panel.getBounds().height < screen.getPrimaryDisplay().workArea.height)
  }
  await measure('paused', '!!document.querySelector("main.loaded") && !document.querySelector("#resume").hidden && !document.querySelector("#focus-unavailable").hidden')
  if (old) return app.exit(0)
  if (process.argv.includes('--details')) {
    await delay(10500)
    assert.ok(panel.isVisible())
    assert.equal(tooltip, '', 'periodic refresh must keep the tooltip hidden')
    panel.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    panel.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
    await wait(() => !panel.isVisible() && tooltip?.length, 'Escape restores tooltip')
    tray.emit('click')
    await wait(() => panel.isVisible(), 'reopen after Escape')
    await check('!!document.querySelector("main.loaded")')
  }
  await click('change')
  await measure('options', 'document.querySelectorAll("#choices button").length === 5')
  await click('cancel')
  await measure('back', 'document.querySelector("#options").hidden')
  await click('resume')
  await measure('running', '!document.querySelector("#next-card").hidden')
  focus = false
  await measure('known', 'document.querySelector("#focus-unavailable").hidden')
  nativeTheme.themeSource = 'dark'
  focus = true
  await measure('protected', 'document.querySelector("#status-card").dataset.view === "protected"')
  focus = null
  await measure('dark', '!document.querySelector("#focus-unavailable").hidden && !document.querySelector("#next-card").hidden')
  if (process.argv.includes('--details')) {
    // Inspect the menu Electron receives without triggering Quit or any external link.
    let menu
    const original = tray.popUpContextMenu
    try {
      tray.popUpContextMenu = value => { menu = value }
      tray.emit('right-click')
      const groups = menu.items.filter(item => item.submenu)
      assert.deepEqual(groups.map(group => group.submenu.items.length), [2, 5])
      for (const group of groups) {
        const labels = group.submenu.items.map(item => item.label)
        assert.ok(labels.every(label => label.trim() && !label.includes('main.')))
        console.log('SUBMENU', group.label, labels.join(' / '))
      }
      assert.ok(menu.items.some(item => item.role === 'quit'))
    } finally {
      tray.popUpContextMenu = original
    }
    tray.emit('click')
    await wait(() => panel.isVisible(), 'after context menu')
    await check('!!document.querySelector("main.loaded")')
  }
  await click('pause')
  await check('!!document.querySelector("#choices button")')
  await run('document.querySelector("#choices button:last-child").click()')
  await measure('morning', '!document.querySelector("#resume").hidden')
  tray.emit('click')
  await wait(() => !panel.isVisible(), 'tray dismissed')
  assert.ok(tooltip?.length, 'toggle restores tooltip')
  tray.emit('click')
  await wait(() => panel.isVisible(), 'tray reopened')
  await measure('reopen', '!!document.querySelector("main.loaded") && !document.querySelector("#resume").hidden')
  await click('settings')
  await wait(() => find('preferences')?.isVisible(), 'preferences')
  assert.ok(tooltip?.length, 'opening preferences restores tooltip')
  const prefs = find('preferences')
  if (process.argv.includes('--details')) {
    await checkDetails(prefs)
    return app.exit(0)
  }
  const inspect = code => prefs.webContents.executeJavaScript(code)
  await delay(500)
  for (const width of [860, 701, 700, 699, 541, 540, 539, 480]) {
    prefs.setSize(width, 700)
    await delay(120)
    for (const page of ['settings', 'schedule', 'theme', 'about']) {
      await inspect(`document.querySelector('[data-section="${page}"]').click()`)
      await delay(100)
      const metrics = await inspect(`(() => {
        const view = document.querySelector('.settings-page:not(.hidden)')
        const navbar = document.querySelector('.navigation')
        const nested = [...view.querySelectorAll('*')].filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1 &&
          ['auto','scroll'].includes(getComputedStyle(el).overflowX)).map(el => el.className)
        return [view.scrollWidth-view.clientWidth,navbar.scrollWidth-navbar.clientWidth,navbar.scrollHeight-navbar.clientHeight,nested.length]
      })()`)
      console.log(page, width, JSON.stringify(metrics))
      assert.deepEqual(metrics, [0, 0, 0, 0])
      if ([860, 480, 541].includes(width)) await capture(prefs, page + width)
      if (page === 'about') {
        console.log('About scroll', width, await inspect('document.querySelector(".about").scrollHeight - document.querySelector(".about").clientHeight'))
      }
      if (page === 'schedule' && [860, 541, 480].includes(width)) {
        for (const i of [0, 1, 2, 3]) {
          await inspect(`document.querySelectorAll('[data-presets]')[${i}].scrollIntoView({ block: 'center' })`)
          await delay(75)
          await inspect(`document.querySelectorAll('[data-presets]')[${i}].click()`)
          await wait(() => inspect('!!document.querySelector(".schedule-popover:popover-open")'), 'preset')
          const overflow = await inspect(`(() => {
            const list = document.querySelector('.schedule-popover')
            return [list.scrollHeight - list.clientHeight, list.scrollWidth - list.clientWidth]
          })()`)
          console.log('Preset', width, i, JSON.stringify(overflow))
          assert.deepEqual(overflow, [0, 0])
          if (i === 1) await capture(prefs, 'presets' + width)
          await inspect(`document.querySelectorAll('[data-presets]')[${i}].click()`)
        }
      }
    }
  }
  prefs.close()
  for (const [command, page] of [['mini', 'microbreak'], ['long', 'break']]) {
    nativeTheme.themeSource = command === 'mini' ? 'light' : 'dark'
    app.emit('second-instance', {}, [], '', [command])
    await wait(() => find(page)?.isVisible(), page)
    const win = find(page)
    await delay(500)
    const metrics = await win.webContents.executeJavaScript('[document.documentElement.scrollWidth-innerWidth,document.documentElement.scrollHeight-innerHeight]')
    console.log(page, JSON.stringify(metrics))
    assert.deepEqual(metrics, [0, 0])
    await capture(win, page)
    await win.webContents.executeJavaScript('document.getElementById("close").click()')
    await wait(() => win.isDestroyed(), 'close')
  }
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })

async function checkDetails (prefs) {
  const inspect = code => prefs.webContents.executeJavaScript(code)
  await delay(500)
  const prefix = 'new'
  const snap = async (win, label) => {
    await delay(160)
    writeFileSync(prefix + '-' + label + '.png', (await win.webContents.capturePage()).toPNG())
  }
  const verify = (ok, label) => {
    console.log('DETAIL', label, ok)
    assert.ok(ok, label)
  }
  await inspect("document.querySelector('[data-section=schedule]').click()")
  prefs.setSize(860, 640)
  await snap(prefs, 'schedule')
  verify(await inspect('[...document.querySelectorAll("[data-adjust]")].every(b => b.offsetWidth >= 24 && b.offsetHeight >= 24)'), 'stepper-size')
  await inspect('document.querySelector("[data-presets]").click()')
  await delay(250)
  await snap(prefs, 'presets')
  verify(await inspect('document.activeElement.matches("[aria-pressed=true]")'), 'selected-focus')
  const send = keyCode => {
    for (const type of ['keyDown', 'keyUp']) prefs.webContents.sendInputEvent({ type, keyCode })
  }
  send('Right')
  await delay(80)
  verify(await inspect('document.activeElement.previousElementSibling?.matches("[aria-pressed=true]")'), 'arrow-navigation')
  send('Escape')
  await delay(120)
  verify(await inspect('document.activeElement.matches("[data-presets]") && !document.querySelector(":popover-open")'), 'escape-focus')
  await inspect('document.querySelector("[data-adjust]").click()')
  send('Escape')
  await delay(120)
  verify(await inspect('!document.querySelector(".schedule-editor-actions:not([hidden])")'), 'cancel-edit')
  for (const width of [541, 480, 461, 460, 459, 390, 320]) {
    prefs.setSize(width, 620)
    await delay(160)
    for (const page of ['settings', 'schedule', 'theme', 'about']) {
      await inspect(`document.querySelector('[data-section="${page}"]').click()`)
      await delay(80)
      const extra = await inspect(`(() => {
        const view = document.querySelector('.settings-page:not(.hidden)')
        return view.scrollWidth - view.clientWidth
      })()`)
      if (extra || width === 320) await snap(prefs, page + width)
      verify(!extra, page + width + '-extra-' + extra)
    }
  }
  prefs.setSize(860, 640)
  await inspect('document.querySelector("#licenses summary").click();document.querySelector("#licenses").scrollIntoView()')
  await snap(prefs, 'licenses')
  await inspect('document.querySelector("#licenses summary").click()')
  prefs.close()
  for (const [command, page] of [['mini', 'microbreak'], ['long', 'break']]) {
    nativeTheme.themeSource = command === 'mini' ? 'light' : 'dark'
    app.emit('second-instance', {}, [], '', [command])
    await wait(() => find(page)?.isVisible(), page)
    const win = find(page)
    const runBreak = code => win.webContents.executeJavaScript(code)
    await delay(500)
    win.focus()
    for (const id of ['postpone', 'close']) {
      const point = await runBreak(`(() => { const r = document.getElementById('${id}').getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)} })()`)
      win.webContents.sendInputEvent({ type: 'mouseMove', ...point })
      await snap(win, page + id)
      const data = await runBreak(`(() => {
        const button = document.getElementById('${id}')
        const tip = button.querySelector('.tiptext')
        const r = tip.getBoundingClientRect()
        const b = button.getBoundingClientRect()
        return {show: getComputedStyle(tip).visibility === 'visible' && r.width > 0, offset: Math.abs(r.x + r.width/2 - b.x - b.width/2), expected: !button.disabled && (button.id === 'postpone' || document.querySelector('#postpone').disabled)}
      })()`)
      console.log('TOOLTIP', page, id, JSON.stringify(data))
      verify(data.show === data.expected && (!data.show || data.offset <= 1), page + id)
    }
    await runBreak('document.getElementById("close").click()')
    await wait(() => win.isDestroyed(), 'close')
  }
}
