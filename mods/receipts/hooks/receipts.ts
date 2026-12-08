export type Receipt = {
  raw: string
  path: string
  start: number
  end: number
  quote?: string
}

export type Failure = {
  receipt: Receipt
  problem: string
}

export type ReadCandidates = (path: string) => Promise<readonly string[]>

const LINE_SLACK = 2
const MAX_RECEIPTS = 200
const LOCATION = /^(?<path>[^\s`:()<>]+):(?<start>\d+)(?:-(?<end>\d+))?(?::\d+)?$/
const CODE_SPAN = /`([^`\n]+)`/g
const QUOTE_AFTER = /^[ \t]*`([^`\n]+)`/
const LINK_TARGET = /\]\(<?([^)\s>]+)>?\)/g
const FENCE = /^\s*(```|~~~)/
const HOST_SUFFIXES = new Set(['com', 'org', 'net', 'io', 'dev', 'app', 'ai', 'co', 'local', 'internal', 'cloud'])

export function findReceipts(message: string): Receipt[] {
  const prose = withoutFencedBlocks(message)
  const found = [...spanReceipts(prose), ...linkReceipts(prose)]
  const seen = new Set<string>()

  return found
    .filter(receipt => {
      const key = `${receipt.path}:${receipt.start}-${receipt.end}:${receipt.quote ?? ''}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, MAX_RECEIPTS)
}

export async function checkReceipts(
  receipts: readonly Receipt[],
  readCandidates: ReadCandidates,
): Promise<Failure[]> {
  const checked = await Promise.all(
    receipts.map(async receipt => {
      const problem = problemWith(receipt, await readCandidates(receipt.path))
      return problem === undefined ? undefined : { receipt, problem }
    }),
  )

  return checked.filter((failure): failure is Failure => failure !== undefined)
}

export function describeFailures(failures: readonly Failure[], total: number): string {
  const lines = failures.map(({ receipt, problem }) => `- ${receipt.raw}: ${problem}`)

  return [
    `receipts: ${failures.length} of ${total} citations in your last message do not match the files on disk.`,
    ...lines,
    'Open each file, then correct the line numbers or the quoted text, or drop the claim if the code does not support it.',
    'Format: `path:line` or `path:start-end`, optionally followed by the exact code in its own backticks, e.g. `src/a.ts:12` `const b = 2`.',
  ].join('\n')
}

function withoutFencedBlocks(text: string): string {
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

function spanReceipts(text: string): Receipt[] {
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
    })
  }

  return receipts
}

function linkReceipts(text: string): Receipt[] {
  return [...text.matchAll(LINK_TARGET)].flatMap(match => {
    const location = parseLocation(match[1] ?? '')
    return location === undefined ? [] : [{ ...location, raw: `(${match[1]})` }]
  })
}

function parseLocation(text: string): Omit<Receipt, 'raw'> | undefined {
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

function problemWith(receipt: Receipt, candidates: readonly string[]): string | undefined {
  if (candidates.length === 0) return 'no file at this path.'

  const problems = candidates.map(text => problemInFile(receipt, text))
  if (problems.some(problem => problem === undefined)) return undefined

  return problems[0]
}

function problemInFile(receipt: Receipt, text: string): string | undefined {
  const lines = text.endsWith('\n') ? text.slice(0, -1).split('\n') : text.split('\n')
  const { start, end, quote } = receipt

  if (start < 1 || start > end) return `the line range ${start}-${end} is not valid.`
  if (end > lines.length) return `the file has ${lines.length} lines.`
  if (quote === undefined) return undefined

  const parts = quote.split('…').map(normalize).filter(part => part !== '')
  const near = indexLines(lines.slice(Math.max(0, start - 1 - LINE_SLACK), end + LINE_SLACK))
  if (containsInOrder(near.text, parts)) return undefined

  const whole = indexLines(lines)
  const at = parts[0] === undefined ? -1 : whole.text.indexOf(parts[0])
  if (at === -1) return 'the quoted text is not in the file.'

  return `the quoted text is at line ${whole.lineAt(at)}, not ${start === end ? start : `${start}-${end}`}.`
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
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
