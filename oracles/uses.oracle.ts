/**
 * The receipts plugin also reads Claude's final message for claims about
 * where a name is used: "nothing else calls it", "it is unused", "the only
 * caller is…", "all callers…". This file states what that check promises.
 *
 * Such a claim is about every place the name appears, so it is a guess unless
 * every one of those places was looked at. The plugin searches the project
 * for the name and checks that Claude saw each line the search finds.
 *
 * A claim that nothing uses a name says more: it is wrong when the search
 * finds a use. So once every line was looked at, the plugin also compares
 * such a claim with what the search found.
 *
 * 1. The goal. A claim about where a name is used is always reported when a
 *    line of code where the name appears was not looked at, and the report
 *    names those lines. A claim that nothing uses a name is also reported
 *    when every line was looked at and one of them uses the name, and the
 *    report names those lines.
 * 2. Read as written. The claims the plugin counts are exactly the sentences
 *    a reader would take as such a claim: one for each name, with its
 *    sentence, its line, and how many places the name appears. It is the
 *    first one written that says nothing uses the name, or else the first
 *    one written.
 * 3. No false alarm. Everything the plugin reports is such a claim with a
 *    place that was not looked at, or a claim that nothing uses a name with
 *    a use the message does not allow for.
 *
 * Each test builds a small project and a message from a plan. The plan
 * records the facts the rules need (where each name appears, which of those
 * lines were seen), so the expected result comes from the plan and never from
 * reading the message back.
 *
 * ```
 * check("Nothing else calls `enforce`.", one use never seen)   // → reported, with that line
 * check("Only `nightly` calls `enforce`.", every use seen)      // → counted, correct
 * check("`enforce` is unused.", every use seen)                 // → reported, with the lines that use it
 * check("See src/all.ts. Nothing else calls `enforce`.", …)     // → correct when its uses are all in src/all.ts
 * check("`enforce` checks it. Nothing else calls it.", …)      // → a claim about enforce
 * check("If nothing else calls `enforce`, delete it.")         // → nothing counted: a condition
 * check("`enforce` is not used in this branch.")               // → nothing counted: not about every place
 * ```
 */
import fc from 'fast-check'
import { differs, oracleProperty, pass } from '@tanstack/oracles'
import type { Verdict } from '@tanstack/oracles'
import type { Hit } from '../mods/receipts/hooks/names'
import { checkUseClaims, findUseClaims } from '../mods/receipts/hooks/uses'
import { crashed, GOAL_DECISION, observing, seen, SKILL } from './shared'

// ---------------------------------------------------------------------------
// The names a project may use, and the sentences a message may say about them
// ---------------------------------------------------------------------------

const POOL = ['recordOrder', 'OrderService', 'check_parcel', 'TTL_MS', 'limitFor']

/** What a claim says about the uses of a name: that there are none, that there are none besides the ones the message accounts for, or something about some of them. */
type Says = 'none' | 'none-else' | 'some'

type Sentence = {
  /** The line or lines written, given the name as it stands in the message. */
  write: (written: string) => string[]
  /** The sentence that makes the claim, when this is a claim. */
  claim?: (written: string) => string
  /** Other names the lines hold, before the name itself. */
  others?: string[]
  says?: Says
}

const said = (line: (written: string) => string, says: Says = 'some'): Sentence => ({ write: written => [line(written)], claim: line, says })
const mentioned = (line: (written: string) => string): Sentence => ({ write: written => [line(written)] })

const CLAIMS: readonly Sentence[] = [
  said(name => `Nothing else calls ${name}.`, 'none-else'),
  said(name => `No other code uses ${name}.`, 'none-else'),
  said(name => `Nobody imports ${name} outside this file.`),
  { ...said(name => `Only \`nightly\` calls ${name}.`), others: ['nightly'] },
  said(name => `There are no other callers of ${name}.`, 'none-else'),
  said(name => `The only caller of ${name} is the job.`),
  said(name => `The job is the only place that calls ${name}.`),
  said(name => `All callers of ${name} pass an order.`),
  said(name => `Both call sites of ${name} handle the error.`),
  said(name => `${name} is unused.`, 'none'),
  said(name => `${name} is dead code.`, 'none'),
  said(name => `${name} is never called with a null order.`),
  said(name => `${name} is only used in the job.`),
  said(name => `${name} is not used anywhere else.`, 'none-else'),
  said(name => `${name} isn't referenced anywhere.`, 'none'),
  said(name => `${name} is no longer imported.`),
  said(name => `${name} has no other callers.`, 'none-else'),
  said(name => `${name} has exactly two call sites.`),
  said(name => `${name} is called in only one place.`),
  said(name => `${name} is called from two places.`),
  said(name => `The ${name} method is unused.`, 'none'),
  said(name => `${name} was only ever read by the job.`),
  { write: name => [`${name} checks the limit. Nothing else calls it.`], claim: () => 'Nothing else calls it.', says: 'none-else' },
  { write: name => [`${name} writes the row. It is never called.`], claim: () => 'It is never called.', says: 'none' },
  { write: name => [`${name} writes the row.`, 'That function is dead code.'], claim: () => 'That function is dead code.', says: 'none' },
  said(name => `Nothing in the jobs folder calls ${name}.`),
  said(name => `${name} is used nowhere.`, 'none'),
  said(name => `${name} has no callers, so it can go.`, 'none'),
]

