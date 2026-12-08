import type { On, ProcessRunResult } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'
import { findReceipts } from '../hooks/receipts'

const CWD = '/repo/app'
const FILES: Record<string, string> = {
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
const TRACKED = ['app/src/screening.ts', 'packages/core/src/cache.ts']

function fakeDisk(on: On) {
  on('fs.read', (_, e) => {
    const text = FILES[e.path]
    return text === undefined ? { deny: `ENOENT: ${e.path}` } : { value: text }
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

function ran(exitCode: number, stdout: string): ProcessRunResult {
  return { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
}

function stop(message: string) {
  return { last_assistant_message: message, stop_hook_active: false, cwd: CWD, session_id: 's1' }
}

describe('finding citations', () => {
  test('reads locations, ranges, quotes and link targets', () => {
    const found = findReceipts(
      'See `src/a.ts:12` `const b = 2`, `src/c.ts:3-9` and [c](src/d.tsx:40:7).',
    )

    expect(found.map(({ path, start, end, quote }) => ({ path, start, end, quote }))).toEqual([
      { path: 'src/a.ts', start: 12, end: 12, quote: 'const b = 2' },
      { path: 'src/c.ts', start: 3, end: 9, quote: undefined },
      { path: 'src/d.tsx', start: 40, end: 40, quote: undefined },
    ])
  })

  test('leaves out hosts, URLs, times and fenced code', () => {
    const found = findReceipts(
      [
        'Runs on `localhost:3000` and `api.example.com:443`, see [docs](https://x.dev/a.ts:3), at `12:30`.',
        '```',
        'at handler (src/server.ts:88)',
        '`src/server.ts:88`',
        '```',
      ].join('\n'),
    )

    expect(found).toEqual([])
  })

  test('two locations side by side are two citations, not a quote', () => {
    const found = findReceipts('`src/a.ts:1` `src/b.ts:2`')

    expect(found.map(receipt => receipt.quote)).toEqual([undefined, undefined])
    expect(found).toHaveLength(2)
  })
})

describe('checking a stop', () => {
  test('a message whose citations all match finishes', async ($, on) => {
    fakeDisk(on)

    const result = await $.classic.Stop(
      stop('The chain lookup is at `src/screening.ts:2` `const chain = CHAINS.get(wallet.chainId)`, see [it](src/screening.ts:3-6).'),
    )

    expect(result.block).toBeUndefined()
  })

  test('a message with no citations is left alone', async ($, on) => {
    fakeDisk(on)

    const result = await $.classic.Stop(stop('Done. Nothing to cite here.'))

    expect(result.block).toBeUndefined()
  })

  test('a quote on the wrong line is sent back with the right line', async ($, on) => {
    fakeDisk(on)

    const result = await $.classic.Stop(stop("See `src/screening.ts:7` `record('unsupported_chain')`."))

    expect(result.block).toContain('1 of 1 citations')
    expect(result.block).toContain('at line 4, not 7')
  })

  test('a quote that is nowhere in the file is sent back', async ($, on) => {
    fakeDisk(on)

    const result = await $.classic.Stop(stop('See `src/screening.ts:2` `logger.warn(chain)`.'))

    expect(result.block).toContain('the quoted text is not in the file')
  })

  test('a line past the end of the file is sent back', async ($, on) => {
    fakeDisk(on)

    const result = await $.classic.Stop(stop('See [screen](src/screening.ts:120).'))

    expect(result.block).toContain('the file has 8 lines')
  })

  test('a file that does not exist is sent back', async ($, on) => {
    fakeDisk(on)

    const result = await $.classic.Stop(stop('See `src/ghost.ts:3`.'))

    expect(result.block).toContain('no file at this path')
  })

  test('a path written from deeper in the repo is found through git', async ($, on) => {
    fakeDisk(on)

    const result = await $.classic.Stop(stop('The cache keeps verdicts for `core/src/cache.ts:1` `TTL_MS = 30_000`.'))

    expect(result.block).toBeUndefined()
  })

  test('a quote cut with an ellipsis matches its parts in order', async ($, on) => {
    fakeDisk(on)

    const result = await $.classic.Stop(stop('`src/screening.ts:3-5` `if (!chain) { … return null`'))

    expect(result.block).toBeUndefined()
  })

  test('a subagent report with a bad citation is sent back to the subagent', async ($, on) => {
    fakeDisk(on)

    const result = await $.classic.SubagentStop({
      ...stop('Found it at `src/screening.ts:1` `return check(wallet, chain)`.'),
      agent_id: 'a1',
      agent_type: 'general-purpose',
      agent_transcript_path: '/tmp/a1.jsonl',
    })

    expect(result.block).toContain('at line 7, not 1')
  })

  test('after three blocks in a row the message goes through', async ($, on) => {
    fakeDisk(on)
    const message = stop('See `src/ghost.ts:3`.')

    const results = []
    for (let attempt = 0; attempt < 4; attempt++) results.push(await $.classic.Stop({ ...message, session_id: 'retry' }))

    expect(results.map(result => result.block === undefined)).toEqual([false, false, false, true])
  })
})
