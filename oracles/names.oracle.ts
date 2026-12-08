/**
 * The receipts plugin also reads Claude's final message for names from the
 * code: a function, class, type or constant that this project defines. This
 * file states what that check promises.
 *
 * Saying something about a piece of code without opening where it is defined
 * is a guess. So when a message names code the project defines, the plugin
 * finds the lines where it is defined and checks that Claude opened them in
 * this conversation.
 *
 * 1. The goal. Named code whose definition was never opened is always
 *    reported, and the report says where it is defined.
 * 2. Counted as written. The names the plugin counts are exactly the names a
 *    reader sees outside code blocks that the project defines: each one once,
 *    in the order written, with every place it is defined.
 * 3. No false alarm. Everything the plugin reports is named code whose
 *    definition was not opened.
 *
 * "Opened" means the line that defines it and the lines right under it, up to
 * five lines in all, stopping at the first empty line. When the project
 * defines a name in more than one place, opening one of them is enough.
 *
 * Each test builds a small project and a message from a plan. The plan
 * records the facts the rules need (what is defined where, which lines were
 * opened), so the expected result comes from the plan and never from reading
 * the message back.
 *
 * ```
 * check("`enforce()` runs first", definition not opened)   // → reported, with where it is defined
 * check("`enforce()` runs first", definition opened)       // → counted, correct
 * check("`enforce()` runs first", only its first line seen) // → reported
 * check("`useEffect` runs first", not defined here)        // → nothing counted
 * check("we enforce the limit")                            // → nothing counted: a plain word
 * ```
 */
import fc from 'fast-check'
import { differs, oracleProperty, pass } from '@tanstack/oracles'
import type { Verdict } from '@tanstack/oracles'
import { checkNames, findNames, type Hit } from '../mods/receipts/hooks/names'
import { crashed, GOAL_DECISION, observing, seen, SKILL } from './shared'

// ---------------------------------------------------------------------------
// The words a project may define, and how a message may write them
// ---------------------------------------------------------------------------

type Look = 'strong' | 'capitals' | 'capitalized' | 'plain' | 'never'

const POOL: readonly { name: string; look: Look }[] = [
  { name: 'recordOrder', look: 'strong' },
  { name: 'OrderService', look: 'strong' },
  { name: 'check_wallet', look: 'strong' },
  { name: 'TTL_MS', look: 'strong' },
  { name: 'CHAINS', look: 'capitals' },
  { name: 'Vault', look: 'capitalized' },
  { name: 'enforce', look: 'plain' },
  { name: 'settle', look: 'plain' },
  { name: 'put', look: 'never' },
  { name: 'build', look: 'never' },
  { name: 'proto', look: 'plain' },
  { name: 'send', look: 'plain' },
]

type Written = {
  write: (name: string) => string
  /** Which looks of word count as a name when written this way. */
  counts: readonly Look[]
}

const EVERY: readonly Look[] = ['strong', 'capitals', 'capitalized', 'plain']
const NOT_PLAIN: readonly Look[] = ['strong', 'capitals', 'capitalized']
const ONLY_STRONG: readonly Look[] = ['strong']

