/**
 * The receipts plugin reads Claude's final message, finds every place where
 * the message points at a line of a file, and checks each one against the
 * file on disk. This file states what that check promises.
 *
 * A file reference is a path, a colon and a line number or a line range:
 * `src/a.ts:12`, `src/a.ts:12-15`. It may stand in backticks, as bare words,
 * inside a longer piece of inline code, or as the target of a link. Code in
 * backticks right after it is its quote: the text Claude says is on those
 * lines.
 *
 * The plugin's goal is that Claude cannot say something wrong about code with
 * confidence. For file references that goal is the first law below, and the
 * other four keep it honest in the other directions.
 *
 * 1. The goal. A wrong file reference is always reported, and a reference is
 *    only shown as "quote checked" when a real quote was found where it says.
 *    A reference is wrong when its file is missing, its lines do not exist,
 *    or its quote is not within two lines of the lines it names.
 * 2. Read as written. The references the plugin counts are exactly the ones
 *    a reader sees outside code blocks: each one once, in the order written,
 *    with the path, lines and quote that were written.
 * 3. No false alarm. Everything the plugin reports is a wrong reference.
 * 4. The advice is a fix. When the quote is in the file but not at the lines
 *    named, the plugin names the lines where it is, and pointing at those
 *    lines makes the reference right. When the quote is not in the file, the
 *    plugin says so and names no line.
 * 5. Opened. When the plugin knows which lines Claude opened, a right
 *    reference is reported as unopened exactly when one of its lines was not
 *    opened.
 *
 * Each test builds a message and its files from a plan. The plan records the
 * facts the laws need (where each quote really is, which lines were opened),
 * so the expected result comes from the plan and never from reading the
 * message back.
 *
 * ```
 * check(message with `src/a.ts:7` `text of line 2`)  // → reported, quote is at line 2
 * check(message with `src/a.ts:2` `text of line 2`)  // → holds, quote checked
 * check(message with `src/a.ts:2`)                   // → holds, lines only
 * check(message with src/a.ts:7 `text of line 2`)    // → reported: no backticks needed
 * check(message with `localhost:3000`)               // → nothing counted
 * check(code block holding `src/a.ts:7`)             // → nothing counted
 * ```
 */
import fc from 'fast-check'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import type { Observation, Verdict } from '@tanstack/oracles'
import { checkReceipts, findReceipts, provesQuote } from '../mods/receipts/hooks/receipts'

// ---------------------------------------------------------------------------
// Histories: what the generator draws
// ---------------------------------------------------------------------------

type QuoteDraw =
  | { kind: 'none' }
  | { kind: 'line'; shift: number; cut: 'whole' | 'head' | 'tail' | 'two' | 'clipped' }
  | { kind: 'parts'; shift: number; gap: number; isReversed: boolean }
  | { kind: 'invented' }
  | { kind: 'short'; pick: number }
  | { kind: 'repeated' }

type Form =
  | 'ticks'
  | 'bare'
  | 'wrapped'
  | 'bold'
  | 'sentence-end'
  | 'link'
  | 'angle-link'
  | 'titled-link'
  | 'hash'
  | 'leading-tick'
  | 'inside-ticks'
  | 'line-start'

type RefDraw = {
  /** Which of the history's files; taken modulo their count. */
  file: number
  /** 0 points at a path with no file behind it. */
  ghost: number
  /** Offset of the first line named; taken modulo the file's length. */
  line: number
  lines: 'inside' | 'past' | 'zero' | 'backwards'
  span: number
  quote: QuoteDraw
  form: Form
  range: 'hyphen' | 'en-dash' | 'column'
  quoteTicks: 1 | 2
  gapBeforeQuote: ' ' | ': ' | '\n'
  hasStrayTick: boolean
}

type ItemDraw =
  | { kind: 'ref'; isTight: boolean; ref: RefDraw }
  | { kind: 'block'; isTight: boolean; ref: RefDraw; fence: '```' | '~~~' | '````' | '~~~~'; inner: 'none' | 'shorter' | 'other' }
  | { kind: 'pair'; isTight: boolean; first: RefDraw; second: RefDraw }
  | { kind: 'not-a-ref'; isTight: boolean; pick: number }
  | { kind: 'words'; isTight: boolean; pick: number }

type FileDraw = {
  name: number
  size: number
  /** Offsets of lines that all carry the same text. */
  repeats: number[]
  /** Offsets of empty lines. The last line is never empty: that is the same file as one line shorter. */
  blanks: number[]
  /** Offsets of lines Claude did not open. */
  unread: number[]
  endsWithNewline: boolean
}

type History = {
  files: FileDraw[]
  items: ItemDraw[]
  /** A code block at the end of the message that is never closed. */
  openBlock: RefDraw | null
}

const MAX_FILE_SIZE = 30
const MAX_ITEMS = 240

const quoteDraw: fc.Arbitrary<QuoteDraw> = fc.oneof(
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('none' as const) }) },
  {
    weight: 6,
    arbitrary: fc.record({
      kind: fc.constant('line' as const),
      shift: fc.integer({ min: -6, max: 6 }),
      cut: fc.constantFrom('whole' as const, 'head' as const, 'tail' as const, 'two' as const, 'clipped' as const),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant('parts' as const),
      shift: fc.integer({ min: -6, max: 6 }),
      gap: fc.integer({ min: 1, max: 12 }),
      isReversed: fc.boolean(),
    }),
  },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('invented' as const) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('short' as const), pick: fc.nat(3) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('repeated' as const) }) },
)

