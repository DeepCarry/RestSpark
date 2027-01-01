import { contextBridge, ipcRenderer } from 'electron'
import { exposeI18next } from './utils/context-bridge-exposers.js'

exposeI18next()

contextBridge.exposeInMainWorld('onboarding', {
  language: () => ipcRenderer.invoke('settings-get', 'language'),
  chooseLanguage: value => ipcRenderer.invoke('guide-language', value),
  automatic: () => ipcRenderer.invoke('settings-get', 'followSystemLanguage'),
  state: () => ipcRenderer.invoke('guide-state'),
  settings: () => ipcRenderer.send('guide-settings'),
  onInterrupt: callback => ipcRenderer.on('interrupt-guide', () => callback()),
  isPreview: () => ipcRenderer.invoke('onboarding-is-preview'),
  complete: (preset, preferences) => ipcRenderer.invoke('complete-onboarding', preset, preferences)
})