const NOT_CLAIMS: readonly Sentence[] = [
  mentioned(name => `Check whether anything else calls ${name}.`),
  mentioned(name => `If nothing else calls ${name}, it can go.`),
  mentioned(name => `The subagent reported that nothing else calls ${name}.`),
  mentioned(name => `Is ${name} unused?`),
  mentioned(name => `${name} is not used in this branch.`),
  mentioned(name => `${name} calls the job first.`),
  mentioned(name => `Nothing else changed in ${name}.`),
  mentioned(name => `In ${name}, the legacy path is unused.`),
  mentioned(name => `Once ${name} is unused it can go.`),
  mentioned(name => `We should make sure nothing else calls ${name}.`),
  mentioned(name => `So nothing else calls ${name}?`),
  mentioned(name => `${name} is unused, right?`),
]

type Way = 'ticked' | 'bare' | 'member'

const WAYS: readonly Way[] = ['ticked', 'bare', 'member']

/** How a name stands in the message. As a member it follows another name of the project, and the claim is about the last one. */
function writtenAs(name: string, way: Way): string {
  return way === 'bare' ? name : way === 'ticked' ? `\`${name}\`` : `\`OrderService.${name}()\``
}

const MAX_SHOWN = 100
const LONG_LENGTHS = [MAX_SHOWN - 1, MAX_SHOWN, MAX_SHOWN + 1, MAX_SHOWN + 40]

/** A claim of exactly `length` characters. */
function longClaim(name: string, length: number): string {
  const start = `Nothing else calls \`${name}\``
  const filler = ' and so on'.repeat(length).slice(0, length - start.length - 1)

  return `${start}${filler.replace(/ $/, 'n')}.`
}

function asShown(sentence: string): string {
  return sentence.length > MAX_SHOWN ? `${sentence.slice(0, MAX_SHOWN)}…` : sentence
}

/** A claim that names nothing itself: it is about the last name written above it in the same paragraph. */
const STAND_INS = ['Nothing else calls it.', 'It is never called.', 'That function is dead code.']
const STAND_INS_SAY: readonly Says[] = ['none-else', 'none', 'none']

const OTHER_LINES = ['Nothing else changed.', 'The legacy path is unused.', 'That is the whole change.']

// ---------------------------------------------------------------------------
// Histories: what the generator draws
// ---------------------------------------------------------------------------

type ThingDraw = {
  /** One entry for each line of code the name appears on: was that line looked at. */
  places: boolean[]
  isInDocument: boolean
  hasLongerName: boolean
  /** Lines that hold the name and are not uses of it. Each one was looked at. */
  isDefined: boolean
  hasComment: boolean
  hasImport: boolean
}

type ItemDraw =
  | { kind: 'claim'; thing: number; say: number; way: Way }
  | { kind: 'not-claim'; thing: number; say: number; way: Way }
  | { kind: 'long'; thing: number; length: number }
  | { kind: 'stand-in'; say: number }
  | { kind: 'block'; thing: number }
  | { kind: 'quoted'; thing: number }
  | { kind: 'other'; pick: number }
  | { kind: 'file'; pick: number }
  | { kind: 'blank' }

type History = {
  things: ThingDraw[]
  items: ItemDraw[]
  hasRepository: boolean
}

const MAX_PLACES = 5
const MAX_ITEMS = 30
const USUAL = 9

const thingDraw: fc.Arbitrary<ThingDraw> = fc.record({
  places: fc.array(fc.boolean(), { maxLength: MAX_PLACES }),
  isInDocument: fc.boolean(),
  hasLongerName: fc.boolean(),
  isDefined: fc.boolean(),
  hasComment: fc.boolean(),
  hasImport: fc.boolean(),
})

const thing = fc.nat(POOL.length - 1)
const way = fc.constantFrom(...WAYS)

const itemDraw: fc.Arbitrary<ItemDraw> = fc.oneof(
  { weight: 6, arbitrary: fc.record({ kind: fc.constant('claim' as const), thing, say: fc.nat(CLAIMS.length - 1), way }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('not-claim' as const), thing, say: fc.nat(NOT_CLAIMS.length - 1), way }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('long' as const), thing, length: fc.constantFrom(...LONG_LENGTHS) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('stand-in' as const), say: fc.nat(STAND_INS.length - 1) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('block' as const), thing }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('quoted' as const), thing }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('other' as const), pick: fc.nat(OTHER_LINES.length - 1) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('file' as const), pick: fc.nat(1) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('blank' as const) }) },
)

const historyDraw: fc.Arbitrary<History> = fc.record({
  things: fc.array(thingDraw, { minLength: POOL.length, maxLength: POOL.length }),
  items: fc.array(itemDraw, { minLength: 1, maxLength: MAX_ITEMS, size: 'small' }),
  hasRepository: fc.oneof({ weight: USUAL, arbitrary: fc.constant(true) }, { weight: 1, arbitrary: fc.constant(false) }),
})