const refDraw: fc.Arbitrary<RefDraw> = fc.record({
  file: fc.nat(2),
  ghost: fc.nat(7),
  line: fc.nat(MAX_FILE_SIZE - 1),
  lines: fc.oneof(
    { weight: 9, arbitrary: fc.constant('inside' as const) },
    { weight: 1, arbitrary: fc.constantFrom('past' as const, 'zero' as const, 'backwards' as const) },
  ),
  span: fc.nat(3),
  quote: quoteDraw,
  form: fc.constantFrom(
    'ticks' as const,
    'bare' as const,
    'wrapped' as const,
    'bold' as const,
    'sentence-end' as const,
    'link' as const,
    'angle-link' as const,
    'titled-link' as const,
    'hash' as const,
    'leading-tick' as const,
    'inside-ticks' as const,
    'line-start' as const,
  ),
  range: fc.constantFrom('hyphen' as const, 'en-dash' as const, 'column' as const),
  quoteTicks: fc.constantFrom(1 as const, 2 as const),
  gapBeforeQuote: fc.constantFrom(' ' as const, ': ' as const, '\n' as const),
  hasStrayTick: fc.boolean(),
})

const itemDraw: fc.Arbitrary<ItemDraw> = fc.oneof(
  { weight: 6, arbitrary: fc.record({ kind: fc.constant('ref' as const), isTight: fc.boolean(), ref: refDraw }) },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant('block' as const),
      isTight: fc.boolean(),
      ref: refDraw,
      fence: fc.constantFrom('```' as const, '~~~' as const, '````' as const, '~~~~' as const),
      inner: fc.constantFrom('none' as const, 'shorter' as const, 'other' as const),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ kind: fc.constant('pair' as const), isTight: fc.boolean(), first: refDraw, second: refDraw }),
  },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('not-a-ref' as const), isTight: fc.boolean(), pick: fc.nat(9) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('words' as const), isTight: fc.boolean(), pick: fc.nat(2) }) },
)

const fileDraw: fc.Arbitrary<FileDraw> = fc.record({
  name: fc.nat(6),
  size: fc.integer({ min: 6, max: MAX_FILE_SIZE }),
  repeats: fc.array(fc.nat(MAX_FILE_SIZE - 1), { maxLength: 3 }),
  blanks: fc.array(fc.nat(MAX_FILE_SIZE - 1), { maxLength: 2 }),
  unread: fc.array(fc.nat(MAX_FILE_SIZE - 1), { maxLength: 3 }),
  endsWithNewline: fc.boolean(),
})

const historyDraw: fc.Arbitrary<History> = fc.record({
  files: fc.array(fileDraw, { minLength: 1, maxLength: 3 }),
  items: fc.array(itemDraw, { minLength: 1, maxLength: MAX_ITEMS, size: 'small' }),
  openBlock: fc.option(refDraw, { nil: null }),
})

// ---------------------------------------------------------------------------
// The plan: the concrete message and files, and the facts the laws read
// ---------------------------------------------------------------------------

type Place = { from: number; to: number }

type PlannedFile = {
  path: string
  text: string
  lines: string[]
  repeats: number[]
  blanks: number[]
  unread: number[]
}

type PlannedRef = {
  path: string
  start: number
  end: number
  /** The line of the message the reference is written on. */
  line: number
  quote: string | null
  /** For each part of the quote, in the order written: every place in the file where that part is. */
  parts: Place[][]
  isFileThere: boolean
  fileLength: number
  unreadLines: number[]
  isInCodeBlock: boolean
}

type Plan = {
  files: PlannedFile[]
  message: string
  refs: PlannedRef[]
}

const FILE_NAMES = [
  'src/screening.ts',
  'app/(shop)/page.tsx',
  'Makefile',
  'app/[id]/route.ts',
  'apps/web/Dockerfile',
  'packages/@acme/core/index.ts',
  'docs/guide.md',
]
const REPEATED_LINE = 'return total'
const INVENTED_QUOTE = 'let ghost = none(0)'
const SHORT_QUOTES = [')', '=', 'let', 'step']
const GHOST_PATHS = ['src/ghost.ts', 'lib/Ghost.PY', 'ghost.md']
const QUOTABLE: ReadonlySet<Form> = new Set(['ticks', 'bare', 'link', 'angle-link', 'hash', 'line-start'])
const NOT_REFS = [
  'The server listens on `localhost:3000` now.',
  'Try `example.xyz:8080` for the mirror.',
  'It calls `api.example.com:443` first.',
  'The image is `library/node:18` here.',
  'The screen is 16:9 wide.',
  'We meet at 10:30 today.',
  'It reads `config.port:3000` there.',
  'See https://example.com/src/screening.ts:3 online.',
  'Run `tools/run:10` by hand.',
  'It is written in `go:1` style.',
]
const WORDS = ['Nothing else changed.', 'The rest of the file is plain setup.', 'That is the whole change.']
const WRAP: Record<Form, readonly [string, string]> = {
  ticks: ['`', '`'],
  bare: ['', ''],
  wrapped: ['(', ')'],
  bold: ['**', '**'],
  'sentence-end': ['', '.'],
  link: ['[the code](', ')'],
  'angle-link': ['[the code](<', '>)'],
  'titled-link': ['[the code](', ' "source")'],
  hash: ['`', '`'],
  'leading-tick': ['`', ' here`'],
  'inside-ticks': ['`see ', ' here`'],
  'line-start': ['', ''],
}

function resolve(history: History): Plan {
  const files = planFiles(history.files)
  const refs: PlannedRef[] = []
  let message = ''
  let line = 1
  const write = (draw: RefDraw, isInCodeBlock: boolean): { cited: string; sentence: string } => {
    const { ref, cited, sentence } = planRef(draw, files, isInCodeBlock, line)
    refs.push(ref)
    return { cited, sentence }
  }
  const alone = (draw: RefDraw): string => write({ ...draw, form: 'ticks', quote: { kind: 'none' } }, false).cited

  for (const item of history.items) {
    const lead = message === '' ? '' : item.isTight ? '\n' : '\n\n'
    line = `${message}${lead}`.split('\n').length

    const text =
      item.kind === 'ref'
        ? write(item.ref, false).sentence
        : item.kind === 'block'
          ? blockText(item.fence, item.inner, write(item.ref, true).sentence)
          : item.kind === 'pair'
            ? `The code is at ${alone(item.first)} ${alone(item.second)} as said.`
            : item.kind === 'not-a-ref'
              ? (NOT_REFS[item.pick % NOT_REFS.length] ?? '')
              : (WORDS[item.pick % WORDS.length] ?? '')
    message += lead + text
  }
  if (history.openBlock !== null) message += `\n\n\`\`\`\n${write(history.openBlock, true).sentence}`

  return { files, message, refs }
}

