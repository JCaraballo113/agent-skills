import { isDefinitionOf, locateNames, placesOf, proseLines, type Definition, type FindHits } from './names'
import { DOCUMENT, type WasOpened } from './receipts'
import { NOT_A_CLAIM } from './runs'
import { FILE_NAME } from './seen'

export type UseClaim = {
  name: string
  text: string
  foundAtLine: number
  writtenIn?: string
  /** Set when the claim says nothing uses the name. Holds the files where a use is still allowed: the ones the same text names, when the claim says nothing else uses it. */
  exceptIn?: string[]
}

export type CheckedUse = UseClaim & { places: number }

export type UseFailure = {
  claim: CheckedUse
  unseen: Definition[]
  used: Definition[]
  problem: string
}

export type CheckedUses = {
  claims: CheckedUse[]
  failures: UseFailure[]
}

type Span = {
  from: number
  to: number
}

type Paragraph = {
  lines: readonly string[]
  index: number
}

type Subject = {
  name: string
  says: 'none' | 'none-else' | 'some'
}

const MAX_SHOWN_LENGTH = 100
const ACTS = '(?:calls?|uses?|imports?|references?|invokes?|reads?|depends on|extends|implements)'
const ACTED = '(?:used|called|referenced|imported|invoked|read)'
const HOW_MANY = '(?:one|two|three|four|five|\\d+)'
const USERS = '(?:callers?|call sites?|uses|usages?|references?|consumers?|importers?|occurrences?)'
const EVERYWHERE = '(?:anywhere|elsewhere|anymore|any more|at all|outside)'
const KIND_OF_CODE = '(?:function|method|class|type|constant|helper|hook|component|module|export|variable|field|one)'

const SUBJECT_AFTER = [
  `\\b(?:nothing|nobody|no one|nowhere|no other [\\w-]+(?: [\\w-]+)?)(?: else)?(?: in [^,.;:]{1,40}?)? ${ACTS}\\b`,
  `\\bonly (?:\`[^\`]+\`|[\\w.$()-]+) ${ACTS}\\b`,
  `\\b(?:no|zero|only|sole|single|all|every|each|both|${HOW_MANY})(?: (?:other|remaining|known|of the))* ${USERS} (?:of|to|for)\\b`,
  `\\b(?:only|sole|single|one) (?:place|file|module|spot|function|caller) (?:that|which) ${ACTS}\\b`,
].map(source => new RegExp(source, 'gi'))

const SUBJECT_BEFORE = [
  `\\b(?:is|are|was|were) (?:(?:now|currently|still|also) )?(?:unused|dead code|never ${ACTED}|no longer ${ACTED}|only (?:ever )?${ACTED}|not ${ACTED} ${EVERYWHERE}|${ACTED} (?:only|just|nowhere|exactly|(?:in|from|by) (?:only |just |exactly )?${HOW_MANY} (?:places?|files?|spots?|call sites?|modules?)))\\b`,
  `\\b(?:isn['’]t|aren['’]t|wasn['’]t) ${ACTED} ${EVERYWHERE}\\b`,
  `\\bhas (?:(?:no|zero|only|just|exactly|a single|${HOW_MANY}) )+(?:(?:other|remaining) )*${USERS}\\b`,
].map(source => new RegExp(source, 'gi'))

