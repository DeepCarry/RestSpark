// Run using a matching stock Electron in the QA VM alongside the candidate.
import { app, BrowserWindow, powerMonitor, screen, Tray } from 'electron'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const root = resolve('Rest Spark.app/Contents/Resources/app.asar/app')
const profile = mkdtempSync('/tmp/rs-fault-')
app.setPath('userData', profile)
app.setPath('logs', profile)
const config = profile + '/config.json'
writeFileSync(config, JSON.stringify({
  isFirstRun: true,
  language: 'zh-CN',
  _migratedOpenAtLogin: true,
  openAtLogin: false,
  naturalBreaks: false,
  monitorDnd: true,
  disableAppUpdateFeatures: true,
  pauseForSuspendOrLock: true
}))
let idle = false
const { default: Natural } = await import(root + '/utils/naturalBreaksManager.js')
Object.defineProperty(Natural.prototype, 'isSchedulerCleared', { get: () => idle, set: value => { idle = value } })
let focus = false
let tray
const { default: Dnd } = await import(root + '/utils/dndManager.js')
Dnd.prototype._doNotDisturb = async () => focus
const listen = Tray.prototype.on
Tray.prototype.on = function (...args) {
  tray = this
  return listen.apply(this, args)
}
app.getLoginItemSettings = () => ({ openAtLogin: false })
app.setLoginItemSettings = () => { throw new Error('QA: login item unavailable') }
const { default: Store } = await import(resolve(root, '../node_modules/electron-store/index.js'))
const set = Store.prototype.set
let failSave = true
Store.prototype.set = function (key, ...rest) {
  if (key?.onboardingVersion === 1 && failSave) {
    failSave = false
    throw new Error('QA: storage unavailable')
  }
  return set.call(this, key, ...rest)
}
const find = page => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/' + page + '.html'))
async function wait (test, label) {
  for (let i = 0; i < 80; i++) {
    if (await test()) return
    await delay(100)
  }
  throw new Error(label)
}
await import(root + '/main.js')
app.whenReady().then(async () => {
  await wait(() => find('welcome')?.isVisible(), 'welcome')
  console.log('VM displays', screen.getAllDisplays().length)
  const win = find('welcome')
  const run = code => win.webContents.executeJavaScript(code)
  const click = id => run('document.getElementById("' + id + '").click()')
  const check = code => wait(() => run(code), code)
  const status = text => check('document.getElementById("status").textContent.includes("' + text + '")')
  const capture = async (w, name) => {
    await delay(200)
    writeFileSync(name + '.png', (await w.webContents.capturePage()).toPNG())
  }
  await check('!!document.querySelector("#next")?.onclick')
  win.webContents.setZoomFactor(2)
  await delay(200)
  assert.equal(await run('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true)
  console.log('PASS 200% zoom')
  win.webContents.setZoomFactor(1)
  await click('next')
  await click('login')
  await click('complete')
  await check('!document.getElementById("setup-error").hidden')
  assert.equal(JSON.parse(readFileSync(config)).isFirstRun, true)
  assert.equal(await run('document.querySelector("#login").checked'), true)
  await capture(win, 'save-failed')
  await click('complete')
  await check('!document.getElementById("login-error").hidden')
  await status('均衡')
  assert.equal(JSON.parse(readFileSync(config)).openAtLogin, false, 'failed login item must not be persisted as enabled')
  await capture(win, 'login-failed')
  console.log('PASS injected storage failure, retry and login item failure')
  tray.emit('click')
  await wait(() => find('tray-popover')?.isVisible(), 'tray')
  const panel = find('tray-popover')
  const act = code => panel.webContents.executeJavaScript(code)
  await wait(() => act('!!document.getElementById("pause").onclick'), 'pause')
  await act('document.getElementById("pause").click()')
  await wait(() => act('!!document.querySelector("#choices button")'), 'choices')
  await act('document.querySelector("#choices button").click()')
  await wait(() => act('!document.getElementById("resume").hidden'), 'resume')
  await capture(panel, 'tray-paused')
  await status('暂停')
  await act('document.getElementById("resume").click()')
  await status('分钟')
  console.log('PASS tray click event, pause, resume')
  focus = true
  await status('勿扰')
  await capture(win, 'focus')
  focus = null
  await check('!document.getElementById("warning").hidden')
  await status('分钟')
  console.log('PASS simulated Focus active and unreadable')
  focus = false
  idle = true
  await status('空闲')
  idle = false
  await status('分钟')
  console.log('PASS simulated idle')
  for (const [enter, exit] of [['suspend', 'resume'], ['lock-screen', 'unlock-screen']]) {
    await click('try')
    await check('!document.getElementById("demo").hidden')
    powerMonitor.emit(enter)
    await check('document.getElementById("demo").hidden')
    await status('睡眠')
    powerMonitor.emit(exit)
    await status('分钟')
    console.log('PASS simulated', enter, exit)
  }
  app.exit(0)
}).catch(error => {
  console.error(error)
  app.exit(1)
})
