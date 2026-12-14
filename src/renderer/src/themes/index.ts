// Theme infrastructure for Sorcerer
// Colors map 1:1 to CSS custom properties; terminal colors are xterm.js ANSI palette values.

export interface SorcererThemeColors {
  'bg-root': string
  'bg-sidebar': string
  'bg-titlebar': string
  'bg-hover': string
  'bg-active': string
  'bg-elevated': string
  'terminal-bg': string
  'border-subtle': string
  'border-medium': string
  'text-primary': string
  'text-secondary': string
  'text-tertiary': string
  'text-muted': string
  'accent': string
  'accent-dim': string
  'accent-glow': string
  'accent-glow-strong': string
  'status-active'?: string
  'status-idle'?: string
  'status-waiting'?: string
  'danger': string
}

export interface SorcererTerminalColors {
  foreground: string
  cursor: string
  selectionBackground: string
  black: string
  red: string
  green: string
  yellow: string
  blue: string
  magenta: string
  cyan: string
  white: string
  brightBlack: string
  brightRed: string
  brightGreen: string
  brightYellow: string
  brightBlue: string
  brightMagenta: string
  brightCyan: string
  brightWhite: string
}

export interface SorcererTheme {
  id: string
  name: string
  colors: SorcererThemeColors
  terminal: SorcererTerminalColors
}

function getHexRgb(value: string): { r: number; g: number; b: number } | null {
  const match = value.trim().match(/^#([0-9a-f]{6})$/i)
  if (!match) return null
  const hex = match[1]
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16)
  }
}