const SENTENCE_END = /(?<=[.!?;:])\s+/g
const QUOTED_LINE = /^\s*>/
const WORDS_BEFORE_NAME = new RegExp(`^\\s*(?:(?:the|this|that|a|an|new|old|${KIND_OF_CODE})\\s+)*$`, 'i')
const WORDS_AFTER_NAME = new RegExp(`^\\s*(?:(?:${KIND_OF_CODE}|itself|also|now|still|currently)\\s+)*$`, 'i')
const STANDS_FOR_A_NAME = `(?:it|this|that|they|them|these|those|(?:this|that|the)\\s+${KIND_OF_CODE})`
const STAND_IN_AFTER = new RegExp(`^\\s*${STANDS_FOR_A_NAME}\\b`, 'i')
const STAND_IN_BEFORE = new RegExp(`(?:^|[\\s(])${STANDS_FOR_A_NAME}\\s*$`, 'i')
const SAYS_NONE = /\b(?:nothing|nobody|no one|nowhere|no|zero|unused|dead code|never|no longer|not)\b|n['’]t\b/i
const ONE_KIND_OF_USE = /\b(?:import|read|depend|extend|implement)| in /i
const ENDS_THE_CLAIM =
  /^\s*(?:(?:anywhere|elsewhere|else|anymore|any more|at all|now|in (?:the|this) (?:project|repo|repository|codebase|code))\s*)*(?:$|[.!,;:)\]—–]|\b(?:so|and|which|because|since)\b)/i
