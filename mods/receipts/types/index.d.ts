export type Outcome = 'held-up' | 'sent-back' | 'let-through'

export type Mark = 'holds' | 'wrong' | 'unopened' | 'unquoted' | 'fixed'

export type EntryKind = 'reference' | 'command' | 'name' | 'use'

export type Entry = {
  mark: Mark
  kind: EntryKind
  claim: string
  lines?: string
  struckLines?: string
  code?: string
  output?: string
  problem?: string
  writtenIn?: string
}

export type Ledger = {
  outcome: Outcome
  isSubagent: boolean
  hasReadHistory: boolean
  sendBacks: number
  maxSendBacks: number
  citations: number
  runClaims: number
  names: number
  useClaims: number
  wrong: Entry[]
  fixed: Entry[]
  unquoted: Entry[]
  held: Entry[]
}

declare module 'claude-code' {
  interface PluginState {
    receipts: { ledger: Shaped<Ledger | null>; isLedgerOpen: boolean }
  }
}
