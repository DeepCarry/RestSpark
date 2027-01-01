export const guideLanguages = ['zh-CN', 'zh-TW', 'en']

export function guideLanguage (languages) {
  for (const tag of languages) {
    if (typeof tag !== 'string') continue
    let locale
    try {
      locale = new Intl.Locale(tag.replaceAll('_', '-'))
    } catch { continue }
    if (locale.language === 'en') return 'en'
    if (locale.language === 'zh') return locale.maximize().script === 'Hant' ? 'zh-TW' : 'zh-CN'
  }
  return 'en'
}

export function initialLanguage (saved, languages) {
  if (saved?.language && !saved.followSystemLanguage) return saved.language
  return guideLanguage(languages)
}