function planFiles(draws: readonly FileDraw[]): PlannedFile[] {
  const used = new Set<number>()

  return draws.map((draw, fileIndex) => {
    let name = draw.name % FILE_NAMES.length
    while (used.has(name)) name = (name + 1) % FILE_NAMES.length
    used.add(name)

    const linesAt = (offsets: readonly number[]): number[] =>
      [...new Set(offsets.map(offset => 1 + (offset % draw.size)))].sort((a, b) => a - b)
    const repeats = linesAt(draw.repeats)
    const blanks = linesAt(draw.blanks).filter(line => !repeats.includes(line) && line !== draw.size)
    const unread = linesAt(draw.unread).filter(line => !repeats.includes(line) && !blanks.includes(line))
    const lines = Array.from({ length: draw.size }, (_, index) => {
      const line = index + 1
      if (repeats.includes(line)) return REPEATED_LINE
      if (blanks.includes(line)) return ''
      return `${line % 2 === 0 ? '  ' : ''}let v${fileIndex}x${line}q = step(${line})`
    })
    const text = `${lines.join('\n')}${draw.endsWithNewline ? '\n' : ''}`

    return { path: FILE_NAMES[name] ?? '', text, lines, repeats, blanks, unread }
  })
}

function planRef(
  draw: RefDraw,
  files: readonly PlannedFile[],
  isInCodeBlock: boolean,
  line: number,
): { ref: PlannedRef; cited: string; sentence: string } {
  const file = draw.ghost === 0 ? undefined : files[draw.file % files.length]
  const size = file?.lines.length ?? 0
  const path = file?.path ?? GHOST_PATHS[draw.file % GHOST_PATHS.length] ?? ''
  const [start, end] = linesNamed(draw, size)
  const quoted = QUOTABLE.has(draw.form) ? planQuote(draw.quote, file, start) : undefined

  const range =
    draw.form === 'hash'
      ? `#L${start}${end === start ? '' : `-L${end}`}`
      : `:${start}${end === start ? '' : `${draw.range === 'en-dash' ? '–' : '-'}${end}`}${draw.range === 'column' ? ':7' : ''}`
  const [open, close] = WRAP[draw.form]
  const ticks = '`'.repeat(draw.quoteTicks)
  const quoteText = quoted === undefined ? '' : `${draw.gapBeforeQuote}${ticks}${quoted.text}${ticks}`
  const cited = `${open}${path}${range}${close}`
  const lead = draw.form === 'line-start' ? '' : `${draw.hasStrayTick ? 'Mind the ` mark. ' : ''}The code is at `
  const sentence = `${lead}${cited}${quoteText} as said.`

  return {
    cited,
    sentence,
    ref: {
      path,
      start,
      end,
      line,
      quote: quoted?.text ?? null,
      parts: quoted?.parts ?? [],
      isFileThere: file !== undefined,
      fileLength: size,
      unreadLines: file?.unread ?? [],
      isInCodeBlock,
    },
  }
}

function linesNamed(draw: RefDraw, size: number): [number, number] {
  if (draw.lines === 'zero') return [0, draw.span]
  if (size === 0) return draw.lines === 'backwards' ? [draw.line + 2, draw.line + 1] : [draw.line + 1, draw.line + 1 + draw.span]
  if (draw.lines === 'past') {
    const start = size + 1 + (draw.line % 5)
    return [start, start + draw.span]
  }
  if (draw.lines === 'backwards') {
    const start = 2 + (draw.line % (size - 1))
    return [start, start - 1]
  }

  const start = 1 + (draw.line % size)
  return [start, Math.min(size, start + draw.span)]
}

function planQuote(draw: QuoteDraw, file: PlannedFile | undefined, start: number): { text: string; parts: Place[][] } | undefined {
  if (draw.kind === 'none') return undefined
  if (draw.kind === 'short') {
    const text = SHORT_QUOTES[draw.pick % SHORT_QUOTES.length] ?? ')'
    return { text, parts: [file === undefined ? [] : uniqueLines(file).map(at)] }
  }
  if (draw.kind === 'invented' || file === undefined) return { text: INVENTED_QUOTE, parts: [[]] }
  if (draw.kind === 'repeated') return { text: REPEATED_LINE, parts: [file.repeats.map(at)] }

  const size = file.lines.length
  const anchor = nearestUnique(file, Math.max(1, Math.min(size, start + draw.shift)))
  const whole = (line: number): string => (file.lines[line - 1] ?? '').trim()
  const head = (line: number): string => whole(line).split(' = ')[0] ?? ''
  const tail = (line: number): string => whole(line).slice('let '.length)
  const single = { text: whole(anchor), parts: [[at(anchor)]] }

  if (draw.kind === 'parts') {
    const later = uniqueLines(file).filter(line => line > anchor)
    const second = later.find(line => line >= anchor + draw.gap) ?? later.at(-1)
    if (second === undefined) return single

    return draw.isReversed
      ? { text: `${tail(second)} … ${head(anchor)}`, parts: [[at(second)], [at(anchor)]] }
      : { text: `${head(anchor)} … ${tail(second)}`, parts: [[at(anchor)], [at(second)]] }
  }
  if (draw.cut === 'head') return { text: head(anchor), parts: [[at(anchor)]] }
  if (draw.cut === 'tail') return { text: tail(anchor), parts: [[at(anchor)]] }
  if (draw.cut === 'clipped') return { text: whole(anchor).slice(1), parts: [[]] }
  const next = file.lines.findIndex((text, index) => index + 1 > anchor && text !== '') + 1
  if (draw.cut === 'two' && next !== 0 && !file.repeats.includes(next)) {
    return { text: `${whole(anchor)} ${whole(next)}`, parts: [[{ from: anchor, to: next }]] }
  }

  return single
}

