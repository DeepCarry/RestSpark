/* global WebSocket */
// Run with Node 24 from an isolated QA desktop containing the candidate app.
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, openSync } from 'node:fs'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const app = resolve(process.env.QA_EXECUTABLE || 'Rest Spark.app/Contents/MacOS/Rest Spark')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const port = 24176
const pages = () => fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json()).catch(() => [])
async function until (fn, message) {
  for (let i = 0; i < 100; i++) {
    const value = await fn()
    if (value) return value
    await delay(100)
  }
  throw new Error(message)
}

async function connect (page) {
  const target = await until(async () => (await pages()).find(p => p.url.endsWith('/' + page + '.html')), page)
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  const pending = new Map()
  socket.onmessage = ({ data }) => {
    const { id, result, error } = JSON.parse(data)
    if (!pending.has(id)) return
    const { resolve, reject } = pending.get(id)
    pending.delete(id)
    if (error) reject(new Error(error.message))
    else resolve(result)
  }
  let id = 0
  const send = (method, params) => new Promise((resolve, reject) => {
    const request = ++id
    const timeout = setTimeout(() => {
      pending.delete(request)
      reject(new Error('CDP timeout: ' + page + ' ' + method))
    }, 20000)
    pending.set(request, {
      resolve: value => { clearTimeout(timeout); resolve(value) },
      reject: error => { clearTimeout(timeout); reject(error) }
    })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const run = async expression => {
    const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || expression)
    return response.result.value
  }
  const click = id => run('document.getElementById("' + id + '").click()')
  const wait = expression => until(() => run(expression), expression)
  const shot = async name => {
    await delay(220)
    const { data } = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(name + '.png', Buffer.from(data, 'base64'))
  }
  return { run, wait, click, shot, send }
}

// Let CDP acknowledge the command before the renderer tears down its socket.
async function closeGuide (run) {
  await run('setTimeout(() => document.getElementById("done").click(), 50)')
  await until(async () => !(await pages()).some(p => p.url.endsWith('/welcome.html')), 'finish guide')
}

async function test (name, config, check, existing) {
  const profile = existing || mkdtempSync('/tmp/rs-qa-')
  const file = profile + '/config.json'
  if (!existing && config !== null) {
    writeFileSync(file, JSON.stringify({
      isFirstRun: true,
      openAtLogin: false,
      _migratedOpenAtLogin: true,
      language: 'zh-CN',
      themeSource: 'light',
      naturalBreaks: false,
      monitorDnd: false,
      disableAppUpdateFeatures: true,
      silentNotifications: true,
      ...config
    }))
  }
  const log = openSync(name + '.log', 'w')
  const launch = (...args) => spawn(app, ['--user-data-dir=' + profile, ...args], { env, stdio: ['ignore', log, log] })
  assert.equal((await pages()).length, 0)
  const child = launch('--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + port)
  try {
    await until(async () => (await pages()).some(p => p.url.endsWith('/process.html')), 'process ' + name)
    await check({ launch, read: () => JSON.parse(readFileSync(file)) })
    console.log('PASS', name)
  } finally {
    child.kill('SIGKILL')
    await until(() => child.exitCode !== null || child.signalCode, 'exit')
    await delay(300)
  }
  return profile
}

async function checkLayout (page, stage) {
  const { run, send } = page
  const checks = async (label, full) => {
    const layout = await run(`(() => {
      const root = document.documentElement
      const section = document.querySelector('section:not([hidden])')
      const center = node => {
        const rect = node.getBoundingClientRect()
        return rect.left + rect.width / 2
      }
      const centerTarget = section.querySelector('.clock, .menu-example img, .presets, .setup-settings')
      const nodes = [...section.querySelectorAll('button, input, summary')].filter(node => node.offsetWidth)
      const rects = nodes.map(node => node.getBoundingClientRect())
      const overlap = rects.some((a, i) => rects.slice(i + 1).some(b =>
        Math.min(a.right, b.right) > Math.max(a.left, b.left) && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top)))
      return {
        collision: [...document.querySelectorAll('.steps, section:not([hidden]) h1, .brand-icon, #preview-note')].some(node => {
          const r = node.getBoundingClientRect()
          const picker = document.querySelector('#language').getBoundingClientRect()
          return r.width && picker.width && r.top < picker.bottom && r.bottom > picker.top &&
            (node.id === 'steps' ? [...node.children].some(el => el.getBoundingClientRect().right + 8 > picker.left) : r.right > picker.left)
        }),
        overflow: root.scrollWidth - root.clientWidth,
        scroll: root.scrollHeight - root.clientHeight,
        offset: Math.abs(center(centerTarget) - root.clientWidth / 2),
        overlap,
        artwork: parseFloat(getComputedStyle(document.querySelector('.eyes'), '::before').height)
      }
    })()`)
    const message = label + ' ' + JSON.stringify(layout)
    assert.equal(layout.collision, false, message)
    assert.equal(layout.overflow, 0, message)
    assert.equal(layout.overlap, false, message)
    assert.ok(layout.offset <= 1, message)
    if (full) assert.equal(layout.scroll, 0, message)
    if (stage === 'mode') assert.ok(layout.artwork > 40, message)
  }
  await checks(stage, true)
  for (const width of [320, 500, 639, 640, 641, 739, 740, 741, 820, 1280]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 550, deviceScaleFactor: 1, mobile: false })
    await checks(stage + width, false)
  }
  await run('document.body.dir = "rtl"')
  await checks(stage + ' RTL', false)
  await run('document.body.dir = "ltr"')
  await send('Emulation.clearDeviceMetricsOverride', {})
  await delay(120)
}

