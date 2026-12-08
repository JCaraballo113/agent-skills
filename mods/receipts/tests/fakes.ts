import type { On, ProcessRunResult, SessionMessage } from 'claude-code'

export const CWD = '/repo/app'
export const FILES: Record<string, string> = {
  '/repo/app/src/screening.ts': [
    'export function screen(wallet) {',
    '  const chain = CHAINS.get(wallet.chainId)',
    '  if (!chain) {',
    "    record('unsupported_chain')",
    '    return null',
    '  }',
    '  return check(wallet, chain)',
    '}',
    '',
  ].join('\n'),
  '/repo/packages/core/src/cache.ts': 'export const TTL_MS = 30_000\n',
}
export const TRACKED = ['app/src/screening.ts', 'packages/core/src/cache.ts']
export const SCREENING = '/repo/app/src/screening.ts'
export const CACHE = '/repo/packages/core/src/cache.ts'
export const REVIEW = '/repo/app/review.md'

export type Fakes = {
  history?: SessionMessage[] | 'unreadable'
  files?: Record<string, string>
  statuses?: (string | undefined)[]
}

export function fakeDisk(on: On, { history = [read(SCREENING), read(CACHE)], files = {}, statuses = [] }: Fakes = {}) {
  const disk = { ...FILES, ...files }

  on('ui.status', (_, e) => {
    statuses.push(e.text)
    return { value: undefined }
  })

  on('fs.read', (_, e) => {
    const text = disk[e.path]
    return text === undefined ? { deny: `ENOENT: ${e.path}` } : { value: text }
  })
  on('session.messages', (_, e) => {
    if (history === 'unreadable') return { value: { deny: 'no transcript' } }
    return { value: e.after === undefined ? history : [] }
  })
  on('process.run', (_, e) => {
    const command = e.argv.join(' ')
    if (command === 'git rev-parse --show-toplevel') return { value: ran(0, '/repo\n') }
    if (command === 'git ls-files') return { value: ran(0, `${TRACKED.join('\n')}\n`) }
    return { value: ran(1, '') }
  })
  on('classic.Stop', () => ({}))
  on('classic.SubagentStop', () => ({}))
}

export function ran(exitCode: number, stdout: string): ProcessRunResult {
  return { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
}

export function read(path: string): SessionMessage {
  const numbered = (FILES[path] ?? '').split('\n').map((line, index) => `${index + 1}\t${line}`)

  return used('Read', { file_path: path }, numbered.join('\n'))
}

export function used(tool: string, input: Record<string, unknown>, text: string, isError = false): SessionMessage {
  const id = `${tool}-${JSON.stringify(input).length}-${text.length}`
  const outcome = isError ? { isError: true as const } : {}

  return { role: 'assistant', text: '', uuid: id, toolUses: [{ tool_use_id: id, tool, input, text, ...outcome }] }
}

export function ranCommand(command: string, output: string, isError = false): SessionMessage {
  return used('Bash', { command }, output, isError)
}

export function stop(message: string) {
  return { last_assistant_message: message, stop_hook_active: false, cwd: CWD, session_id: 's1' }
}
