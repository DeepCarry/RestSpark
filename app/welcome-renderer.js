import { guideLanguage } from './utils/guideLanguage.js'
import { restPresets, guideStatus, previewSeconds } from './utils/restSparkOnboarding.js'

const element = id => document.getElementById(id)
const selected = () => document.querySelector('[name="preset"]:checked').value
const api = window.onboarding
let preview, language, guide, labels
let poll, timer, pendingSince, kept
let generation = 0

function format (template, fields) {
  return template.replace(/\{(\w+)\}/g, (_, key) => fields[key])
}

function duration (ms, compact = false) {
  const minutes = ms >= 60000
  return new Intl.NumberFormat(language, {
    style: 'unit', unit: minutes ? 'minute' : 'second', unitDisplay: compact ? 'short' : 'long'
  }).format(ms / (minutes ? 60000 : 1000))
}

function schedule (name, detailed = false) {
  const plan = restPresets[name]
  const short = name === 'eyes' ? guide.look : guide.relax
  return [
    plan.microbreak
      ? format(detailed ? short : guide.every, { interval: duration(plan.microbreakInterval, !detailed), duration: duration(plan.microbreakDuration, !detailed) })
      : guide.off,
    format(detailed ? guide.move : guide.every, { interval: duration(plan.longBreakInterval, !detailed), duration: duration(plan.breakDuration, !detailed) })
  ].join('\n')
}

function show (id) {
  for (const section of document.querySelectorAll('section')) section.hidden = section.id !== id
  element('steps').hidden = !['mode', 'prefs'].includes(id)
  element('preview-note').hidden = !preview || id === 'demo'
  for (const step of ['mode', 'prefs']) {
    const node = element(step + '-step')
    if (step === id) node.setAttribute('aria-current', 'step')
    else node.removeAttribute('aria-current')
  }
  if (id === 'demo') element('end').focus()
  else element(id).querySelector('h1').focus()
  window.scrollTo(0, 0)
}

function planText () {
  element('plan').textContent = format(guide.plan, { name: labels[selected()] })
  element('chosen-preset').textContent = schedule(selected(), true)
  if (currentPlan) element('current').textContent = format(guide.current, { name: currentPlan.enabled ? labels[currentPlan.preset] : labels.noBreak })
}

let currentPlan
async function review () {
  planText()
  show('prefs')
  if (preview) return
  element('skip').disabled = true
  const state = await api.state().catch(() => null)
  if (state) {
    currentPlan = state
    planText()
    element('skip').disabled = false
  }
}

function statusText (state, status) {
  if (status === 'running') {
    const left = state.nextAt - Date.now()
    const time = left < 60000 ? guide.soon : duration(Math.ceil(left / 60000) * 60000)
    return format(guide.next, { time, kind: state.type === 'break' ? guide.long : guide.short, duration: duration(state.duration) })
  }
  if (status === 'paused' && state.pauseUntil > Date.now()) {
    const time = new Date(state.pauseUntil).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })
    return labels.paused + ' · ' + labels.resumesAt.replace('{{time}}', time)
  }
  return guide[status] || labels[status]
}

function renderState (state) {
  const status = state ? guideStatus(state) : 'pending'
  if (status !== 'pending') pendingSince = null
  else pendingSince ??= Date.now()
  const unknown = pendingSince && Date.now() - pendingSince >= 3000
  element('retry').hidden = !unknown
  element('try').disabled = !state || state.active || state.upcoming || state.sleeping
  if (preview) {
    element('result').textContent = guide.sample
    element('status').textContent = labels[selected()] + '\n' + schedule(selected(), true)
  } else {
    element('result').textContent = state?.tray ? guide.ready : kept ? guide.kept : guide.saved
    const name = state?.enabled ? labels[state.preset] + ' · ' : ''
    const info = unknown ? guide.unknown : statusText(state, status)
    element('status').textContent = (kept && state?.tray ? guide.kept + '\n' : '') + name + info
  }
  element('warning').hidden = preview || !state?.focusUnknown
  element('location').hidden = !state?.tray
  element('missing').hidden = !state || state.tray
  element('settings').hidden = preview || (state?.tray && state.enabled && !element('location').querySelector('details').open && element('login-error').hidden)
}

async function refresh () {
  if (element('ready').hidden || document.hidden) return
  const token = ++generation
  const state = await api.state().catch(() => null)
  if (token === generation) renderState(state)
}

function ready (message = '') {
  clearInterval(timer)
  clearInterval(poll)
  generation++
  element('feedback').dataset.message = message
  element('feedback').textContent = guide[message] || ''
  element('try').disabled = true
  // Populate the heading before focus so assistive technology has a name.
  element('result').textContent = preview ? guide.sample : kept ? guide.kept : guide.saved
  show('ready')
  refresh()
  poll = setInterval(refresh, 1000)
}

