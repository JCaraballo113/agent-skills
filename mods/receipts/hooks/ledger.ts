import type { Entry, Ledger, Outcome } from '../types'
import { placesOf, type NamedCode, type NameFailure } from './names'
import { isUnopened, provesQuote, type Failure, type Receipt } from './receipts'
import { commandFor, type RunClaim, type RunFailure, type RunLog } from './runs'
import { commandClaims, listed, namesFromCode, references, UNREAD_NOTE, useClaims } from './tally'
import type { CheckedUse, UseFailure } from './uses'

export type Checked = {
  receipts: readonly Receipt[]
  failures: readonly Failure[]
  claims: readonly RunClaim[]
  runFailures: readonly RunFailure[]
  runs: RunLog
  named: readonly NamedCode[]
  nameFailures: readonly NameFailure[]
  uses: readonly CheckedUse[]
  useFailures: readonly UseFailure[]
}

type Passing = {
  receipts: readonly Receipt[]
  claims: readonly RunClaim[]
  names: readonly NamedCode[]
  uses: readonly CheckedUse[]
  runs: RunLog
}

export type Standing = Pick<Ledger, 'outcome' | 'isSubagent' | 'hasReadHistory' | 'sendBacks' | 'maxSendBacks'>

export type SentBack = Map<string, Entry>

const RUN_KEY = 'run:'
const NAME_KEY = 'name:'
const USE_KEY = 'use:'

export function failedEntries({ failures, runFailures, nameFailures, useFailures }: Checked): SentBack {
  return new Map([
    ...failures.map(failure => [receiptKey(failure.receipt), failedCitation(failure)] as const),
    ...runFailures.map(failure => [`${RUN_KEY}${failure.claim.kind}`, failedRunClaim(failure)] as const),
    ...nameFailures.map(failure => [`${NAME_KEY}${failure.named.name}`, failedName(failure)] as const),
    ...useFailures.map(failure => [`${USE_KEY}${failure.claim.name}`, failedUse(failure)] as const),
  ])
}

export function buildLedger(checked: Checked, sentBack: ReadonlyMap<string, Entry>, standing: Standing): Ledger {
  const failedKeys = new Set(failedEntries(checked).keys())
  const failedReceipts = new Set(checked.failures.map(failure => failure.receipt))
  const failedKinds = new Set(checked.runFailures.map(failure => failure.claim.kind))
  const fixedKeys = new Set([...sentBack.keys()].filter(key => !failedKeys.has(key)))
  const passing = checked.receipts.filter(receipt => !failedReceipts.has(receipt))
  const passingClaims = checked.claims.filter(claim => !failedKinds.has(claim.kind))
  const untouched = passing.filter(receipt => !fixedKeys.has(receiptKey(receipt)))
  const failedNames = new Set(checked.nameFailures.map(failure => failure.named.name))
  const passingNames = checked.named.filter(named => !failedNames.has(named.name))
  const failedUses = new Set(checked.useFailures.map(failure => failure.claim.name))
  const passingUses = checked.uses.filter(use => !failedUses.has(use.name))
  const now = { receipts: passing, claims: passingClaims, names: passingNames, uses: passingUses, runs: checked.runs }

  return {
    ...standing,
    citations: checked.receipts.length,
    runClaims: checked.claims.length,
    names: checked.named.length,
    useClaims: checked.uses.length,
    wrong: [...checked.failures.map(failedCitation), ...checked.nameFailures.map(failedName), ...checked.useFailures.map(failedUse), ...checked.runFailures.map(failedRunClaim)],
    fixed: [...fixedKeys].map(key => fixedEntry(key, sentBack.get(key), now)).filter(isPresent),
    unquoted: untouched.filter(receipt => !provesQuote(receipt)).map(heldCitation),
    held: [
      ...untouched.filter(provesQuote).map(heldCitation),
      ...passingNames.filter(named => !fixedKeys.has(`${NAME_KEY}${named.name}`)).map(heldName),
      ...passingUses.filter(use => !fixedKeys.has(`${USE_KEY}${use.name}`)).map(heldUse),
      ...passingClaims.filter(claim => !fixedKeys.has(`${RUN_KEY}${claim.kind}`)).map(claim => heldRunClaim(claim, checked.runs)),
    ],
  }
}

export function checkedCount(ledger: Ledger): number {
  return ledger.citations + ledger.runClaims + ledger.names + ledger.useClaims
}