async function guide () {
  const page = await connect('welcome')
  await page.wait('!!document.querySelector("#next")?.onclick')
  return page
}

const ready = '!document.querySelector("#ready").hidden && !!document.querySelector("#status").textContent'
const state = 'window.onboarding.state()'
const demo = '!document.querySelector("#demo").hidden'
const select = name => 'document.querySelector("[value=' + name + ']").click()'
async function mouse (page, selector, hover = false) {
  const point = await page.run(`(() => {
    const box = document.querySelector('${selector}').getBoundingClientRect()
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
  })()`)
  await page.send('Input.dispatchMouseEvent', { ...point, type: 'mouseMoved' })
  if (hover) return
  for (const type of ['mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { ...point, type, button: 'left', clickCount: 1 })
  }
}

async function keyPress (page, key, code) {
  for (const type of ['keyDown', 'keyUp']) {
    await page.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code, text: key === 'Enter' && type === 'keyDown' ? '\r' : undefined })
  }
}

async function openMenu (page, label, id = 'language') {
  const selector = '#' + id
  await mouse(page, selector)
  await page.wait(`document.querySelector('${selector}').matches(':open')`)
  await page.shot('menu-' + label)
  const data = await page.run(`(() => {
    const select = document.querySelector('${selector}')
    const rect = select.getBoundingClientRect()
    const rows = [...select.options].map(o => o.getBoundingClientRect())
    const chosen = getComputedStyle(select.selectedOptions[0])
    const first = rows[0]
    return {
      appearance: getComputedStyle(select, '::picker(select)').appearance,
      bg: chosen.backgroundColor, offset: rect.right - first.right, gap: first.top - rect.bottom,
      size: rows.length, height: first.height,
      visible: rows.every(r => r.height >= 24 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight)
    }
  })()`)
  console.log('Menu', label, JSON.stringify(data))
  assert.equal(data.appearance, 'base-select')
  assert.notEqual(data.bg, 'rgba(0, 0, 0, 0)')
  if (label.startsWith('prefs')) return
  assert.equal(data.size, 4)
  assert.equal(data.visible, true)
  assert.equal(data.height, 28)
  assert.ok(Math.abs(data.offset - 5) <= 1 && Math.abs(data.gap - 13) <= 1)
}

