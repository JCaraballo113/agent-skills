import type { EngineInterface, Register } from 'claude-code'
import { checkReceipts, describeFailures, findReceipts, type ReadCandidates } from './receipts'

const MAX_BLOCKS_IN_A_ROW = 3
const MAX_SUFFIX_MATCHES = 5

const blocksInARow = new Map<string, number>()

export const register: Register = on => {
  on('classic.Stop', async ($, e, next) => {
    const reason = await verdict($, e.session_id, e.cwd, e.last_assistant_message)
    const result = await next(e)
    return reason === undefined ? result : { ...result, block: joinBlocks(result.block, reason) }
  }).catch(($, e, next) => next(e))

  on('classic.SubagentStop', async ($, e, next) => {
    const reason = await verdict($, e.agent_id, e.cwd, e.last_assistant_message)
    const result = await next(e)
    return reason === undefined ? result : { ...result, block: joinBlocks(result.block, reason) }
  }).catch(($, e, next) => next(e))
}

async function verdict(
  $: EngineInterface,
  loop: string,
  cwd: string,
  message: string | undefined,
): Promise<string | undefined> {
  const receipts = findReceipts(message ?? '')
  if (receipts.length === 0) return undefined

  const failures = await checkReceipts(receipts, candidateReader($, cwd))
  if (failures.length === 0) {
    blocksInARow.delete(loop)
    return undefined
  }

  const blocks = (blocksInARow.get(loop) ?? 0) + 1
  if (blocks > MAX_BLOCKS_IN_A_ROW) {
    blocksInARow.delete(loop)
    $.ui.toast(`receipts: ${failures.length} citations still don't match after ${MAX_BLOCKS_IN_A_ROW} tries.`)
    return undefined
  }

  blocksInARow.set(loop, blocks)
  return describeFailures(failures, receipts.length)
}

function joinBlocks(existing: string | undefined, added: string): string {
  return existing === undefined ? added : `${existing}\n\n${added}`
}

function candidateReader($: EngineInterface, cwd: string): ReadCandidates {
  let trackedFiles: Promise<{ root: string; files: readonly string[] } | undefined> | undefined

  const readText = async (path: string): Promise<string | undefined> => {
    try {
      return await $.fs.read(path)
    } catch {
      return undefined
    }
  }

  const tracked = () => {
    trackedFiles ??= listTrackedFiles($, cwd)
    return trackedFiles
  }

  return async path => {
    const relative = path.replace(/^\.\//, '')
    if (relative.startsWith('/')) return present([await readText(relative)])

    const direct = await readText(`${cwd}/${relative}`)
    if (direct !== undefined) return [direct]

    const repo = await tracked()
    if (repo === undefined) return []

    const matches = repo.files
      .filter(file => file === relative || file.endsWith(`/${relative}`))
      .slice(0, MAX_SUFFIX_MATCHES)

    return present(await Promise.all(matches.map(file => readText(`${repo.root}/${file}`))))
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