// ---------------------------------------------------------------------------
// The plan: the concrete project and message, and the facts the rules read
// ---------------------------------------------------------------------------

type Expected = {
  name: string
  text: string
  line: number
  places: number
  isReported: boolean
  /** What the report says was not looked at; null when the claim is not reported. */
  says: string | null
}

type Plan = {
  message: string
  files: Map<string, string[]>
  seen: Map<string, Set<string>>
  hasRepository: boolean
  expected: Expected[]
  states: string[]
}

type Written = {
  thing: number
  text: string
  line: number
  says: Says
}

type Place = {
  path: string
  line: number
}

type Places = {
  /** Lines that hold the name and were not looked at. */
  missing: Place[]
  /** Lines that use the name, looked at or not. */
  uses: Place[]
  count: number
}

const CODE_FILES = ['src/all.ts', 'lib/other.ts']
const DOCUMENT_FILE = 'docs/notes.md'
const SEARCH_ORDER = [...CODE_FILES, DOCUMENT_FILE]
const MAX_PLACES_SAID = 3

function resolve(history: History): Plan {
  const files = new Map<string, string[]>(SEARCH_ORDER.map(path => [path, []]))
  const seenLines = new Map<string, Set<string>>(SEARCH_ORDER.map(path => [path, new Set()]))
  const placed = history.things.map((draw, index) => planPlaces(draw, index, files, seenLines))
  const filesNamed = new Set(history.items.flatMap(item => (item.kind === 'file' ? [CODE_FILES[item.pick] ?? ''] : [])))

  /** For each line of the message: the names it holds in order, or null when the line is empty to the plugin. */
  const namesByLine: (string[] | null)[] = []
  const lines: string[] = []
  const claims: Written[] = []
  let hasStandIn = false
  let hasHidden = false
  let hasNotClaim = false

  const nameAbove = (): number | undefined => {
    for (let above = namesByLine.length - 1; above >= 0; above--) {
      const names = namesByLine[above]
      if (names === null || names === undefined) return undefined
      if (names.length > 0) return POOL.indexOf(names.at(-1) ?? '')
    }

    return undefined
  }

  for (const item of history.items) {
    if (item.kind === 'blank') {
      lines.push('')
      namesByLine.push(null)
    } else if (item.kind === 'other') {
      lines.push(OTHER_LINES[item.pick] ?? '')
      namesByLine.push([])
      hasNotClaim = true
    } else if (item.kind === 'file') {
      lines.push(`The job lives in ${CODE_FILES[item.pick]}.`)
      namesByLine.push([])
      hasNotClaim = true
    } else if (item.kind === 'block') {
      lines.push('```', `Nothing else calls \`${POOL[item.thing]}\`.`, '```')
      namesByLine.push(null, null, null)
      hasHidden = true
    } else if (item.kind === 'quoted') {
      lines.push(`> Nothing else calls \`${POOL[item.thing]}\`.`)
      namesByLine.push(null)
      hasHidden = true
    } else if (item.kind === 'stand-in') {
      const about = nameAbove()
      const text = STAND_INS[item.say] ?? ''
      lines.push(text)
      namesByLine.push([])
      if (about === undefined || about < 0) hasNotClaim = true
      else {
        claims.push({ thing: about, text, line: lines.length, says: STAND_INS_SAY[item.say] ?? 'some' })
        hasStandIn = true
      }
    } else if (item.kind === 'long') {
      const name = POOL[item.thing] ?? ''
      const text = longClaim(name, item.length)

      lines.push(text)
      namesByLine.push([name])
      claims.push({ thing: item.thing, text: asShown(text), line: lines.length, says: 'none-else' })
    } else {
      const name = POOL[item.thing] ?? ''
      const sentence = (item.kind === 'claim' ? CLAIMS : NOT_CLAIMS)[item.say]
      const written = writtenAs(name, item.way)
      const wrote = sentence?.write(written) ?? []
      const before = lines.length

      lines.push(...wrote)
      namesByLine.push([...(sentence?.others ?? []), name], ...wrote.slice(1).map(() => []))
      if (sentence?.claim === undefined) hasNotClaim = true
      else {
        claims.push({ thing: item.thing, text: sentence.claim(written), line: before + wrote.length, says: sentence.says ?? 'some' })
        if (wrote.length > 1 || wrote[0] !== sentence.claim(written)) hasStandIn = true
      }
    }
  }

  const first = claims.filter((claim, index) => claims.findIndex(other => other.thing === claim.thing) === index)
  /** For each name, in the order the names were first claimed: the first claim that says nothing uses it, or else the first claim. */
  const kept = first.map(claim => claims.find(other => other.thing === claim.thing && other.says !== 'some') ?? claim)
  const judged = (history.hasRepository ? kept : []).map(claim => {
    const { missing, uses, count } = placed[claim.thing] ?? { missing: [], uses: [], count: 0 }
    const allowed = claim.says === 'none-else' ? filesNamed : new Set<string>()
    const stillUsed = claim.says === 'some' || missing.length > 0 ? [] : uses.filter(use => !allowed.has(use.path))
    const says = missing.length > 0 ? `not looked at: ${listed(missing)}` : stillUsed.length > 0 ? `used at: ${listed(stillUsed)}` : null

    return { claim, missing, uses, stillUsed, expected: { name: POOL[claim.thing] ?? '', text: claim.text, line: claim.line, places: count, isReported: says !== null, says } }
  })
  const expected = judged.map(entry => entry.expected)
  const states: [string, boolean][] = [
    ['a claim with a place that was not looked at', judged.some(entry => entry.missing.length > 0)],
    ['a claim with every place seen', expected.some(entry => !entry.isReported && entry.places > 0)],
    ['a claim about a name that appears nowhere', expected.some(entry => entry.places === 0)],
    ['more places not looked at than a report names', judged.some(entry => entry.missing.length > MAX_PLACES_SAID)],
    ['the same name claimed twice', claims.length > first.length],
    ['a claim that says "it"', history.hasRepository && hasStandIn],
    ['a sentence that is not a claim', hasNotClaim],
    ['a claim in a code block or a quote', hasHidden],
    ['a claimed name that also appears in a document', expected.some(entry => history.things[POOL.indexOf(entry.name)]?.isInDocument === true)],
    ['no repository to search', !history.hasRepository && first.length > 0],
    ['a claim that nothing uses a name, with a use that was looked at', judged.some(entry => entry.stillUsed.length > 0)],
    [
      'a claim that nothing else uses a name, with its uses in files the message names',
      judged.some(entry => entry.claim.says === 'none-else' && entry.missing.length === 0 && entry.uses.length > 0 && entry.stillUsed.length === 0),
    ],
    [
      'a claim that nothing uses a name that appears only where it is not used',
      judged.some(entry => entry.claim.says !== 'some' && entry.uses.length === 0 && entry.expected.places > 0),
    ],
    ['a claim that nothing uses a name, written after another claim about it', judged.some(entry => first.every(claim => claim !== entry.claim))],
  ]

  return {
    message: lines.join('\n'),
    files,
    seen: seenLines,
    hasRepository: history.hasRepository,
    expected,
    states: states.filter(([, isReached]) => isReached).map(([state]) => state),
  }
}

