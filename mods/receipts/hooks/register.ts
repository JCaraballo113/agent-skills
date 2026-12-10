import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionMessage, ToolUseSummary } from 'claude-code'
import type { Ledger } from '../types'
import { drawBand, drawLedger, type Table } from './draw'
import { buildLedger, failedEntries, type SentBack } from './ledger'
import { checkNames, describeNameFailures, scanNames, uniqueNames, type FindHits, type Hit, type Name, type ReadLines } from './names'
import {
  checkReceipts,
  describeFailures,
  DOCUMENT,
  findReceipts,
  provesQuote,
  scanReceipts,
  uniqueReceipts,
  type ReadCandidates,
  type Receipt,
} from './receipts'
import { checkRunClaims, describeRunFailures, emptyRunLog, findRunClaims, noteRun, type RunLog } from './runs'
import { emptySeen, noteText, wasOpened, type Seen } from './seen'
import { describeTally, type Tally } from './tally'
import { checkUseClaims, describeUseFailures, scanUseClaims, uniqueUseClaims, type UseClaim } from './uses'

const MAX_BLOCKS_IN_A_ROW = 3
const MAX_SUFFIX_MATCHES = 5
const HISTORY_PAGE = 4096
const RELAYING_TOOLS = new Set(['Agent', 'Task'])
const PLUGIN = 'receipts'
const PANE = 'receipts-ledger'
const PANE_TITLE = 'Receipts'
const SEARCH_FLAGS = ['-nIwFz', '--no-color', '--untracked', '--full-name']
const NO_MATCH = 1

const latestLedger = atom({ plugin: 'receipts', key: 'ledger' } as const, null, { shape: 'ledger-3' })
const isLedgerOpen = atom({ plugin: 'receipts', key: 'isLedgerOpen' } as const, false)

type Loop = {
  blocksInARow: number
  seen: Seen
  runs: RunLog
  cursor: string | undefined
  hasReadHistory: boolean
  isHistoryWhole: boolean
  relayedToolUses: Set<string>
  written: Map<string, Written>
  sentBack: SentBack
}

type Written = {
  isWholeFile: boolean
  edits: string[]
}

type WrittenDocument = {
  name: string
  text: string
  isOwnLine: (line: number) => boolean
}

type Repository = {
  root: string
  files: readonly string[]
}

type FindRepository = () => Promise<Repository | undefined>

const loops = new Map<string, Loop>()

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await quietly(async () => {
      await $.command.register({ name: PLUGIN, description: 'Show what Receipts checked in the last message' })
      const isUp = (await $.ui.panes()).some(pane => pane.id === PANE)
      await update($, isLedgerOpen, () => isUp)
    })

    return next(e)
  })

  on('command.run', { command: PLUGIN }, async $ => {
    const isPlaced = await openLedger($)

    return { text: isPlaced ? 'Receipts details opened.' : 'The Receipts details will show once there is room for them.' }
  })

  on('ui.close', async ($, e, next) => {
    const result = await next(e)
    if (e.id === PANE) await quietly(() => update($, isLedgerOpen, () => false))

    return result
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const ledger = await read($, latestLedger)
    if (ledger === null || e.props.hasSurvey) return next(e)

    return drawBand(tableFor(e.surface, $.ui.resolve(e)), ledger, await read($, isLedgerOpen), () => toggleLedger($))
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    return drawLedger(tableFor(e.surface, $.ui.resolve(e)), await read($, latestLedger), e.props.bodyColumns)
  })

  on('classic.Stop', async ($, e, next) => {
    const { reason, tally, ledger } = await verdict($, e.session_id, undefined, e.cwd, e.last_assistant_message)
    $.ui.status(describeTally(tally))
    await show($, ledger)
    const result = await next(e)
    return reason === undefined ? result : { ...result, block: joinBlocks(result.block, reason) }
  }).catch(($, e, next) => next(e))

  on('classic.SubagentStop', async ($, e, next) => {
    const { reason, tally, ledger } = await verdict($, e.agent_id, e.agent_id, e.cwd, e.last_assistant_message)
    if (reason === undefined) loops.delete(e.agent_id)
    if (tally.outcome !== 'held-up') {
      $.ui.status(describeTally(tally))
      await show($, ledger)
    }
    const result = await next(e)
    return reason === undefined ? result : { ...result, block: joinBlocks(result.block, reason) }
  }).catch(($, e, next) => next(e))
}