for (const themeSource of ['light', 'dark']) {
  await test('menu-' + themeSource, { themeSource, followSystemLanguage: true }, async ({ read }) => {
    const page = await guide()
    const { wait, shot, send } = page
    const before = read().language
    await shot('menu-closed-' + themeSource)
    const point = await page.run(`(() => {
      const box = document.querySelector('#next').getBoundingClientRect()
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    })()`)
    await send('Input.dispatchMouseEvent', { ...point, type: 'mouseMoved' })
    await shot('menu-next-hover-' + themeSource)
    await send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 })
    await wait('document.querySelector("#next").matches(":active")')
    await shot('menu-next-down-' + themeSource)
    await send('Input.dispatchMouseEvent', { x: 8, y: 8, type: 'mouseMoved', buttons: 1 })
    await send('Input.dispatchMouseEvent', { x: 8, y: 8, type: 'mouseReleased', button: 'left', clickCount: 1 })
    await wait('!document.querySelector("#next").matches(":active") && !document.querySelector("#mode-step").hidden')
    await shot('menu-next-cancel-' + themeSource)
    await openMenu(page, themeSource)
    await mouse(page, '#language option[value=en]', true)
    await shot('menu-hover-' + themeSource)
    await keyPress(page, 'Escape', 27)
    await wait('!document.querySelector("#language").matches(":open")')
    assert.equal(read().language, before)
    await shot('menu-cancel-' + themeSource)
    await openMenu(page, 'again-' + themeSource)
    await mouse(page, '#language option[value=en]')
    await wait('document.documentElement.lang === "en" && !document.querySelector("#language").disabled')
    await shot('menu-applied-' + themeSource)
    await openMenu(page, 'english-' + themeSource)
    await keyPress(page, 'ArrowUp', 38)
    await shot('menu-focus-' + themeSource)
    await keyPress(page, 'Enter', 13)
    await wait('document.documentElement.lang === "zh-TW"')
    await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 480, deviceScaleFactor: 2, mobile: false })
    await openMenu(page, 'narrow-' + themeSource)
    await mouse(page, '#mode-step')
    await wait('!document.querySelector("#language").matches(":open")')
    assert.equal(read().language, 'zh-TW')
  })
}

await test('prefs-pickers', { isFirstRun: false, language: 'en' }, async ({ launch }) => {
  launch('preferences')
  const page = await connect('preferences')
  await page.wait('!!document.querySelector("#language")?.onchange')
  for (const id of ['language', 'morningHour', 'trayIconStyle']) {
    await page.run(`document.querySelector('[data-section="${id === 'trayIconStyle' ? 'theme' : 'settings'}"]').click()`)
    await delay(160)
    await page.run(`document.getElementById('${id}').scrollIntoView({block:'center'})`)
    await delay(250)
    await openMenu(page, 'prefs-' + id, id)
    const previous = await page.run(`document.getElementById('${id}').value`)
    for (const [key, code, index] of [['End', 35, 'last'], ['Home', 36, 'first']]) {
      await keyPress(page, key, code)
      await delay(160)
      await page.shot('menu-' + id + '-' + index)
      assert.equal(await page.run(`document.querySelector('#${id} option:${index}-child').matches(':focus')`), true)
    }
    await keyPress(page, 'Escape', 27)
    await page.wait(`!document.querySelector('#${id}').matches(':open')`)
    assert.equal(await page.run(`document.getElementById('${id}').value`), previous)
  }
})

async function switchLanguage (page, value, expected) {
  await page.run(`(() => {
    const picker = document.getElementById('language')
    picker.value = '${value}'
    picker.dispatchEvent(new Event('change'))
  })()`)
  await page.wait(`document.documentElement.lang === '${expected}' && !document.getElementById('language').disabled`)
  assert.equal(await page.run('document.getElementById("language").value'), value)
}