const WAYS: readonly Written[] = [
  { write: name => `The check is in \`${name}\` today.`, counts: EVERY },
  { write: name => `It runs \`${name}()\` first.`, counts: EVERY },
  { write: name => `It runs \`${name}(order)\` first.`, counts: EVERY },
  { write: name => `It runs \`await ${name}(order)\` first.`, counts: EVERY },
  { write: name => `The check is in \`${name}\`.`, counts: EVERY },
  { write: name => `It reads \`this.${name}\` first.`, counts: EVERY },
  { write: name => `It renders \`<${name} />\` first.`, counts: EVERY },
  { write: name => `The check is in [\`${name}\`](src/all.ts) today.`, counts: EVERY },
  { write: name => `It runs \`service.${name}()\` first.`, counts: EVERY },
  { write: name => `It reads \`service.${name}\` first.`, counts: NOT_PLAIN },
  { write: name => `It runs \`${name}.start()\` first.`, counts: NOT_PLAIN },
  { write: name => `It runs ${name}() first.`, counts: EVERY },
  { write: name => `It runs this.${name}() first.`, counts: EVERY },
  { write: name => `It runs ${name} first.`, counts: ONLY_STRONG },
  { write: name => `The check is in ${name}.`, counts: ONLY_STRONG },
  { write: name => `${name}'s result is kept.`, counts: ONLY_STRONG },
  { write: name => `The check (${name}) runs first.`, counts: ONLY_STRONG },
  { write: name => `The check is in **${name}** today.`, counts: ONLY_STRONG },
  { write: name => `Changed ${name}(s) in two places.`, counts: ONLY_STRONG },
  { write: name => `The check is in ${name}.ts today.`, counts: [] },
  { write: name => `The check is at \`src/${name}.ts:3\` today.`, counts: [] },
  { write: name => `The line is \`const total = ${name}(order)\` today.`, counts: [] },
]

const OTHER_LINES = [
  'Nothing else changed.',
  'Merged to `main` after the run.',
  'See localhost:3000 for the page.',
  'Changed file(s) in two places.',
  'GitHub shows `useEffect` and `Promise.all` in the diff.',
  '`get()` reads `id` once.',
]

const DEFINITIONS: readonly ((name: string) => string)[] = [
  name => `export function ${name}(order) {`,
  name => `export async function ${name}(order) {`,
  name => `export class ${name} {`,
  name => `export interface ${name} {`,
  name => `export type ${name} = {`,
  name => `export const ${name} = 30_000`,
  name => `export const ${name} = (order) => {`,
  name => `  const ${name} = async (order) => {`,
  name => `  ${name}(order) {`,
  name => `  private async ${name}(order: Order): Promise<void> {`,
  name => `  public async ${name}(`,
  name => `  ${name} = async (order) => {`,
  name => `  ${name}: async order => {`,
  name => `def ${name}(order):`,
  name => `func (s *Service) ${name}(order Order) error {`,
  name => `pub(crate) async fn ${name}(order: Order) -> Result<()> {`,
  name => `    function ${name}(uint256 amount) external returns (uint256) {`,
  name => `${name} = 30`,
]

const USES: readonly ((name: string) => string)[] = [
  name => `    return this.${name}(order)`,
  name => `  ${name}(order)`,
  name => `import { ${name} } from './lib'`,
  name => `export { ${name} }`,
  name => `// function ${name} is gone`,
  name => `  await ${name}(order, {`,
  name => `  if (${name}(order)) {`,
  name => `    const total = ${name}(order)`,
  name => `  it('${name}', function () {`,
  name => `  ${name}(order).then(() => {`,
  name => `  const ${name} = total + 1`,
]

// ---------------------------------------------------------------------------
// Histories: what the generator draws
// ---------------------------------------------------------------------------

type OpenedDraw = 'all' | 'none' | 'first' | 'all-but-last'

type LengthDraw = 'usual' | 'longest' | 'too-long'

type ThingDraw = {
  form: number
  bodySize: number
  places: number
  opened: [OpenedDraw, OpenedDraw, OpenedDraw, OpenedDraw]
  /** Pads the defining line to the longest line still read, or one past it. Only the first way of defining takes padding. */
  length: LengthDraw
  use: number | null
  isInDocument: boolean
}

type ItemDraw = { kind: 'mention'; thing: number; way: number } | { kind: 'block'; thing: number } | { kind: 'other'; pick: number }

type History = {
  things: ThingDraw[]
  items: ItemDraw[]
  hasRepository: boolean
  isOtherFileUnreadable: boolean
}

const MAX_BODY = 7
const MAX_ITEMS = 40
const MAX_PLACES = 4
const MOSTLY_TRUE = 9

const openedDraw: fc.Arbitrary<OpenedDraw> = fc.constantFrom('all', 'none', 'first', 'all-but-last')