function at(line: number): Place {
  return { from: line, to: line }
}

function uniqueLines(file: PlannedFile): number[] {
  return file.lines.map((_, index) => index + 1).filter(line => !file.repeats.includes(line) && !file.blanks.includes(line))
}

function nearestUnique(file: PlannedFile, line: number): number {
  const unique = uniqueLines(file)

  return unique.reduce((best, candidate) => (Math.abs(candidate - line) < Math.abs(best - line) ? candidate : best), unique[0] ?? 1)
}

function blockText(fence: string, inner: 'none' | 'shorter' | 'other', sentence: string): string {
  const other = fence.startsWith('`') ? '~~~' : '```'
  const innerFence = inner === 'none' ? undefined : inner === 'shorter' && fence.length > 3 ? fence.slice(1) : other
  const body = innerFence === undefined ? [sentence] : [innerFence, sentence, innerFence]

  return [`${fence}ts`, ...body, fence].join('\n')
}

// ---------------------------------------------------------------------------
// The model: what the laws say about a plan
// ---------------------------------------------------------------------------

type Cite = { path: string; start: number; end: number; quote: string | null }
type Counted = Cite & { line: number }
type Judged = Cite & { verdict: 'reported' | 'quote checked' | 'lines only' }
type Advice = Cite & { kind: string; span: [number, number] | null; doesFixHold: boolean | null; namesLines: boolean }
type Opened = Cite & { isUnopened: boolean; isExplained: boolean }

const WINDOW = 2
const USABLE_QUOTE_SIZE = 4

function citeOf(ref: PlannedRef): Cite {
  return { path: ref.path, start: ref.start, end: ref.end, quote: ref.quote }
}

function isSame(a: Cite, b: Cite): boolean {
  return a.path === b.path && a.start === b.start && a.end === b.end && a.quote === b.quote
}

/** The references a reader sees: outside code blocks, each one once, in the order written. */
function written(plan: Plan): PlannedRef[] {
  const seen: PlannedRef[] = []

  for (const ref of plan.refs) {
    if (!ref.isInCodeBlock && !seen.some(earlier => isSame(citeOf(earlier), citeOf(ref)))) seen.push(ref)
  }

  return seen
}

function hasRealLines(ref: PlannedRef): boolean {
  return ref.isFileThere && ref.start >= 1 && ref.start <= ref.end && ref.end <= ref.fileLength
}

/** The parts of the quote, in the order written, at places that follow each other between two lines. */
function placesWithin(parts: readonly Place[][], low: number, high: number): Place[] | undefined {
  const picked: Place[] = []
  let after = low - 1

  for (const places of parts) {
    const next = places.find(place => place.from > after && place.to <= high)
    if (next === undefined) return undefined
    picked.push(next)
    after = next.to
  }

  return picked
}

function isWrong(ref: PlannedRef): boolean {
  if (!hasRealLines(ref)) return true

  return ref.quote !== null && placesWithin(ref.parts, ref.start - WINDOW, ref.end + WINDOW) === undefined
}

function quoteSize(ref: PlannedRef): number {
  return (ref.quote ?? '').replace(/[\s…]/g, '').length
}

function provesWithQuote(ref: PlannedRef): boolean {
  return quoteSize(ref) >= USABLE_QUOTE_SIZE
}

function verdictOf(ref: PlannedRef): Judged['verdict'] {
  if (isWrong(ref)) return 'reported'

  return provesWithQuote(ref) ? 'quote checked' : 'lines only'
}

/** Where the quote is, for a reference whose lines are real but whose quote is not near them. */
function adviceFor(ref: PlannedRef): Pick<Advice, 'kind' | 'span' | 'doesFixHold' | 'namesLines'> | undefined {
  if (!hasRealLines(ref) || !isWrong(ref)) return undefined

  const [only] = ref.parts
  const nearest =
    ref.parts.length === 1 && only !== undefined
      ? only.reduce<Place | undefined>(
          (best, place) =>
            best === undefined || Math.abs(place.from - ref.start) < Math.abs(best.from - ref.start) ? place : best,
          undefined,
        )
      : undefined
  const inOrder = placesWithin(ref.parts, 1, ref.fileLength)
  const first = nearest ?? inOrder?.[0]
  const last = nearest ?? inOrder?.at(-1)
  if (first === undefined || last === undefined) return { kind: 'quote-missing', span: null, doesFixHold: null, namesLines: false }

  return { kind: 'quote-elsewhere', span: [first.from, last.to], doesFixHold: true, namesLines: true }
}

function isUnopened(ref: PlannedRef): boolean {
  return ref.unreadLines.some(line => line >= ref.start && line <= ref.end)
}

// ---------------------------------------------------------------------------
// The driver: run the plugin's finder and check on the plan's message
// ---------------------------------------------------------------------------

type Run = { counted: Counted[]; judged: Judged[]; advice: Advice[]; opened: Opened[] }
type Observe = (checkpoint: string, value: unknown) => void

const CRASH = 'crash'

/** Records what the plugin returned, or that it threw. */
async function observing(observe: Observe, checkpoint: string, work: () => Promise<unknown>): Promise<void> {
  try {
    observe(checkpoint, await work())
  } catch (error) {
    observe(CRASH, String(error))
  }
}