await test('ui-settings', { isFirstRun: false, language: 'zh-CN', disableAppUpdateFeatures: false, checkNewVersion: false }, async ({ launch, read }) => {
  launch('preferences')
  const page = await connect('preferences')
  const { run, wait, shot, send } = page
  await wait('!!document.querySelector("#language")?.onchange')
  async function tap (selector) {
    await run(`document.querySelector('${selector}').scrollIntoView({block:"center"})`)
    await delay(100)
    await mouse(page, selector)
    await delay(180)
  }
  await tap('[data-section=settings]')
  await tap('[for=fullscreen]')
  assert.equal(read().fullscreen, true)
  await tap('[for=window]')
  assert.equal(read().fullscreen, false)
  await tap('[data-section=schedule]')
  await tap('[for=enableMiniBreaks]')
  await tap('[for=enableLongBreaks]')
  await wait('!!document.querySelector(".schedule-notice:not([hidden])")')
  await shot('ui-guard')
  assert.equal(read().break, true)
  await tap('[for=enableMiniBreaks]')
  assert.equal(await run('!!document.querySelector(".schedule-notice:not([hidden])")'), false)
  const trigger = '[data-editor-for=miniBreakFor] [data-presets]'
  await tap(trigger)
  await wait('!!document.querySelector(".schedule-custom")')
  await shot('ui-preset')
  await mouse(page, '.schedule-custom')
  await wait('document.activeElement.id === "miniBreakFor"')
  await send('Input.insertText', { text: '35' })
  await keyPress(page, 'Enter', 13)
  await wait('document.getElementById("miniBreakFor").getAttribute("aria-invalid")==="true"')
  await shot('ui-invalid')
  await keyPress(page, 'Escape', 27)
  await wait('document.getElementById("miniBreakFor").value === "30"')
  await tap(trigger)
  await wait('!!document.querySelector(":popover-open")')
  await mouse(page, '[data-preset-value="90"]')
  await until(() => read().microbreakDuration === 90000, 'applied value')
  await shot('ui-applied')
  await tap('[data-section=theme]')
  await tap('[for=appearance-dark]')
  await wait('matchMedia("(prefers-color-scheme: dark)").matches')
  await shot('ui-theme')
  await tap('[data-section=about]')
  await shot('ui-about')
  await tap('#check-updates')
  await wait('!document.querySelector("#check-updates").disabled')
  await shot('ui-update')
  await tap('#licenses summary')
  await wait('document.querySelector("#licenses").open')
  await shot('ui-licenses')
  await tap('#licenses summary')
  assert.equal(await run('document.querySelector("#licenses").open'), false)
  await tap('[data-section=settings]')
  await tap('#view-onboarding')
  const review = await guide()
  await mouse(review, '#next')
  await mouse(review, '#complete')
  await review.wait(ready)
  await mouse(review, '#location summary')
  await review.wait('document.querySelector("details").open')
  await review.shot('ui-guide-help')
  await mouse(review, '#location summary')
  await mouse(review, '#done')
  assert.equal(read().microbreakDuration, 90000)
})

// No seeded config. Set QA_SYSTEM_LANGUAGE to the expected guide locale on this desktop.
if (process.env.QA_SYSTEM_LANGUAGE) {
  const expected = process.env.QA_SYSTEM_LANGUAGE
  const fresh = await test('system', null, async ({ read }) => {
    const page = await guide()
    const { run, click, shot, wait } = page
    await shot('system-mode')
    assert.equal(read().language, expected)
    assert.equal(await run('document.documentElement.lang'), expected)
    assert.equal(await run('document.getElementById("language").value'), 'auto')
    await checkLayout(page, 'mode')
    await run(select('deep'))
    await switchLanguage(page, 'en', 'en')
    assert.equal(await run('document.querySelector("input[name=preset]:checked").value'), 'deep')
    assert.match(await run('document.querySelector("h1").innerText'), /break/)
    await shot('switch-en')
    await click('next')
    await wait('!document.querySelector("#skip").disabled')
    await click('login')
    await switchLanguage(page, 'zh-TW', 'zh-TW')
    assert.equal(await run('document.getElementById("login").checked'), true)
    assert.equal(await run('document.getElementById("prefs").hidden'), false)
    await shot('switch-tw')
    await switchLanguage(page, 'auto', expected)
    assert.equal(read().followSystemLanguage, true)
    await switchLanguage(page, 'en', 'en')
    assert.equal(read().followSystemLanguage, false)
    assert.equal(await run('window.onboarding.chooseLanguage("invalid")'), null)
    assert.equal(read().language, 'en')
  })
  await test('language-restart', {}, async ({ read }) => {
    const page = await guide()
    assert.equal(await page.run('document.documentElement.lang'), 'en')
    await page.click('next')
    await page.wait('!document.querySelector("#skip").disabled')
    await page.click('skip')
    await page.wait(ready)
    await switchLanguage(page, 'zh-CN', 'zh-CN')
    assert.equal(read().language, 'zh-CN')
    await page.shot('switch-ready')
  }, fresh)
}