async function verdict(
  $: EngineInterface,
  loopKey: string,
  agentId: string | undefined,
  cwd: string,
  message: string | undefined,
): Promise<{ reason: string | undefined; tally: Tally; ledger: Ledger }> {
  const loop = loops.get(loopKey) ?? newLoop()
  loops.set(loopKey, loop)

  const isCaughtUp = await catchUp($, loop, agentId)
  const text = message ?? ''
  const canSeeHistory = isCaughtUp && loop.isHistoryWhole
  const documents = await writtenDocuments($, loop)
  const repository = repositoryAt($, cwd)
  const found = [...findReceipts(text), ...documents.flatMap(writtenReceipts)]
  const { citations: receipts, failures } = await checkReceipts(
    found,
    candidateReader($, cwd, repository),
    canSeeHistory ? (path, lines) => wasOpened(loop.seen, path, lines) : undefined,
  )
  const claims = canSeeHistory ? findRunClaims(text, loop.runs) : []
  const runFailures = checkRunClaims(claims, loop.runs, text)
  const names = canSeeHistory ? uniqueNames([...scanNames(text), ...documents.flatMap(writtenNames)]) : []
  const useClaims = canSeeHistory ? uniqueUseClaims([...scanUseClaims(text), ...documents.flatMap(writtenUseClaims)]) : []
  const search = searchOnce(hitFinder($, repository), [...names, ...useClaims].map(({ name }) => name))
  const wasSeen = (path: string, lines: readonly string[]) => wasOpened(loop.seen, path, lines)
  const { named, failures: nameFailures } = await checkNames(names, search, lineReader($, repository), wasSeen)
  const { claims: uses, failures: useFailures } = await checkUseClaims(useClaims, search, wasSeen)
  const failed = failures.length + runFailures.length + nameFailures.length + useFailures.length
  const checked = { receipts, failures, claims, runFailures, runs: loop.runs, named, nameFailures, uses, useFailures }
  const standing = { isSubagent: agentId !== undefined, hasReadHistory: canSeeHistory, maxSendBacks: MAX_BLOCKS_IN_A_ROW }
  const counts = {
    citations: receipts.length,
    unquotedCitations: receipts.filter(receipt => !provesQuote(receipt)).length,
    failedCitations: failures.length,
    claims: claims.length,
    failedClaims: runFailures.length,
    names: named.length,
    failedNames: nameFailures.length,
    uses: uses.length,
    failedUses: useFailures.length,
    hasReadHistory: canSeeHistory,
    isSubagent: agentId !== undefined,
  }

  if (failed === 0) {
    const ledger = buildLedger(checked, loop.sentBack, { ...standing, outcome: 'held-up', sendBacks: loop.blocksInARow })
    if (receipts.length + claims.length + named.length + uses.length > 0) endStreak(loop)

    return { reason: undefined, tally: { ...counts, outcome: 'held-up' }, ledger }
  }

  loop.blocksInARow += 1
  if (loop.blocksInARow > MAX_BLOCKS_IN_A_ROW) {
    const ledger = buildLedger(checked, loop.sentBack, { ...standing, outcome: 'let-through', sendBacks: MAX_BLOCKS_IN_A_ROW })
    endStreak(loop)
    loop.written.clear()
    $.ui.toast(`Receipts: ${failed} still wrong after asking ${MAX_BLOCKS_IN_A_ROW} times. The message is shown as it is.`)

    return { reason: undefined, tally: { ...counts, outcome: 'let-through' }, ledger }
  }

  const ledger = buildLedger(checked, loop.sentBack, { ...standing, outcome: 'sent-back', sendBacks: loop.blocksInARow })
  for (const [key, entry] of failedEntries(checked)) loop.sentBack.set(key, entry)

  const reason = [
    ...(failures.length > 0 ? [describeFailures(failures, receipts.length)] : []),
    ...(nameFailures.length > 0 ? [describeNameFailures(nameFailures)] : []),
    ...(useFailures.length > 0 ? [describeUseFailures(useFailures)] : []),
    ...(runFailures.length > 0 ? [describeRunFailures(runFailures)] : []),
  ].join('\n\n')

  return { reason, tally: { ...counts, outcome: 'sent-back' }, ledger }
}