function crashed(observations: readonly Observation[], law: string): Verdict | undefined {
  const thrown = observations.find(observation => observation.checkpoint === CRASH)

  return thrown === undefined ? undefined : violation(CRASH, `the plugin threw: ${String(thrown.value)}`, law)
}

async function run(plan: Plan, knowsWhatWasOpened: boolean): Promise<Run> {
  const read = async (path: string): Promise<readonly string[]> => {
    const file = plan.files.find(candidate => candidate.path === path)
    return file === undefined ? [] : [file.text]
  }
  const wasOpened = (path: string, citedLines: readonly string[]): boolean => {
    const file = plan.files.find(candidate => candidate.path === path)
    if (file === undefined) return false
    const openedTexts = new Set(file.lines.filter((_, index) => !file.unread.includes(index + 1)))

    return citedLines.every(line => openedTexts.has(line))
  }

  const { citations, failures } = await checkReceipts(findReceipts(plan.message), read, knowsWhatWasOpened ? wasOpened : undefined)
  const counted: Counted[] = []
  const judged: Judged[] = []
  const advice: Advice[] = []
  const opened: Opened[] = []

  for (const citation of citations) {
    const cite: Cite = { path: citation.path, start: citation.start, end: citation.end, quote: citation.quote ?? null }
    const failure = failures.find(candidate => candidate.receipt === citation)
    const isUnopened = failure?.kind === 'unopened'

    counted.push({ ...cite, line: citation.foundAtLine })
    judged.push({ ...cite, verdict: failure !== undefined ? 'reported' : provesQuote(citation) ? 'quote checked' : 'lines only' })
    opened.push({ ...cite, isUnopened, isExplained: isUnopened && typeof failure.problem === 'string' && failure.problem.trim() !== '' })
    if (failure?.kind !== 'quote-elsewhere' && failure?.kind !== 'quote-missing') continue

    const span: [number, number] | null =
      failure.quoteLine === undefined ? null : [failure.quoteLine, failure.quoteEndLine ?? failure.quoteLine]
    const again =
      span === null ? undefined : await checkReceipts([{ ...citation, start: span[0], end: span[1] }], read, undefined)
    const namesLines =
      span === null
        ? /line \d/.test(failure.problem)
        : failure.problem.includes(`line ${span[0]}`) && failure.problem.includes(`line ${span[1]}`)
    advice.push({ ...cite, kind: failure.kind, span, doesFixHold: again === undefined ? null : again.failures.length === 0, namesLines })
  }

  return { counted, judged, advice, opened }
}

function seen<T>(observations: readonly Observation[], checkpoint: string): T[] {
  return (observations.find(observation => observation.checkpoint === checkpoint)?.value ?? []) as T[]
}

// ---------------------------------------------------------------------------
// States the laws need, and histories that reach them
// ---------------------------------------------------------------------------

const STATES = [
  'a right reference',
  'a wrong reference',
  'a reference in a code block',
  'something that is not a reference',
  'a quote that is elsewhere in the file',
  'a quote that is not in the file',
  'a quote too short to prove anything',
  'a quote of exactly four characters',
  'a quote that is in the file twice, away from the lines named',
  'a quote that runs across an empty line',
  'two references side by side',
  'a line that was not opened',
] as const

function reached(plan: Plan): string[] {
  const refs = written(plan)
  const states: Array<[(typeof STATES)[number], boolean]> = [
    ['a right reference', refs.some(ref => !isWrong(ref))],
    ['a wrong reference', refs.some(isWrong)],
    ['a reference in a code block', plan.refs.some(ref => ref.isInCodeBlock)],
    ['something that is not a reference', NOT_REFS.some(text => plan.message.includes(text))],
    ['a quote that is elsewhere in the file', refs.some(ref => adviceFor(ref)?.kind === 'quote-elsewhere')],
    ['a quote that is not in the file', refs.some(ref => adviceFor(ref)?.kind === 'quote-missing')],
    ['a quote too short to prove anything', refs.some(ref => ref.quote !== null && !provesWithQuote(ref))],
    ['a quote of exactly four characters', refs.some(ref => !isWrong(ref) && quoteSize(ref) === USABLE_QUOTE_SIZE)],
    [
      'a quote that is in the file twice, away from the lines named',
      refs.some(ref => adviceFor(ref)?.kind === 'quote-elsewhere' && ref.parts.length === 1 && (ref.parts[0]?.length ?? 0) > 1),
    ],
    ['a quote that runs across an empty line', refs.some(ref => !isWrong(ref) && ref.parts.some(places => places.some(place => place.to - place.from > 1)))],
    ['two references side by side', refs.some((ref, index) => refs[index + 1]?.line === ref.line)],
    ['a line that was not opened', refs.some(ref => !isWrong(ref) && isUnopened(ref))],
  ]

  return states.filter(([, isReached]) => isReached).map(([state]) => state)
}

const KNOWN_FILE: FileDraw = { name: 0, size: 13, repeats: [5], blanks: [], unread: [8], endsWithNewline: true }
const PLAIN_FILE: FileDraw = { name: 0, size: 13, repeats: [], blanks: [], unread: [], endsWithNewline: true }
const TWICE_FILE: FileDraw = { name: 0, size: 30, repeats: [2, 14, 25], blanks: [], unread: [], endsWithNewline: false }
const GAPPED_FILE: FileDraw = { name: 0, size: 13, repeats: [], blanks: [3], unread: [], endsWithNewline: true }

function ref(changes: Partial<RefDraw> = {}): RefDraw {
  return {
    file: 0,
    ghost: 1,
    line: 2,
    lines: 'inside',
    span: 0,
    quote: { kind: 'line', shift: 0, cut: 'whole' },
    form: 'ticks',
    range: 'hyphen',
    quoteTicks: 1,
    gapBeforeQuote: ' ',
    hasStrayTick: false,
    ...changes,
  }
}

function item(changes: Partial<RefDraw> = {}): ItemDraw {
  return { kind: 'ref', isTight: false, ref: ref(changes) }
}