export function headline(ledger: Ledger): string {
  const checked = checkedCount(ledger)
  const fixes = ledger.sendBacks === 1 ? '1 fix' : `${ledger.sendBacks} fixes`

  if (ledger.outcome === 'sent-back') return ledger.isSubagent ? 'Asked the subagent to fix its report' : 'Asked Claude to fix it'
  if (ledger.outcome === 'let-through') return ledger.isSubagent ? 'Subagent report still wrong, passed on anyway' : 'Still wrong, shown anyway'
  if (checked === 0) return 'Nothing to check'
  if (ledger.sendBacks > 0) return ledger.isSubagent ? `Subagent report correct after ${fixes}` : `Correct after ${fixes}`

  return checked === 1 ? 'Correct' : 'All correct'
}

export function counts(ledger: Ledger): string {
  const checked = checkedCount(ledger)
  const failed = ledger.wrong.length

  if (checked === 0) return ''
  if (ledger.outcome === 'sent-back') return `${failed} of ${checked} wrong`
  if (ledger.outcome === 'let-through') return `${failed} of ${checked} still wrong`

  return [
    listed([
      ...(ledger.citations > 0 ? [references(ledger.citations)] : []),
      ...(ledger.names > 0 ? [namesFromCode(ledger.names)] : []),
      ...(ledger.useClaims > 0 ? [useClaims(ledger.useClaims)] : []),
      ...(ledger.runClaims > 0 ? [commandClaims(ledger.runClaims)] : []),
    ]),
    ...(ledger.unquoted.length > 0 ? [`${ledger.unquoted.length} by line numbers only`] : []),
    ...(ledger.hasReadHistory ? [] : [UNREAD_NOTE]),
  ].join(' · ')
}

export function sendBackLabel(ledger: Ledger): string {
  return `asked ${ledger.sendBacks} of ${ledger.maxSendBacks} times`
}

export function detail(ledger: Ledger): string {
  const who = ledger.isSubagent ? 'the subagent' : 'Claude'
  const left = ledger.maxSendBacks - ledger.sendBacks

  if (ledger.outcome === 'sent-back') {
    const next =
      left > 0
        ? `It can be asked ${left === 1 ? 'once more' : `${left} more times`}. After that the message is shown as it is.`
        : 'If it is still wrong, the message is shown as it is.'
    return `The message went back to ${who} to be fixed. ${next}`
  }
  if (ledger.outcome === 'let-through') {
    return `Still wrong after ${who} was asked ${ledger.maxSendBacks} times, so the message was shown as it is.`
  }
  if (checkedCount(ledger) === 0) return 'The last message pointed at no file lines, named no code from this project and made no claims about where code is used or about a command\'s result.'
  if (ledger.fixed.length > 0) return `Everything in the message is correct now. ${ledger.fixed.length} fixed after being asked.`

  return 'Every file reference, name from the code and claim in the message was checked and is correct.'
}

export const SKIPPED = 'Could not read the conversation, so only the file references themselves were checked: not whether the lines were opened, not names from the code, and not claims about where code is used or about commands.'

function failedCitation(failure: Failure): Entry {
  const { receipt, quoteLine, quoteEndLine = quoteLine } = failure
  const cited = linesOf(receipt)
  const base = citation(receipt)

  if (quoteLine !== undefined && quoteEndLine !== undefined) {
    const found = linesOf({ start: quoteLine, end: quoteEndLine })
    const where = quoteLine === quoteEndLine ? `is at line ${found}` : `runs over lines ${found}`

    return { ...base, mark: 'wrong', lines: found, struckLines: cited, problem: `The quoted text ${where}, not ${cited}.` }
  }
  if (isUnopened(failure)) {
    return { ...base, mark: 'unopened', problem: 'These lines were not opened in this conversation.' }
  }

  return { ...base, mark: 'wrong', problem: sentence(failure.problem) }
}

function failedRunClaim({ claim, reason, command, output }: RunFailure): Entry {
  const problems = {
    'not-run': claim.isGeneral === true ? 'No check was run in this conversation.' : `No ${claim.kind} command was run in this conversation.`,
    failed: `The latest ${claim.kind} run failed and the message does not say so.`,
    narrower: `A ${claim.kind} run failed and has not passed since. The run that passed after it covers less.`,
    stale: `Files changed after the last passing ${claim.kind} run.`,
    count: 'More tests are claimed than the passing runs showed.',
  }

  return {
    mark: 'wrong',
    kind: 'command',
    claim: claim.text,
    problem: problems[reason],
    ...(command === undefined ? {} : { code: `$ ${command}` }),
    ...(output === undefined ? {} : { output }),
  }
}