/** Writes the lines a name appears on, and returns the ones that were not looked at and the ones that use the name. */
function planPlaces(draw: ThingDraw, index: number, files: Map<string, string[]>, seenLines: Map<string, Set<string>>): Places {
  const name = POOL[index] ?? ''
  const write = (path: string, text: string, wasSeen: boolean): Place => {
    const lines = files.get(path) ?? []

    lines.push(text)
    if (wasSeen) seenLines.get(path)?.add(text)

    return { path, line: lines.length }
  }
  const [first = '', second = ''] = CODE_FILES
  const inOrder = (places: Place[]) => places.sort((a, b) => SEARCH_ORDER.indexOf(a.path) - SEARCH_ORDER.indexOf(b.path) || a.line - b.line)

  if (draw.isInDocument) files.get(DOCUMENT_FILE)?.push(`${name}(order) is described here`)
  if (draw.hasLongerName) files.get(first)?.push(`  ${name}All(order_${index})`, `  old${name}(order_${index})`)

  const notUses = [
    ...(draw.isDefined ? [write(first, `export function ${name}(order) {`, true)] : []),
    ...(draw.hasComment ? [write(second, `  // ${name} moved here`, true)] : []),
    ...(draw.hasImport ? [write(second, `import { ${name} } from './all'`, true)] : []),
  ]
  const uses = draw.places.map((wasSeen, place) => ({
    wasSeen,
    ...write(CODE_FILES[place % CODE_FILES.length] ?? '', `  ${name}(order_${index}_${place})`, wasSeen),
  }))

  return {
    missing: inOrder(uses.filter(use => !use.wasSeen).map(({ path, line }) => ({ path, line }))),
    uses: inOrder(uses.map(({ path, line }) => ({ path, line }))),
    count: uses.length + notUses.length,
  }
}