const thingDraw: fc.Arbitrary<ThingDraw> = fc.record({
  form: fc.nat(DEFINITIONS.length - 1),
  bodySize: fc.nat(MAX_BODY),
  places: fc.nat(MAX_PLACES),
  opened: fc.tuple(openedDraw, openedDraw, openedDraw, openedDraw),
  length: fc.oneof({ weight: MOSTLY_TRUE, arbitrary: fc.constant('usual' as const) }, { weight: 1, arbitrary: fc.constantFrom('longest' as const, 'too-long' as const) }),
  use: fc.option(fc.nat(USES.length - 1), { nil: null }),
  isInDocument: fc.boolean(),
})

const itemDraw: fc.Arbitrary<ItemDraw> = fc.oneof(
  { weight: 8, arbitrary: fc.record({ kind: fc.constant('mention' as const), thing: fc.nat(POOL.length - 1), way: fc.nat(WAYS.length - 1) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('block' as const), thing: fc.nat(POOL.length - 1) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('other' as const), pick: fc.nat(OTHER_LINES.length - 1) }) },
)

const mostly = (usual: boolean): fc.Arbitrary<boolean> =>
  fc.oneof({ weight: MOSTLY_TRUE, arbitrary: fc.constant(usual) }, { weight: 1, arbitrary: fc.constant(!usual) })

const historyDraw: fc.Arbitrary<History> = fc.record({
  things: fc.array(thingDraw, { minLength: POOL.length, maxLength: POOL.length }),
  items: fc.array(itemDraw, { minLength: 1, maxLength: MAX_ITEMS, size: 'small' }),
  hasRepository: mostly(true),
  isOtherFileUnreadable: mostly(false),
})

// ---------------------------------------------------------------------------
// The plan: the concrete project and message, and the facts the rules read
// ---------------------------------------------------------------------------

type Place = {
  path: string
  line: number
  isOpened: boolean
  isPartlyOpened: boolean
}

type Expected = {
  name: string
  line: number
  places: string[]
  isReported: boolean
  /** What the report says about where the name is defined; null when it is not reported. */
  says: string | null
}

type Plan = {
  message: string
  files: Map<string, string[]>
  opened: Map<string, Set<string>>
  unreadable: Set<string>
  hasRepository: boolean
  expected: Expected[]
  states: string[]
}

const MAIN_FILE = 'src/all.ts'
const OTHER_FILE = 'lib/other.ts'
const DEFINING_FILES = [MAIN_FILE, OTHER_FILE, 'lib/third.py', 'lib/fourth.go']
const USES_FILE = 'src/uses.ts'
const DOCUMENT_FILE = 'docs/notes.md'
const SEARCH_ORDER = [...DEFINING_FILES, USES_FILE, DOCUMENT_FILE]
const MAX_OPENED_BLOCK = 5
const LONGEST_LINE_READ = 400
const MAX_PLACES_SAID = 3