function fixedEntry(key: string, before: Entry | undefined, passing: Passing): Entry | undefined {
  if (before === undefined) return undefined

  if (key.startsWith(RUN_KEY)) {
    const claim = passing.claims.find(candidate => `${RUN_KEY}${candidate.kind}` === key)
    if (claim === undefined) return { mark: 'fixed', kind: 'command', claim: before.claim, problem: 'No longer claimed.' }

    return { ...heldRunClaim(claim, passing.runs), mark: 'fixed', problem: `Now matches the latest ${claim.kind} run.` }
  }
  if (key.startsWith(USE_KEY)) {
    const use = passing.uses.find(candidate => `${USE_KEY}${candidate.name}` === key)
    if (use === undefined) return { mark: 'fixed', kind: 'use', claim: before.claim, problem: 'No longer claimed.' }

    return { ...heldUse(use), mark: 'fixed', problem: before.mark === 'wrong' ? 'Fixed after being asked.' : 'Looked at after being asked.' }
  }
  if (key.startsWith(NAME_KEY)) {
    const named = passing.names.find(candidate => `${NAME_KEY}${candidate.name}` === key)
    if (named === undefined) return { mark: 'fixed', kind: 'name', claim: before.claim, problem: 'No longer mentioned.' }

    return { ...heldName(named), mark: 'fixed', problem: 'Opened after being asked.' }
  }

  const citedBefore = before.struckLines ?? before.lines
  const receipt = passing.receipts.find(candidate => receiptKey(candidate) === key)
  if (receipt === undefined) {
    return { ...withoutLines(before), mark: 'fixed', problem: 'No longer mentioned.', ...(citedBefore === undefined ? {} : { struckLines: citedBefore }) }
  }

  const now = linesOf(receipt)
  return {
    ...citation(receipt),
    mark: 'fixed',
    problem: before.mark === 'unopened' ? 'Opened after being asked.' : 'Fixed after being asked.',
    ...(citedBefore === undefined || citedBefore === now ? {} : { struckLines: citedBefore }),
  }
}

function withoutLines(entry: Entry): Entry {
  const { lines: _lines, struckLines: _struckLines, ...rest } = entry
  return rest
}

function heldCitation(receipt: Receipt): Entry {
  return { ...citation(receipt), mark: provesQuote(receipt) ? 'holds' : 'unquoted' }
}

function heldRunClaim(claim: RunClaim, runs: RunLog): Entry {
  const command = commandFor(runs, claim.kind)

  return { mark: 'holds', kind: 'command', claim: claim.text, ...(command === undefined ? {} : { code: `$ ${command}` }) }
}

function failedName({ named }: NameFailure): Entry {
  const unopened = named.definedAt.length === 1 ? 'Those lines were not opened' : 'None of those places was opened'

  return {
    mark: 'unopened',
    kind: 'name',
    claim: named.name,
    problem: `Defined at ${placesOf(named.definedAt)}. ${unopened} in this conversation.`,
    ...(named.writtenIn === undefined ? {} : { writtenIn: named.writtenIn }),
  }
}

function failedUse({ claim, unseen, used }: UseFailure): Entry {
  const unlooked = unseen.length === 1 ? 'That line was' : 'Those lines were'

  return {
    mark: unseen.length > 0 ? 'unopened' : 'wrong',
    kind: 'use',
    claim: claim.text,
    problem:
      unseen.length > 0
        ? `${claim.name} also appears at ${placesOf(unseen)}. ${unlooked} not looked at in this conversation.`
        : `${claim.name} is used at ${placesOf(used)}.`,
    ...(claim.writtenIn === undefined ? {} : { writtenIn: claim.writtenIn }),
  }
}

function heldUse(use: CheckedUse): Entry {
  const seen = use.places === 1 ? 'its 1 place seen' : `all ${use.places} places seen`

  return { mark: 'holds', kind: 'use', claim: use.text, code: `${use.name}: ${use.places === 0 ? 'appears nowhere else in the code' : seen}` }
}

function heldName(named: NamedCode): Entry {
  const [first] = named.definedAt
  const more = named.definedAt.length - 1
  const place = first === undefined ? undefined : `${first.path}:${first.line}${more > 0 ? ` and ${more} more` : ''}`

  return { mark: 'holds', kind: 'name', claim: named.name, ...(place === undefined ? {} : { code: place }) }
}

function citation(receipt: Receipt): Omit<Entry, 'mark'> {
  return {
    kind: 'reference',
    claim: receipt.path,
    lines: linesOf(receipt),
    ...(receipt.quote === undefined ? {} : { code: receipt.quote }),
    ...(receipt.writtenIn === undefined ? {} : { writtenIn: receipt.writtenIn }),
  }
}

function receiptKey(receipt: Receipt): string {
  return [receipt.writtenIn ?? '', receipt.path, receipt.quote ?? `lines ${linesOf(receipt)}`].join('\n')
}

function linesOf({ start, end }: Pick<Receipt, 'start' | 'end'>): string {
  return start === end ? String(start) : `${start}-${end}`
}

function sentence(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`
}

function isPresent<T>(value: T | undefined): value is T {
  return value !== undefined
}
