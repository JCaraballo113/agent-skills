import { normalize, wasOpened, type Seen } from './seen'

export type Receipt = {
  raw: string
  path: string
  start: number
  end: number
  quote?: string
  foundAtLine: number
  writtenIn?: string
}

type Location = Pick<Receipt, 'path' | 'start' | 'end'>

export type Failure = {
  receipt: Receipt
  problem: string
  quoteLine?: number
}

type Problem = Omit<Failure, 'receipt'>

export type ReadCandidates = (path: string) => Promise<readonly string[]>

const UNOPENED = 'you cited this without opening these lines in this conversation.'
const LINE_SLACK = 2
const MAX_RECEIPTS = 200
const LOCATION = /^(?<path>[^\s`:()<>]+):(?<start>\d+)(?:-(?<end>\d+))?(?::\d+)?$/
const CODE_SPAN = /`([^`\n]+)`/g
const QUOTE_AFTER = /^[ \t]*`([^`\n]+)`/
const LINK_TARGET = /\]\(<?([^)\s>]+)>?\)/g
const FENCE = /^\s*(```|~~~)/

export const DOCUMENT = /\.(md|mdx|markdown|txt)$/i
const HOST_SUFFIXES = new Set(['com', 'org', 'net', 'io', 'dev', 'app', 'ai', 'co', 'local', 'internal', 'cloud'])

export function findReceipts(message: string): Receipt[] {
  return uniqueReceipts(scanReceipts(message))
}

export function scanReceipts(text: string): Receipt[] {
  const prose = withoutFencedBlocks(text)
  const lineAt = lineFinder(prose)

  return [...spanReceipts(prose, lineAt), ...linkReceipts(prose, lineAt)]
}

export function uniqueReceipts(receipts: readonly Receipt[]): Receipt[] {
  const seen = new Set<string>()

  return receipts
    .filter(receipt => {
      const key = receiptKey(receipt)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, MAX_RECEIPTS)
}

export function receiptKey(receipt: Receipt): string {
  return `${receipt.path}:${receipt.start}-${receipt.end}:${receipt.quote ?? ''}`
}

export async function checkReceipts(
  receipts: readonly Receipt[],
  readCandidates: ReadCandidates,
  seen?: Seen,
): Promise<Failure[]> {
  const checked = await Promise.all(
    receipts.map(async receipt => {
      const problem = problemWith(receipt, await readCandidates(receipt.path), seen)
      return problem === undefined ? undefined : { receipt, ...problem }
    }),
  )

  return checked.filter((failure): failure is Failure => failure !== undefined)
}

export function describeFailures(failures: readonly Failure[], total: number): string {
  const lines = failures.map(({ receipt, problem }) => {
    const place = receipt.writtenIn === undefined ? '' : ` (in ${receipt.writtenIn})`
    return `- ${receipt.raw}${place}: ${problem}`
  })
  const hasUnopened = failures.some(failure => failure.problem === UNOPENED)
  const hasMismatch = failures.some(failure => failure.problem !== UNOPENED)

  return [
    `receipts: ${failures.length} of ${total} citations in your last message and the files you wrote do not hold up.`,
    ...lines,
    ...(hasMismatch
      ? ['Open each file, then correct the line numbers or the quoted text, or drop the claim if the code does not support it.']
      : []),
    ...(hasUnopened
      ? [
          'Read the cited lines yourself and check the claim against them before you cite them. A subagent\'s report or a search hit on another line is not a read.',
        ]
      : []),
    'Format: `path:line` or `path:start-end`, optionally followed by the exact code in its own backticks, e.g. `src/a.ts:12` `const b = 2`.',
  ].join('\n')
}

export function isUnopened(failure: Failure): boolean {
  return failure.problem === UNOPENED
}

export function withoutFencedBlocks(text: string): string {
  let isInFence = false

  return text
    .split('\n')
    .map(line => {
      if (FENCE.test(line)) {
        isInFence = !isInFence
        return ''
      }
      return isInFence ? '' : line
    })
    .join('\n')
}

function lineFinder(text: string): (offset: number) => number {
  const starts = [0]

  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) starts.push(at + 1)

  return offset => starts.findLastIndex(lineStart => lineStart <= offset) + 1
}

function spanReceipts(text: string, lineAt: (offset: number) => number): Receipt[] {
  const receipts: Receipt[] = []
  CODE_SPAN.lastIndex = 0

  for (let match = CODE_SPAN.exec(text); match !== null; match = CODE_SPAN.exec(text)) {
    const location = parseLocation(match[1] ?? '')
    if (location === undefined) continue

    const after = QUOTE_AFTER.exec(text.slice(CODE_SPAN.lastIndex))
    const quote = after?.[1]
    const isQuote = quote !== undefined && parseLocation(quote) === undefined

    if (isQuote && after !== null) CODE_SPAN.lastIndex += after[0].length

    receipts.push({
      ...location,
      raw: isQuote ? `\`${match[1]}\` \`${quote}\`` : `\`${match[1]}\``,
      quote: isQuote ? quote : undefined,
      foundAtLine: lineAt(match.index),
    })
  }

  return receipts
}

function linkReceipts(text: string, lineAt: (offset: number) => number): Receipt[] {
  return [...text.matchAll(LINK_TARGET)].flatMap(match => {
    const location = parseLocation(match[1] ?? '')
    return location === undefined ? [] : [{ ...location, raw: `(${match[1]})`, foundAtLine: lineAt(match.index) }]
  })
}

function parseLocation(text: string): Location | undefined {
  const match = LOCATION.exec(text.trim())
  const path = match?.groups?.path
  if (path === undefined || !isFilePath(path)) return undefined

  const start = Number(match?.groups?.start)
  const end = match?.groups?.end === undefined ? start : Number(match.groups.end)

  return { path, start, end }
}

function isFilePath(path: string): boolean {
  if (path.includes('://')) return false

  const extension = /\.([A-Za-z][\w-]*)$/.exec(path)?.[1]?.toLowerCase()
  if (path.includes('/')) return true

  return extension !== undefined && !HOST_SUFFIXES.has(extension)
}

function problemWith(receipt: Receipt, candidates: readonly string[], seen: Seen | undefined): Problem | undefined {
  if (candidates.length === 0) return { problem: 'no file at this path.' }

  const problems = candidates.map(text => problemInFile(receipt, text))
  const matching = candidates.filter((_, index) => problems[index] === undefined)
  if (matching.length === 0) return problems[0]
  if (seen === undefined) return undefined

  const isOpened = matching.some(text => wasOpened(seen, receipt.path, fileLines(text).slice(receipt.start - 1, receipt.end)))
  return isOpened ? undefined : { problem: UNOPENED }
}

function fileLines(text: string): string[] {
  return text.endsWith('\n') ? text.slice(0, -1).split('\n') : text.split('\n')
}

function problemInFile(receipt: Receipt, text: string): Problem | undefined {
  const lines = fileLines(text)
  const { start, end, quote } = receipt

  if (start < 1 || start > end) return { problem: `the line range ${start}-${end} is not valid.` }
  if (end > lines.length) return { problem: `the file has ${lines.length} lines.` }
  if (quote === undefined) return undefined

  const parts = quote.split('…').map(normalize).filter(part => part !== '')
  const near = indexLines(lines.slice(Math.max(0, start - 1 - LINE_SLACK), end + LINE_SLACK))
  if (containsInOrder(near.text, parts)) return undefined

  const whole = indexLines(lines)
  const found = parts[0] === undefined ? [] : linesContaining(whole, parts[0])
  const nearest = found.toSorted((a, b) => Math.abs(a - start) - Math.abs(b - start))[0]
  if (nearest === undefined) return { problem: 'the quoted text is not in the file.' }

  return {
    problem: `the quoted text is at line ${nearest}, not ${start === end ? start : `${start}-${end}`}.`,
    quoteLine: nearest,
  }
}

function linesContaining(whole: { text: string; lineAt: (offset: number) => number }, part: string): number[] {
  const found: number[] = []

  for (let at = whole.text.indexOf(part); at !== -1; at = whole.text.indexOf(part, at + 1)) found.push(whole.lineAt(at))

  return found
}

function indexLines(lines: readonly string[]): { text: string; lineAt: (offset: number) => number } {
  const starts: number[] = []
  let text = ''

  for (const line of lines) {
    starts.push(text.length)
    text += `${normalize(line)} `
  }

  return {
    text,
    lineAt: offset => starts.findLastIndex(lineStart => lineStart <= offset) + 1,
  }
}

function containsInOrder(text: string, parts: readonly string[]): boolean {
  let from = 0

  for (const part of parts) {
    const at = text.indexOf(part, from)
    if (at === -1) return false
    from = at + part.length
  }

  return parts.length > 0
}
