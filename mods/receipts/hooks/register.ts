import type { EngineInterface, Register, SessionMessage, ToolUseSummary } from 'claude-code'
import {
  checkReceipts,
  describeFailures,
  DOCUMENT,
  findReceipts,
  scanReceipts,
  uniqueReceipts,
  type ReadCandidates,
  type Receipt,
} from './receipts'
import { checkRunClaims, describeRunFailures, emptyRunLog, findRunClaims, noteRun, type RunLog } from './runs'
import { emptySeen, noteText, type Seen } from './seen'
import { describeTally, type Tally } from './tally'

const MAX_BLOCKS_IN_A_ROW = 3
const MAX_SUFFIX_MATCHES = 5
const HISTORY_PAGE = 4096
const RELAYING_TOOLS = new Set(['Agent', 'Task'])

type Loop = {
  blocksInARow: number
  seen: Seen
  runs: RunLog
  cursor: string | undefined
  hasReadHistory: boolean
  isHistoryWhole: boolean
  relayedToolUses: Set<string>
  written: Map<string, Written>
}

type Written = {
  isWholeFile: boolean
  edits: string[]
}

const loops = new Map<string, Loop>()

export const register: Register = on => {
  on('classic.Stop', async ($, e, next) => {
    const { reason, tally } = await verdict($, e.session_id, undefined, e.cwd, e.last_assistant_message)
    $.ui.status(describeTally(tally))
    const result = await next(e)
    return reason === undefined ? result : { ...result, block: joinBlocks(result.block, reason) }
  }).catch(($, e, next) => next(e))

  on('classic.SubagentStop', async ($, e, next) => {
    const { reason, tally } = await verdict($, e.agent_id, e.agent_id, e.cwd, e.last_assistant_message)
    if (reason === undefined) loops.delete(e.agent_id)
    if (tally.outcome !== 'held-up') $.ui.status(describeTally(tally))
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
): Promise<{ reason: string | undefined; tally: Tally }> {
  const loop = loops.get(loopKey) ?? newLoop()
  loops.set(loopKey, loop)

  const isCaughtUp = await catchUp($, loop, agentId)
  const text = message ?? ''
  const canSeeHistory = isCaughtUp && loop.isHistoryWhole
  const receipts = [...findReceipts(text), ...(await writtenReceipts($, loop))]
  const failures = await checkReceipts(receipts, candidateReader($, cwd), canSeeHistory ? loop.seen : undefined)
  const claims = canSeeHistory ? findRunClaims(text) : []
  const runFailures = checkRunClaims(claims, loop.runs, text)
  const failed = failures.length + runFailures.length
  const counts = {
    citations: receipts.length,
    unquotedCitations: receipts.filter(receipt => receipt.quote === undefined).length,
    failedCitations: failures.length,
    claims: claims.length,
    failedClaims: runFailures.length,
    hasReadHistory: canSeeHistory,
    isSubagent: agentId !== undefined,
  }

  if (failed === 0) {
    if (receipts.length + claims.length > 0) loop.blocksInARow = 0
    return { reason: undefined, tally: { ...counts, outcome: 'held-up' } }
  }

  loop.blocksInARow += 1
  if (loop.blocksInARow > MAX_BLOCKS_IN_A_ROW) {
    loop.blocksInARow = 0
    loop.written.clear()
    $.ui.toast(`receipts: ${failed} claims still don't hold up after ${MAX_BLOCKS_IN_A_ROW} tries.`)
    return { reason: undefined, tally: { ...counts, outcome: 'let-through' } }
  }

  const reason = [
    ...(failures.length > 0 ? [describeFailures(failures, receipts.length)] : []),
    ...(runFailures.length > 0 ? [describeRunFailures(runFailures)] : []),
  ].join('\n\n')

  return { reason, tally: { ...counts, outcome: 'sent-back' } }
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

async function writtenReceipts($: EngineInterface, loop: Loop): Promise<Receipt[]> {
  const perFile = await Promise.all(
    [...loop.written].map(async ([path, written]) => {
      const text = await readText($, path)
      if (text === undefined) {
        loop.written.delete(path)
        return []
      }

      const name = path.split('/').at(-1) ?? path
      const isOwnLine = written.isWholeFile ? () => true : ownLines(text, written.edits)

      return uniqueReceipts(scanReceipts(text).filter(receipt => isOwnLine(receipt.foundAtLine))).map(receipt => ({
        ...receipt,
        writtenIn: name,
      }))
    }),
  )

  return perFile.flat()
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

function candidateReader($: EngineInterface, cwd: string): ReadCandidates {
  let trackedFiles: Promise<{ root: string; files: readonly string[] } | undefined> | undefined

  const tracked = () => {
    trackedFiles ??= listTrackedFiles($, cwd)
    return trackedFiles
  }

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

async function listTrackedFiles(
  $: EngineInterface,
  cwd: string,
): Promise<{ root: string; files: readonly string[] } | undefined> {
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
