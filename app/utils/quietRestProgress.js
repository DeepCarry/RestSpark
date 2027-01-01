// Visual presentation only; scheduling and eligibility stay in the existing renderers.
export function showBreakProgress (progress, time, milliseconds, elapsed = false) {
  const seconds = Math.max(0, elapsed ? Math.floor(milliseconds / 1000) : Math.ceil(milliseconds / 1000))
  time.textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
  const remaining = Math.max(0, Math.min(1, progress.value / progress.max))
  document.querySelector('.timer-remaining').setAttribute('stroke-dashoffset', String((1 - remaining) * 100))
}

// Only advertise the shortcut registered for this session. The main process
// checks postponement first, then skip, then manual finish after expiry.
export function bindBreakShortcut () {
  window.breaks.onShortcut(shortcut => {
    if (!shortcut) return
    const modifier = window.runtime.platform() === 'darwin' ? '⌘' : 'Ctrl'
    const label = window.utils.formatKeyboardShortcut(shortcut.replace(/CommandOrControl|CmdOrCtrl/g, modifier))
    document.querySelectorAll('.break-actions .tiptext').forEach(tip => { tip.textContent = label })
  })
}

// The first callback runs before paint. Give the populated timer and actions
// a frame to render before the main process reveals the hidden window.
export async function signalBreakAfterPaint () {
  await new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)))
  await window.breaks.signalLoaded()
}