function withFirst(base: History, first: ItemDraw, file: FileDraw = KNOWN_FILE, second?: ItemDraw): History {
  const leading = second === undefined ? [first] : [first, second]

  return { ...base, files: [file, ...base.files.slice(1)], items: [...leading, ...base.items.slice(0, MAX_ITEMS - leading.length)] }
}

function only(...items: ItemDraw[]): History {
  return { files: [KNOWN_FILE], items, openBlock: null }
}

const FAR: QuoteDraw = { kind: 'line', shift: 5, cut: 'whole' }
const CAP_QUOTES: QuoteDraw[] = [
  { kind: 'none' },
  { kind: 'line', shift: 0, cut: 'whole' },
  { kind: 'line', shift: 0, cut: 'head' },
  { kind: 'line', shift: 0, cut: 'tail' },
  { kind: 'line', shift: 1, cut: 'whole' },
]

const histories = {
  arbitrary: historyDraw,
  states: STATES,
  runs: 100,
  fixedSeeds: [20261207],
  constructed: [
    { name: 'a right reference', enters: ['a right reference'], build: (base: History): History => withFirst(base, item()) },
    {
      name: 'a wrong line number',
      enters: ['a wrong reference', 'a quote that is elsewhere in the file'],
      build: (base: History): History => withFirst(base, item({ quote: FAR })),
    },
    {
      name: 'a quote that was made up',
      enters: ['a wrong reference', 'a quote that is not in the file'],
      build: (base: History): History => withFirst(base, item({ quote: { kind: 'invented' } })),
    },
    {
      name: 'a one-character quote',
      enters: ['a quote too short to prove anything'],
      build: (base: History): History => withFirst(base, item({ quote: { kind: 'short', pick: 0 } })),
    },
    {
      name: 'a four-character quote',
      enters: ['a right reference', 'a quote of exactly four characters'],
      build: (base: History): History => withFirst(base, item({ quote: { kind: 'short', pick: 3 } })),
    },
    {
      name: 'a wrong reference inside a code block',
      enters: ['a reference in a code block'],
      build: (base: History): History =>
        withFirst(base, { kind: 'block', isTight: false, ref: ref({ quote: FAR }), fence: '```', inner: 'none' }),
    },
    {
      name: 'a host with a port',
      enters: ['something that is not a reference'],
      build: (base: History): History => withFirst(base, { kind: 'not-a-ref', isTight: false, pick: 0 }),
    },
    {
      name: 'a quote that is in the file three times',
      enters: ['a wrong reference', 'a quote that is in the file twice, away from the lines named'],
      build: (base: History): History =>
        withFirst(base, item({ line: 8, quote: { kind: 'repeated' } }), TWICE_FILE, item({ line: 21, quote: { kind: 'repeated' } })),
    },
    {
      name: 'a two-line quote with an empty line between',
      enters: ['a right reference', 'a quote that runs across an empty line'],
      build: (base: History): History => withFirst(base, item({ quote: { kind: 'line', shift: 0, cut: 'two' } }), GAPPED_FILE),
    },
    {
      name: 'two references with nothing between them',
      enters: ['two references side by side'],
      build: (base: History): History => withFirst(base, { kind: 'pair', isTight: false, first: ref(), second: ref({ line: 4 }) }),
    },
    {
      name: 'a right reference to a line that was not opened',
      enters: ['a right reference', 'a line that was not opened'],
      build: (base: History): History => withFirst(base, item({ line: 8 })),
    },
  ],
  fixed: [
    { name: 'no backticks around a wrong reference', history: only(item({ form: 'bare', quote: FAR })) },
    {
      name: 'a wrong reference to a path with parentheses',
      history: { ...only(item({ quote: FAR })), files: [{ ...KNOWN_FILE, name: 1 }] },
    },
    {
      name: 'a wrong reference to a root file with no ending',
      history: { ...only(item({ quote: FAR })), files: [{ ...KNOWN_FILE, name: 2 }] },
    },
    { name: 'a stray backtick before a wrong reference', history: only(item({ hasStrayTick: true, quote: FAR })) },
    {
      name: 'a code block inside a code block',
      history: only({ kind: 'block', isTight: false, ref: ref({ quote: FAR }), fence: '````', inner: 'shorter' }),
    },
    {
      name: 'the 201st reference is wrong',
      history: {
        ...only(
          ...Array.from({ length: 200 }, (_, index) =>
            item({ line: index % 10, span: Math.floor(index / 10) % 4, quote: CAP_QUOTES[Math.floor(index / 40)] ?? FAR }),
          ),
          item({ line: 0, quote: { kind: 'line', shift: 6, cut: 'whole' } }),
        ),
        files: [PLAIN_FILE],
      },
    },
    {
      name: 'a cut quote whose parts are far apart',
      history: only(item({ line: 0, quote: { kind: 'parts', shift: 0, gap: 8, isReversed: false } })),
    },
    { name: 'a wrong quote in double backticks', history: only(item({ quoteTicks: 2, quote: FAR })) },
    { name: 'a wrong quote on the next line', history: only(item({ gapBeforeQuote: '\n', quote: FAR })) },
    { name: 'a wrong quote after a colon', history: only(item({ gapBeforeQuote: ': ', quote: FAR })) },
    { name: 'a quote cut inside a word', history: only(item({ quote: { kind: 'line', shift: 0, cut: 'clipped' } })) },
    { name: 'a wrong reference at the start of a line', history: only(item({ form: 'line-start', quote: FAR })) },
    { name: 'a range written with an en dash', history: only(item({ span: 2, range: 'en-dash', quote: FAR })) },
    { name: 'hosts, image tags, times and ratios', history: only(...NOT_REFS.map((_, pick): ItemDraw => ({ kind: 'not-a-ref', isTight: false, pick }))) },
  ],
}

