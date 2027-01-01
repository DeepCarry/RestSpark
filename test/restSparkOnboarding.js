import { describe, expect, it } from 'vitest'
import { guideStatus, previewSeconds, onboardingPatch, presetForSchedule, shouldShowOnboarding } from '../app/utils/restSparkOnboarding.js'

describe('first launch', () => {
  it('shows the wizard for new profiles without replaying it on upgrade', () => {
    expect(shouldShowOnboarding(null)).toBe(true)
    expect(shouldShowOnboarding({ microbreakInterval: 900000 })).toBe(false)
    expect(shouldShowOnboarding({ isFirstRun: false })).toBe(false)
    expect(shouldShowOnboarding({ isFirstRun: true, onboardingVersion: 1 })).toBe(false)
  })

  it('maps deep work to a long-only independent schedule and detects changes', () => {
    const patch = onboardingPatch('deep', { openAtLogin: false, monitorDnd: true, notify: true })
    expect(patch).toMatchObject({ microbreak: false, longBreakInterval: 3000000, breakDuration: 600000, isFirstRun: false })
    expect(presetForSchedule(patch)).toBe('deep')
    expect(presetForSchedule({ ...patch, breakDuration: 420000 })).toBe('custom')
  })

  it('skip writes only completion and rejects invalid settings payloads', () => {
    expect(onboardingPatch(null)).toEqual({ isFirstRun: false, onboardingVersion: 1 })
    expect(onboardingPatch('balanced', { openAtLogin: 'false' })).toBeNull()
  })
})

describe('guide state', () => {
  const running = { enabled: true, nextAt: 1800000, duration: 60000 }
  it('uses actual enabled reminders, including disabled or custom plans', () => {
    expect(guideStatus({ ...running, enabled: false })).toBe('noBreak')
    expect(guideStatus({ ...running, nextAt: null })).toBe('pending')
    expect(guideStatus({ ...running, blocked: 'idle' })).toBe('idle')
    expect(guideStatus({ ...running, paused: true, blocked: 'idle' })).toBe('paused')
    expect(guideStatus({ ...running, active: true, paused: true })).toBe('onBreak')
    expect(guideStatus({ ...running, upcoming: true })).toBe('upcoming')
    expect(guideStatus(running)).toBe('running')
  })

  it('ends a delayed preview at the original deadline', () => {
    expect([0, 999, 1000, 9850, 10000, 16000].map(previewSeconds)).toEqual([10, 10, 9, 1, 0, 0])
  })
})

it('keeps the three guide dictionaries and their parameters in sync', async () => {
  const { readFileSync } = await import('node:fs')
  const dictionary = locale => JSON.parse(readFileSync(new URL('../app/locales/' + locale + '.json', import.meta.url))).guide
  const fields = text => (text.match(/\{\w+\}/g) || []).sort()
  const english = dictionary('en')
  for (const locale of ['zh-CN', 'zh-TW']) {
    const guide = dictionary(locale)
    expect(Object.keys(guide).sort()).toEqual(Object.keys(english).sort())
    for (const key of Object.keys(english)) expect(fields(guide[key])).toEqual(fields(english[key]))
  }
})