const SAYS_ELSE = /\b(?:else|other|elsewhere|remaining)\b/i
const NOT_A_USE = /^\s*(?:\/\/|\/?\*|#(?![\w![])|<!--|import\b|export\s*(?:\*|\{)|from\s+\S+\s+import\b|use\s)/

export function findUseClaims(message: string): UseClaim[] {
  return uniqueUseClaims(scanUseClaims(message))
}

export function scanUseClaims(text: string): UseClaim[] {
  const lines = proseLines(text).map(line => (QUOTED_LINE.test(line) ? '' : line))
  const exceptIn = { none: [], 'none-else': [...text.matchAll(FILE_NAME)].map(([file]) => file) }

  return lines.flatMap((line, index) =>
    sentencesOf(line).flatMap(sentence =>
      subjectsIn(sentence, { lines, index }).map(({ name, says }) => ({
        name,
        text: shown(line.slice(sentence.from, sentence.to)),
        foundAtLine: index + 1,
        ...(says === 'some' ? {} : { exceptIn: exceptIn[says] }),
      })),
    ),
  )
}

export function uniqueUseClaims(claims: readonly UseClaim[]): UseClaim[] {
  const kept = new Map<string, UseClaim>()
  for (const claim of claims) {
    const earlier = kept.get(claim.name)
    const isStricter = earlier?.exceptIn === undefined && claim.exceptIn !== undefined

    kept.set(claim.name, earlier === undefined || isStricter ? claim : earlier)
  }

  return [...kept.values()]
}

export async function checkUseClaims(claims: readonly UseClaim[], findHits: FindHits, wasSeen: WasOpened): Promise<CheckedUses> {
  const hits = claims.length === 0 ? undefined : await findHits(claims.map(({ name }) => name))
  const code = (hits ?? []).filter(hit => !DOCUMENT.test(hit.path))
  const checked = (hits === undefined ? [] : claims).map(claim => {
    const word = new RegExp(`(?<!\\w)${claim.name.replace(/[$]/g, '\\$&')}(?!\\w)`)
    const places = code.filter(hit => word.test(hit.text))
    const unseen = places.filter(hit => !wasSeen(hit.path, [hit.text])).map(({ path, line }) => ({ path, line }))
    const allowed = new Set(claim.exceptIn)
    const uses = places.filter(hit => !isDefinitionOf(claim.name, hit.text) && !NOT_A_USE.test(hit.text) && !allowed.has(fileName(hit.path)))
    const used = claim.exceptIn === undefined || unseen.length > 0 ? [] : uses.map(({ path, line }) => ({ path, line }))

    return { claim: { ...claim, places: places.length }, unseen, used }
  })

  return {
    claims: checked.map(({ claim }) => claim),
    failures: checked
      .filter(({ unseen, used }) => unseen.length + used.length > 0)
      .map(found => ({ ...found, problem: found.unseen.length > 0 ? `not looked at: ${placesOf(found.unseen)}` : `used at: ${placesOf(found.used)}` })),
  }
}

function fileName(path: string): string {
  return path.split('/').at(-1) ?? path
}

export function describeUseFailures(failures: readonly UseFailure[]): string {
  const subject = failures.length === 1 ? '1 claim about where a name is used does' : `${failures.length} claims about where a name is used do`

  return [
    `receipts: ${subject} not hold up.`,
    ...failures.map(({ claim, problem }) => {
      const source = claim.writtenIn === undefined ? '' : `in ${claim.writtenIn}, `
      return `- \`${claim.name}\` (${source}"${claim.text}"): ${problem}`
    }),
    'Search the project for each name and read every line the search finds, then fix the claim if it is wrong. A list of matching files, or a search that was cut short, does not count.',
    ...(failures.some(({ used }) => used.length > 0)
      ? ['Where the name is used, do not say that nothing uses it. Say what uses it, or say "nothing else" and name each file where it is still used.']
      : []),
  ].join('\n')
}

function sentencesOf(line: string): Span[] {
  const cuts = [...line.matchAll(SENTENCE_END)].map(cut => ({ from: cut.index, to: cut.index + cut[0].length }))
  const starts = [0, ...cuts.map(cut => cut.to)]
  const ends = [...cuts.map(cut => cut.from), line.length]

  return starts.map((from, index) => ({ from, to: ends[index] ?? line.length })).filter(({ from, to }) => !line.slice(from, to).trimEnd().endsWith('?'))
}

function subjectsIn(sentence: Span, paragraph: Paragraph): Subject[] {
  const line = paragraph.lines[paragraph.index] ?? ''
  const text = line.slice(sentence.from, sentence.to)
  const phrases = (patterns: readonly RegExp[]): Span[] =>
    patterns
      .flatMap(pattern => [...text.matchAll(pattern)])
      .filter(found => !NOT_A_CLAIM.test(text.slice(0, found.index)))
      .map(found => ({ from: found.index, to: found.index + found[0].length }))
  const nameBefore = (end: number) => locateNames(line.slice(0, sentence.from + end)).at(-1)?.name ?? lastNameAbove(paragraph)
  const subject = (name: string | undefined, phrase: Span, tail: string): Subject | undefined =>
    name === undefined ? undefined : { name, says: saidOf(text.slice(phrase.from, phrase.to), tail) }

  return [
    ...phrases(SUBJECT_AFTER).map(phrase => {
      const rest = text.slice(phrase.to)
      const after = locateNames(rest)
      const named = after.find((name, index) => after[index + 1]?.from !== name.from)
      const isNext = named !== undefined && WORDS_BEFORE_NAME.test(rest.slice(0, named.from))

      return isNext ? subject(named.name, phrase, rest.slice(named.to)) : STAND_IN_AFTER.test(rest) ? subject(nameBefore(phrase.from), phrase, rest.replace(STAND_IN_AFTER, '')) : undefined
    }),
    ...phrases(SUBJECT_BEFORE).map(phrase => {
      const start = text.slice(0, phrase.from)
      const last = locateNames(start).at(-1)
      const isLast = last !== undefined && WORDS_AFTER_NAME.test(start.slice(last.to))

      return subject(isLast ? last.name : STAND_IN_BEFORE.test(start) ? nameBefore(0) : undefined, phrase, text.slice(phrase.to))
    }),
  ].filter(isPresent)
}

function saidOf(phrase: string, tail: string): Subject['says'] {
  if (!SAYS_NONE.test(phrase) || ONE_KIND_OF_USE.test(phrase) || !ENDS_THE_CLAIM.test(tail)) return 'some'

  return SAYS_ELSE.test(`${phrase}${tail}`) ? 'none-else' : 'none'
}

function lastNameAbove({ lines, index }: Paragraph): string | undefined {
  for (let above = index - 1; above >= 0 && (lines[above] ?? '').trim() !== ''; above--) {
    const name = locateNames(lines[above] ?? '').at(-1)?.name
    if (name !== undefined) return name
  }

  return undefined
}

function shown(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > MAX_SHOWN_LENGTH ? `${flat.slice(0, MAX_SHOWN_LENGTH)}…` : flat
}

function isPresent<T>(value: T | undefined): value is T {
  return value !== undefined
}
