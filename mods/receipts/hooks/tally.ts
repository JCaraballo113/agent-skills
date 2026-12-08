import type { Outcome } from '../types'

export type Tally = {
  citations: number
  unquotedCitations: number
  failedCitations: number
  claims: number
  failedClaims: number
  names: number
  failedNames: number
  uses: number
  failedUses: number
  outcome: Outcome
  hasReadHistory: boolean
  isSubagent: boolean
}

export function describeTally(tally: Tally): string {
  const who = tally.isSubagent ? 'receipts (subagent report)' : 'receipts'
  const notes = [
    ...(tally.unquotedCitations > 0 ? [`${tally.unquotedCitations} checked by line numbers only`] : []),
    ...(tally.hasReadHistory ? [] : [UNREAD_NOTE]),
  ]

  return [`${who}: ${summary(tally)}`, ...notes].join(' · ')
}

function summary(tally: Tally): string {
  const checked = listed([
    ...(tally.citations > 0 ? [references(tally.citations)] : []),
    ...(tally.names > 0 ? [namesFromCode(tally.names)] : []),
    ...(tally.uses > 0 ? [useClaims(tally.uses)] : []),
    ...(tally.claims > 0 ? [commandClaims(tally.claims)] : []),
  ])
  const who = tally.isSubagent ? 'the subagent' : 'Claude'
  const failed = tally.failedCitations + tally.failedClaims + tally.failedNames + tally.failedUses

  if (checked === '') return 'nothing to check'
  if (tally.outcome === 'held-up') return `checked ${checked}, all correct`
  if (tally.outcome === 'sent-back') return `checked ${checked}, asked ${who} to fix ${failed}`

  return `checked ${checked}, shown with ${failed} still wrong`
}

export const UNREAD_NOTE = 'could not read the conversation, so only the file references themselves were checked'

export function listed(parts: readonly string[]): string {
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
}

export function useClaims(count: number): string {
  return count === 1 ? '1 claim about where code is used' : `${count} claims about where code is used`
}

export function namesFromCode(count: number): string {
  return count === 1 ? '1 name from the code' : `${count} names from the code`
}

export function references(count: number): string {
  return `${count} file ${count === 1 ? 'reference' : 'references'}`
}

export function commandClaims(count: number): string {
  return count === 1 ? '1 claim about a command' : `${count} claims about commands`
}
