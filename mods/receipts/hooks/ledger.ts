import type { Entry, Ledger, Outcome } from '../types'
import { isUnopened, type Failure, type Receipt } from './receipts'
import { commandFor, type RunClaim, type RunFailure, type RunLog } from './runs'

export type Checked = {
  receipts: readonly Receipt[]
  failures: readonly Failure[]
  claims: readonly RunClaim[]
  runFailures: readonly RunFailure[]
  runs: RunLog
}

export type Standing = Pick<Ledger, 'outcome' | 'isSubagent' | 'hasReadHistory' | 'sendBacks' | 'maxSendBacks'>

export type SentBack = Map<string, Entry>

const RUN_KEY = 'run:'

export function failedEntries({ failures, runFailures }: Checked): SentBack {
  return new Map([
    ...failures.map(failure => [receiptKey(failure.receipt), failedCitation(failure)] as const),
    ...runFailures.map(failure => [`${RUN_KEY}${failure.claim.kind}`, failedRunClaim(failure)] as const),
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

  return {
    ...standing,
    citations: checked.receipts.length,
    runClaims: checked.claims.length,
    wrong: [...checked.failures.map(failedCitation), ...checked.runFailures.map(failedRunClaim)],
    fixed: [...fixedKeys].map(key => fixedEntry(key, sentBack.get(key), passing, passingClaims, checked.runs)).filter(isPresent),
    unquoted: untouched.filter(receipt => receipt.quote === undefined).map(heldCitation),
    held: [
      ...untouched.filter(receipt => receipt.quote !== undefined).map(heldCitation),
      ...passingClaims.filter(claim => !fixedKeys.has(`${RUN_KEY}${claim.kind}`)).map(claim => heldRunClaim(claim, checked.runs)),
    ],
  }
}

export function checkedCount(ledger: Ledger): number {
  return ledger.citations + ledger.runClaims
}

export function headline(ledger: Ledger): string {
  const checked = checkedCount(ledger)
  const who = ledger.isSubagent ? 'Subagent report ' : ''

  if (ledger.outcome === 'sent-back') return ledger.isSubagent ? 'Subagent report sent back' : 'Sent back'
  if (ledger.outcome === 'let-through') return ledger.isSubagent ? 'Subagent report let through' : 'Let through'
  if (checked === 0) return 'Nothing to check'
  if (ledger.sendBacks > 0) return `${who}${who === '' ? 'Holds' : 'holds'} up after ${counted(ledger.sendBacks, 'send-back')}`

  return checked === 1 ? 'Holds up' : 'All hold up'
}

export function counts(ledger: Ledger): string {
  const checked = checkedCount(ledger)
  const failed = ledger.wrong.length

  if (checked === 0) return ''
  if (ledger.outcome === 'sent-back') return `${failed} of ${checked} ${failed === 1 ? 'does' : 'do'} not hold up`
  if (ledger.outcome === 'let-through') return `${failed} of ${checked} still wrong`

  return [
    [
      ...(ledger.citations > 0 ? [counted(ledger.citations, 'citation')] : []),
      ...(ledger.runClaims > 0 ? [counted(ledger.runClaims, 'run claim')] : []),
    ].join(' and '),
    ...(ledger.unquoted.length > 0 ? [`${ledger.unquoted.length} unquoted`] : []),
    ...(ledger.hasReadHistory ? [] : ['history unreadable, so only the citations themselves were checked']),
  ].join(' · ')
}

export function sendBackLabel(ledger: Ledger): string {
  return `send-back ${ledger.sendBacks} of ${ledger.maxSendBacks}`
}

export function detail(ledger: Ledger): string {
  const who = ledger.isSubagent ? 'the subagent' : 'Claude'
  const left = ledger.maxSendBacks - ledger.sendBacks

  if (ledger.outcome === 'sent-back') {
    const next = left > 0 ? `${counted(left, 'more send-back')} before it is let through.` : 'If it still does not hold up, it is let through.'
    return `The message went back to ${who} to be fixed. ${next}`
  }
  if (ledger.outcome === 'let-through') {
    return `Still wrong after ${counted(ledger.maxSendBacks, 'send-back')}, so the message was let through.`
  }
  if (checkedCount(ledger) === 0) return 'The last message had no citations and no claims about a command\'s result.'
  if (ledger.fixed.length > 0) return `Everything in the message holds up now. ${ledger.fixed.length} fixed after a send-back.`

  return 'Every citation and run claim in the message was checked and holds up.'
}

export const SKIPPED = 'History unreadable, so only the citations themselves were checked: not whether the lines were opened, and not claims about commands.'

function failedCitation(failure: Failure): Entry {
  const { receipt, quoteLine } = failure
  const cited = linesOf(receipt)
  const base = citation(receipt)

  if (quoteLine !== undefined) {
    return { ...base, mark: 'wrong', lines: String(quoteLine), struckLines: cited, problem: `The quoted text is at line ${quoteLine}, not ${cited}.` }
  }
  if (isUnopened(failure)) {
    return { ...base, mark: 'unopened', problem: 'Cited without opening these lines in this conversation.' }
  }

  return { ...base, mark: 'wrong', problem: sentence(failure.problem) }
}

function failedRunClaim({ claim, reason, command, output }: RunFailure): Entry {
  const problems = {
    'not-run': `No ${claim.kind} command was run in this conversation.`,
    failed: `The latest ${claim.kind} run failed and the message does not say so.`,
    stale: `Files changed after the last passing ${claim.kind} run.`,
  }

  return {
    mark: 'wrong',
    claim: claim.text,
    isRunClaim: true,
    problem: problems[reason],
    ...(command === undefined ? {} : { code: `$ ${command}` }),
    ...(output === undefined ? {} : { output }),
  }
}

function fixedEntry(
  key: string,
  before: Entry | undefined,
  passing: readonly Receipt[],
  passingClaims: readonly RunClaim[],
  runs: RunLog,
): Entry | undefined {
  if (before === undefined) return undefined

  if (key.startsWith(RUN_KEY)) {
    const claim = passingClaims.find(candidate => `${RUN_KEY}${candidate.kind}` === key)
    if (claim === undefined) return { mark: 'fixed', claim: before.claim, isRunClaim: true, problem: 'No longer claimed.' }

    return { ...heldRunClaim(claim, runs), mark: 'fixed', problem: `Now matches the latest ${claim.kind} run.` }
  }

  const citedBefore = before.struckLines ?? before.lines
  const receipt = passing.find(candidate => receiptKey(candidate) === key)
  if (receipt === undefined) {
    return { ...withoutLines(before), mark: 'fixed', problem: 'No longer cited.', ...(citedBefore === undefined ? {} : { struckLines: citedBefore }) }
  }

  const now = linesOf(receipt)
  return {
    ...citation(receipt),
    mark: 'fixed',
    problem: before.mark === 'unopened' ? 'Opened after a send-back.' : 'Corrected after a send-back.',
    ...(citedBefore === undefined || citedBefore === now ? {} : { struckLines: citedBefore }),
  }
}

function withoutLines(entry: Entry): Entry {
  const { lines: _lines, struckLines: _struckLines, ...rest } = entry
  return rest
}

function heldCitation(receipt: Receipt): Entry {
  return { ...citation(receipt), mark: receipt.quote === undefined ? 'unquoted' : 'holds' }
}

function heldRunClaim(claim: RunClaim, runs: RunLog): Entry {
  const command = commandFor(runs, claim.kind)

  return { mark: 'holds', claim: claim.text, isRunClaim: true, ...(command === undefined ? {} : { code: `$ ${command}` }) }
}

function citation(receipt: Receipt): Omit<Entry, 'mark'> {
  return {
    claim: receipt.path,
    isRunClaim: false,
    lines: linesOf(receipt),
    ...(receipt.quote === undefined ? {} : { code: receipt.quote }),
    ...(receipt.writtenIn === undefined ? {} : { writtenIn: receipt.writtenIn }),
  }
}

function receiptKey(receipt: Receipt): string {
  return [receipt.writtenIn ?? '', receipt.path, receipt.quote ?? `lines ${linesOf(receipt)}`].join('\n')
}

function linesOf({ start, end }: Receipt): string {
  return start === end ? String(start) : `${start}-${end}`
}

function sentence(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`
}

function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

function isPresent<T>(value: T | undefined): value is T {
  return value !== undefined
}
