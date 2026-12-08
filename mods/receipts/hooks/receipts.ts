import { normalize } from './seen'

export type Receipt = {
  raw: string
  path: string
  start: number
  end: number
  quote?: string
  isQuoteWeak: boolean
  hasKnownEnding: boolean
  foundAtLine: number
  writtenIn?: string
}

type Location = Pick<Receipt, 'path' | 'start' | 'end' | 'hasKnownEnding'>

export type FailureKind = 'no-file' | 'no-lines' | 'quote-missing' | 'quote-elsewhere' | 'unopened'

export type Failure = {
  receipt: Receipt
  kind: FailureKind
  problem: string
  quoteLine?: number
  quoteEndLine?: number
}

type Problem = Omit<Failure, 'receipt'>

export type ReadCandidates = (path: string) => Promise<readonly string[]>

export type WasOpened = (path: string, citedLines: readonly string[]) => boolean

export type Checked = {
  citations: Receipt[]
  failures: Failure[]
}

type Indexed = {
  text: string
  lineAt: (offset: number) => number
}

type Span = {
  from: number
  to: number
}

const UNOPENED = 'you pointed at these lines without opening them in this conversation.'
const LINE_SLACK = 2
const MIN_PROVING_QUOTE = 4
const CUT = '…'
const CHUNK = /[^\s`<>"']+/g
const LOCATION =
  /^(?<path>[^\s`:<>"'*#]+)(?::(?<start>\d+)(?:[-–](?<end>\d+))?(?::\d+)?|#L(?<hashStart>\d+)(?:-L?(?<hashEnd>\d+))?)$/
const LINK_TARGET = ']('
const TRAILING_MARK = /[.,;:!?*]$/
const AFTER_LOCATION = /^[)\]}>*]*[ \t]*:?[ \t]*(?:\n[ \t]*)?(`+)(?!`)([^\n]*?[^\s`][^\n]*?)(?<!`)\1(?!`)/
const FENCE = /^\s*(?<fence>`{3,}|~{3,})(?<rest>.*)$/
const WORD_CHARACTER = /\w/
const BRACKETS: Record<string, string> = { ')': '(', ']': '[', '}': '{' }

export const DOCUMENT = /\.(md|mdx|markdown|txt)$/i
export const KNOWN_ENDINGS = new Set(
  [
    'ts tsx mts cts js jsx mjs cjs json jsonc json5 md mdx markdown txt',
    'py pyi rb go rs java kt kts swift c h cc cpp cxx hpp hh mm cs fs php sol sql',
    'sh bash zsh fish ps1 yml yaml toml ini cfg conf html htm css scss sass less vue svelte astro',
    'xml svg graphql gql proto tf hcl prisma lock gradle scala clj ex exs erl hs lua dart zig nim tex rst csv tsv ipynb',
  ]
    .join(' ')
    .split(' '),
)

export function findReceipts(message: string): Receipt[] {
  return uniqueReceipts(scanReceipts(message))
}

export function scanReceipts(text: string): Receipt[] {
  const prose = withoutFencedBlocks(text)
  const lineAt = lineFinder(prose)
  const receipts: Receipt[] = []
  CHUNK.lastIndex = 0

  for (let chunk = CHUNK.exec(prose); chunk !== null; chunk = CHUNK.exec(prose)) {
    const found = locationIn(chunk[0])
    if (found === undefined) continue

    const from = chunk.index + found.span.from
    const quoted = quoteAfter(prose, from, chunk.index + found.span.to)
    if (quoted !== undefined) CHUNK.lastIndex = quoted.end

    receipts.push(receiptOf(found.location, quoted?.quote, lineAt(from)))
  }

  return receipts
}

export function uniqueReceipts(receipts: readonly Receipt[]): Receipt[] {
  const seen = new Set<string>()

  return receipts.filter(receipt => {
    const key = receiptKey(receipt)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function receiptKey(receipt: Receipt): string {
  return `${receipt.path}:${receipt.start}-${receipt.end}:${receipt.quote ?? ''}`
}

export function provesQuote(receipt: Receipt): boolean {
  return receipt.quote !== undefined && !receipt.isQuoteWeak
}

export async function checkReceipts(
  receipts: readonly Receipt[],
  readCandidates: ReadCandidates,
  wasOpened?: WasOpened,
): Promise<Checked> {
  const reads = new Map<string, Promise<readonly string[]>>()
  const read = (path: string): Promise<readonly string[]> => {
    const reading = reads.get(path) ?? readCandidates(path)
    reads.set(path, reading)
    return reading
  }
  const judged = await Promise.all(
    receipts.map(async receipt => {
      const candidates = await read(receipt.path)
      const isFileReference = receipt.hasKnownEnding || candidates.length > 0

      return isFileReference ? { receipt, problem: problemWith(receipt, candidates, wasOpened) } : undefined
    }),
  )
  const counted = judged.filter(entry => entry !== undefined)

  return {
    citations: counted.map(({ receipt }) => receipt),
    failures: counted.flatMap(({ receipt, problem }) => (problem === undefined ? [] : [{ receipt, ...problem }])),
  }
}

export function describeFailures(failures: readonly Failure[], total: number): string {
  const lines = failures.map(({ receipt, problem }) => {
    const place = receipt.writtenIn === undefined ? '' : ` (in ${receipt.writtenIn})`
    return `- ${receipt.raw}${place}: ${problem}`
  })
  const hasUnopened = failures.some(isUnopened)
  const hasMismatch = failures.some(failure => !isUnopened(failure))

  return [
    `receipts: ${failures.length} of ${total} file references in your last message and the files you wrote are wrong.`,
    ...lines,
    ...(hasMismatch
      ? ['Open each file, then fix the line numbers or the quoted text. If the code does not say what you claimed, take the claim out.']
      : []),
    ...(hasUnopened
      ? [
          'Open those lines yourself and check your claim against them before you point at them. A subagent\'s report, or a search hit on another line, does not count as opening them.',
        ]
      : []),
    'How to write one: `path:line` or `path:start-end`, then the exact code from those lines in its own backticks, for example `src/a.ts:12` `const b = 2`.',
  ].join('\n')
}

export function isUnopened(failure: Failure): boolean {
  return failure.kind === 'unopened'
}

export function withoutFencedBlocks(text: string): string {
  let open: string | undefined

  return text
    .split('\n')
    .map(line => {
      const { fence, rest = '' } = FENCE.exec(line)?.groups ?? {}

      if (open === undefined) {
        const isOpening = fence !== undefined && !(fence.startsWith('`') && rest.includes('`'))
        if (!isOpening) return line
        open = fence
        return ''
      }

      const isClosing = fence !== undefined && fence[0] === open[0] && fence.length >= open.length && rest.trim() === ''
      if (isClosing) open = undefined
      return ''
    })
    .join('\n')
}

function lineFinder(text: string): (offset: number) => number {
  const starts = [0]

  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) starts.push(at + 1)

  return offset => starts.findLastIndex(lineStart => lineStart <= offset) + 1
}

function receiptOf(location: Location, quote: string | undefined, foundAtLine: number): Receipt {
  const { path, start, end } = location
  const cited = `\`${path}:${start === end ? start : `${start}-${end}`}\``

  return {
    ...location,
    raw: quote === undefined ? cited : `${cited} \`${quote}\``,
    quote,
    isQuoteWeak: quote !== undefined && quote.replaceAll(CUT, '').replace(/\s/g, '').length < MIN_PROVING_QUOTE,
    foundAtLine,
  }
}

function locationIn(chunk: string): { location: Location; span: Span } | undefined {
  if (chunk.includes('://')) return undefined

  const link = chunk.lastIndexOf(LINK_TARGET)
  let from = link === -1 ? 0 : link + LINK_TARGET.length
  let to = chunk.length

  while (from < to) {
    const text = chunk.slice(from, to)
    const location = parseLocation(text)
    if (location !== undefined) return { location, span: { from, to } }

    const last = text.at(-1) ?? ''
    const opener = BRACKETS[last]

    if (TRAILING_MARK.test(text)) to -= 1
    else if (opener !== undefined && !isBalanced(text)) to -= 1
    else if (opener !== undefined && text.startsWith(opener)) {
      from += 1
      to -= 1
    } else if (text.startsWith('*') || Object.values(BRACKETS).some(open => text.startsWith(open) && !isBalanced(text))) from += 1
    else return undefined
  }

  return undefined
}

function parseLocation(text: string): Location | undefined {
  const groups = LOCATION.exec(text)?.groups
  const path = groups?.path
  if (groups === undefined || path === undefined || !isBalanced(path)) return undefined

  const start = Number(groups.start ?? groups.hashStart)
  const last = groups.end ?? groups.hashEnd
  const dot = path.lastIndexOf('.')
  const hasKnownEnding = dot !== -1 && KNOWN_ENDINGS.has(path.slice(dot + 1).toLowerCase())

  return { path, start, end: last === undefined ? start : Number(last), hasKnownEnding }
}

function isBalanced(text: string): boolean {
  return Object.entries(BRACKETS).every(([close, open]) => text.split(close).length === text.split(open).length)
}

function quoteAfter(text: string, from: number, to: number): { quote: string; end: number } | undefined {
  const rest = text[from - 1] === '`' ? to + ticksAt(text, to) : to
  const after = AFTER_LOCATION.exec(text.slice(rest))
  if (after === null) return undefined

  const [matched, , written = ''] = after
  const quote = written.trim()

  return parseLocation(quote) === undefined ? { quote, end: rest + matched.length } : undefined
}

function ticksAt(text: string, at: number): number {
  let count = 0

  while (text[at + count] === '`') count += 1

  return count
}

function problemWith(receipt: Receipt, candidates: readonly string[], wasOpened: WasOpened | undefined): Problem | undefined {
  if (candidates.length === 0) return { kind: 'no-file', problem: 'no file at this path.' }

  const problems = candidates.map(text => problemInFile(receipt, text))
  const matching = candidates.filter((_, index) => problems[index] === undefined)
  if (matching.length === 0) return problems[0]
  if (wasOpened === undefined) return undefined

  const isOpened = matching.some(text => wasOpened(receipt.path, fileLines(text).slice(receipt.start - 1, receipt.end)))
  return isOpened ? undefined : { kind: 'unopened', problem: UNOPENED }
}

function fileLines(text: string): string[] {
  return text.endsWith('\n') ? text.slice(0, -1).split('\n') : text.split('\n')
}

function problemInFile(receipt: Receipt, text: string): Problem | undefined {
  const lines = fileLines(text)
  const { start, end, quote } = receipt
  const cited = start === end ? `${start}` : `${start}-${end}`

  if (start < 1 || start > end) return { kind: 'no-lines', problem: `the line range ${start}-${end} is not valid.` }
  if (end > lines.length) return { kind: 'no-lines', problem: `the file has ${lines.length} lines.` }

  const [first, ...rest] = (quote ?? '').split(CUT).map(normalize).filter(part => part !== '')
  if (first === undefined) return undefined

  const firstNear = Math.max(1, start - LINE_SLACK)
  const near = indexLines(lines.slice(firstNear - 1, end + LINE_SLACK))
  if (occurrences(near, first).some(at => spanFrom(near, first, rest, at) !== undefined)) return undefined

  const found = nearestSpan(indexLines(lines), first, rest, start)
  if (found === undefined) {
    return { kind: 'quote-missing', problem: 'the quoted text is not in the file. Quote whole words, exactly as the file has them.' }
  }
  if (found.from === found.to) {
    return { kind: 'quote-elsewhere', problem: `the quoted text is at line ${found.from}, not ${cited}.`, quoteLine: found.from, quoteEndLine: found.to }
  }

  return {
    kind: 'quote-elsewhere',
    problem: `the quoted text runs from line ${found.from} to line ${found.to}, not ${cited}. Cite ${found.from}-${found.to}.`,
    quoteLine: found.from,
    quoteEndLine: found.to,
  }
}

function nearestSpan(whole: Indexed, first: string, rest: readonly string[], start: number): Span | undefined {
  let nearest: Span | undefined

  for (const at of occurrences(whole, first)) {
    const span = spanFrom(whole, first, rest, at)
    if (span === undefined) continue
    if (nearest === undefined || Math.abs(span.from - start) < Math.abs(nearest.from - start)) nearest = span
  }

  return nearest
}

function spanFrom(indexed: Indexed, first: string, rest: readonly string[], at: number): Span | undefined {
  let end = at + first.length

  for (const part of rest) {
    const next = occurrences(indexed, part, end)[0]
    if (next === undefined) return undefined
    end = next + part.length
  }

  return { from: indexed.lineAt(at), to: indexed.lineAt(end - 1) }
}

function occurrences(indexed: Indexed, part: string, from = 0): number[] {
  const found: number[] = []

  for (let at = indexed.text.indexOf(part, from); at !== -1; at = indexed.text.indexOf(part, at + 1)) {
    if (isWholeWords(indexed.text, at, part)) found.push(at)
  }

  return found
}

function isWholeWords(text: string, at: number, part: string): boolean {
  const cutsWord = (inside: string | undefined, outside: string | undefined): boolean =>
    WORD_CHARACTER.test(inside ?? '') && WORD_CHARACTER.test(outside ?? '')

  return !cutsWord(part[0], text[at - 1]) && !cutsWord(part.at(-1), text[at + part.length])
}

function indexLines(lines: readonly string[]): Indexed {
  const starts: number[] = []
  let text = ''

  for (const line of lines) {
    const flat = normalize(line)
    starts.push(text.length)
    if (flat !== '') text += `${flat} `
  }

  return {
    text,
    lineAt: offset => starts.findLastIndex(lineStart => lineStart <= offset) + 1,
  }
}