for (const [name, language, minutes] of [['balanced', 'zh-CN', 30], ['eyes', 'zh-TW', 20], ['deep', 'en', 50]]) {
  const profile = await test(name, { language, themeSource: name === 'deep' ? 'dark' : 'light' }, async ({ read, launch }) => {
    const { run, wait, click, shot, send } = await guide()
    await shot(name + '-mode')
    await checkLayout({ run, send }, 'mode')
    const { nodes } = await send('Accessibility.getFullAXTree', {})
    assert.equal(nodes.filter(node => node.role?.value === 'radio' && node.name?.value).length, 3)
    await run(select(name))
    await click('next')
    await wait('!document.querySelector("#skip").disabled')
    await click('focus')
    await click('back')
    await run(select(name === 'eyes' ? 'deep' : 'eyes'))
    await click('next')
    await wait('!document.querySelector("#skip").disabled')
    assert.equal(await run('document.getElementById("focus").checked'), false)
    await click('back')
    await run(select(name))
    await click('next')
    await wait('!document.querySelector("#skip").disabled')
    await shot(name + '-plan')
    await checkLayout({ run, send }, 'plan')
    await run('document.getElementById("complete").click();document.getElementById("complete").click()')
    await wait(ready)
    const before = await run(state)
    console.log(name, JSON.stringify(before), await run('document.getElementById("status").innerText'))
    assert.equal(before.preset, name)
    assert.equal(read().onboardingVersion, 1)
    assert.ok(Math.abs(before.nextAt - Date.now() - minutes * 60000) < 5000)
    await shot(name + '-ready')
    await checkLayout({ run, send }, 'ready')
    const measure = async () => {
      await wait('!document.getElementById("try").disabled')
      // Observe first paint and dismissal on the same monotonic renderer clock.
      await run(`(() => {
        const panel = document.getElementById('demo')
        window.measurement = new Promise(resolve => {
          let first
          const observer = new MutationObserver(() => {
            if (!panel.hidden) requestAnimationFrame(() => { first = performance.now() })
            else {
              observer.disconnect()
              resolve({ elapsed: performance.now() - first, visible: !document.hidden })
            }
          })
          observer.observe(panel, { attributes: true, attributeFilter: ['hidden'] })
          setTimeout(() => { observer.disconnect(); resolve({ timeout: true }) }, 15000)
        })
        document.getElementById('try').click()
      })()`)
    }
    if (name === 'balanced') await measure()
    else await click('try')
    await wait(demo)
    await shot(name + '-demo')
    const clockOffsets = await run(`['.clock', '#remaining', '#idea', '#end'].map(selector => {
      const rect = document.querySelector(selector).getBoundingClientRect()
      return Math.abs(rect.left + rect.width / 2 - document.documentElement.clientWidth / 2)
    })`)
    assert.ok(clockOffsets.every(offset => offset <= 1), JSON.stringify(clockOffsets))
    if (name === 'balanced') {
      for (let i = 0; i < 3; i++) {
        if (i) await measure()
        const timing = await run('window.measurement')
        console.log('Preview time', timing)
        assert.ok(timing.visible && Math.abs(timing.elapsed - 10000) < 500)
      }
    } else if (name === 'deep') {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' })
    } else await click('end')
    await wait(ready)
    assert.ok(Math.abs((await run(state)).nextAt - before.nextAt) < 200)
    if (name === 'eyes') {
      await wait('!document.getElementById("try").disabled')
      await click('try')
      await wait(demo)
      await run('setTimeout(() => window.close(), 50)')
      await until(async () => !(await pages()).some(p => p.url.endsWith('/welcome.html')), 'quit during preview')
      assert.equal(read().isFirstRun, false)
      return
    }
    if (name === 'balanced') {
      launch('toggle')
      await wait('document.getElementById("status").innerText.includes("暂停")')
      await shot('paused')
      launch('resume')
      await wait('document.getElementById("status").innerText.includes("分钟")')
      await click('try')
      await wait(demo)
      launch('mini')
      await until(async () => (await pages()).some(p => p.url.endsWith('/microbreak.html')), 'real break')
      await wait(ready)
      await delay(1200)
      assert.equal((await run(state)).active, true)
    }
    await closeGuide(run)
  })
  if (name === 'balanced') {
    await test('restart', {}, async () => {
      await delay(800)
      assert.ok(!(await pages()).some(p => p.url.endsWith('/welcome.html')))
    }, profile)
  }
}

