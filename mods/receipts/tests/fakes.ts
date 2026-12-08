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

export const ORDERS = '/repo/app/src/order.service.ts'
export const ORDER_SERVICE = [
  'export class OrderService {',
  '  async enforce(order) {',
  '    const limit = limitFor(order)',
  '    if (order.amount > limit) {',
  "      throw new Error('over limit')",
  '    }',
  '    return this.recordOrder(order)',
  '  }',
  '',
  '  private recordOrder(order) {',
  '    audit(order.id)',
  '    return true',
  '  }',
  '}',
  '',
  'export const limitFor = (order) => {',
  '  return LIMITS[order.tier]',
  '}',
  '',
].join('\n')

export const JOBS = '/repo/app/src/jobs.ts'
export const NIGHTLY_JOB = [
  "import { OrderService } from './order.service'",
  '',
  'export function nightly(orders) {',
  '  const service = new OrderService()',
  '  return orders.map(order => service.enforce(order))',
  '}',
  '',
].join('\n')

export type Fakes = {
  history?: SessionMessage[] | 'unreadable'
  files?: Record<string, string>
  statuses?: (string | undefined)[]
  isRepository?: boolean
  commands?: string[]
}

const REPOSITORY = '/repo/'

export function fakeDisk(
  on: On,
  { history = [read(SCREENING), read(CACHE)], files = {}, statuses = [], isRepository = true, commands = [] }: Fakes = {},
) {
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
    commands.push(command)
    if (!isRepository) return { value: ran(128, '') }
    if (command === 'git rev-parse --show-toplevel') return { value: ran(0, '/repo\n') }
    if (command === 'git ls-files') return { value: ran(0, `${TRACKED.join('\n')}\n`) }
    if (command.startsWith('git grep ')) return { value: searched(disk, e.argv) }
    return { value: ran(1, '') }
  })
  on('classic.Stop', () => ({}))
  on('classic.SubagentStop', () => ({}))
}

function searched(disk: Record<string, string>, argv: readonly string[]): ProcessRunResult {
  const words = argv.flatMap((flag, index) => (flag === '-e' ? [argv[index + 1] ?? ''] : []))
  const hits = Object.entries(disk)
    .filter(([path]) => path.startsWith(REPOSITORY))
    .flatMap(([path, text]) =>
      text.split('\n').flatMap((line, index) => {
        const hasWord = words.some(word => new RegExp(`(?<!\\w)${word.replace(/[$]/g, '\\$&')}(?!\\w)`).test(line))
        return hasWord ? [`${path.slice(REPOSITORY.length)}\0${index + 1}\0${line}`] : []
      }),
    )

  return hits.length === 0 ? ran(1, '') : ran(0, `${hits.join('\n')}\n`)
}

export function ran(exitCode: number, stdout: string): ProcessRunResult {
  return { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
}

export function read(path: string, text = FILES[path] ?? ''): SessionMessage {
  const numbered = text.split('\n').map((line, index) => `${index + 1}\t${line}`)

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
