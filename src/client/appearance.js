// 终端与编辑器统一跟随 DSH 的解析后主题，不读取旧版固定深浅色设置。
import { useEffect, useState } from './react.js'
import { hostIsDark, subscribeHostTheme } from './host-theme.js'

/** 深色调色板：近黑底（不用纯黑，避免和明亮文字形成硬边），ANSI 16 色取 One Dark 血统。 */
export const DARK_PALETTE = {
  background: '#17191f',
  foreground: '#c6ccd8',
  cursor: '#7aa2f7',
  cursorAccent: '#17191f',
  selectionBackground: 'rgba(122, 162, 247, 0.28)',
  selectionForeground: undefined,
  black: '#22242b',
  red: '#f7768e',
  green: '#9ece6a',
  yellow: '#e0af68',
  blue: '#7aa2f7',
  magenta: '#bb9af7',
  cyan: '#7dcfff',
  white: '#c0caf5',
  brightBlack: '#565f89',
  brightRed: '#ff9eae',
  brightGreen: '#b9f27c',
  brightYellow: '#ffd591',
  brightBlue: '#9ab8ff',
  brightMagenta: '#d5b3ff',
  brightCyan: '#a4e6ff',
  brightWhite: '#ffffff'
}

/** 浅色调色板：白底 + 高对比度前景色（深色模式下也不会被误用）。 */
export const LIGHT_PALETTE = {
  background: '#ffffff',
  foreground: '#24262b',
  cursor: '#2b6cf6',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(43, 108, 246, 0.22)',
  selectionForeground: undefined,
  black: '#26282e',
  red: '#b93a3a',
  green: '#2f7d3a',
  yellow: '#8a6100',
  blue: '#1a5fb4',
  magenta: '#8b2fa8',
  cyan: '#00707c',
  white: '#6b6f76',
  brightBlack: '#5f6470',
  brightRed: '#d64545',
  brightGreen: '#3f9950',
  brightYellow: '#a27000',
  brightBlue: '#2b74c9',
  brightMagenta: '#a53fc4',
  brightCyan: '#00868f',
  brightWhite: '#1a1a1c'
}

export function useHostDark() {
  const [dark, setDark] = useState(hostIsDark)
  useEffect(() => subscribeHostTheme(setDark), [])
  return dark
}

export function terminalTheme(dark = hostIsDark()) {
  return dark ? { ...DARK_PALETTE } : { ...LIGHT_PALETTE }
}