function listed(found: readonly Place[]): string {
  const places = found.map(({ path, line }) => `${path} line ${line}`)
  const shown = places.slice(0, MAX_PLACES_SAID)
  const all = places.length > shown.length ? [...shown, `${places.length - shown.length} more`] : shown

  return all.length === 1 ? (all[0] ?? '') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`
}

// ---------------------------------------------------------------------------
// The driver: run the plugin's claim finder and check on the plan
// ---------------------------------------------------------------------------

type Judged = Expected

/** Runs the check, and throws when it searches for nothing or reports more than it counted. The search returns every line that holds a name anywhere in it, so the check itself must tell a whole word from part of a longer one. */
async function run(plan: Plan): Promise<Judged[]> {
  const findHits = async (names: readonly string[]): Promise<Hit[] | undefined> => {
    if (names.length === 0) throw new Error('searched the project for no names')
    if (!plan.hasRepository) return undefined

    return SEARCH_ORDER.flatMap(path =>
      (plan.files.get(path) ?? []).flatMap((text, index) => (names.some(name => text.includes(name)) ? [{ path, line: index + 1, text }] : [])),
    )
  }
  const wasSeen = (path: string, lines: readonly string[]) => lines.every(line => plan.seen.get(path)?.has(line) === true)
  const { claims, failures } = await checkUseClaims(findUseClaims(plan.message), findHits, wasSeen)
  if (failures.length > claims.length) throw new Error('reported more claims than it counted')

  return claims.map(claim => {
    const failure = failures.find(candidate => candidate.claim.name === claim.name)

    return { name: claim.name, text: claim.text, line: claim.foundAtLine, places: claim.places, isReported: failure !== undefined, says: failure?.problem ?? null }
  })
}

// ---------------------------------------------------------------------------
// States the rules need, and histories that reach them
// ---------------------------------------------------------------------------

const STATES = [
  'a claim with a place that was not looked at',
  'a claim with every place seen',
  'a claim about a name that appears nowhere',
  'more places not looked at than a report names',
  'the same name claimed twice',
  'a claim that says "it"',
  'a sentence that is not a claim',
  'a claim in a code block or a quote',
  'a claimed name that also appears in a document',
  'no repository to search',
  'a claim that nothing uses a name, with a use that was looked at',
  'a claim that nothing else uses a name, with its uses in files the message names',
  'a claim that nothing uses a name that appears only where it is not used',
  'a claim that nothing uses a name, written after another claim about it',
] as const

const NOWHERE: ThingDraw = { places: [], isInDocument: false, hasLongerName: false, isDefined: false, hasComment: false, hasImport: false }
const CLAIM: ItemDraw = { kind: 'claim', thing: 0, say: 0, way: 'ticked' }
/** "Only `nightly` calls it": a claim about some uses. */
const SOME: ItemDraw = { ...CLAIM, say: 3 }
/** "It is unused": a claim that nothing uses the name. */
const NONE: ItemDraw = { ...CLAIM, say: 9 }
const FILES_NAMED: ItemDraw[] = [
  { kind: 'file', pick: 0 },
  { kind: 'file', pick: 1 },
]
const NOT_USES: Partial<ThingDraw> = { isDefined: true, hasComment: true, hasImport: true }
const ONE_UNSEEN: Partial<ThingDraw> = { places: [true, false] }
const ALL_SEEN: Partial<ThingDraw> = { places: [true, true] }

function project(first: Partial<ThingDraw>): ThingDraw[] {
  return POOL.map((_, index) => ({ ...NOWHERE, ...(index === 0 ? first : {}) }))
}

function only(first: Partial<ThingDraw>, ...items: ItemDraw[]): History {
  return { things: project(first), items: items.length === 0 ? [CLAIM] : items, hasRepository: true }
}

/** Puts the items first, and keeps the rest of the history from saying anything more about the first name or naming a file. */
function withFirst(base: History, first: Partial<ThingDraw>, items: ItemDraw[] = [CLAIM], changes: Partial<History> = {}): History {
  const things = base.things.map((draw, index) => (index === 0 ? { ...NOWHERE, ...first } : draw))
  const rest = base.items.filter(item => item.kind !== 'file' && !('thing' in item && item.thing === 0))

  return { ...base, things, items: [...items, { kind: 'blank' }, ...rest], hasRepository: true, ...changes }
}

const histories = {
  arbitrary: historyDraw,
  states: STATES,
  runs: 200,
  fixedSeeds: [20261208],
  constructed: [
    { name: 'a claim with one use never looked at', enters: ['a claim with a place that was not looked at'], build: (base: History): History => withFirst(base, ONE_UNSEEN) },
    { name: 'a claim with every use seen', enters: ['a claim with every place seen'], build: (base: History): History => withFirst(base, ALL_SEEN, [SOME]) },
    { name: 'a claim about a name the code never uses', enters: ['a claim about a name that appears nowhere'], build: (base: History): History => withFirst(base, {}) },
    {
      name: 'a claim with five uses never looked at',
      enters: ['a claim with a place that was not looked at', 'more places not looked at than a report names'],
      build: (base: History): History => withFirst(base, { places: [false, false, false, false, false] }),
    },
    {
      name: 'two claims about one name',
      enters: ['the same name claimed twice'],
      build: (base: History): History => withFirst(base, ONE_UNSEEN, [CLAIM, { ...CLAIM, say: 9 }]),
    },
    {
      name: 'a name, then a claim that says it',
      enters: ['a claim that says "it"', 'a claim with a place that was not looked at'],
      build: (base: History): History => withFirst(base, ONE_UNSEEN, [{ kind: 'not-claim', thing: 0, say: 5, way: 'ticked' }, { kind: 'stand-in', say: 0 }]),
    },
    {
      name: 'a condition, not a claim',
      enters: ['a sentence that is not a claim'],
      build: (base: History): History => ({ ...base, items: [{ kind: 'not-claim', thing: 0, say: 1, way: 'ticked' }, ...base.items] }),
    },
    {
      name: 'a claim inside a code block',
      enters: ['a claim in a code block or a quote'],
      build: (base: History): History => ({ ...base, items: [{ kind: 'block', thing: 0 }, ...base.items] }),
    },
    {
      name: 'a claimed name that a document also holds',
      enters: ['a claimed name that also appears in a document', 'a claim with every place seen'],
      build: (base: History): History => withFirst(base, { ...ALL_SEEN, isInDocument: true }, [SOME]),
    },
    {
      name: 'a folder that is not a repository',
      enters: ['no repository to search'],
      build: (base: History): History => withFirst(base, ONE_UNSEEN, [CLAIM], { hasRepository: false }),
    },
    {
      name: 'a claim that nothing uses a name, with two uses seen',
      enters: ['a claim that nothing uses a name, with a use that was looked at'],
      build: (base: History): History => withFirst(base, ALL_SEEN, [NONE]),
    },
    {
      name: 'a claim that nothing else uses a name, with the files of its uses named',
      enters: ['a claim that nothing else uses a name, with its uses in files the message names', 'a claim with every place seen'],
      build: (base: History): History => withFirst(base, ALL_SEEN, [...FILES_NAMED, CLAIM]),
    },
    {
      name: 'a claim that nothing uses a name that is only defined, imported and in a comment',
      enters: ['a claim that nothing uses a name that appears only where it is not used', 'a claim with every place seen'],
      build: (base: History): History => withFirst(base, NOT_USES, [NONE]),
    },
    {
      name: 'a claim about some uses, then a claim that nothing uses the name',
      enters: ['a claim that nothing uses a name, written after another claim about it', 'a claim that nothing uses a name, with a use that was looked at', 'the same name claimed twice'],
      build: (base: History): History => withFirst(base, ALL_SEEN, [SOME, NONE]),
    },
  ],
  fixed: [
    ...CLAIMS.flatMap((sentence, say) =>
      WAYS.map(way => ({
        name: `a use not looked at, said as: ${sentence.write(writtenAs('recordOrder', way)).join(' ')}`,
        history: only(ONE_UNSEEN, { kind: 'claim', thing: 0, say, way }),
      })),
    ),
    ...NOT_CLAIMS.flatMap((sentence, say) =>
      WAYS.map(way => ({
        name: `not a claim: ${sentence.write(writtenAs('recordOrder', way)).join(' ')}`,
        history: only(ONE_UNSEEN, { kind: 'not-claim', thing: 0, say, way }),
      })),
    ),
    ...CLAIMS.flatMap((sentence, say) =>
      WAYS.map(way => ({
        name: `every use seen, said as: ${sentence.write(writtenAs('recordOrder', way)).join(' ')}`,
        history: only(ALL_SEEN, { kind: 'claim', thing: 0, say, way }),
      })),
    ),
    ...CLAIMS.map((sentence, say) => ({
      name: `every use seen and both files named, said as: ${sentence.write('`recordOrder`').join(' ')}`,
      history: only(ALL_SEEN, ...FILES_NAMED, { kind: 'claim', thing: 0, say, way: 'ticked' }),
    })),
    ...LONG_LENGTHS.map(length => ({ name: `a claim ${length} characters long`, history: only(ONE_UNSEEN, { kind: 'long', thing: 0, length }) })),
    ...LONG_LENGTHS.map(length => ({ name: `every use seen, in a claim ${length} characters long`, history: only(ALL_SEEN, { kind: 'long', thing: 0, length }) })),
    ...STAND_INS.map((text, say) => ({
      name: `every use seen, said after the name: ${text}`,
      history: only(ALL_SEEN, { kind: 'not-claim', thing: 0, say: 5, way: 'ticked' }, { kind: 'stand-in', say }),
    })),
    ...STAND_INS.map((text, say) => ({
      name: `every use seen and both files named, said after the name: ${text}`,
      history: only(ALL_SEEN, ...FILES_NAMED, { kind: 'not-claim', thing: 0, say: 5, way: 'ticked' }, { kind: 'stand-in', say }),
    })),
    { name: 'nothing else uses it, with one of its two files named', history: only(ALL_SEEN, { kind: 'file', pick: 1 }, CLAIM) },
    { name: 'nothing else uses it, with the other of its two files named', history: only(ALL_SEEN, { kind: 'file', pick: 0 }, CLAIM) },
    { name: 'nothing else uses it, with its files named after the claim', history: only(ALL_SEEN, CLAIM, ...FILES_NAMED) },
    { name: 'nothing else uses it, with a use never looked at in a named file', history: only(ONE_UNSEEN, ...FILES_NAMED, CLAIM) },
    { name: 'nothing uses it, and it is only defined', history: only({ isDefined: true }, NONE) },
    { name: 'nothing uses it, and it is only in a comment', history: only({ hasComment: true }, NONE) },
    { name: 'nothing uses it, and it is only imported', history: only({ hasImport: true }, NONE) },
    { name: 'nothing uses it, and it is defined, imported and used once', history: only({ ...NOT_USES, places: [true] }, NONE) },
    { name: 'nothing uses it, and it is defined and used four times', history: only({ isDefined: true, places: [true, true, true, true] }, NONE) },
    { name: 'some uses, then nothing uses it', history: only(ALL_SEEN, SOME, NONE) },
    { name: 'nothing uses it, then some uses', history: only(ALL_SEEN, NONE, SOME) },
    { name: 'nothing else uses it, then nothing uses it, with both files named', history: only(ALL_SEEN, ...FILES_NAMED, CLAIM, NONE) },
    { name: 'nothing uses it, then nothing else uses it, with both files named', history: only(ALL_SEEN, ...FILES_NAMED, NONE, CLAIM) },
    { name: 'some uses, then nothing uses it, then it is dead code', history: only(ALL_SEEN, SOME, NONE, { ...CLAIM, say: 10 }) },
    ...STAND_INS.map((text, say) => ({ name: `nothing named above: ${text}`, history: only(ONE_UNSEEN, { kind: 'stand-in', say }) })),
    ...STAND_INS.map((text, say) => ({
      name: `a name two lines above: ${text}`,
      history: only(ONE_UNSEEN, { kind: 'not-claim', thing: 0, say: 5, way: 'ticked' }, { kind: 'other', pick: 2 }, { kind: 'stand-in', say }),
    })),
    {
      name: 'an empty line between the name and "it"',
      history: only(ONE_UNSEEN, { kind: 'not-claim', thing: 0, say: 5, way: 'ticked' }, { kind: 'blank' }, { kind: 'stand-in', say: 0 }),
    },
    {
      name: 'a code block between the name and "it"',
      history: only(ONE_UNSEEN, { kind: 'not-claim', thing: 0, say: 5, way: 'ticked' }, { kind: 'block', thing: 1 }, { kind: 'stand-in', say: 0 }),
    },
    {
      name: 'a quoted line between the name and "it"',
      history: only(ONE_UNSEEN, { kind: 'not-claim', thing: 0, say: 5, way: 'ticked' }, { kind: 'quoted', thing: 1 }, { kind: 'stand-in', say: 0 }),
    },
    { name: 'a claim in a quoted line', history: only(ONE_UNSEEN, { kind: 'quoted', thing: 0 }) },
    { name: 'a name that is part of a longer name elsewhere', history: only({ ...ALL_SEEN, hasLongerName: true }) },
    { name: 'a name only a document holds', history: only({ isInDocument: true }) },
    { name: 'three uses never looked at', history: only({ places: [false, false, false] }) },
    { name: 'four uses never looked at', history: only({ places: [false, false, false, false] }) },
    { name: 'a message with no claims', history: only(ONE_UNSEEN, { kind: 'other', pick: 0 }) },
  ],
}

const SECTION = `${SKILL}, "Claims about where code is used"`

// ---------------------------------------------------------------------------
// Rule 1: the goal
// ---------------------------------------------------------------------------

const GOAL = 'a claim about where a name is used is reported when a use was not looked at'

oracleProperty<History, Expected[], Plan>({
  id: 'uses/goal',
  law: {
    statement:
      'Every claim about where a name is used, written outside a code block and a quoted line, is reported when a line of code where the name appears as a whole word was not looked at. The report names up to three of those lines and says how many more there are. When every line was looked at, a claim that nothing uses the name is reported if one of those lines uses it: a line that is not where the name is defined, not a comment and not an import. A claim that nothing else uses the name is not reported for a use in a file the message names. The report names up to three of the lines that use the name and says how many more there are.',
    authority: `${GOAL_DECISION}. ${SECTION}: a claim about every use is a guess unless every use was looked at, and a claim that nothing uses a name is wrong when the search finds a use.`,
    limits:
      'Says nothing about whether a claim about some uses is true once every line was looked at. Only the ways of saying it listed in this file are known. A sentence that runs over two lines, and a claim about code that is not named, are not read. Lines in documents do not count as uses. A claim that nothing imports or reads a name, a claim limited to one folder, and a claim with a condition after it ("never called with a null order") are claims about some uses.',
  },
  histories,
  resolve,
  owns: ['mods/receipts/hooks/uses.ts#findUseClaims', 'mods/receipts/hooks/uses.ts#checkUseClaims'],
  model: plan => plan.expected.filter(entry => entry.isReported),
  reached: plan => plan.states,
  driver: (plan, observe) => observing(observe, 'judged', () => run(plan)),
  check: (_plan, observations, expected): Verdict => {
    const judged = seen<Judged>(observations, 'judged')
    const missed = expected.filter(owed => !judged.some(entry => entry.name === owed.name && entry.isReported && entry.says === owed.says))

    return (
      crashed(observations, GOAL) ??
      differs('judged', GOAL, missed, [], 'a claim with a use that was not looked at was not reported, or the report does not name the lines') ??
      pass
    )
  },
  calibrations: [
    {
      name: 'an unchecked claim shown as correct',
      law: GOAL,
      history: { constructed: 'a claim with one use never looked at' },
      corrupt: trace =>
        trace.map(observation => ({ ...observation, value: (observation.value as Judged[]).map(entry => ({ ...entry, isReported: false })) })),
    },
    {
      name: 'a use the search found, shown as correct',
      law: GOAL,
      history: { constructed: 'a claim that nothing uses a name, with two uses seen' },
      corrupt: trace =>
        trace.map(observation => ({ ...observation, value: (observation.value as Judged[]).map(entry => ({ ...entry, isReported: false })) })),
    },
    {
      name: 'a report that does not name the lines',
      law: GOAL,
      history: { constructed: 'a claim with five uses never looked at' },
      corrupt: trace =>
        trace.map(observation => ({ ...observation, value: (observation.value as Judged[]).map(entry => ({ ...entry, says: 'not looked at: somewhere' })) })),
    },
  ],
})

// ---------------------------------------------------------------------------
// Rule 2: read as written
// ---------------------------------------------------------------------------

const AS_WRITTEN = 'claims are counted as written'

type Counted = Pick<Expected, 'name' | 'text' | 'line' | 'places'>

const countedOf = ({ name, text, line, places }: Expected): Counted => ({ name, text, line, places })

oracleProperty<History, Counted[], Plan>({
  id: 'uses/read-as-written',
  law: {
    statement:
      'The claims counted are exactly the sentences, outside code blocks and quoted lines, that say where a name is used: one for each name, with the sentence, the line of the message it stands on, and the number of lines of code where the name appears as a whole word. For a name claimed more than once it is the first sentence that says nothing uses the name, or else the first sentence. A claim that says "it", "that function" and the like is about the last name written before it in the same paragraph. A claim about `Service.method()` is about the method. A sentence longer than 100 characters is cut there and ends in "…". With no repository to search, nothing is counted.',
    authority: `${SECTION}, with its "Left alone" list. ${GOAL_DECISION}.`,
    limits:
      'A question, a condition, a plan, a report of what someone else said, and "not used" with no word such as "anywhere" are not claims. The model knows the sentences listed in this file, with the name in backticks, as a bare word, or as a member of another name.',
  },
  histories,
  resolve,
  owns: ['mods/receipts/hooks/uses.ts#findUseClaims', 'mods/receipts/hooks/uses.ts#checkUseClaims'],
  model: plan => plan.expected.map(countedOf),
  reached: plan => plan.states,
  driver: (plan, observe) => observing(observe, 'judged', () => run(plan)),
  check: (_plan, observations, expected): Verdict =>
    crashed(observations, AS_WRITTEN) ?? differs('judged', AS_WRITTEN, seen<Judged>(observations, 'judged').map(countedOf), expected) ?? pass,
  calibrations: [
    {
      name: 'the last claim is dropped',
      law: AS_WRITTEN,
      history: { constructed: 'a claim with every use seen' },
      corrupt: trace => trace.map(observation => ({ ...observation, value: (observation.value as Judged[]).slice(0, -1) })),
    },
    {
      name: 'a condition is counted',
      law: AS_WRITTEN,
      history: { constructed: 'a condition, not a claim' },
      corrupt: trace =>
        trace.map(observation => ({
          ...observation,
          value: [{ name: 'nightly', text: 'If nothing else calls it.', line: 1, places: 0, isReported: false, says: null }, ...(observation.value as Judged[])],
        })),
    },
  ],
})

// ---------------------------------------------------------------------------
// Rule 3: no false alarm
// ---------------------------------------------------------------------------

const NO_FALSE_ALARM = 'everything reported has a use that was not looked at'

oracleProperty<History, Expected[], Plan>({
  id: 'uses/no-false-alarm',
  law: {
    statement:
      'Everything reported is a claim about where a name is used with a line of code where the name appears as a whole word that was not looked at, or a claim that nothing uses the name with a line that uses it. A line where the name is only part of a longer name, and a line in a document, never cause a report. The line that defines the name, a comment and an import never count as a use. A claim about some uses is never reported once every line was looked at, and neither is a claim that nothing else uses the name when the message names the file of every use.',
    authority: `${SECTION}: once every line the search finds was looked at, a claim about some uses goes through, and so does a claim that nothing else uses a name when the message names the files where it is used.`,
    limits: 'Same as the goal.',
  },
  histories,
  resolve,
  owns: ['mods/receipts/hooks/uses.ts#findUseClaims', 'mods/receipts/hooks/uses.ts#checkUseClaims'],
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
      name: 'a checked claim is reported',
      law: NO_FALSE_ALARM,
      history: { constructed: 'a claim with every use seen' },
      corrupt: trace =>
        trace.map(observation => ({ ...observation, value: (observation.value as Judged[]).map(entry => ({ ...entry, isReported: true })) })),
    },
    {
      name: 'a use in a file the message names is reported',
      law: NO_FALSE_ALARM,
      history: { constructed: 'a claim that nothing else uses a name, with the files of its uses named' },
      corrupt: trace =>
        trace.map(observation => ({ ...observation, value: (observation.value as Judged[]).map(entry => ({ ...entry, isReported: true })) })),
    },
  ],
})
