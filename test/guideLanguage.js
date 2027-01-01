import { it, expect } from 'vitest'
import { guideLanguage, initialLanguage } from '../app/utils/guideLanguage.js'

it.each([
  ['zh-Hans-CN', 'zh-CN'], ['zh_SG', 'zh-CN'], ['zh', 'zh-CN'],
  ['zh-Hant-CN', 'zh-TW'], ['zh-TW', 'zh-TW'], ['zh-HK', 'zh-TW'],
  ['zh-MO', 'zh-TW'], ['zh-Hans-HK', 'zh-CN'], ['en-CA', 'en']
])('matches %s by script before region', (tag, expected) => {
  expect(guideLanguage([tag, 'en'])).toBe(expected)
})

it('uses the first supported preference and handles missing languages', () => {
  expect(guideLanguage([null, '??', 'fr', 'zh-HK', 'en'])).toBe('zh-TW')
  expect(guideLanguage(['en-US', 'zh-HK'])).toBe('en')
  expect(guideLanguage([])).toBe('en')
})

it('follows system changes only for automatic profiles', () => {
  for (const saved of [null, {}, { language: 'en', followSystemLanguage: true }]) {
    expect(initialLanguage(saved, ['zh-Hans'])).toBe('zh-CN')
  }
  for (const language of ['en', 'de', 'zh-TW']) {
    expect(initialLanguage({ language }, ['zh-Hans'])).toBe(language)
  }
})
