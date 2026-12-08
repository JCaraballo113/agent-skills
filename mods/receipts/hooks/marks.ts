import type { Mark } from '../types'

export type Sign = Mark | 'sent-back' | 'let-through'

const INK = '#8B857E'
const CORRECTION = '#E5492A'
const AMBER = '#B87A00'
const BRAND = '#F4532F'
const BRAND_INK = '#1B1917'
const CELL = 8
const CELL_GAP = 4

const PATHS: Record<Sign, readonly string[]> = {
  holds: ['M20 6 9 17l-5-5'],
  fixed: ['M20 6 9 17l-5-5'],
  wrong: ['M18 6 6 18', 'm6 6 12 12'],
  unopened: [
    'M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49',
    'M14.084 14.158a3 3 0 0 1-4.242-4.242',
    'M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143',
    'm2 2 20 20',
  ],
  unquoted: [
    'M10.1 2.182a10 10 0 0 1 3.8 0',
    'M13.9 21.818a10 10 0 0 1-3.8 0',
    'M17.609 3.721a10 10 0 0 1 2.69 2.7',
    'M2.182 13.9a10 10 0 0 1 0-3.8',
    'M20.279 17.609a10 10 0 0 1-2.7 2.69',
    'M21.818 10.1a10 10 0 0 1 0 3.8',
    'M3.721 6.391a10 10 0 0 1 2.7-2.69',
    'M6.391 20.279a10 10 0 0 1-2.69-2.7',
  ],
  'sent-back': ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11'],
  'let-through': ['m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3', 'M12 9v4', 'M12 17h.01'],
}

const STROKES: Record<Sign, string> = {
  holds: INK,
  fixed: INK,
  unquoted: INK,
  wrong: CORRECTION,
  unopened: CORRECTION,
  'sent-back': CORRECTION,
  'let-through': AMBER,
}

export const GLYPHS: Record<Sign, string> = {
  holds: '✓',
  fixed: '✓',
  wrong: '✗',
  unopened: '⊘',
  unquoted: '◌',
  'sent-back': '↩',
  'let-through': '⚠',
}

export const NAMES: Record<Sign, string> = {
  holds: 'Correct',
  fixed: 'Fixed after being asked',
  wrong: 'Wrong',
  unopened: 'Lines not opened',
  unquoted: 'Line numbers only',
  'sent-back': 'Asked to fix',
  'let-through': 'Shown while still wrong',
}

export function markSvg(sign: Sign): string {
  const paths = PATHS[sign].map(d => `<path d="${d}"/>`).join('')

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${STROKES[sign]}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`
}

export function cellsSvg(used: number, total: number, isAmber: boolean): string {
  const color = isAmber ? AMBER : CORRECTION
  const cells = Array.from({ length: total }, (_, index) => {
    const x = index * (CELL + CELL_GAP) + 1
    const fill = index < used ? color : 'none'

    return `<rect x="${x}" y="1" width="${CELL}" height="${CELL}" rx="2" fill="${fill}" stroke="${color}" stroke-width="1.5"/>`
  }).join('')
  const width = total * (CELL + CELL_GAP) - CELL_GAP + 2

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${CELL + 2}" width="${width}" height="${CELL + 2}">${cells}</svg>`
}

export function cellsWidth(total: number): number {
  return total * (CELL + CELL_GAP) - CELL_GAP + 2
}

export const CELLS_HEIGHT = CELL + 2

export function cellsGlyphs(used: number, total: number): string {
  return Array.from({ length: total }, (_, index) => (index < used ? '■' : '□')).join('')
}

export const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M7 2H17a2 2 0 0 1 2 2V22l-2.33-2.5-2.33 2.5-2.34-2.5-2.33 2.5-2.33-2.5L5 22V4a2 2 0 0 1 2-2Z" fill="${BRAND}"/><path d="M8.6 11.2L11 13.9L15.5 8.4" fill="none" stroke="${BRAND_INK}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>`
