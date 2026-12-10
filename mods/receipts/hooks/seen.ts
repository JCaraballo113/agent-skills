export type Seen = {
  lines: Set<number>
  names: Set<string>
}

const MIN_LINE_LENGTH = 6
const MIN_SEEN_SHARE = 0.8
const LINE_NUMBER_PREFIX = /^\s*(?:[^\s:]+:)?\d+[\t:→|-]/
const DIFF_MARKER = /^[+-](?![+-])/
export const FILE_NAME = /[\w@+-][\w@.+-]*\.[A-Za-z][\w-]*/g
const HASH_SEED_HIGH = 0xdeadbeef
const HASH_SEED_LOW = 0x41c6ce57
const HASH_MIX_HIGH = 2654435761
const HASH_MIX_LOW = 1597334677
const HASH_FINAL_A = 2246822507
const HASH_FINAL_B = 3266489909
const HASH_LOW_BITS = 2097151
const HASH_HIGH_SCALE = 4294967296

export function emptySeen(): Seen {
  return { lines: new Set(), names: new Set() }
}

export function noteText(seen: Seen, text: string): void {
  for (const line of text.split('\n')) {
    for (const variant of lineVariants(line)) seen.lines.add(lineKey(variant))
  }

  for (const match of text.matchAll(FILE_NAME)) seen.names.add(match[0])
}

export function wasOpened(seen: Seen, path: string, citedLines: readonly string[]): boolean {
  const name = path.split('/').at(-1) ?? path
  if (!seen.names.has(name)) return false

  const significant = citedLines.map(normalize).filter(isSignificant)
  if (significant.length === 0) return true

  const seenCount = significant.filter(line => seen.lines.has(lineKey(line))).length
  return seenCount >= Math.ceil(significant.length * MIN_SEEN_SHARE)
}

export function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function lineVariants(line: string): string[] {
  const unnumbered = line.replace(LINE_NUMBER_PREFIX, '')
  const candidates = [line, unnumbered, line.replace(DIFF_MARKER, ''), unnumbered.replace(DIFF_MARKER, '')]

  return [...new Set(candidates.map(normalize))].filter(isSignificant)
}

function isSignificant(line: string): boolean {
  return line.length >= MIN_LINE_LENGTH
}

function lineKey(line: string): number {
  let high = HASH_SEED_HIGH
  let low = HASH_SEED_LOW

  for (let index = 0; index < line.length; index++) {
    const code = line.charCodeAt(index)
    high = Math.imul(high ^ code, HASH_MIX_HIGH)
    low = Math.imul(low ^ code, HASH_MIX_LOW)
  }

  high = Math.imul(high ^ (high >>> 16), HASH_FINAL_A) ^ Math.imul(low ^ (low >>> 13), HASH_FINAL_B)
  low = Math.imul(low ^ (low >>> 16), HASH_FINAL_A) ^ Math.imul(high ^ (high >>> 13), HASH_FINAL_B)

  return HASH_HIGH_SCALE * (HASH_LOW_BITS & low) + (high >>> 0)
}