for (const [name, config] of [
  ['keep', {}],
  ['custom', { microbreakInterval: 1500000, showTrayIcon: false }],
  ['disabled', { microbreak: false, break: false }]
]) {
  await test(name, config, async ({ read }) => {
    const { run, click, wait, shot, send } = await guide()
    const initial = await run(state)
    if (name === 'custom') {
      await send('Emulation.setDeviceMetricsOverride', { width: 460, height: 390, deviceScaleFactor: 1, mobile: false })
      assert.equal(await run('document.documentElement.scrollWidth <= innerWidth'), true)
      await shot('narrow')
    }
    await click('next')
    await wait('!document.querySelector("#skip").disabled')
    const before = read()
    await click('login')
    await click('skip')
    await wait(ready)
    const kept = await run(state)
    assert.equal(kept.preset, initial.preset)
    assert.ok(Math.abs(kept.nextAt - initial.nextAt) < 200)
    assert.equal(read().openAtLogin, before.openAtLogin)
    assert.equal(read().microbreakInterval, before.microbreakInterval)
    if (name === 'keep') {
      assert.equal(kept.preset, 'eyes')
      await run('document.querySelector("summary").click()')
      await wait('!document.getElementById("settings").hidden')
    }
    if (name === 'custom') assert.equal(kept.tray, false)
    if (name === 'disabled') assert.equal(kept.enabled, false)
    await shot(name)
    await click('settings')
    await connect('preferences')
  })
}

const unfinished = await test('unfinished', {}, async ({ read }) => {
  const { click, run } = await guide()
  await click('next')
  await run('setTimeout(() => window.close(), 50)')
  await until(async () => !(await pages()).some(p => p.url.endsWith('/welcome.html')), 'close unfinished guide')
  assert.equal(read().isFirstRun, true)
})
await test('reopen', {}, async () => { await guide() }, unfinished)

await test('upgrade', { isFirstRun: false, microbreakInterval: 2100000 }, async ({ launch, read }) => {
  await delay(500)
  assert.ok(!(await pages()).some(p => p.url.endsWith('/welcome.html')))
  launch('preferences')
  const prefs = await connect('preferences')
  await prefs.wait('!!document.querySelector("#view-onboarding")?.onclick')
  const before = read()
  await prefs.click('view-onboarding')
  const { run, click, wait, shot } = await guide()
  const initial = await run(state)
  await switchLanguage({ run, wait }, 'en', 'en')
  assert.deepEqual(read(), before)
  await switchLanguage({ run, wait }, 'zh-CN', 'zh-CN')
  await run(select('deep'))
  await click('next')
  assert.equal(await run('document.querySelector("#skip").hidden'), true)
  await click('login')
  await click('complete')
  await wait(ready)
  await shot('readonly')
  await click('try')
  await wait(demo)
  assert.equal(await run('document.getElementById("kind").innerText'), '长休息')
  await click('end')
  assert.ok(Math.abs((await run(state)).nextAt - initial.nextAt) < 200)
  await closeGuide(run)
  assert.deepEqual(read(), before)
})

await test('heads-up', { microbreakInterval: 14500, microbreakNotificationInterval: 10000 }, async () => {
  const { run, click, wait, shot } = await guide()
  await click('next')
  await wait('!document.querySelector("#skip").disabled')
  await click('skip')
  await wait(ready)
  await click('try')
  await wait(demo)
  await wait('document.getElementById("status").innerText.includes("即将")')
  assert.equal((await run(state)).upcoming, true)
  assert.equal(await run('document.getElementById("try").disabled'), true)
  await shot('heads-up')
})

await test('keyboard', {}, async () => {
  const { run, wait, send } = await guide()
  async function key (key, code) {
    for (const type of ['keyDown', 'keyUp']) {
      const text = type === 'keyDown' ? { Enter: '\r', ' ': ' ' }[key] : undefined
      await send('Input.dispatchKeyEvent', { type, key, text, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: code })
    }
  }
  await key('ArrowRight', 39)
  assert.equal(await run('document.querySelector("input[name=preset]:checked").value'), 'deep')
  await key('Tab', 9)
  assert.equal(await run('document.activeElement.id'), 'next')
  await key('Enter', 13)
  await wait('!document.getElementById("prefs").hidden')
  await key('Tab', 9)
  assert.equal(await run('document.activeElement.id'), 'login')
  await key(' ', 32)
  assert.equal(await run('document.querySelector("#login").checked'), true)
})
