import type { Entry, Ledger, Outcome } from '../types'
import { isUnopened, provesQuote, type Failure, type Receipt } from './receipts'
import { commandFor, type RunClaim, type RunFailure, type RunLog } from './runs'
import { commandClaims, references, UNREAD_NOTE } from './tally'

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
    unquoted: untouched.filter(receipt => !provesQuote(receipt)).map(heldCitation),
    held: [
      ...untouched.filter(provesQuote).map(heldCitation),
      ...passingClaims.filter(claim => !fixedKeys.has(`${RUN_KEY}${claim.kind}`)).map(claim => heldRunClaim(claim, checked.runs)),
    ],
  }
}

export function checkedCount(ledger: Ledger): number {
  return ledger.citations + ledger.runClaims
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
    [
      ...(ledger.citations > 0 ? [references(ledger.citations)] : []),
      ...(ledger.runClaims > 0 ? [commandClaims(ledger.runClaims)] : []),
    ].join(' and '),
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
  if (checkedCount(ledger) === 0) return 'The last message pointed at no file lines and made no claims about a command\'s result.'
  if (ledger.fixed.length > 0) return `Everything in the message is correct now. ${ledger.fixed.length} fixed after being asked.`

  return 'Every file reference and claim about a command in the message was checked and is correct.'
}

export const SKIPPED = 'Could not read the conversation, so only the file references themselves were checked: not whether the lines were opened, and not claims about commands.'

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

function linesOf({ start, end }: Pick<Receipt, 'start' | 'end'>): string {
  return start === end ? String(start) : `${start}-${end}`
}

function sentence(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`
}

function isPresent<T>(value: T | undefined): value is T {
  return value !== undefined
}
