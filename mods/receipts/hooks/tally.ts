import type { Outcome } from '../types'

export type Tally = {
  citations: number
  unquotedCitations: number
  failedCitations: number
  claims: number
  failedClaims: number
  outcome: Outcome
  hasReadHistory: boolean
  isSubagent: boolean
}

export function describeTally(tally: Tally): string {
  const who = tally.isSubagent ? 'receipts (subagent report)' : 'receipts'
  const notes = [
    ...(tally.unquotedCitations > 0 ? [`${counted(tally.unquotedCitations, 'citation')} had no quoted code`] : []),
    ...(tally.hasReadHistory ? [] : ['history unreadable, so only the citations themselves were checked']),
  ]

  return [`${who}: ${summary(tally)}`, ...notes].join(' · ')
}

function summary(tally: Tally): string {
  const checked = [
    ...(tally.citations > 0 ? [counted(tally.citations, 'citation')] : []),
    ...(tally.claims > 0 ? [counted(tally.claims, 'run claim')] : []),
  ].join(' and ')
  const failed = tally.failedCitations + tally.failedClaims

  if (checked === '') return 'nothing to check'
  if (tally.outcome === 'held-up') return `checked ${checked}, all hold up`
  if (tally.outcome === 'sent-back') return `checked ${checked}, sent back ${failed}`

  return `checked ${checked}, let through with ${failed} still wrong`
}

function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}