function endStreak(loop: Loop): void {
  loop.blocksInARow = 0
  loop.sentBack.clear()
}

function tableFor(surface: string, table: Table): Table {
  const { Box, Text, Button } = table

  return surface === 'terminal' ? { Box, Text, Button } : table
}

async function show($: EngineInterface, ledger: Ledger): Promise<void> {
  await quietly(() => update($, latestLedger, () => ledger))
}

async function openLedger($: EngineInterface): Promise<boolean> {
  const opened = await $.ui.open({ id: PANE, title: PANE_TITLE })
  await quietly(() => update($, isLedgerOpen, () => true))

  return opened.isPlaced
}

async function toggleLedger($: EngineInterface): Promise<void> {
  const isUp = (await $.ui.panes()).some(pane => pane.id === PANE)

  if (!isUp) {
    await openLedger($)
    return
  }

  await $.ui.close({ id: PANE })
  await quietly(() => update($, isLedgerOpen, () => false))
}

async function quietly(work: () => Promise<unknown>): Promise<void> {
  try {
    await work()
  } catch {
    return
  }
}

function newLoop(): Loop {
  return {
    blocksInARow: 0,
    seen: emptySeen(),
    runs: emptyRunLog(),
    cursor: undefined,
    hasReadHistory: false,
    isHistoryWhole: true,
    relayedToolUses: new Set(),
    written: new Map(),
    sentBack: new Map(),
  }
}

async function catchUp($: EngineInterface, loop: Loop, agentId: string | undefined): Promise<boolean> {
  try {
    for (;;) {
      const cursorBefore = loop.cursor
      const rows = await readRows($, agentId, cursorBefore)

      if (rows === undefined) {
        if (cursorBefore === undefined) return false
        loop.cursor = undefined
        continue
      }

      if (!loop.hasReadHistory && rows.length >= HISTORY_PAGE) loop.isHistoryWhole = false
      loop.hasReadHistory = true

      for (const row of rows) noteRow(loop, row)
      loop.cursor = rows.at(-1)?.uuid ?? cursorBefore

      const hasMore = cursorBefore !== undefined && rows.length >= HISTORY_PAGE && loop.cursor !== cursorBefore
      if (!hasMore) return true
    }
  } catch {
    return false
  }
}

async function readRows(
  $: EngineInterface,
  agentId: string | undefined,
  cursor: string | undefined,
): Promise<SessionMessage[] | undefined> {
  const range = cursor === undefined ? { last: HISTORY_PAGE } : { after: cursor }
  const rows = await $.session.messages(agentId === undefined ? range : { ...range, agentId })

  return Array.isArray(rows) ? rows : undefined
}

function noteRow(loop: Loop, row: SessionMessage): void {
  if (row.role === 'user') noteText(loop.seen, row.text)

  for (const result of row.toolResults ?? []) {
    if (!loop.relayedToolUses.has(result.tool_use_id)) noteText(loop.seen, result.text)
  }

  for (const use of row.toolUses) noteToolUse(loop, use)
}

function noteToolUse(loop: Loop, use: ToolUseSummary): void {
  noteRun(loop.runs, use)

  if (RELAYING_TOOLS.has(use.tool)) {
    loop.relayedToolUses.add(use.tool_use_id)
    return
  }

  for (const value of Object.values(use.input)) {
    if (typeof value === 'string') noteText(loop.seen, value)
  }
  if (use.text !== undefined) noteText(loop.seen, use.text)

  const path = use.input.file_path
  if (typeof path !== 'string' || !DOCUMENT.test(path)) return

  const written = loop.written.get(path) ?? { isWholeFile: false, edits: [] }
  loop.written.set(path, written)

  if (typeof use.input.content === 'string') written.isWholeFile = true
  if (typeof use.input.new_string === 'string' && use.input.new_string !== '') written.edits.push(use.input.new_string)
}

async function writtenDocuments($: EngineInterface, loop: Loop): Promise<WrittenDocument[]> {
  const perFile = await Promise.all(
    [...loop.written].map(async ([path, written]) => {
      const text = await readText($, path)
      if (text === undefined) {
        loop.written.delete(path)
        return []
      }

      const name = path.split('/').at(-1) ?? path
      const isOwnLine = written.isWholeFile ? () => true : ownLines(text, written.edits)

      return [{ name, text, isOwnLine }]
    }),
  )

  return perFile.flat()
}