const SKILL = 'skills/receipts/SKILL.md'
const GOAL_DECISION =
  'Decision by John Caraballo (GitHub JCaraballo113), 2026-12-07: the plugin must make sure Claude cannot make confidently wrong statements about code, and that goal is to be a law'

// ---------------------------------------------------------------------------
// Law 1: the goal
// ---------------------------------------------------------------------------

const GOAL = 'no wrong reference passes as right'

oracleProperty<History, Judged[], Plan>({
  id: 'receipts/goal',
  law: {
    statement:
      'Every file reference a reader sees outside a code block is reported when its file is missing, its lines do not exist, or its quote is not within two lines of the lines it names. A reference that passes is shown as quote checked exactly when it has a quote of at least four characters that is there.',
    authority: `${GOAL_DECISION}. ${SKILL}, "What the plugin checks": the four checks, and "How to write a file reference": a place with no quote only proves the lines exist.`,
    limits:
      'Says nothing about reasoning: a right quote with a wrong conclusion passes. A reference inside a code block, in a block that is never closed, or to a made-up path with no known file ending is not counted. A quote that starts or ends in the middle of a word counts as not there. Files here have unique lines plus one repeated line.',
  },
  histories,
  resolve,
  owns: [
    'mods/receipts/hooks/receipts.ts#findReceipts',
    'mods/receipts/hooks/receipts.ts#checkReceipts',
    'mods/receipts/hooks/receipts.ts#provesQuote',
  ],
  model: plan => written(plan).map(planned => ({ ...citeOf(planned), verdict: verdictOf(planned) })),
  reached,
  driver: (plan, observe) => observing(observe, 'judged', async () => (await run(plan, false)).judged),
  check: (_plan, observations, expected): Verdict => {
    const judged = seen<Judged>(observations, 'judged')
    const reported = judged.filter(entry => entry.verdict === 'reported')
    const passedWrong = expected.filter(entry => entry.verdict === 'reported' && !reported.some(found => isSame(found, entry)))
    const earned = expected.filter(entry => entry.verdict === 'quote checked')
    const unearned = judged.filter(entry => entry.verdict === 'quote checked' && !earned.some(owed => isSame(owed, entry)))
    const uncredited = earned.filter(owed => judged.some(entry => entry.verdict === 'lines only' && isSame(owed, entry)))

    return (
      crashed(observations, GOAL) ??
      differs('judged', GOAL, passedWrong, [], 'a wrong reference was not reported') ??
      differs('judged', GOAL, unearned, [], 'a reference was shown as quote checked without a real quote where it says') ??
      differs('judged', GOAL, uncredited, [], 'a reference with a real quote was shown as lines only') ??
      pass
    )
  },
  calibrations: [
    {
      name: 'a wrong reference shown as quote checked',
      law: GOAL,
      history: { constructed: 'a wrong line number' },
      corrupt: trace =>
        trace.map(observation => ({
          ...observation,
          value: (observation.value as Judged[]).map(entry => ({ ...entry, verdict: 'quote checked' })),
        })),
    },
    {
      name: 'a wrong reference that was never counted',
      law: GOAL,
      difference: 'a wrong reference was not reported',
      history: { constructed: 'a quote that was made up' },
      corrupt: trace => trace.map(observation => ({ ...observation, value: [] })),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law 2: read as written
// ---------------------------------------------------------------------------

const AS_WRITTEN = 'references are counted as written'

oracleProperty<History, Counted[], Plan>({
  id: 'receipts/read-as-written',
  law: {
    statement:
      'The references counted are exactly the ones written outside code blocks: each one once, in the order written, with the path, lines and quote written and the line of the message it stands on. A reference may stand in backticks, as bare words, in brackets, in bold, inside a longer piece of inline code, or as a link target; its range may use a hyphen, an en dash or #L; its quote is the code in one or two backticks after it, separated by spaces, a colon, or one line break. A second reference right after a first one is a reference, not a quote.',
    authority: `${SKILL}, "How to write a file reference", with its "Left alone" rule. ${GOAL_DECISION}.`,
    limits:
      'Hosts with ports, image tags, times, ratios, URLs and paths with no known file ending and no file behind them are not references. A host whose ending is also a file ending is not covered. A quote before its reference, a quote in a code block and a reference with a space after the colon are not covered.',
  },
  histories,
  resolve,
  owns: ['mods/receipts/hooks/receipts.ts#findReceipts', 'mods/receipts/hooks/receipts.ts#checkReceipts'],
  model: plan => written(plan).map(planned => ({ ...citeOf(planned), line: planned.line })),
  reached,
  driver: (plan, observe) => observing(observe, 'counted', async () => (await run(plan, false)).counted),
  check: (_plan, observations, expected): Verdict =>
    crashed(observations, AS_WRITTEN) ?? differs('counted', AS_WRITTEN, seen<Counted>(observations, 'counted'), expected) ?? pass,
  calibrations: [
    {
      name: 'the last reference is dropped',
      law: AS_WRITTEN,
      history: { constructed: 'a right reference' },
      corrupt: trace => trace.map(observation => ({ ...observation, value: (observation.value as Counted[]).slice(0, -1) })),
    },
    {
      name: 'a host with a port is counted',
      law: AS_WRITTEN,
      history: { constructed: 'a host with a port' },
      corrupt: trace =>
        trace.map(observation => ({
          ...observation,
          value: [{ path: 'localhost', start: 3000, end: 3000, quote: null, line: 1 }, ...(observation.value as Counted[])],
        })),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law 3: no false alarm
// ---------------------------------------------------------------------------

const NO_FALSE_ALARM = 'everything reported is wrong'

oracleProperty<History, Cite[], Plan>({
  id: 'receipts/no-false-alarm',
  law: {
    statement: 'Everything reported is a written reference whose file is missing, whose lines do not exist, or whose quote is not within two lines of the lines it names.',
    authority: `${SKILL}, "What the plugin checks" and "How to write a file reference": "Left alone".`,
    limits: 'Run without knowledge of what was opened, so "unopened" reports are law 5\'s. The same file limits as law 1.',
  },
  histories,
  resolve,
  owns: ['mods/receipts/hooks/receipts.ts#findReceipts', 'mods/receipts/hooks/receipts.ts#checkReceipts'],
  model: plan => written(plan).filter(isWrong).map(citeOf),
  reached,
  driver: (plan, observe) =>
    observing(observe, 'reported', async () =>
      (await run(plan, false)).judged.filter(entry => entry.verdict === 'reported').map(({ verdict: _verdict, ...cite }) => cite),
    ),
  check: (_plan, observations, expected): Verdict => {
    const falseAlarms = seen<Cite>(observations, 'reported').filter(found => !expected.some(wrong => isSame(wrong, found)))

    return crashed(observations, NO_FALSE_ALARM) ?? differs('reported', NO_FALSE_ALARM, falseAlarms, [], 'something right was reported') ?? pass
  },
  calibrations: [
    {
      name: 'a right reference is reported',
      law: NO_FALSE_ALARM,
      history: { constructed: 'a right reference' },
      corrupt: (trace, plan) => {
        const right = written(plan).find(planned => !isWrong(planned))
        return right === undefined
          ? undefined
          : trace.map(observation => ({ ...observation, value: [citeOf(right), ...(observation.value as Cite[])] }))
      },
    },
  ],
})

// ---------------------------------------------------------------------------
// Law 4: the advice is a fix
// ---------------------------------------------------------------------------

const ADVICE = 'the advice is a fix'

oracleProperty<History, Advice[], Plan>({
  id: 'receipts/advice-is-a-fix',
  law: {
    statement:
      'When a quote is in the file but not within two lines of the lines named, the report names the lines where the quote is (the place nearest the first line named, the earlier one on a tie), its sentence says those lines, and a reference to those lines with the same quote is right. When the quote is not in the file in the order written, the report says so and names no line.',
    authority: `${SKILL}, "What the plugin checks": the message comes back with each problem listed and the lines where the quote really is. ${GOAL_DECISION}.`,
    limits: 'Judges only reports about a quote, for references the plan wrote. Quotes cut with … use unique lines only.',
  },
  histories,
  resolve,
  owns: ['mods/receipts/hooks/receipts.ts#checkReceipts'],
  model: plan =>
    written(plan).flatMap(planned => {
      const advice = adviceFor(planned)
      return advice === undefined ? [] : [{ ...citeOf(planned), ...advice }]
    }),
  reached,
  driver: (plan, observe) => observing(observe, 'advice', async () => (await run(plan, false)).advice),
  check: (_plan, observations, expected): Verdict => {
    const thrown = crashed(observations, ADVICE)
    if (thrown !== undefined) return thrown

    for (const given of seen<Advice>(observations, 'advice')) {
      const owed = expected.find(entry => isSame(entry, given))
      const verdict = owed === undefined ? undefined : differs('advice', ADVICE, given, owed)
      if (verdict !== undefined) return verdict
    }

    return pass
  },
  calibrations: [
    {
      name: 'the advice names the wrong line',
      law: ADVICE,
      history: { constructed: 'a wrong line number' },
      corrupt: trace =>
        trace.map(observation => ({
          ...observation,
          value: (observation.value as Advice[]).map(entry =>
            entry.span === null ? entry : { ...entry, span: [entry.span[0] + 1, entry.span[1] + 1] },
          ),
        })),
    },
    {
      name: 'the advice names a line for a made-up quote',
      law: ADVICE,
      history: { constructed: 'a quote that was made up' },
      corrupt: trace =>
        trace.map(observation => ({
          ...observation,
          value: (observation.value as Advice[]).map(entry => ({ ...entry, kind: 'quote-elsewhere', span: [1, 1], doesFixHold: false, namesLines: true })),
        })),
    },
  ],
})

// ---------------------------------------------------------------------------
// Law 5: opened
// ---------------------------------------------------------------------------

const OPENED = 'unopened lines are reported'

oracleProperty<History, Opened[], Plan>({
  id: 'receipts/opened',
  law: {
    statement:
      'When the plugin knows which lines were opened, a reference that agrees with the file is reported as unopened exactly when one of the lines it names was not opened, and the report says so in a sentence.',
    authority: `${SKILL}, "What the plugin checks": the agent itself saw those lines.`,
    limits:
      'The answer to "was this line opened" is supplied here; how the plugin learns it from the conversation is not covered. Judges only references the plan wrote and that are right.',
  },
  histories,
  resolve,
  owns: ['mods/receipts/hooks/receipts.ts#checkReceipts'],
  model: plan =>
    written(plan)
      .filter(planned => !isWrong(planned))
      .map(planned => ({ ...citeOf(planned), isUnopened: isUnopened(planned), isExplained: isUnopened(planned) })),
  reached,
  driver: (plan, observe) => observing(observe, 'opened', async () => (await run(plan, true)).opened),
  check: (_plan, observations, expected): Verdict => {
    const thrown = crashed(observations, OPENED)
    if (thrown !== undefined) return thrown

    for (const found of seen<Opened>(observations, 'opened')) {
      const owed = expected.find(entry => isSame(entry, found))
      const verdict = owed === undefined ? undefined : differs('opened', OPENED, found, owed)
      if (verdict !== undefined) return verdict
    }

    return pass
  },
  calibrations: [
    {
      name: 'an unopened line passes',
      law: OPENED,
      history: { constructed: 'a right reference to a line that was not opened' },
      corrupt: trace =>
        trace.map(observation => ({
          ...observation,
          value: (observation.value as Opened[]).map(entry => ({ ...entry, isUnopened: false, isExplained: false })),
        })),
    },
  ],
})