function resolve(history: History): Plan {
  const files = new Map<string, string[]>(SEARCH_ORDER.map(path => [path, []]))
  const opened = new Map<string, Set<string>>(SEARCH_ORDER.map(path => [path, new Set()]))
  const unreadable = new Set(history.isOtherFileUnreadable ? [OTHER_FILE] : [])
  const placesOf = history.things.map((thing, index) => planPlaces(thing, index, files, opened))

  history.things.forEach((thing, index) => {
    const name = POOL[index]?.name ?? ''
    if (thing.use !== null) files.get(USES_FILE)?.push(USES[thing.use]?.(name) ?? '')
    if (thing.isInDocument) files.get(DOCUMENT_FILE)?.push(DEFINITIONS[thing.form]?.(name) ?? '')
  })

  const lines: string[] = []
  const firstCounted = new Map<number, number>()
  let hasUncounted = false
  let hasBlock = false

  for (const item of history.items) {
    if (item.kind === 'other') {
      lines.push(OTHER_LINES[item.pick] ?? '')
      hasUncounted = true
      continue
    }

    const { name = '', look = 'never' } = POOL[item.thing] ?? {}
    if (item.kind === 'block') {
      lines.push('```ts', `${name}(order)`, '```')
      hasBlock = true
      continue
    }

    const way = WAYS[item.way]
    lines.push(way?.write(name) ?? '')
    if (way?.counts.includes(look) !== true) hasUncounted = true
    else if (!firstCounted.has(item.thing)) firstCounted.set(item.thing, lines.length)
  }

  const readable = (thing: number): Place[] => (placesOf[thing] ?? []).filter(place => !unreadable.has(place.path))
  const counted = [...firstCounted].map(([thing, line]) => ({ thing, line, places: readable(thing) }))
  const defined = history.hasRepository ? counted.filter(({ places }) => places.length > 0) : []
  const expected = defined.map(({ thing, line, places }) => {
    const isReported = !places.some(place => place.isOpened)

    return {
      name: POOL[thing]?.name ?? '',
      line,
      places: places.map(place => `${place.path}:${place.line}`),
      isReported,
      says: isReported ? `defined at ${listed(places)}` : null,
    }
  })
  const undefinedHere = counted.filter(({ places }) => places.length === 0)
  const states: [string, boolean][] = [
    ['named code that was not opened', expected.some(entry => entry.isReported)],
    ['named code that was opened', expected.some(entry => !entry.isReported)],
    ['a name this project does not define', history.hasRepository && undefinedHere.length > 0],
    ['a name this project only uses', history.hasRepository && undefinedHere.some(({ thing }) => history.things[thing]?.use !== null)],
    ['a name defined in two places', expected.some(entry => entry.places.length > 1)],
    ['a name defined in more places than a report names', expected.some(entry => entry.isReported && entry.places.length > MAX_PLACES_SAID)],
    ['two names defined in one file', new Set(expected.flatMap(entry => entry.places.map(place => place.split(':')[0]))).size < expected.flatMap(entry => entry.places).length],
    ['a message with no names', history.items.length > 0 && firstCounted.size === 0 && !lines.some(line => /[`_(]|[a-z][A-Z]/.test(line))],
    ['a definition opened only in part', defined.some(({ places }) => places.some(place => place.isPartlyOpened))],
    ['a word that is not a name', hasUncounted],
    ['a name in a code block', hasBlock],
    ['no repository to search', !history.hasRepository && counted.length > 0],
  ]

  return {
    message: lines.join('\n'),
    files,
    opened,
    unreadable,
    hasRepository: history.hasRepository,
    expected,
    states: states.filter(([, isReached]) => isReached).map(([state]) => state),
  }
}

function planPlaces(thing: ThingDraw, index: number, files: Map<string, string[]>, opened: Map<string, Set<string>>): Place[] {
  const name = POOL[index]?.name ?? ''
  const defining = definingLine(thing, name)

  return DEFINING_FILES.slice(0, thing.places).flatMap((path, place) => {
    const lines = files.get(path) ?? []
    const body = Array.from({ length: thing.bodySize }, (_, step) => `      step_${index}_${place}_${step}(value)`)
    const block = [defining, ...body]
    const mustOpen = block.slice(0, MAX_OPENED_BLOCK)
    const openedCount = { all: mustOpen.length, none: 0, first: 1, 'all-but-last': mustOpen.length - 1 }[thing.opened[place] ?? 'none']
    const line = lines.length + 1

    lines.push(...block, '', `// filler ${index} ${place} is never opened`, '')
    for (const text of mustOpen.slice(0, openedCount)) opened.get(path)?.add(text)
    if (defining.length > LONGEST_LINE_READ) return []

    return [{ path, line, isOpened: openedCount === mustOpen.length, isPartlyOpened: openedCount > 0 && openedCount < mustOpen.length }]
  })
}

function definingLine(thing: ThingDraw, name: string): string {
  const line = DEFINITIONS[thing.form]?.(name) ?? ''
  if (thing.form !== 0 || thing.length === 'usual') return line

  const length = thing.length === 'longest' ? LONGEST_LINE_READ : LONGEST_LINE_READ + 1
  return `${line} // `.padEnd(length, 'x')
}

function listed(places: readonly Place[]): string {
  const shown = places.slice(0, MAX_PLACES_SAID).map(place => `${place.path} line ${place.line}`)
  const all = places.length > shown.length ? [...shown, `${places.length - shown.length} more`] : shown

  return all.length === 1 ? (all[0] ?? '') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`
}

// ---------------------------------------------------------------------------
// The driver: run the plugin's name finder and check on the plan
// ---------------------------------------------------------------------------

type Judged = Expected

/** Runs the check, and throws when it searches for nothing, reads a file twice, or reports more than it counted. */
async function run(plan: Plan): Promise<Judged[]> {
  const read = new Set<string>()
  const findHits = async (names: readonly string[]): Promise<Hit[] | undefined> => {
    if (names.length === 0) throw new Error('searched the project for no names')
    if (!plan.hasRepository) return undefined
    const words = names.map(name => new RegExp(`(?<!\\w)${name.replace(/[$]/g, '\\$&')}(?!\\w)`))

    return SEARCH_ORDER.flatMap(path =>
      (plan.files.get(path) ?? []).flatMap((text, index) => (words.some(word => word.test(text)) ? [{ path, line: index + 1, text }] : [])),
    )
  }
  const readLines = async (path: string) => {
    if (read.has(path)) throw new Error(`read ${path} twice`)
    read.add(path)

    return plan.unreadable.has(path) ? undefined : plan.files.get(path)
  }
  const wasOpened = (path: string, lines: readonly string[]) => lines.every(line => plan.opened.get(path)?.has(line) === true)
  const { named, failures } = await checkNames(findNames(plan.message), findHits, readLines, wasOpened)
  if (failures.length > named.length) throw new Error('reported more names than it counted')

  return named.map(code => {
    const failure = failures.find(candidate => candidate.named.name === code.name)

    return {
      name: code.name,
      line: code.foundAtLine,
      places: code.definedAt.map(place => `${place.path}:${place.line}`),
      isReported: failure !== undefined,
      says: failure?.problem ?? null,
    }
  })
}

// ---------------------------------------------------------------------------
// States the rules need, and histories that reach them
// ---------------------------------------------------------------------------

const STATES = [
  'named code that was not opened',
  'named code that was opened',
  'a name this project does not define',
  'a name this project only uses',
  'a name defined in two places',
  'a name defined in more places than a report names',
  'two names defined in one file',
  'a message with no names',
  'a definition opened only in part',
  'a word that is not a name',
  'a name in a code block',
  'no repository to search',
] as const

const NOWHERE: ThingDraw = { form: 0, bodySize: 3, places: 0, opened: ['none', 'none', 'none', 'none'], length: 'usual', use: null, isInDocument: false }
const TICKS: ItemDraw = { kind: 'mention', thing: 0, way: 0 }

function project(first: Partial<ThingDraw>, ...rest: Partial<ThingDraw>[]): ThingDraw[] {
  return POOL.map((_, index) => ({ ...NOWHERE, ...(index === 0 ? first : rest[index - 1]) }))
}

function only(first: Partial<ThingDraw>, ...items: ItemDraw[]): History {
  return { things: project(first), items: items.length === 0 ? [TICKS] : items, hasRepository: true, isOtherFileUnreadable: false }
}

function withFirst(base: History, first: Partial<ThingDraw>, item: ItemDraw = TICKS, changes: Partial<History> = {}): History {
  const things = base.things.map((thing, index) => (index === 0 ? { ...NOWHERE, ...first } : thing))

  return { ...base, things, items: [item, ...base.items], hasRepository: true, isOtherFileUnreadable: false, ...changes }
}

const UNOPENED: Partial<ThingDraw> = { places: 1 }
const OPENED: Partial<ThingDraw> = { places: 1, opened: ['all', 'none', 'none', 'none'] }
const NO_NAMES: ItemDraw = { kind: 'other', pick: 0 }
const way = (text: string): number => WAYS.findIndex(candidate => candidate.write('X') === text)

const histories = {
  arbitrary: historyDraw,
  states: STATES,
  runs: 200,
  fixedSeeds: [20261208],
  constructed: [
    { name: 'a name whose definition was never opened', enters: ['named code that was not opened'], build: (base: History): History => withFirst(base, UNOPENED) },
    { name: 'a name whose definition was opened', enters: ['named code that was opened'], build: (base: History): History => withFirst(base, OPENED) },
    { name: 'a name from a library', enters: ['a name this project does not define'], build: (base: History): History => withFirst(base, {}) },
    {
      name: 'a name the project calls but does not define',
      enters: ['a name this project does not define', 'a name this project only uses'],
      build: (base: History): History => withFirst(base, { use: 0 }),
    },
    {
      name: 'a name defined twice, neither place opened',
      enters: ['named code that was not opened', 'a name defined in two places'],
      build: (base: History): History => withFirst(base, { places: 2 }),
    },
    {
      name: 'only the first line of a definition was seen',
      enters: ['named code that was not opened', 'a definition opened only in part'],
      build: (base: History): History => withFirst(base, { places: 1, opened: ['first', 'none', 'none', 'none'] }),
    },
    {
      name: 'a name defined in four places, none opened',
      enters: ['named code that was not opened', 'a name defined in more places than a report names'],
      build: (base: History): History => withFirst(base, { places: MAX_PLACES }),
    },
    {
      name: 'two unopened names in one file',
      enters: ['named code that was not opened', 'two names defined in one file'],
      build: (): History => ({ ...only(UNOPENED, TICKS, { kind: 'mention', thing: 1, way: 0 }), things: project(UNOPENED, UNOPENED) }),
    },
    { name: 'a message that names nothing', enters: ['a message with no names'], build: (): History => only({}, NO_NAMES) },
    {
      name: 'a plain word that is also a function',
      enters: ['a word that is not a name'],
      build: (base: History): History => ({ ...base, items: [{ kind: 'mention', thing: 6, way: way('It runs X first.') }, ...base.items] }),
    },
    {
      name: 'a name only inside a code block',
      enters: ['a name in a code block'],
      build: (base: History): History => ({ ...base, items: [{ kind: 'block', thing: 0 }, ...base.items] }),
    },
    {
      name: 'a folder that is not a repository',
      enters: ['no repository to search'],
      build: (base: History): History => withFirst(base, UNOPENED, TICKS, { hasRepository: false }),
    },
  ],
  fixed: [
    ...WAYS.map((written, index) => ({ name: `unopened, written as: ${written.write('recordOrder')}`, history: only(UNOPENED, { kind: 'mention', thing: 0, way: index }) })),
    ...DEFINITIONS.map((define, form) => ({ name: `unopened, defined as: ${define('recordOrder').trim()}`, history: only({ places: 1, form }) })),
    ...USES.map((use, index) => ({ name: `not defined, only used as: ${use('recordOrder').trim()}`, history: only({ use: index }) })),
    { name: 'a definition of one line, opened', history: only({ places: 1, bodySize: 0, opened: ['all', 'none', 'none', 'none'] }) },
    { name: 'a long definition, first five lines opened', history: only({ places: 1, bodySize: MAX_BODY, opened: ['all', 'none', 'none', 'none'] }) },
    { name: 'a long definition, four of five lines opened', history: only({ places: 1, bodySize: MAX_BODY, opened: ['all-but-last', 'none', 'none', 'none'] }) },
    { name: 'defined twice, the second place opened', history: only({ places: 2, opened: ['none', 'all', 'none', 'none'] }) },
    { name: 'defined twice, the opened place cannot be read', history: { ...only({ places: 2, opened: ['none', 'all', 'none', 'none'] }), isOtherFileUnreadable: true } },
    { name: 'defined in three places, none opened', history: only({ places: 3 }) },
    { name: 'defined in four places, the last one opened', history: only({ places: MAX_PLACES, opened: ['none', 'none', 'none', 'all'] }) },
    { name: 'a defining line of exactly the longest length read', history: only({ places: 1, length: 'longest' }) },
    { name: 'a defining line one character too long', history: only({ places: 1, length: 'too-long' }) },
    { name: 'a four-letter word the project defines', history: { ...only({}, { kind: 'mention', thing: 11, way: 0 }), things: project({}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, UNOPENED) } },
    { name: 'a word that is also a file ending', history: { ...only({}, { kind: 'mention', thing: 10, way: 0 }), things: project({}, {}, {}, {}, {}, {}, {}, {}, {}, {}, UNOPENED) } },
    { name: 'a plain word written as a plural', history: { ...only({}, { kind: 'mention', thing: 6, way: way('Changed X(s) in two places.') }), things: project({}, {}, {}, {}, {}, {}, UNOPENED) } },
    { name: 'defined only in a document', history: only({ isInDocument: true }) },
    { name: 'a short word the project defines', history: { ...only({}, { kind: 'mention', thing: 8, way: 1 }), things: project({}, {}, {}, {}, {}, {}, {}, {}, UNOPENED) } },
    { name: 'a script name the project defines', history: { ...only({}, { kind: 'mention', thing: 9, way: 0 }), things: project({}, {}, {}, {}, {}, {}, {}, {}, {}, UNOPENED) } },
    {
      name: 'the same name three times',
      history: only(UNOPENED, { kind: 'other', pick: 0 }, TICKS, { kind: 'mention', thing: 0, way: 1 }, { kind: 'mention', thing: 0, way: way('It runs X first.') }),
    },
  ],
}

const SECTION = `${SKILL}, "Names from the code"`

// ---------------------------------------------------------------------------
// Rule 1: the goal
// ---------------------------------------------------------------------------

const GOAL = 'named code that was never opened is reported'

oracleProperty<History, Expected[], Plan>({
  id: 'names/goal',
  law: {
    statement:
      'Every name written outside a code block that this project defines is reported when none of the places that define it was opened, and the report names up to three of the places that define it and says how many more there are. A place is opened when the line that defines the name and the lines right under it, up to five in all and stopping at the first empty line, were all opened.',
    authority: `${GOAL_DECISION}. ${SECTION}: naming code without opening where it is defined is a guess.`,
    limits:
      'Says nothing about whether what was said about the code is true. A name inside a longer piece of quoted code, a plain word outside backticks, a word under four letters and a branch or script name are not read as names. Only the ways of defining something listed in this file are known. Here "opened" is all or nothing for each line; the plugin itself accepts four lines in five.',
  },
  histories,
  resolve,
  owns: ['mods/receipts/hooks/names.ts#findNames', 'mods/receipts/hooks/names.ts#checkNames'],
  model: plan => plan.expected.filter(entry => entry.isReported),
  reached: plan => plan.states,
  driver: (plan, observe) => observing(observe, 'judged', () => run(plan)),
  check: (_plan, observations, expected): Verdict => {
    const judged = seen<Judged>(observations, 'judged')
    const missed = expected.filter(owed => !judged.some(entry => entry.name === owed.name && entry.isReported && entry.says === owed.says))

    return (
      crashed(observations, GOAL) ??
      differs('judged', GOAL, missed, [], 'named code that was never opened was not reported, or the report does not say where it is defined') ??
      pass
    )
  },
  calibrations: [
    {
      name: 'unopened code shown as correct',
      law: GOAL,
      history: { constructed: 'a name whose definition was never opened' },
      corrupt: trace =>
        trace.map(observation => ({ ...observation, value: (observation.value as Judged[]).map(entry => ({ ...entry, isReported: false })) })),
    },
    {
      name: 'a report that does not say where',
      law: GOAL,
      history: { constructed: 'only the first line of a definition was seen' },
      corrupt: trace =>
        trace.map(observation => ({ ...observation, value: (observation.value as Judged[]).map(entry => ({ ...entry, says: 'defined somewhere' })) })),
    },
  ],
})

// ---------------------------------------------------------------------------
// Rule 2: counted as written
// ---------------------------------------------------------------------------

const AS_WRITTEN = 'names are counted as written'

type Counted = Pick<Expected, 'name' | 'line' | 'places'>

const countedOf = ({ name, line, places }: Expected): Counted => ({ name, line, places })

oracleProperty<History, Counted[], Plan>({
  id: 'names/counted-as-written',
  law: {
    statement:
      'The names counted are exactly the names written outside code blocks that this project defines: each one once, in the order first written, with the line of the message it first stands on and every place that defines it. A name may stand in backticks, be written as a call, follow a dot or "this.", stand in a component tag or as link text; a camelCase or snake_case name also counts as a bare word. A place counts only in a code file that can be read, on a line of at most 400 characters. With no repository to search, nothing is counted.',
    authority: `${SECTION}, with its "Left alone" list. ${GOAL_DECISION}.`,
    limits:
      'A file name, a file reference, a longer piece of quoted code, a plain or capitalised word outside backticks, a word under four letters and a branch or script name are not names. A word the project only uses, or defines only in a document, is not counted.',
  },
  histories,
  resolve,
  owns: ['mods/receipts/hooks/names.ts#findNames', 'mods/receipts/hooks/names.ts#checkNames'],
  model: plan => plan.expected.map(countedOf),
  reached: plan => plan.states,
  driver: (plan, observe) => observing(observe, 'judged', () => run(plan)),
  check: (_plan, observations, expected): Verdict =>
    crashed(observations, AS_WRITTEN) ?? differs('judged', AS_WRITTEN, seen<Judged>(observations, 'judged').map(countedOf), expected) ?? pass,
  calibrations: [
    {
      name: 'the last name is dropped',
      law: AS_WRITTEN,
      history: { constructed: 'a name whose definition was opened' },
      corrupt: trace => trace.map(observation => ({ ...observation, value: (observation.value as Judged[]).slice(0, -1) })),
    },
    {
      name: 'a library name is counted',
      law: AS_WRITTEN,
      history: { constructed: 'a name from a library' },
      corrupt: trace =>
        trace.map(observation => ({
          ...observation,
          value: [{ name: 'useEffect', line: 1, places: ['src/all.ts:1'], isReported: true, says: 'defined at src/all.ts line 1' }, ...(observation.value as Judged[])],
        })),
    },
  ],
})

// ---------------------------------------------------------------------------
// Rule 3: no false alarm
// ---------------------------------------------------------------------------

const NO_FALSE_ALARM = 'everything reported was not opened'

oracleProperty<History, Expected[], Plan>({
  id: 'names/no-false-alarm',
  law: {
    statement:
      'Everything reported is a name written outside a code block that this project defines and none of whose definitions was opened. When the project defines a name in more than one place, opening one of them is enough.',
    authority: `${SECTION}: opening one place is enough, and names the project does not define are left alone.`,
    limits: 'Same as the goal. A definition whose file cannot be read is left out, so a name defined only there is not reported.',
  },
  histories,
  resolve,
  owns: ['mods/receipts/hooks/names.ts#findNames', 'mods/receipts/hooks/names.ts#checkNames'],
  model: plan => plan.expected.filter(entry => entry.isReported),
  reached: plan => plan.states,
  driver: (plan, observe) => observing(observe, 'judged', () => run(plan)),
  check: (_plan, observations, expected): Verdict => {
    const reported = seen<Judged>(observations, 'judged').filter(entry => entry.isReported)
    const unfair = reported.filter(entry => !expected.some(owed => owed.name === entry.name))

    return crashed(observations, NO_FALSE_ALARM) ?? differs('judged', NO_FALSE_ALARM, unfair, [], 'something was reported that should not be') ?? pass
  },
  calibrations: [
    {
      name: 'opened code is reported',
      law: NO_FALSE_ALARM,
      history: { constructed: 'a name whose definition was opened' },
      corrupt: trace =>
        trace.map(observation => ({ ...observation, value: (observation.value as Judged[]).map(entry => ({ ...entry, isReported: true })) })),
    },
  ],
})