function writtenReceipts({ name, text, isOwnLine }: WrittenDocument): Receipt[] {
  return uniqueReceipts(scanReceipts(text).filter(receipt => isOwnLine(receipt.foundAtLine))).map(receipt => ({
    ...receipt,
    writtenIn: name,
  }))
}

function writtenUseClaims({ name, text, isOwnLine }: WrittenDocument): UseClaim[] {
  return scanUseClaims(text)
    .filter(found => isOwnLine(found.foundAtLine))
    .map(found => ({ ...found, writtenIn: name }))
}

function searchOnce(findHits: FindHits, names: readonly string[]): FindHits {
  let found: ReturnType<FindHits> | undefined

  return () => {
    found ??= findHits([...new Set(names)])
    return found
  }
}

function writtenNames({ name, text, isOwnLine }: WrittenDocument): Name[] {
  return scanNames(text)
    .filter(found => isOwnLine(found.foundAtLine))
    .map(found => ({ ...found, writtenIn: name }))
}

function ownLines(text: string, edits: readonly string[]): (line: number) => boolean {
  const owned = new Set<number>()
  const lineAt = (offset: number) => text.slice(0, offset).split('\n').length

  for (const edit of edits) {
    for (let at = text.indexOf(edit); at !== -1; at = text.indexOf(edit, at + 1)) {
      const last = lineAt(at + edit.length - 1)
      for (let line = lineAt(at); line <= last; line++) owned.add(line)
    }
  }

  return line => owned.has(line)
}

async function readText($: EngineInterface, path: string): Promise<string | undefined> {
  try {
    return await $.fs.read(path)
  } catch {
    return undefined
  }
}

function joinBlocks(existing: string | undefined, added: string): string {
  return existing === undefined ? added : `${existing}\n\n${added}`
}

function repositoryAt($: EngineInterface, cwd: string): FindRepository {
  let found: Promise<Repository | undefined> | undefined

  return () => {
    found ??= listTrackedFiles($, cwd)
    return found
  }
}

function hitFinder($: EngineInterface, repository: FindRepository): FindHits {
  return async names => {
    const repo = await repository()
    if (repo === undefined) return undefined

    try {
      const words = names.flatMap(name => ['-e', name])
      const searched = await $.process.run(['git', 'grep', ...SEARCH_FLAGS, ...words], { cwd: repo.root })
      if (searched.exitCode === NO_MATCH) return []
      if (searched.exitCode !== 0 || searched.isStdoutTruncated) return undefined

      return searched.stdout.split('\n').flatMap(hitOf)
    } catch {
      return undefined
    }
  }
}

function hitOf(row: string): Hit[] {
  const [path, line, ...text] = row.split('\0')
  if (path === undefined || line === undefined || text.length === 0) return []

  return [{ path, line: Number(line), text: text.join('\0').replace(/\r$/, '') }]
}

function lineReader($: EngineInterface, repository: FindRepository): ReadLines {
  return async path => {
    const repo = await repository()
    const text = repo === undefined ? undefined : await readText($, `${repo.root}/${path}`)

    return text?.split('\n')
  }
}

function candidateReader($: EngineInterface, cwd: string, tracked: FindRepository): ReadCandidates {
  return async path => {
    const relative = path.replace(/^\.\//, '')
    if (relative.startsWith('/')) return present([await readText($, relative)])

    const direct = await readText($, `${cwd}/${relative}`)
    if (direct !== undefined) return [direct]

    const repo = await tracked()
    if (repo === undefined) return []

    const matches = repo.files
      .filter(file => file === relative || file.endsWith(`/${relative}`))
      .slice(0, MAX_SUFFIX_MATCHES)

    return present(await Promise.all(matches.map(file => readText($, `${repo.root}/${file}`))))
  }
}

async function listTrackedFiles($: EngineInterface, cwd: string): Promise<Repository | undefined> {
  try {
    const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd })
    if (top.exitCode !== 0) return undefined

    const root = top.stdout.trim()
    const listed = await $.process.run(['git', 'ls-files'], { cwd: root })
    if (listed.exitCode !== 0) return undefined

    return { root, files: listed.stdout.split('\n').filter(file => file !== '') }
  } catch {
    return undefined
  }
}

function present(texts: readonly (string | undefined)[]): string[] {
  return texts.filter((text): text is string => text !== undefined)
}
