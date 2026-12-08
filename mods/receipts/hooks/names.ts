import { DOCUMENT, KNOWN_ENDINGS, withoutFencedBlocks, type WasOpened } from './receipts'

export type Name = {
  name: string
  foundAtLine: number
  writtenIn?: string
}

export type Definition = {
  path: string
  line: number
}

export type Hit = Definition & { text: string }

export type NamedCode = Name & { definedAt: Definition[] }

export type NameFailure = {
  named: NamedCode
  problem: string
}

export type CheckedNames = {
  named: NamedCode[]
  failures: NameFailure[]
}

export type FindHits = (names: readonly string[]) => Promise<readonly Hit[] | undefined>

export type ReadLines = (path: string) => Promise<readonly string[] | undefined>

export type LocatedName = {
  name: string
  from: number
  to: number
}

type Expression = {
  segments: string[]
  call: string | undefined
}

const MIN_PLAIN_LENGTH = 4
const MAX_DEFINITION_LINES = 5
const MAX_LINE_LENGTH = 400
const MAX_PLACES_SHOWN = 3
const PIECE = /(?<ticks>`+)(?<code>[^`\n]+?)\k<ticks>(?!`)|(?<word>[^\s`]+)/g
const LINK = /\[([^\]\n]*)\]\([^)\n]*\)/g
const TAG = /^<\/?([A-Za-z][\w.]*)\s*\/?>$/
const EXPRESSION =
  /^(?:new\s+|await\s+)?(?<chain>[A-Za-z_$][\w$]*(?:(?:\?\.|\.|#|::|->)[A-Za-z_$][\w$]*)*)(?<call>\([^()]*\))?$/
const SEPARATOR = /\?\.|\.|#|::|->/
const OPENING_MARKS = /^[(["'*_~[{<]+/
const CLOSING_MARKS = /(?:['’]s|[.,;:!?"'’*_~>\]}])+$/
const HUMP = /[a-z0-9][A-Z]/
const SNAKE = /[A-Za-z0-9]_[A-Za-z0-9]/
const CAPITALS = /^[A-Z][A-Z0-9]{2,}$/
const CAPITALIZED = /^[A-Z][a-z0-9]+$/
const PLURAL_ENDING = /^\((?:s|es)\)$/
const RECEIVERS = new Set(['this', 'self', 'super'])
const NOT_NAMES = new Set(
  [
    'main master staging develop production build lint test tests start deploy release install format typecheck',
    'function class const return async await import export default null undefined true false void this self super',
    'string number boolean object never unknown typeof instanceof static public private protected interface type enum',
    'prototype constructor',
  ]
    .join(' ')
    .split(' '),
)

const MODIFIERS =
  '(?:(?:export|default|declare|abstract|public|private|protected|internal|static|final|sealed|async|unsafe|extern|inline|virtual|override|pub(?:\\([^)]*\\))?)\\s+)*'
const KINDS =
  '(?:function\\*?|class|interface|type|enum|namespace|module|struct|trait|contract|library|protocol|record|event|error|modifier|def|fn|fun|func(?:\\s*\\([^)]*\\))?)'
const MEMBER_MODIFIERS = '(?:(?:public|private|protected|static|async|readonly|override|abstract|get|set|final|virtual|internal)\\s+)'
const FUNCTION_VALUE = '(?:async\\s+)?(?:function\\b|\\([^)]*\\)\\s*(?::[^=]+)?=>|[A-Za-z_$][\\w$]*\\s*=>)'
const NAME_END = '(?![\\w$])'

export function findNames(message: string): Name[] {
  return uniqueNames(scanNames(message))
}

export function scanNames(text: string): Name[] {
  return proseLines(text).flatMap((line, index) => locateNames(line).map(({ name }) => ({ name, foundAtLine: index + 1 })))
}

export function proseLines(text: string): string[] {
  return withoutFencedBlocks(text).replace(LINK, '$1').split('\n')
}

export function locateNames(line: string): LocatedName[] {
  const names: LocatedName[] = []
  PIECE.lastIndex = 0

  for (let piece = PIECE.exec(line); piece !== null; piece = PIECE.exec(line)) {
    const { code, word } = piece.groups ?? {}
    const isTicked = code !== undefined
    const expression = isTicked ? parse(untagged(code.trim())) : parse(unmarked(word ?? ''))
    const span = { from: piece.index, to: piece.index + piece[0].length }
    if (expression !== undefined) names.push(...countedSegments(expression, isTicked).map(name => ({ name, ...span })))
  }

  return names
}

export function uniqueNames(names: readonly Name[]): Name[] {
  const first = new Map<string, Name>()
  for (const name of names) first.set(name.name, first.get(name.name) ?? name)

  return [...first.values()]
}

export function isDefinitionOf(name: string, line: string): boolean {
  return definitionTest(name)(line)
}

export function definitionsAmong(hits: readonly Hit[], names: readonly Name[]): Map<string, Definition[]> {
  const code = hits.filter(hit => !DOCUMENT.test(hit.path))

  return new Map(
    uniqueNames(names).map(({ name }) => {
      const isDefinition = definitionTest(name)

      return [name, code.filter(hit => isDefinition(hit.text)).map(({ path, line }) => ({ path, line }))] as const
    }),
  )
}

export async function checkNames(
  names: readonly Name[],
  findHits: FindHits,
  readLines: ReadLines,
  wasOpened: WasOpened,
): Promise<CheckedNames> {
  if (names.length === 0) return { named: [], failures: [] }

  const hits = await findHits(names.map(({ name }) => name))
  if (hits === undefined) return { named: [], failures: [] }

  const reads = new Map<string, Promise<readonly string[] | undefined>>()
  const read = (path: string) => {
    const reading = reads.get(path) ?? readLines(path)
    reads.set(path, reading)
    return reading
  }
  const definitions = definitionsAmong(hits, names)
  const judged = await Promise.all(
    names.map(async name => {
      const places = await Promise.all(
        (definitions.get(name.name) ?? []).map(async place => {
          const lines = await read(place.path)
          return lines === undefined ? undefined : { place, isOpened: wasOpened(place.path, definitionLines(lines, place.line)) }
        }),
      )
      const readable = places.filter(isPresent)

      return readable.length === 0 ? undefined : { named: { ...name, definedAt: readable.map(({ place }) => place) }, isOpened: readable.some(({ isOpened }) => isOpened) }
    }),
  )
  const checked = judged.filter(isPresent)

  return {
    named: checked.map(({ named }) => named),
    failures: checked.filter(({ isOpened }) => !isOpened).map(({ named }) => ({ named, problem: `defined at ${placesOf(named.definedAt)}` })),
  }
}

export function describeNameFailures(failures: readonly NameFailure[]): string {
  const subject = failures.length === 1 ? '1 piece of code' : `${failures.length} pieces of code`
  const where = failures.length === 1 ? 'it is' : 'they are'

  return [
    `receipts: you named ${subject} in your last message without opening where ${where} defined.`,
    ...failures.map(({ named, problem }) => {
      const place = named.writtenIn === undefined ? '' : ` (in ${named.writtenIn})`
      return `- \`${named.name}\`${place}: ${problem}`
    }),
    'Open those lines, then check what you said about each one against the code. If the code does not do what you said, fix the claim or take it out. A search hit, or a subagent\'s report, does not count as opening them.',
  ].join('\n')
}

export function placesOf(definedAt: readonly Definition[]): string {
  const shown = definedAt.slice(0, MAX_PLACES_SHOWN).map(({ path, line }) => `${path} line ${line}`)
  const hidden = definedAt.length - shown.length
  const all = hidden > 0 ? [...shown, `${hidden} more`] : shown

  return all.length === 1 ? (all[0] ?? '') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`
}

export function definitionLines(lines: readonly string[], line: number): string[] {
  const block = lines.slice(line - 1, line - 1 + MAX_DEFINITION_LINES)
  const blank = block.findIndex(text => text.trim() === '')

  return blank === -1 ? block : block.slice(0, blank)
}

function countedSegments({ segments: written, call }: Expression, isTicked: boolean): string[] {
  const segments = written.filter((segment, index) => index > 0 || !RECEIVERS.has(segment))
  const last = segments.at(-1) ?? ''
  const isFileName = segments.length > 1 && call === undefined && KNOWN_ENDINGS.has(last.toLowerCase())
  const isCall = call !== undefined && !PLURAL_ENDING.test(call)
  const isAlone = isTicked && segments.length === 1

  return isFileName ? [] : segments.filter((segment, index) => isName(segment, isTicked, isAlone, isCall && index === segments.length - 1))
}

function isName(segment: string, isTicked: boolean, isAlone: boolean, isCalled: boolean): boolean {
  const isLongEnough = segment.length >= MIN_PLAIN_LENGTH
  const isCodeShaped = HUMP.test(segment) || SNAKE.test(segment)
  const isCapital = CAPITALS.test(segment) || (isLongEnough && CAPITALIZED.test(segment))
  const isPlainName = isLongEnough && (isCalled || isAlone)

  return !NOT_NAMES.has(segment) && (isCodeShaped || (isCapital && (isTicked || isCalled)) || isPlainName)
}

function parse(text: string): Expression | undefined {
  const { chain, call } = EXPRESSION.exec(text)?.groups ?? {}

  return chain === undefined ? undefined : { segments: chain.split(SEPARATOR), call }
}

function untagged(code: string): string {
  return TAG.exec(code)?.[1] ?? code
}

function unmarked(word: string): string {
  const trimmed = word.replace(OPENING_MARKS, '').replace(CLOSING_MARKS, '')
  const opens = trimmed.split('(').length - 1
  let text = trimmed

  while (text.endsWith(')') && text.split(')').length - 1 > opens) text = text.slice(0, -1).replace(CLOSING_MARKS, '')

  return text
}

function definitionTest(name: string): (line: string) => boolean {
  const escaped = name.replace(/[$]/g, '\\$&')
  const named = `${escaped}${NAME_END}`
  const patterns = [
    `^\\s*${MODIFIERS}${KINDS}\\s+${named}`,
    `^(?:export\\s+)?(?:declare\\s+)?(?:const|let|var)\\s+${named}`,
    `^${named}\\s*(?::[^=]+)?=(?![=>])`,
    `^\\s*(?:export\\s+)?(?:const|let|var)\\s+${named}\\s*(?::[^=]+)?=\\s*${FUNCTION_VALUE}`,
    `^\\s+${MEMBER_MODIFIERS}*${named}\\s*(?:<[^>()]*>)?\\([^()]*\\)\\s*(?::\\s*[^{=;]+)?\\{\\s*$`,
    `^\\s+${MEMBER_MODIFIERS}+${named}\\s*(?:<[^>()]*>)?\\(\\s*$`,
    `^\\s+${MEMBER_MODIFIERS}*${named}\\s*[:=]\\s*${FUNCTION_VALUE}`,
  ].map(source => new RegExp(source))

  return line => line.length <= MAX_LINE_LENGTH && patterns.some(pattern => pattern.test(line))
}

function isPresent<T>(value: T | undefined): value is T {
  return value !== undefined
}
