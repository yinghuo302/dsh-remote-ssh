// DSH projects its resolved theme into html.style.colorScheme and body[data-ds-dark-theme].
export const HOST_SCHEME_KEY = 'dsh-remote-ssh.host-scheme'

export function resolveHostDark({ popout = false, scheme = '', darkMarker = false, stored = '', systemDark = false } = {}) {
  if (popout) return stored === 'dark' ? true : stored === 'light' ? false : !!systemDark
  if (scheme === 'dark') return true
  if (scheme === 'light') return false
  return darkMarker || !!systemDark
}

function readTheme() {
  try {
    const root = document.documentElement
    const popout = root.classList.contains('lssh-popout-doc')
    let stored = ''
    if (popout) {
      try { stored = window.localStorage.getItem(HOST_SCHEME_KEY) || '' } catch { /* storage unavailable */ }
    }
    return resolveHostDark({
      popout,
      scheme: root.style.colorScheme,
      darkMarker: !!document.body?.hasAttribute('data-ds-dark-theme'),
      stored,
      systemDark: !!window.matchMedia?.('(prefers-color-scheme: dark)').matches
    })
  } catch {
    return false
  }
}

export function hostIsDark() { return readTheme() }

export function subscribeHostTheme(listener) {
  let last = null
  const update = () => {
    const dark = readTheme()
    const root = document.documentElement
    if (!root.classList.contains('lssh-popout-doc')) {
      try {
        const value = dark ? 'dark' : 'light'
        if (window.localStorage.getItem(HOST_SCHEME_KEY) !== value) window.localStorage.setItem(HOST_SCHEME_KEY, value)
      } catch { /* storage unavailable */ }
    }
    if (last !== dark) { last = dark; listener(dark) }
  }
  let observer = null
  let media = null
  try {
    observer = new MutationObserver(update)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-ds-theme-source'] })
    if (document.body) observer.observe(document.body, { attributes: true, attributeFilter: ['style', 'data-ds-dark-theme'] })
    media = window.matchMedia?.('(prefers-color-scheme: dark)')
    if (media?.addEventListener) media.addEventListener('change', update)
    else media?.addListener?.(update)
    window.addEventListener('storage', update)
  } catch { /* initial scheme still applies */ }
  update()
  return () => {
    observer?.disconnect()
    if (media?.removeEventListener) media.removeEventListener('change', update)
    else media?.removeListener?.(update)
    window.removeEventListener('storage', update)
  }
}