function getRelativeLuminance(value: string): number | null {
  const rgb = getHexRgb(value)
  if (!rgb) return null
  const channels = [rgb.r, rgb.g, rgb.b].map((channel) => {
    const normalized = channel / 255
    return normalized <= 0.03928
      ? normalized / 12.92
      : ((normalized + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}

function getContrastRatio(a: number, b: number): number {
  const lighter = Math.max(a, b)
  const darker = Math.min(a, b)
  return (lighter + 0.05) / (darker + 0.05)
}

function getAccentContrastColor(accent: string, root: string, text: string): string {
  const accentLum = getRelativeLuminance(accent)
  const rootLum = getRelativeLuminance(root)
  const textLum = getRelativeLuminance(text)
  if (accentLum === null || rootLum === null || textLum === null) {
    return text
  }
  const textRatio = getContrastRatio(accentLum, textLum)
  const rootRatio = getContrastRatio(accentLum, rootLum)
  if (Math.max(textRatio, rootRatio) >= 4.5) return textRatio >= rootRatio ? text : root
  return getContrastRatio(accentLum, 0) >= getContrastRatio(accentLum, 1) ? '#000000' : '#ffffff'
}

export function toXtermTheme(theme: SorcererTheme) {
  const termBg = theme.colors['terminal-bg']
  return {
    background: termBg,
    foreground: theme.terminal.foreground,
    cursor: theme.terminal.cursor,
    cursorAccent: termBg,
    selectionBackground: theme.terminal.selectionBackground,
    selectionForeground: undefined,
    black: theme.terminal.black,
    red: theme.terminal.red,
    green: theme.terminal.green,
    yellow: theme.terminal.yellow,
    blue: theme.terminal.blue,
    magenta: theme.terminal.magenta,
    cyan: theme.terminal.cyan,
    white: theme.terminal.white,
    brightBlack: theme.terminal.brightBlack,
    brightRed: theme.terminal.brightRed,
    brightGreen: theme.terminal.brightGreen,
    brightYellow: theme.terminal.brightYellow,
    brightBlue: theme.terminal.brightBlue,
    brightMagenta: theme.terminal.brightMagenta,
    brightCyan: theme.terminal.brightCyan,
    brightWhite: theme.terminal.brightWhite
  }
}

export const DEFAULT_THEME: SorcererTheme = {
  id: 'default',
  name: 'Sorcerer Dark',
  colors: {
    'bg-root': '#0f0e0c',
    'bg-sidebar': '#0b0a08',
    'bg-titlebar': '#1a1714',
    'bg-hover': '#231f19',
    'bg-active': '#2a261e',
    'bg-elevated': '#282420',
    'terminal-bg': '#0f0e0c',
    'border-subtle': '#2a261e',
    'border-medium': '#3a342a',
    'text-primary': '#ede6d8',
    'text-secondary': '#a69e8e',
    'text-tertiary': '#6b6355',
    'text-muted': '#4a4540',
    'status-idle': '#ed9681',
    'accent': '#e2a445',
    'accent-dim': '#c48a2a',
    'accent-glow': 'rgba(226, 164, 69, 0.12)',
    'accent-glow-strong': 'rgba(226, 164, 69, 0.22)',
    'danger': '#e25555'
  },
  terminal: {
    foreground: '#ede6d8',
    cursor: '#e2a445',
    selectionBackground: '#e2a44533',
    black: '#0f0e0c',
    red: '#e25555',
    green: '#5ec269',
    yellow: '#e2a445',
    blue: '#5ba4e6',
    magenta: '#c084fc',
    cyan: '#22d3ee',
    white: '#ede6d8',
    brightBlack: '#6b6355',
    brightRed: '#f87171',
    brightGreen: '#86efac',
    brightYellow: '#fde68a',
    brightBlue: '#93c5fd',
    brightMagenta: '#d8b4fe',
    brightCyan: '#67e8f9',
    brightWhite: '#ffffff'
  }
}

const MONOCHROME_DARK_THEME: SorcererTheme = {
  id: 'monochrome-dark',
  name: 'Monochrome Dark',
  colors: {
    'bg-root': '#050505',
    'bg-sidebar': '#000000',
    'bg-titlebar': '#0a0a0a',
    'bg-hover': '#111111',
    'bg-active': '#1a1a1a',
    'bg-elevated': '#101010',
    'terminal-bg': '#050505',
    'border-subtle': '#1f1f1f',
    'border-medium': '#333333',
    'text-primary': '#f2f2f2',
    'text-secondary': '#b8b8b8',
    'text-tertiary': '#7f7f7f',
    'text-muted': '#575757',
    'accent': '#d9d9d9',
    'accent-dim': '#bdbdbd',
    'accent-glow': 'rgba(255, 255, 255, 0.08)',
    'accent-glow-strong': 'rgba(255, 255, 255, 0.14)',
    'danger': '#9a9a9a'
  },
  terminal: {
    foreground: '#e8e8e8',
    cursor: '#ffffff',
    selectionBackground: 'rgba(255, 255, 255, 0.16)',
    black: '#0a0a0a',
    red: '#7a7a7a',
    green: '#a6a6a6',
    yellow: '#b8b8b8',
    blue: '#8d8d8d',
    magenta: '#c2c2c2',
    cyan: '#9f9f9f',
    white: '#e6e6e6',
    brightBlack: '#4d4d4d',
    brightRed: '#8c8c8c',
    brightGreen: '#bfbfbf',
    brightYellow: '#d0d0d0',
    brightBlue: '#a8a8a8',
    brightMagenta: '#dadada',
    brightCyan: '#c8c8c8',
    brightWhite: '#ffffff'
  }
}

const MONOCHROME_STATUS_THEME: SorcererTheme = {
  id: 'monochrome-status',
  name: 'Monochrome Status',
  colors: {
    'bg-root': '#060606',
    'bg-sidebar': '#020202',
    'bg-titlebar': '#0a0a0a',
    'bg-hover': '#131313',
    'bg-active': '#1d1d1d',
    'bg-elevated': '#111111',
    'terminal-bg': '#060606',
    'border-subtle': '#1f1f1f',
    'border-medium': '#343434',
    'text-primary': '#f1f1f1',
    'text-secondary': '#bbbbbb',
    'text-tertiary': '#7f7f7f',
    'text-muted': '#5b5b5b',
    'accent': '#d8d8d8',
    'accent-dim': '#bcbcbc',
    'accent-glow': 'rgba(255, 255, 255, 0.08)',
    'accent-glow-strong': 'rgba(255, 255, 255, 0.14)',
    'status-active': '#7ccf8a',
    'status-idle': '#d9b25f',
    'status-waiting': '#b4b4b4',
    'danger': '#d86b6b'
  },
  terminal: {
    foreground: '#e8e8e8',
    cursor: '#ffffff',
    selectionBackground: 'rgba(255, 255, 255, 0.14)',
    black: '#0a0a0a',
    red: '#d86b6b',
    green: '#7ccf8a',
    yellow: '#d9b25f',
    blue: '#9d9d9d',
    magenta: '#c4c4c4',
    cyan: '#b4b4b4',
    white: '#e6e6e6',
    brightBlack: '#4f4f4f',
    brightRed: '#e28a8a',
    brightGreen: '#98dd9f',
    brightYellow: '#e2c77f',
    brightBlue: '#b3b3b3',
    brightMagenta: '#d8d8d8',
    brightCyan: '#cdcdcd',
    brightWhite: '#ffffff'
  }
}

const ONE_DARK_THEME: SorcererTheme = {
  id: 'one-dark',
  name: 'One Dark',
  colors: {
    'bg-root': '#282c34',
    'bg-sidebar': '#21252b',
    'bg-titlebar': '#21252b',
    'bg-hover': '#2c313a',
    'bg-active': '#313640',
    'bg-elevated': '#2b3038',
    'terminal-bg': '#282c34',
    'border-subtle': '#2f3440',
    'border-medium': '#3b4048',
    'text-primary': '#abb2bf',
    'text-secondary': '#8b93a3',
    'text-tertiary': '#5c6370',
    'text-muted': '#4b5263',
    'status-waiting': '#c998ed',
    'accent': '#61afef',
    'accent-dim': '#4f98d7',
    'accent-glow': 'rgba(97, 175, 239, 0.10)',
    'accent-glow-strong': 'rgba(97, 175, 239, 0.20)',
    'danger': '#e06c75'
  },
  terminal: {
    foreground: '#abb2bf',
    cursor: '#61afef',
    selectionBackground: '#3e44514d',
    black: '#282c34',
    red: '#e06c75',
    green: '#98c379',
    yellow: '#e5c07b',
    blue: '#61afef',
    magenta: '#c678dd',
    cyan: '#56b6c2',
    white: '#dcdfe4',
    brightBlack: '#5c6370',
    brightRed: '#e06c75',
    brightGreen: '#98c379',
    brightYellow: '#d19a66',
    brightBlue: '#61afef',
    brightMagenta: '#c678dd',
    brightCyan: '#56b6c2',
    brightWhite: '#ffffff'
  }
}

const SOLARIZED_DARK_THEME: SorcererTheme = {
  id: 'solarized-dark',
  name: 'Solarized Dark',
  colors: {
    'bg-root': '#002b36',
    'bg-sidebar': '#00212b',
    'bg-titlebar': '#073642',
    'bg-hover': '#0a3a46',
    'bg-active': '#114a58',
    'bg-elevated': '#073642',
    'terminal-bg': '#002b36',
    'border-subtle': '#17424d',
    'border-medium': '#275866',
    'text-primary': '#93a1a1',
    'text-secondary': '#839496',
    'text-tertiary': '#586e75',
    'text-muted': '#44565c',
    'accent': '#2aa198',
    'accent-dim': '#228c84',
    'accent-glow': 'rgba(42, 161, 152, 0.12)',
    'accent-glow-strong': 'rgba(42, 161, 152, 0.22)',
    'danger': '#dc322f'
  },
  terminal: {
    foreground: '#839496',
    cursor: '#93a1a1',
    selectionBackground: '#07364299',
    black: '#073642',
    red: '#dc322f',
    green: '#859900',
    yellow: '#b58900',
    blue: '#268bd2',
    magenta: '#d33682',
    cyan: '#2aa198',
    white: '#eee8d5',
    brightBlack: '#586e75',
    brightRed: '#cb4b16',
    brightGreen: '#586e75',
    brightYellow: '#657b83',
    brightBlue: '#839496',
    brightMagenta: '#6c71c4',
    brightCyan: '#93a1a1',
    brightWhite: '#fdf6e3'
  }
}

const MONOKAI_THEME: SorcererTheme = {
  id: 'monokai',
  name: 'Monokai',
  colors: {
    'bg-root': '#272822',
    'bg-sidebar': '#1f201b',
    'bg-titlebar': '#1f201b',
    'bg-hover': '#33352c',
    'bg-active': '#3b3d32',
    'bg-elevated': '#2d2f26',
    'terminal-bg': '#272822',
    'border-subtle': '#3a3c32',
    'border-medium': '#494c40',
    'text-primary': '#f8f8f2',
    'text-secondary': '#c6c7bf',
    'text-tertiary': '#909287',
    'text-muted': '#6b6d63',
    'status-active': '#55d7ac',
    'accent': '#a6e22e',
    'accent-dim': '#8fc425',
    'accent-glow': 'rgba(166, 226, 46, 0.11)',
    'accent-glow-strong': 'rgba(166, 226, 46, 0.21)',
    'danger': '#f92672'
  },
  terminal: {
    foreground: '#f8f8f2',
    cursor: '#f8f8f0',
    selectionBackground: '#49483e99',
    black: '#272822',
    red: '#f92672',
    green: '#a6e22e',
    yellow: '#e6db74',
    blue: '#66d9ef',
    magenta: '#ae81ff',
    cyan: '#a1efe4',
    white: '#f8f8f2',
    brightBlack: '#75715e',
    brightRed: '#f92672',
    brightGreen: '#a6e22e',
    brightYellow: '#e6db74',
    brightBlue: '#66d9ef',
    brightMagenta: '#ae81ff',
    brightCyan: '#a1efe4',
    brightWhite: '#f9f8f5'
  }
}

const AETHERCI_THEME: SorcererTheme = {
  id: 'aetherci',
  name: 'AetherCI',
  colors: {
    'bg-root': '#060606',
    'bg-sidebar': '#0a0a0a',
    'bg-titlebar': '#0a0a0a',
    'bg-hover': '#1a1a1a',
    'bg-active': '#222222',
    'bg-elevated': '#121212',
    'terminal-bg': '#060606',
    'border-subtle': 'rgba(255, 255, 255, 0.10)',
    'border-medium': 'rgba(255, 255, 255, 0.15)',
    'text-primary': '#ffffff',
    'text-secondary': '#9ca3af',
    'text-tertiary': '#6b7280',
    'text-muted': '#4b5563',
    'status-active': '#53d6c7',
    'accent': '#00ff88',
    'accent-dim': '#00cc6a',
    'accent-glow': 'rgba(0, 255, 136, 0.10)',
    'accent-glow-strong': 'rgba(0, 255, 136, 0.20)',
    'danger': '#db504a'
  },
  terminal: {
    foreground: '#d1d5db',
    cursor: '#00ff88',
    selectionBackground: 'rgba(0, 255, 136, 0.15)',
    black: '#060606',
    red: '#db504a',
    green: '#00ff88',
    yellow: '#eca400',
    blue: '#3b82f6',
    magenta: '#c084fc',
    cyan: '#22d3ee',
    white: '#d1d5db',
    brightBlack: '#6b7280',
    brightRed: '#fca5a5',
    brightGreen: '#86efac',
    brightYellow: '#fde68a',
    brightBlue: '#93c5fd',
    brightMagenta: '#d8b4fe',
    brightCyan: '#67e8f9',
    brightWhite: '#ffffff'
  }
}

const AETHERCI_LIGHT_THEME: SorcererTheme = {
  id: 'aetherci-light',
  name: 'AetherCI Light',
  colors: {
    'bg-root': '#f4fbf7',
    'bg-sidebar': '#edf6f1',
    'bg-titlebar': '#e6f1eb',
    'bg-hover': '#dceae2',
    'bg-active': '#d1e2d9',
    'bg-elevated': '#ffffff',
    'terminal-bg': '#fbfffd',
    'border-subtle': '#d4e2da',
    'border-medium': '#b7cbc0',
    'text-primary': '#12241d',
    'text-secondary': '#375648',
    'text-tertiary': '#648173',
    'text-muted': '#8aa094',
    'accent': '#00a86b',
    'accent-dim': '#008557',
    'accent-glow': 'rgba(0, 168, 107, 0.10)',
    'accent-glow-strong': 'rgba(0, 168, 107, 0.18)',
    'danger': '#c94b49'
  },
  terminal: {
    foreground: '#173128',
    cursor: '#00a86b',
    selectionBackground: 'rgba(0, 168, 107, 0.18)',
    black: '#1d352c',
    red: '#c94b49',
    green: '#0f9d67',
    yellow: '#b7791f',
    blue: '#2f6fed',
    magenta: '#8b5cf6',
    cyan: '#0f9fb5',
    white: '#f4fbf7',
    brightBlack: '#6d8579',
    brightRed: '#e06b67',
    brightGreen: '#34c78a',
    brightYellow: '#d6a13f',
    brightBlue: '#5b8cff',
    brightMagenta: '#ab7cff',
    brightCyan: '#42bfd1',
    brightWhite: '#ffffff'
  }
}

const KIMBIE_DARK_THEME: SorcererTheme = {
  id: 'kimbie-dark',
  name: 'Kimbie Dark',
  colors: {
    'bg-root': '#221a0f',
    'bg-sidebar': '#1a1308',
    'bg-titlebar': '#362712',
    'bg-hover': '#3a2a16',
    'bg-active': '#7c5021',
    'bg-elevated': '#362712',
    'terminal-bg': '#221a0f',
    'border-subtle': '#3a2a16',
    'border-medium': '#5a4020',
    'text-primary': '#d3af86',
    'text-secondary': '#a8875c',
    'text-tertiary': '#7e6545',
    'text-muted': '#5a4a35',
    'accent': '#a57a4c',
    'accent-dim': '#8a6540',
    'accent-glow': 'rgba(165, 122, 76, 0.12)',
    'accent-glow-strong': 'rgba(165, 122, 76, 0.22)',
    'danger': '#f48771'
  },
  terminal: {
    foreground: '#d3af86',
    cursor: '#d3af86',
    selectionBackground: '#a57a4c33',
    black: '#221a0f',
    red: '#cd3131',
    green: '#0dbc79',
    yellow: '#e5e510',
    blue: '#2472c8',
    magenta: '#bc3fbc',
    cyan: '#11a8cd',
    white: '#e5e5e5',
    brightBlack: '#666666',
    brightRed: '#f14c4c',
    brightGreen: '#23d18b',
    brightYellow: '#f5f543',
    brightBlue: '#3b8eea',
    brightMagenta: '#d670d6',
    brightCyan: '#29b8db',
    brightWhite: '#e5e5e5'
  }
}

const NIGHT_OWL_THEME: SorcererTheme = {
  id: 'night-owl',
  name: 'Night Owl',
  colors: {
    'bg-root': '#011627',
    'bg-sidebar': '#011627',
    'bg-titlebar': '#011627',
    'bg-hover': '#0b2942',
    'bg-active': '#234d708c',
    'bg-elevated': '#021320',
    'terminal-bg': '#011627',
    'border-subtle': '#122d42',
    'border-medium': '#5f7e97',
    'text-primary': '#d6deeb',
    'text-secondary': '#7fdbca',
    'text-tertiary': '#5f7e97',
    'text-muted': '#44596b',
    'accent': '#7e57c2',
    'accent-dim': '#6943a5',
    'accent-glow': 'rgba(126, 87, 194, 0.12)',
    'accent-glow-strong': 'rgba(126, 87, 194, 0.22)',
    'danger': '#ef5350'
  },
  terminal: {
    foreground: '#d6deeb',
    cursor: '#80a4c2',
    selectionBackground: '#1b90dd4d',
    black: '#011627',
    red: '#ef5350',
    green: '#22da6e',
    yellow: '#c5e478',
    blue: '#82aaff',
    magenta: '#c792ea',
    cyan: '#21c7a8',
    white: '#ffffff',
    brightBlack: '#575656',
    brightRed: '#ef5350',
    brightGreen: '#22da6e',
    brightYellow: '#ffeb95',
    brightBlue: '#82aaff',
    brightMagenta: '#c792ea',
    brightCyan: '#7fdbca',
    brightWhite: '#ffffff'
  }
}

const TOKYO_NIGHT_THEME: SorcererTheme = {
  id: 'tokyo-night',
  name: 'Tokyo Night',
  colors: {
    'bg-root': '#1a1b26',
    'bg-sidebar': '#16161e',
    'bg-titlebar': '#16161e',
    'bg-hover': '#1f2030',
    'bg-active': '#202330',
    'bg-elevated': '#1e1f2b',
    'terminal-bg': '#1a1b26',
    'border-subtle': '#101014',
    'border-medium': '#292e42',
    'text-primary': '#c0caf5',
    'text-secondary': '#a9b1d6',
    'text-tertiary': '#565f89',
    'text-muted': '#3b3f52',
    'status-waiting': '#bb9af7',
    'accent': '#7aa2f7',
    'accent-dim': '#3d59a1',
    'accent-glow': 'rgba(122, 162, 247, 0.10)',
    'accent-glow-strong': 'rgba(122, 162, 247, 0.20)',
    'danger': '#f7768e'
  },
  terminal: {
    foreground: '#a9b1d6',
    cursor: '#c0caf5',
    selectionBackground: '#515c7e4d',
    black: '#363b54',
    red: '#f7768e',
    green: '#73daca',
    yellow: '#e0af68',
    blue: '#7aa2f7',
    magenta: '#bb9af7',
    cyan: '#7dcfff',
    white: '#787c99',
    brightBlack: '#363b54',
    brightRed: '#f7768e',
    brightGreen: '#73daca',
    brightYellow: '#e0af68',
    brightBlue: '#7aa2f7',
    brightMagenta: '#bb9af7',
    brightCyan: '#7dcfff',
    brightWhite: '#acb0d0'
  }
}

const NORD_THEME: SorcererTheme = {
  id: 'nord',
  name: 'Nord',
  colors: {
    'bg-root': '#2e3440',
    'bg-sidebar': '#272c36',
    'bg-titlebar': '#272c36',
    'bg-hover': '#3b4252',
    'bg-active': '#434c5e',
    'bg-elevated': '#3b4252',
    'terminal-bg': '#2e3440',
    'border-subtle': '#3b4252',
    'border-medium': '#434c5e',
    'text-primary': '#eceff4',
    'text-secondary': '#d8dee9',
    'text-tertiary': '#7b88a1',
    'text-muted': '#4c566a',
    'accent': '#88c0d0',
    'accent-dim': '#6ba8b8',
    'accent-glow': 'rgba(136, 192, 208, 0.12)',
    'accent-glow-strong': 'rgba(136, 192, 208, 0.22)',
    'danger': '#bf616a'
  },
  terminal: {
    foreground: '#d8dee9',
    cursor: '#d8dee9',
    selectionBackground: '#434c5e99',
    black: '#3b4252',
    red: '#bf616a',
    green: '#a3be8c',
    yellow: '#ebcb8b',
    blue: '#81a1c1',
    magenta: '#b48ead',
    cyan: '#88c0d0',
    white: '#e5e9f0',
    brightBlack: '#4c566a',
    brightRed: '#bf616a',
    brightGreen: '#a3be8c',
    brightYellow: '#ebcb8b',
    brightBlue: '#81a1c1',
    brightMagenta: '#b48ead',
    brightCyan: '#8fbcbb',
    brightWhite: '#eceff4'
  }
}

const NORD_DARK_THEME: SorcererTheme = {
  id: 'nord-dark',
  name: 'Nord Dark',
  colors: {
    'bg-root': '#1b1f27',
    'bg-sidebar': '#161a21',
    'bg-titlebar': '#161a21',
    'bg-hover': '#222833',
    'bg-active': '#2a3140',
    'bg-elevated': '#202631',
    'terminal-bg': '#1b1f27',
    'border-subtle': '#2a3140',
    'border-medium': '#353d4d',
    'text-primary': '#e5e9f0',
    'text-secondary': '#c8d0dd',
    'text-tertiary': '#7b88a1',
    'text-muted': '#556075',
    'accent': '#88c0d0',
    'accent-dim': '#6eaab9',
    'accent-glow': 'rgba(136, 192, 208, 0.12)',
    'accent-glow-strong': 'rgba(136, 192, 208, 0.22)',
    'danger': '#bf616a'
  },
  terminal: {
    foreground: '#d8dee9',
    cursor: '#eceff4',
    selectionBackground: '#434c5e99',
    black: '#2e3440',
    red: '#bf616a',
    green: '#a3be8c',
    yellow: '#ebcb8b',
    blue: '#81a1c1',
    magenta: '#b48ead',
    cyan: '#88c0d0',
    white: '#e5e9f0',
    brightBlack: '#4c566a',
    brightRed: '#bf616a',
    brightGreen: '#a3be8c',
    brightYellow: '#ebcb8b',
    brightBlue: '#81a1c1',
    brightMagenta: '#b48ead',
    brightCyan: '#8fbcbb',
    brightWhite: '#eceff4'
  }
}

const DRACULA_THEME: SorcererTheme = {
  id: 'dracula',
  name: 'Dracula',
  colors: {
    'bg-root': '#282a36',
    'bg-sidebar': '#21222c',
    'bg-titlebar': '#21222c',
    'bg-hover': '#343746',
    'bg-active': '#44475a',
    'bg-elevated': '#343746',
    'terminal-bg': '#282a36',
    'border-subtle': '#343746',
    'border-medium': '#44475a',
    'text-primary': '#f8f8f2',
    'text-secondary': '#ccc5e0',
    'text-tertiary': '#6272a4',
    'text-muted': '#44475a',
    'accent': '#bd93f9',
    'accent-dim': '#9a6ff0',
    'accent-glow': 'rgba(189, 147, 249, 0.12)',
    'accent-glow-strong': 'rgba(189, 147, 249, 0.22)',
    'danger': '#ff5555'
  },
  terminal: {
    foreground: '#f8f8f2',
    cursor: '#f8f8f2',
    selectionBackground: '#44475a99',
    black: '#21222c',
    red: '#ff5555',
    green: '#50fa7b',
    yellow: '#f1fa8c',
    blue: '#6272a4',
    magenta: '#ff79c6',
    cyan: '#8be9fd',
    white: '#f8f8f2',
    brightBlack: '#6272a4',
    brightRed: '#ff6e6e',
    brightGreen: '#69ff94',
    brightYellow: '#ffffa5',
    brightBlue: '#d6acff',
    brightMagenta: '#ff92df',
    brightCyan: '#a4ffff',
    brightWhite: '#ffffff'
  }
}

const CATPPUCCIN_MOCHA_THEME: SorcererTheme = {
  id: 'catppuccin-mocha',
  name: 'Catppuccin Mocha',
  colors: {
    'bg-root': '#1e1e2e',
    'bg-sidebar': '#181825',
    'bg-titlebar': '#181825',
    'bg-hover': '#2a2b3d',
    'bg-active': '#313244',
    'bg-elevated': '#252637',
    'terminal-bg': '#1e1e2e',
    'border-subtle': '#2a2b3d',
    'border-medium': '#313244',
    'text-primary': '#cdd6f4',
    'text-secondary': '#bac2de',
    'text-tertiary': '#6c7086',
    'text-muted': '#45475a',
    'accent': '#cba6f7',
    'accent-dim': '#b08bdb',
    'accent-glow': 'rgba(203, 166, 247, 0.12)',
    'accent-glow-strong': 'rgba(203, 166, 247, 0.22)',
    'danger': '#f38ba8'
  },
  terminal: {
    foreground: '#cdd6f4',
    cursor: '#f5e0dc',
    selectionBackground: '#31324499',
    black: '#45475a',
    red: '#f38ba8',
    green: '#a6e3a1',
    yellow: '#f9e2af',
    blue: '#89b4fa',
    magenta: '#f5c2e7',
    cyan: '#94e2d5',
    white: '#bac2de',
    brightBlack: '#585b70',
    brightRed: '#f38ba8',
    brightGreen: '#a6e3a1',
    brightYellow: '#f9e2af',
    brightBlue: '#89b4fa',
    brightMagenta: '#f5c2e7',
    brightCyan: '#94e2d5',
    brightWhite: '#a6adc8'
  }
}

const GRUVBOX_DARK_THEME: SorcererTheme = {
  id: 'gruvbox-dark',
  name: 'Gruvbox Dark',
  colors: {
    'bg-root': '#282828',
    'bg-sidebar': '#1d2021',
    'bg-titlebar': '#1d2021',
    'bg-hover': '#3c3836',
    'bg-active': '#504945',
    'bg-elevated': '#3c3836',
    'terminal-bg': '#282828',
    'border-subtle': '#3c3836',
    'border-medium': '#504945',
    'text-primary': '#ebdbb2',
    'text-secondary': '#d5c4a1',
    'text-tertiary': '#7c6f64',
    'text-muted': '#504945',
    'accent': '#fabd2f',
    'accent-dim': '#d79921',
    'accent-glow': 'rgba(250, 189, 47, 0.12)',
    'accent-glow-strong': 'rgba(250, 189, 47, 0.22)',
    'danger': '#fb4934'
  },
  terminal: {
    foreground: '#ebdbb2',
    cursor: '#ebdbb2',
    selectionBackground: '#50494599',
    black: '#282828',
    red: '#cc241d',
    green: '#98971a',
    yellow: '#d79921',
    blue: '#458588',
    magenta: '#b16286',
    cyan: '#689d6a',
    white: '#a89984',
    brightBlack: '#928374',
    brightRed: '#fb4934',
    brightGreen: '#b8bb26',
    brightYellow: '#fabd2f',
    brightBlue: '#83a598',
    brightMagenta: '#d3869b',
    brightCyan: '#8ec07c',
    brightWhite: '#ebdbb2'
  }
}

const OMARCHY_THEME: SorcererTheme = {
  id: 'omarchy',
  name: 'Omarchy',
  colors: {
    'bg-root': '#15221d',
    'bg-sidebar': '#101a16',
    'bg-titlebar': '#192a22',
    'bg-hover': '#21382b',
    'bg-active': '#2b4939',
    'bg-elevated': '#203328',
    'terminal-bg': '#111c18',
    'border-subtle': '#304839',
    'border-medium': '#506953',
    'text-primary': '#e8ead4',
    'text-secondary': '#c1c497',
    'text-tertiary': '#9bac99',
    'text-muted': '#849582',
    'accent': '#87c69c',
    'accent-dim': '#65a780',
    'accent-glow': 'rgba(135, 198, 156, 0.12)',
    'accent-glow-strong': 'rgba(135, 198, 156, 0.22)',
    'danger': '#ff8173'
  },
  terminal: {
    foreground: '#d6d8b5',
    cursor: '#d7c995',
    selectionBackground: '#87c69c40',
    black: '#23372b',
    red: '#ff8173',
    green: '#80bf8f',
    yellow: '#d7c995',
    blue: '#87b6d2',
    magenta: '#d996b5',
    cyan: '#65cfba',
    white: '#e4e7cd',
    brightBlack: '#859a89',
    brightRed: '#ffaa9f',
    brightGreen: '#9eebb3',
    brightYellow: '#ebd784',
    brightBlue: '#acd4dc',
    brightMagenta: '#eeb5d3',
    brightCyan: '#99e6da',
    brightWhite: '#f6f5dd'
  }
}

const RYOKU_THEME: SorcererTheme = {
  id: 'ryoku',
  name: 'Ryoku',
  colors: {
    'bg-root': '#211a19',
    'bg-sidebar': '#191515',
    'bg-titlebar': '#281e1c',
    'bg-hover': '#372925',
    'bg-active': '#49322c',
    'bg-elevated': '#302422',
    'terminal-bg': '#1c1717',
    'border-subtle': '#45312c',
    'border-medium': '#705048',
    'text-primary': '#f5e4dc',
    'text-secondary': '#d6bbb0',
    'text-tertiary': '#b79c93',
    'text-muted': '#a0877d',
    'accent': '#ffa078',
    'accent-dim': '#e78763',
    'accent-glow': 'rgba(255, 160, 120, 0.12)',
    'accent-glow-strong': 'rgba(255, 160, 120, 0.22)',
    'danger': '#f68d92'
  },
  terminal: {
    foreground: '#efddd4',
    cursor: '#ffad88',
    selectionBackground: '#ff996947',
    black: '#322521',
    red: '#f68d92',
    green: '#adc78b',
    yellow: '#ecc486',
    blue: '#96bde0',
    magenta: '#d6a3cf',
    cyan: '#8cc9c2',
    white: '#dfccc3',
    brightBlack: '#a5897d',
    brightRed: '#ffafb0',
    brightGreen: '#c6dea6',
    brightYellow: '#ffdda2',
    brightBlue: '#b7d8fa',
    brightMagenta: '#f2c3e9',
    brightCyan: '#a9e5dc',
    brightWhite: '#fff0e7'
  }
}

export const THEMES: Record<string, SorcererTheme> = {
  default: DEFAULT_THEME,
  'monochrome-dark': MONOCHROME_DARK_THEME,
  'monochrome-status': MONOCHROME_STATUS_THEME,
  'one-dark': ONE_DARK_THEME,
  'solarized-dark': SOLARIZED_DARK_THEME,
  monokai: MONOKAI_THEME,
  aetherci: AETHERCI_THEME,
  'aetherci-light': AETHERCI_LIGHT_THEME,
  'kimbie-dark': KIMBIE_DARK_THEME,
  'night-owl': NIGHT_OWL_THEME,
  'tokyo-night': TOKYO_NIGHT_THEME,
  nord: NORD_THEME,
  'nord-dark': NORD_DARK_THEME,
  dracula: DRACULA_THEME,
  'catppuccin-mocha': CATPPUCCIN_MOCHA_THEME,
  omarchy: OMARCHY_THEME,
  ryoku: RYOKU_THEME,
  'gruvbox-dark': GRUVBOX_DARK_THEME
}

export function getThemeById(id: string): SorcererTheme {
  return THEMES[id] ?? DEFAULT_THEME
}

export function getAppliedTheme(): SorcererTheme {
  if (typeof document === 'undefined') return DEFAULT_THEME
  const themeId = document.documentElement.dataset.themeId || 'default'
  return getThemeById(themeId)
}

export function applyTheme(theme: SorcererTheme, options?: { broadcast?: boolean }): void {
  const root = document.documentElement
  root.dataset.themeId = theme.id
  for (const [key, value] of Object.entries(theme.colors)) {
    root.style.setProperty(`--${key}`, value)
  }
  root.style.setProperty('--status-active', theme.colors['status-active'] ?? theme.terminal.green)
  root.style.setProperty('--status-idle', theme.colors['status-idle'] ?? theme.terminal.yellow)
  root.style.setProperty('--status-waiting', theme.colors['status-waiting'] ?? theme.terminal.blue)
  root.style.setProperty(
    '--accent-contrast',
    getAccentContrastColor(theme.colors.accent, theme.colors['bg-root'], theme.colors['text-primary'])
  )
  const bgRoot = theme.colors['bg-root']
  const luminance = getRelativeLuminance(bgRoot)
  if (luminance !== null) {
    root.style.colorScheme = luminance > 0.62 ? 'light' : 'dark'
  }
  // Update native title bar buttons to match the theme (Windows/Linux)
  window.sorcerer?.window.setTitleBarOverlay({
    color: theme.colors['bg-root'],
    symbolColor: theme.colors['text-secondary']
  })
  // Broadcast theme to pop-out windows
  if (options?.broadcast !== false) {
    window.sorcerer?.popout.broadcastTheme(theme.id)
  }
  window.dispatchEvent(new CustomEvent('sorcerer:themeChange', { detail: theme }))
}