async function save (preset) {
  if (preview) return ready()
  const controls = document.querySelectorAll('#prefs button, #prefs input, #language')
  controls.forEach(control => { control.disabled = true })
  element('setup-error').hidden = true
  element('complete').textContent = guide.saving
  const result = await api.complete(preset, {
    openAtLogin: element('login').checked,
    monitorDnd: element('focus').checked,
    notify: element('notify').checked
  }).catch(() => false)
  if (!result) {
    element('setup-error').hidden = false
    element('complete').textContent = guide.start
    controls.forEach(control => { control.disabled = false })
    return
  }
  element('language').disabled = false
  kept = preset === null
  element('login-error').hidden = !result.loginFailed
  ready()
}

function endDemo () {
  if (element('demo').hidden) return
  element('try').dataset.i18next = 'guide.again'
  element('try').textContent = guide.again
  ready('ended')
}

async function startDemo () {
  clearInterval(poll)
  element('try').disabled = true
  const token = ++generation
  const state = await api.state().catch(() => null)
  if (token !== generation) return
  if (!state || state.upcoming || state.active || state.sleeping) return ready('failed')
  const short = preview ? restPresets[selected()].microbreak : state.short || !state.enabled
  element('kind').textContent = !preview && !state.enabled ? guide.example : short ? guide.short : guide.long
  element('idea').textContent = short ? guide.demoShort : guide.demoLong
  element('remaining').textContent = '0:10'
  element('ring').setAttribute('stroke-dashoffset', '0')
  show('demo')
  window.requestAnimationFrame(() => {
    if (token !== generation) return
    const start = performance.now()
    timer = setInterval(() => {
      const elapsed = performance.now() - start
      const seconds = previewSeconds(elapsed)
      if (!seconds) return endDemo()
      element('remaining').textContent = '0:' + String(seconds).padStart(2, '0')
      element('ring').setAttribute('stroke-dashoffset', String(elapsed / 100))
    }, 100)
  })
}

const picker = element('language')
let automatic
async function translate (lng) {
  const t = key => window.i18next.t(key, { lng, returnObjects: true })
  const nodes = [...document.querySelectorAll('[data-i18next]')]
  const [dictionary, presets, title, ...strings] = await Promise.all([
    t('guide'), t('prd11'), t('settingsV1.language'), ...nodes.map(node => t(node.dataset.i18next))
  ])
  guide = dictionary
  labels = presets
  language = document.documentElement.lang = lng
  picker.setAttribute('aria-label', title)
  const nativeName = picker.querySelector('[value="' + lng + '"]').textContent
  picker.options[0].textContent = automatic ? guide.automatic + ' · ' + nativeName : guide.automatic
  picker.value = automatic ? 'auto' : language
  nodes.forEach((node, i) => { node.textContent = strings[i] })
  element('steps').setAttribute('aria-label', labels.onboardingGuide)
  for (const name of Object.keys(restPresets)) element(name + '-times').textContent = schedule(name)
  planText()
  element('feedback').textContent = guide[element('feedback').dataset.message] || ''
  if (!element('ready').hidden) await refresh()
}

window.addEventListener('DOMContentLoaded', async () => {
  preview = await api.isPreview()
  automatic = await api.automatic()
  if (preview) {
    element('skip').hidden = element('current').hidden = true
    element('complete').dataset.i18next = 'guide.review'
    element('done').dataset.i18next = 'prd11.finishPreview'
  }
  await translate(guideLanguage([await api.language()]))
  picker.onchange = async () => {
    const choice = picker.value
    picker.disabled = true
    document.querySelector('main').inert = true
    element('language-error').hidden = true
    try {
      const lng = await api.chooseLanguage(choice)
      if (!lng) throw new Error('Invalid language')
      automatic = choice === 'auto'
      await translate(lng)
    } catch {
      element('language-error').hidden = false
    } finally {
      picker.value = automatic ? 'auto' : language
      document.querySelector('main').inert = false
      picker.disabled = false
      picker.focus({ preventScroll: true })
    }
  }
  element('next').onclick = review
  element('back').onclick = () => show('mode')
  element('skip').onclick = () => save(null)
  element('complete').onclick = () => save(selected())
  element('settings').onclick = api.settings
  element('done').onclick = () => window.close()
  element('try').onclick = startDemo
  element('end').onclick = endDemo
  element('retry').onclick = () => { pendingSince = null; refresh() }
  document.querySelector('details').ontoggle = refresh
  window.addEventListener('focus', refresh)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      endDemo()
      clearInterval(poll)
    } else if (!element('ready').hidden) {
      clearInterval(poll)
      refresh()
      poll = setInterval(refresh, 1000)
    }
  })
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape') endDemo()
  })
  api.onInterrupt(() => {
    if (!element('demo').hidden) endDemo()
    else if (!element('ready').hidden) {
      clearInterval(poll)
      refresh()
      poll = setInterval(refresh, 1000)
    }
  })
  show('mode')
  document.querySelector('[name="preset"]:checked').focus()
})
