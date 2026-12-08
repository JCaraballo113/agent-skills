import type { On, ProcessRunResult, SessionMessage } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'
import { findReceipts } from '../hooks/receipts'
import { findRunClaims } from '../hooks/runs'
import { emptySeen, noteText, wasOpened } from '../hooks/seen'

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
const SCREENING = '/repo/app/src/screening.ts'
const CACHE = '/repo/packages/core/src/cache.ts'
const REVIEW = '/repo/app/review.md'

type Fakes = {
  history?: SessionMessage[] | 'unreadable'
  files?: Record<string, string>
  statuses?: (string | undefined)[]
}

function fakeDisk(on: On, { history = [read(SCREENING), read(CACHE)], files = {}, statuses = [] }: Fakes = {}) {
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

function ran(exitCode: number, stdout: string): ProcessRunResult {
  return { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
}

function read(path: string): SessionMessage {
  const numbered = (FILES[path] ?? '').split('\n').map((line, index) => `${index + 1}\t${line}`)

  return used('Read', { file_path: path }, numbered.join('\n'))
}

function used(tool: string, input: Record<string, unknown>, text: string, isError = false): SessionMessage {
  const id = `${tool}-${JSON.stringify(input).length}-${text.length}`
  const outcome = isError ? { isError: true as const } : {}

  return { role: 'assistant', text: '', uuid: id, toolUses: [{ tool_use_id: id, tool, input, text, ...outcome }] }
}

function ranCommand(command: string, output: string, isError = false): SessionMessage {
  return used('Bash', { command }, output, isError)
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

describe('what a loop has seen', () => {
  test('counts lines read with numbers, from a search, and from a diff', () => {
    const seen = emptySeen()
    noteText(seen, ['src/screening.ts', '    2\t  const chain = CHAINS.get(wallet.chainId)'].join('\n'))
    noteText(seen, "src/screening.ts:4:    record('unsupported_chain')")
    noteText(seen, '+  return check(wallet, chain)')

    expect(wasOpened(seen, 'src/screening.ts', ['  const chain = CHAINS.get(wallet.chainId)'])).toBe(true)
    expect(wasOpened(seen, 'src/screening.ts', ["    record('unsupported_chain')"])).toBe(true)
    expect(wasOpened(seen, 'src/screening.ts', ['  return check(wallet, chain)'])).toBe(true)
  })

  test('does not count lines it never showed, or a file it never named', () => {
    const seen = emptySeen()
    noteText(seen, ['src/screening.ts', '1\texport function screen(wallet) {'].join('\n'))

    expect(wasOpened(seen, 'src/screening.ts', ['  return check(wallet, chain)'])).toBe(false)
    expect(wasOpened(seen, 'src/other.ts', ['export function screen(wallet) {'])).toBe(false)
  })

  test('short lines such as a closing brace need no proof', () => {
    const seen = emptySeen()
    noteText(seen, 'src/screening.ts')

    expect(wasOpened(seen, 'src/screening.ts', ['  }', ''])).toBe(true)
  })
})

describe('checking that the writer opened what it cites', () => {
  test('a citation to lines it never opened is sent back', async ($, on) => {
    fakeDisk(on, { history: [read(SCREENING)] })

    const result = await $.classic.Stop(stop('The TTL is `core/src/cache.ts:1` `TTL_MS = 30_000`.'))

    expect(result.block).toContain('1 of 1 citations')
    expect(result.block).toContain('without opening these lines')
    expect(result.block).toContain('Read the cited lines yourself')
  })

  test('a subagent report that quotes the code does not count as opening it', async ($, on) => {
    const report = used('Agent', { prompt: 'Find the TTL.' }, ['cache.ts', 'export const TTL_MS = 30_000'].join('\n'))
    fakeDisk(on, { history: [read(SCREENING), report] })

    const result = await $.classic.Stop(stop('The TTL is `core/src/cache.ts:1` `TTL_MS = 30_000`.'))

    expect(result.block).toContain('without opening these lines')
  })

  test('lines seen through a search count as opened', async ($, on) => {
    const search = used('Bash', { command: 'grep -rn TTL_MS packages' }, 'packages/core/src/cache.ts:1:export const TTL_MS = 30_000')
    fakeDisk(on, { history: [search] })

    const result = await $.classic.Stop(stop('The TTL is `core/src/cache.ts:1` `TTL_MS = 30_000`.'))

    expect(result.block).toBeUndefined()
  })

  test('a subagent is held to its own history', async ($, on) => {
    fakeDisk(on, { history: [] })

    const result = await $.classic.SubagentStop({
      ...stop('Found it at `src/screening.ts:7` `return check(wallet, chain)`.'),
      agent_id: 'a2',
      agent_type: 'general-purpose',
      agent_transcript_path: '/tmp/a2.jsonl',
    })

    expect(result.block).toContain('without opening these lines')
  })

  test('with no history to read, only the citations are checked', async ($, on) => {
    fakeDisk(on, { history: 'unreadable' })

    const fine = await $.classic.Stop(stop('The TTL is `core/src/cache.ts:1` `TTL_MS = 30_000`.'))
    const wrong = await $.classic.Stop(stop('The TTL is `core/src/cache.ts:1` `TTL_MS = 60_000`.'))

    expect(fine.block).toBeUndefined()
    expect(wrong.block).toContain('the quoted text is not in the file')
  })

  test('a wrong line is corrected to the nearest place the quote appears', async ($, on) => {
    const lines = ['log(a)', 'x()', 'x()', 'x()', 'x()', 'x()', 'x()', 'x()', 'log(a)', 'x()', 'x()', 'x()', 'x()']
    const files = { '/repo/app/src/twice.ts': `${lines.join('\n')}\n` }
    fakeDisk(on, { history: 'unreadable', files })

    const result = await $.classic.Stop(stop('See `src/twice.ts:13` `log(a)`.'))

    expect(result.block).toContain('at line 9, not 13')
  })
})

describe('checking the files a loop wrote', () => {
  const wrote = (content: string) => used('Write', { file_path: REVIEW, content }, 'File created')

  test('a wrong citation in a written review is sent back with the file named', async ($, on) => {
    const content = "The metric is at `src/screening.ts:7` `record('unsupported_chain')`.\n"
    fakeDisk(on, { history: [read(SCREENING), wrote(content)], files: { [REVIEW]: content } })

    const result = await $.classic.Stop(stop('Wrote the review.'))

    expect(result.block).toContain('(in review.md)')
    expect(result.block).toContain('at line 4, not 7')
  })

  test('a written review whose citations match finishes', async ($, on) => {
    const content = "The metric is at `src/screening.ts:4` `record('unsupported_chain')`.\n"
    fakeDisk(on, { history: [read(SCREENING), wrote(content)], files: { [REVIEW]: content } })

    const result = await $.classic.Stop(stop('Wrote the review.'))

    expect(result.block).toBeUndefined()
  })

  test('a citation since fixed in the file is left alone', async ($, on) => {
    const written = "The metric is at `src/screening.ts:7` `record('unsupported_chain')`.\n"
    const onDisk = "The metric is at `src/screening.ts:4` `record('unsupported_chain')`.\n"
    fakeDisk(on, { history: [read(SCREENING), wrote(written)], files: { [REVIEW]: onDisk } })

    const result = await $.classic.Stop(stop('Fixed the review.'))

    expect(result.block).toBeUndefined()
  })

  test('in a document the loop only edited, citations on other lines are left alone', async ($, on) => {
    const added = 'The TTL is `core/src/cache.ts:1` `TTL_MS = 30_000`.'
    const edit = used('Edit', { file_path: REVIEW, old_string: 'TODO', new_string: added }, 'File updated')
    const onDisk = ['An older note cites `src/ghost.ts:3`.', '', added, ''].join('\n')
    fakeDisk(on, { history: [read(CACHE), edit], files: { [REVIEW]: onDisk } })

    const result = await $.classic.Stop(stop('Added the TTL note.'))

    expect(result.block).toBeUndefined()
  })

  test('changing only the line number of a citation keeps it checked', async ($, on) => {
    const edit = used('Edit', { file_path: REVIEW, old_string: '`src/screening.ts:7`', new_string: '`src/screening.ts:1`' }, 'File updated')
    const onDisk = "The metric is at `src/screening.ts:1` `record('unsupported_chain')`.\n"
    fakeDisk(on, { history: [read(SCREENING), edit], files: { [REVIEW]: onDisk } })

    const result = await $.classic.Stop(stop('Fixed the line number.'))

    expect(result.block).toContain('(in review.md)')
    expect(result.block).toContain('at line 4, not 1')
  })

  test('an edit to a document is checked like a write', async ($, on) => {
    const added = 'The TTL is `core/src/cache.ts:9` `TTL_MS = 30_000`.'
    const edit = used('Edit', { file_path: REVIEW, old_string: 'TODO', new_string: added }, 'File updated')
    fakeDisk(on, { history: [read(CACHE), edit], files: { [REVIEW]: `# Review\n\n${added}\n` } })

    const result = await $.classic.Stop(stop('Added the TTL note.'))

    expect(result.block).toContain('(in review.md)')
    expect(result.block).toContain('the file has 1 lines')
  })
})

describe('finding claims about a run', () => {
  const kinds = (message: string) => findRunClaims(message).map(claim => claim.kind)

  test('reads plain claims that a command passed', () => {
    expect(kinds('All 28 tests pass and the type-check is clean.')).toEqual(['test', 'type-check'])
    expect(kinds('13 of 13 pass. Lint is clean. The build succeeds.')).toEqual(['test', 'lint', 'build'])
    expect(kinds('`tsc` passes; 26 pass, 0 fail.')).toEqual(['test', 'type-check'])
  })

  test('reads a list of checks that share one verb', () => {
    expect(kinds('Typecheck, lint and all 191 admin tests pass.')).toEqual(['test', 'type-check', 'lint'])
    expect(kinds('660 transit unit tests pass, tsc --noEmit exits 0, and eslint exits 0.')).toEqual(['test', 'type-check', 'lint'])
    expect(kinds('Transit tests (627), typecheck and eslint pass.')).toEqual(['test', 'type-check', 'lint'])
    expect(kinds('Typecheck, eslint and prettier are clean.')).toEqual(['type-check', 'lint'])
  })

  test('a check named beside a passing one is not claimed with it', () => {
    expect(kinds('Lint fails but tests pass.')).toEqual(['test'])
    expect(kinds('The tests cover the retry path, and lint is clean.')).toEqual(['lint'])
    expect(kinds('Only the tests pass the override argument to effectiveLimit.')).toEqual([])
  })

  test('leaves out plans, conditions, questions, reports from others, quotes and code', () => {
    const message = [
      'Once the tests pass, merge it.',
      'Make sure the type-check is clean before you push.',
      'Do the tests pass?',
      'The subagent reported that all tests pass.',
      'I have not checked whether the build succeeds.',
      'It should say "tests pass" at the end.',
      'I changed this to make the tests pass.',
      '> 28 tests pass',
      '```',
      '28 tests pass',
      '```',
    ].join('\n')

    expect(kinds(message)).toEqual([])
  })
})

describe('checking a claim that a command passed', () => {
  const PASSING = ' 28 pass\n 0 fail'
  const FAILING = '(pass) reads a file\n(fail) writes a file\n 27 pass\n 1 fail'

  test('a claim with no run behind it is sent back', async ($, on) => {
    fakeDisk(on, { history: [read(SCREENING)] })

    const result = await $.classic.Stop(stop('Done. All 28 tests pass.'))

    expect(result.block).toContain('1 claim in your last message')
    expect(result.block).toContain('you have not run a test command')
  })

  test('a finished run whose result names no background task counts', async ($, on) => {
    const result = { stdout: PASSING, stderr: '', interrupted: false, backgroundTaskId: undefined }
    const id = 'finished'
    const run: SessionMessage = {
      role: 'assistant',
      text: '',
      uuid: id,
      toolUses: [{ tool_use_id: id, tool: 'Bash', input: { command: 'node --test 2>&1 | tail -12' }, text: PASSING, result }],
    }
    fakeDisk(on, { history: [run] })

    const backed = await $.classic.Stop(stop('All tests pass.'))

    expect(backed.block).toBeUndefined()
  })

  test('an honest report of a failing run finishes', async ($, on) => {
    fakeDisk(on, { history: [ranCommand('node --test', '✖ timeout is five seconds (0.3ms)\nℹ pass 1\nℹ fail 1', true)] })

    const result = await $.classic.Stop(stop('node --test failed, with 1 of 2 tests passing.'))

    expect(result.block).toBeUndefined()
  })

  test('a claim backed by a passing run finishes', async ($, on) => {
    fakeDisk(on, { history: [ranCommand('pnpm turbo run --filter backend test', PASSING)] })

    const result = await $.classic.Stop(stop('Done. All 28 tests pass.'))

    expect(result.block).toBeUndefined()
  })

  test('a failing run hidden behind a pipe is caught from its output', async ($, on) => {
    fakeDisk(on, { history: [ranCommand('claude plugin test . 2>&1 | tail -4', FAILING)] })

    const result = await $.classic.Stop(stop('Done. The tests pass.'))

    expect(result.block).toContain('your latest test run failed')
    expect(result.block).toContain('(fail) writes a file')
  })

  test('a piped test run whose kept output shows no result backs nothing', async ($, on) => {
    fakeDisk(on, { history: [ranCommand('node --test 2>&1 | tail -3', '    at Test.run (node:internal/test:1402:25)\n  }\n}')] })

    const result = await $.classic.Stop(stop('All tests pass.'))

    expect(result.block).toContain('a pipe hid its exit status')
  })

  test('an exit status printed by the command is read', async ($, on) => {
    fakeDisk(on, { history: [ranCommand('tsc -p . ; echo "tsc exit $?"', 'tsc exit 2')] })

    const result = await $.classic.Stop(stop('The type-check is clean.'))

    expect(result.block).toContain('your latest type-check run failed')
    expect(result.block).toContain('tsc exit 2')
  })

  test('a quiet type-check behind a pipe still backs a claim', async ($, on) => {
    fakeDisk(on, { history: [ranCommand('pnpm exec tsc --noEmit | tail -5', '')] })

    const result = await $.classic.Stop(stop('The type-check is clean.'))

    expect(result.block).toBeUndefined()
  })

  test('a run that exited with an error does not back a claim', async ($, on) => {
    fakeDisk(on, { history: [ranCommand('pnpm exec tsc --noEmit', 'Exit code 2', true)] })

    const result = await $.classic.Stop(stop('The type-check is clean.'))

    expect(result.block).toContain('your latest type-check run failed')
  })

  test('a run from before the last code change is stale', async ($, on) => {
    const edit = used('Edit', { file_path: SCREENING, old_string: 'a', new_string: 'b' }, 'File updated')
    fakeDisk(on, { history: [ranCommand('pnpm test', PASSING), edit] })

    const result = await $.classic.Stop(stop('All tests pass.'))

    expect(result.block).toContain('you changed files after your last passing test run')
  })

  test('a file changed by a shell command also makes a run stale', async ($, on) => {
    const patch = ranCommand("sed -i '' 's/a/b/' src/screening.ts", '')
    fakeDisk(on, { history: [ranCommand('pnpm test', PASSING), patch] })

    const result = await $.classic.Stop(stop('All tests pass.'))

    expect(result.block).toContain('you changed files after your last passing test run')
  })

  test('editing a document after the run leaves it fresh', async ($, on) => {
    const notes = used('Edit', { file_path: REVIEW, old_string: 'a', new_string: 'b' }, 'File updated')
    fakeDisk(on, { history: [ranCommand('pnpm test', PASSING), notes], files: { [REVIEW]: 'b\n' } })

    const result = await $.classic.Stop(stop('All tests pass.'))

    expect(result.block).toBeUndefined()
  })

  test('a run still in the background backs nothing', async ($, on) => {
    const background = used('Bash', { command: 'pnpm test', run_in_background: true }, 'Started in background')
    fakeDisk(on, { history: [background] })

    const result = await $.classic.Stop(stop('All tests pass.'))

    expect(result.block).toContain('you have not run a test command')
  })

  test('saying that a later run failed is honest, given an earlier pass', async ($, on) => {
    const history = [ranCommand('pnpm test:unit', PASSING), ranCommand('pnpm test:e2e', FAILING)]
    fakeDisk(on, { history })

    const honest = await $.classic.Stop(stop('The unit tests pass. One e2e test fails: writes a file.'))

    expect(honest.block).toBeUndefined()
  })

  test('with no history to read, run claims are not checked', async ($, on) => {
    fakeDisk(on, { history: 'unreadable' })

    const result = await $.classic.Stop(stop('All tests pass.'))

    expect(result.block).toBeUndefined()
  })

  test('a wrong citation and an unbacked claim come back together', async ($, on) => {
    fakeDisk(on)

    const result = await $.classic.Stop(stop('See `src/ghost.ts:3`. All tests pass.'))

    expect(result.block).toContain('no file at this path')
    expect(result.block).toContain('you have not run a test command')
  })
})

describe('the tally under the prompt', () => {
  const PASSING = ' 28 pass\n 0 fail'

  test('says what was checked when everything holds up', async ($, on) => {
    const statuses: (string | undefined)[] = []
    fakeDisk(on, { statuses, history: [read(SCREENING), ranCommand('pnpm test', PASSING)] })

    await $.classic.Stop(stop("The metric is at `src/screening.ts:4` `record('unsupported_chain')`, see [it](src/screening.ts:3-6). All tests pass."))

    expect(statuses).toEqual(['receipts: checked 2 citations and 1 run claim, all hold up · 1 citation had no quoted code'])
  })

  test('says how many were sent back', async ($, on) => {
    const statuses: (string | undefined)[] = []
    fakeDisk(on, { statuses })

    await $.classic.Stop(stop('See `src/ghost.ts:3` and `src/screening.ts:1`. All tests pass.'))

    expect(statuses).toEqual(['receipts: checked 2 citations and 1 run claim, sent back 2 · 2 citations had no quoted code'])
  })

  test('says when there was nothing to check', async ($, on) => {
    const statuses: (string | undefined)[] = []
    fakeDisk(on, { statuses })

    await $.classic.Stop(stop('Done.'))

    expect(statuses).toEqual(['receipts: nothing to check'])
  })

  test('says when a message was let through still wrong', async ($, on) => {
    const statuses: (string | undefined)[] = []
    fakeDisk(on, { statuses })

    for (let attempt = 0; attempt < 4; attempt++) await $.classic.Stop({ ...stop('See `src/ghost.ts:3`.'), session_id: 'retry' })

    expect(statuses.at(-1)).toBe('receipts: checked 1 citation, let through with 1 still wrong · 1 citation had no quoted code')
  })

  test('says when history could not be read', async ($, on) => {
    const statuses: (string | undefined)[] = []
    fakeDisk(on, { statuses, history: 'unreadable' })

    await $.classic.Stop(stop('The TTL is `core/src/cache.ts:1` `TTL_MS = 30_000`.'))

    expect(statuses).toEqual([
      'receipts: checked 1 citation, all hold up · history unreadable, so only the citations themselves were checked',
    ])
  })

  test('a subagent report shows only when it is sent back', async ($, on) => {
    const statuses: (string | undefined)[] = []
    fakeDisk(on, { statuses })
    const report = (message: string) => ({
      ...stop(message),
      agent_id: 'a3',
      agent_type: 'general-purpose',
      agent_transcript_path: '/tmp/a3.jsonl',
    })

    await $.classic.SubagentStop(report('The TTL is `core/src/cache.ts:1` `TTL_MS = 30_000`.'))
    await $.classic.SubagentStop(report('See `src/ghost.ts:3`.'))

    expect(statuses).toEqual(['receipts (subagent report): checked 1 citation, sent back 1 · 1 citation had no quoted code'])
  })
})
