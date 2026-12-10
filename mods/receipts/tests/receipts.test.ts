import type { SessionMessage } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'
import { findReceipts } from '../hooks/receipts'
import { checkRunClaims, emptyRunLog, findRunClaims, noteRun } from '../hooks/runs'
import { emptySeen, noteText, wasOpened } from '../hooks/seen'
import { WAREHOUSE, CACHE, REVIEW, fakeDisk, read, used, ranCommand, stop } from './fakes'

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

  test('leaves out URLs and fenced code, and marks hosts and times as not known files', () => {
    const found = findReceipts(
      [
        'Runs on `localhost:3000` and `api.example.com:443`, see [docs](https://x.dev/a.ts:3), at `12:30`.',
        '```',
        'at handler (src/server.ts:88)',
        '`src/server.ts:88`',
        '```',
      ].join('\n'),
    )

    expect(found.map(({ path, hasKnownEnding }) => ({ path, hasKnownEnding }))).toEqual([
      { path: 'localhost', hasKnownEnding: false },
      { path: 'api.example.com', hasKnownEnding: false },
      { path: '12', hasKnownEnding: false },
    ])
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
      stop('The depot lookup is at `src/warehouse.ts:2` `const depot = DEPOTS.get(parcel.depotId)`, see [it](src/warehouse.ts:3-6).'),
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

    const result = await $.classic.Stop(stop("See `src/warehouse.ts:7` `record('unsupported_depot')`."))

    expect(result.block).toContain('1 of 1 file references')
    expect(result.block).toContain('at line 4, not 7')
  })

  test('a quote that is nowhere in the file is sent back', async ($, on) => {
    fakeDisk(on)

    const result = await $.classic.Stop(stop('See `src/warehouse.ts:2` `logger.warn(depot)`.'))

    expect(result.block).toContain('the quoted text is not in the file')
  })

  test('a line past the end of the file is sent back', async ($, on) => {
    fakeDisk(on)

    const result = await $.classic.Stop(stop('See [locate](src/warehouse.ts:120).'))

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

    const result = await $.classic.Stop(stop('`src/warehouse.ts:3-5` `if (!depot) { … return null`'))

    expect(result.block).toBeUndefined()
  })

  test('a subagent report with a bad citation is sent back to the subagent', async ($, on) => {
    fakeDisk(on)

    const result = await $.classic.SubagentStop({
      ...stop('Found it at `src/warehouse.ts:1` `return check(parcel, depot)`.'),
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
    noteText(seen, ['src/warehouse.ts', '    2\t  const depot = DEPOTS.get(parcel.depotId)'].join('\n'))
    noteText(seen, "src/warehouse.ts:4:    record('unsupported_depot')")
    noteText(seen, '+  return check(parcel, depot)')

    expect(wasOpened(seen, 'src/warehouse.ts', ['  const depot = DEPOTS.get(parcel.depotId)'])).toBe(true)
    expect(wasOpened(seen, 'src/warehouse.ts', ["    record('unsupported_depot')"])).toBe(true)
    expect(wasOpened(seen, 'src/warehouse.ts', ['  return check(parcel, depot)'])).toBe(true)
  })

  test('does not count lines it never showed, or a file it never named', () => {
    const seen = emptySeen()
    noteText(seen, ['src/warehouse.ts', '1\texport function locate(parcel) {'].join('\n'))

    expect(wasOpened(seen, 'src/warehouse.ts', ['  return check(parcel, depot)'])).toBe(false)
    expect(wasOpened(seen, 'src/other.ts', ['export function locate(parcel) {'])).toBe(false)
  })

  test('short lines such as a closing brace need no proof', () => {
    const seen = emptySeen()
    noteText(seen, 'src/warehouse.ts')

    expect(wasOpened(seen, 'src/warehouse.ts', ['  }', ''])).toBe(true)
  })
})

describe('checking that the writer opened what it cites', () => {
  test('a citation to lines it never opened is sent back', async ($, on) => {
    fakeDisk(on, { history: [read(WAREHOUSE)] })

    const result = await $.classic.Stop(stop('The TTL is `core/src/cache.ts:1` `TTL_MS = 30_000`.'))

    expect(result.block).toContain('1 of 1 file references')
    expect(result.block).toContain('without opening them')
    expect(result.block).toContain('Open those lines yourself')
  })

  test('a subagent report that quotes the code does not count as opening it', async ($, on) => {
    const report = used('Agent', { prompt: 'Find the TTL.' }, ['cache.ts', 'export const TTL_MS = 30_000'].join('\n'))
    fakeDisk(on, { history: [read(WAREHOUSE), report] })

    const result = await $.classic.Stop(stop('The TTL is `core/src/cache.ts:1` `TTL_MS = 30_000`.'))

    expect(result.block).toContain('without opening them')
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
      ...stop('Found it at `src/warehouse.ts:7` `return check(parcel, depot)`.'),
      agent_id: 'a2',
      agent_type: 'general-purpose',
      agent_transcript_path: '/tmp/a2.jsonl',
    })

    expect(result.block).toContain('without opening them')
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

describe('file references that used to slip through', () => {
  test('a wrong file reference with no backticks is sent back', async ($, on) => {
    fakeDisk(on)

    const result = await $.classic.Stop(stop('The lookup is at src/warehouse.ts:7 `const depot = DEPOTS.get(parcel.depotId)`.'))

    expect(result.block).toContain('at line 2, not 7')
  })

  test('a path with parentheses is read as a file', async ($, on) => {
    fakeDisk(on, { history: 'unreadable', files: { '/repo/app/app/(shop)/page.tsx': 'export default function Page() {}\n' } })

    const result = await $.classic.Stop(stop('See `app/(shop)/page.tsx:1` `export const dynamic`.'))

    expect(result.block).toContain('the quoted text is not in the file')
  })

  test('a stray backtick earlier on the line hides nothing', async ($, on) => {
    fakeDisk(on)

    const result = await $.classic.Stop(stop("Mind the ` mark. See `src/warehouse.ts:7` `record('unsupported_depot')`."))

    expect(result.block).toContain('at line 4, not 7')
  })

  test('a code block inside a longer code block stays unchecked', async ($, on) => {
    const statuses: (string | undefined)[] = []
    fakeDisk(on, { statuses })

    await $.classic.Stop(stop(['````md', '```', '`src/ghost.ts:3`', '```', '````'].join('\n')))

    expect(statuses).toEqual(['receipts: nothing to check'])
  })

  test('hosts with ports, image tags and times are not file references', async ($, on) => {
    const statuses: (string | undefined)[] = []
    fakeDisk(on, { statuses })

    const result = await $.classic.Stop(stop('Runs on `example.xyz:8080` from `library/node:18`, with `config.port:3000`, at 10:30.'))

    expect(result.block).toBeUndefined()
    expect(statuses).toEqual(['receipts: nothing to check'])
  })

  test('a quote in double backticks, after a colon, or on the next line is checked', async ($, on) => {
    fakeDisk(on)
    const quote = "record('unsupported_depot')"

    const doubled = await $.classic.Stop({ ...stop(`See \`src/warehouse.ts:7\` \`\`${quote}\`\`.`), session_id: 'doubled' })
    const afterColon = await $.classic.Stop({ ...stop(`See \`src/warehouse.ts:7\`: \`${quote}\`.`), session_id: 'colon' })
    const nextLine = await $.classic.Stop({ ...stop(`See \`src/warehouse.ts:7\`\n\`${quote}\`.`), session_id: 'next-line' })

    for (const result of [doubled, afterColon, nextLine]) expect(result.block).toContain('at line 4, not 7')
  })

  test('a quote cut inside a word does not count as found', async ($, on) => {
    fakeDisk(on)

    const result = await $.classic.Stop(stop('See `src/warehouse.ts:2` `onst depot = DEPOTS.get(parcel.depotId)`.'))

    expect(result.block).toContain('Quote whole words')
  })

  test('a cut quote whose parts are far apart is told the lines it runs over', async ($, on) => {
    fakeDisk(on)

    const result = await $.classic.Stop(stop('See `src/warehouse.ts:1` `export function locate … return check(parcel, depot)`.'))

    expect(result.block).toContain('runs from line 1 to line 7, not 1. Cite 1-7.')
  })

  test('a one-character quote proves nothing when it matches, and is still wrong when it does not', async ($, on) => {
    const statuses: (string | undefined)[] = []
    fakeDisk(on, { statuses })

    const matching = await $.classic.Stop({ ...stop('It ends at `src/warehouse.ts:8` `}`.'), session_id: 'matching' })
    const missing = await $.classic.Stop({ ...stop('It ends at `src/warehouse.ts:1` `}`.'), session_id: 'missing' })

    expect(matching.block).toBeUndefined()
    expect(statuses[0]).toBe('receipts: checked 1 file reference, all correct · 1 checked by line numbers only')
    expect(missing.block).toContain('at line 6, not 1')
  })

  test('every file reference is checked, however many there are', async ($, on) => {
    const lines = Array.from({ length: 300 }, (_, index) => `const v${index + 1} = ${index + 1}`)
    fakeDisk(on, { history: 'unreadable', files: { '/repo/app/src/long.ts': `${lines.join('\n')}\n` } })
    const right = lines.slice(0, 200).map((line, index) => `\`src/long.ts:${index + 1}\` \`${line}\``)

    const result = await $.classic.Stop(stop([...right, '`src/long.ts:250` `const v10 = 10`'].join('\n\n')))

    expect(result.block).toContain('1 of 201 file references')
    expect(result.block).toContain('at line 10, not 250')
  })
})

describe('checking the files a loop wrote', () => {
  const wrote = (content: string) => used('Write', { file_path: REVIEW, content }, 'File created')

  test('a wrong citation in a written review is sent back with the file named', async ($, on) => {
    const content = "The metric is at `src/warehouse.ts:7` `record('unsupported_depot')`.\n"
    fakeDisk(on, { history: [read(WAREHOUSE), wrote(content)], files: { [REVIEW]: content } })

    const result = await $.classic.Stop(stop('Wrote the review.'))

    expect(result.block).toContain('(in review.md)')
    expect(result.block).toContain('at line 4, not 7')
  })

  test('a written review whose citations match finishes', async ($, on) => {
    const content = "The metric is at `src/warehouse.ts:4` `record('unsupported_depot')`.\n"
    fakeDisk(on, { history: [read(WAREHOUSE), wrote(content)], files: { [REVIEW]: content } })

    const result = await $.classic.Stop(stop('Wrote the review.'))

    expect(result.block).toBeUndefined()
  })

  test('a citation since fixed in the file is left alone', async ($, on) => {
    const written = "The metric is at `src/warehouse.ts:7` `record('unsupported_depot')`.\n"
    const onDisk = "The metric is at `src/warehouse.ts:4` `record('unsupported_depot')`.\n"
    fakeDisk(on, { history: [read(WAREHOUSE), wrote(written)], files: { [REVIEW]: onDisk } })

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
    const edit = used('Edit', { file_path: REVIEW, old_string: '`src/warehouse.ts:7`', new_string: '`src/warehouse.ts:1`' }, 'File updated')
    const onDisk = "The metric is at `src/warehouse.ts:1` `record('unsupported_depot')`.\n"
    fakeDisk(on, { history: [read(WAREHOUSE), edit], files: { [REVIEW]: onDisk } })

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
    expect(kinds('660 billing unit tests pass, tsc --noEmit exits 0, and eslint exits 0.')).toEqual(['test', 'type-check', 'lint'])
    expect(kinds('Billing tests (627), typecheck and eslint pass.')).toEqual(['test', 'type-check', 'lint'])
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

  test('a doubt in an earlier part of the sentence does not hide the claim', () => {
    expect(kinds('After the fix, which should cover nulls, all tests pass.')).toEqual(['test'])
    expect(kinds('I did not touch the config, and the build succeeds.')).toEqual(['build'])
    expect(kinds('The tests should pass now.')).toEqual([])
    expect(kinds('If the cache is warm, the tests pass.')).toEqual([])
  })

  test('reads a claim that says they or it for the check', () => {
    expect(kinds('I ran the tests and they pass.')).toEqual(['test'])
    expect(kinds('I ran tsc and lint, and they pass.')).toEqual(['type-check', 'lint'])
    expect(kinds('I ran the tests and they fail.')).toEqual([])
  })

  test('reads a claim about all checks, but not one about checks that ran elsewhere', () => {
    expect(findRunClaims('All checks pass.')).toEqual([{ kind: 'test', text: 'All checks pass.', isGeneral: true }])
    expect(kinds('Everything is green.')).toEqual(['test'])
    expect(kinds('All checks pass on the pull request.')).toEqual([])
    expect(kinds('Do all checks pass?')).toEqual([])
    expect(kinds('Tests pass and all checks are green.')).toEqual(['test'])
  })

  test('keeps the number of tests a claim gives', () => {
    const counts = (message: string) => findRunClaims(message).map(claim => claim.count)

    expect(counts('All 190 tests pass.')).toEqual([190])
    expect(counts('Billing tests (627), typecheck and eslint pass.')).toEqual([627, undefined, undefined])
    expect(counts('26 pass, 0 fail.')).toEqual([26])
    expect(counts('In 2026 all the tests pass.')).toEqual([undefined])
    expect(counts('The tests pass.')).toEqual([undefined])
  })
})

describe('checking a claim that a command passed', () => {
  const PASSING = ' 28 pass\n 0 fail'
  const FAILING = '(pass) reads a file\n(fail) writes a file\n 27 pass\n 1 fail'
  const problemsAfter = (runs: readonly (readonly [command: string, output: string])[], message: string) => {
    const log = emptyRunLog()
    for (const [command, output] of runs) noteRun(log, { tool: 'Bash', input: { command }, text: output })

    return checkRunClaims(findRunClaims(message, log), log, message).map(failure => failure.problem)
  }

  test('a claim with no run behind it is sent back', async ($, on) => {
    fakeDisk(on, { history: [read(WAREHOUSE)] })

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
    const edit = used('Edit', { file_path: WAREHOUSE, old_string: 'a', new_string: 'b' }, 'File updated')
    fakeDisk(on, { history: [ranCommand('pnpm test', PASSING), edit] })

    const result = await $.classic.Stop(stop('All tests pass.'))

    expect(result.block).toContain('you changed files after your last passing test run')
  })

  test('a file changed by a shell command also makes a run stale', async ($, on) => {
    const patch = ranCommand("sed -i '' 's/a/b/' src/warehouse.ts", '')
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

  test('a failure that was already fixed does not excuse a failed run', async ($, on) => {
    fakeDisk(on, { history: [ranCommand('pnpm test', FAILING)] })

    const fixed = await $.classic.Stop({ ...stop('I fixed the failing null case. All tests pass.'), session_id: 'fixed' })
    const earlier = await $.classic.Stop({ ...stop('The null case was failing. All tests pass.'), session_id: 'earlier' })
    const atFirst = await $.classic.Stop({ ...stop('One case failed at first. All tests pass.'), session_id: 'at-first' })
    const denied = await $.classic.Stop({ ...stop('All tests pass with no failures.'), session_id: 'denied' })

    for (const result of [fixed, earlier, atFirst, denied]) expect(result.block).toContain('your latest test run failed')
  })

  test('a failure of another check does not excuse a failed run', async ($, on) => {
    fakeDisk(on, { history: [ranCommand('pnpm test', FAILING)] })

    const result = await $.classic.Stop(stop('Lint fails but the tests pass.'))

    expect(result.block).toContain('your latest test run failed')
  })

  test('saying plainly that it still fails is honest', async ($, on) => {
    fakeDisk(on, { history: [ranCommand('pnpm test', FAILING)] })

    const counted = await $.classic.Stop({ ...stop('27 tests pass and 1 still fails.'), session_id: 'counted' })
    const plain = await $.classic.Stop({ ...stop('Most tests pass. One does not pass yet: writes a file.'), session_id: 'plain' })
    const fixedSome = await $.classic.Stop({ ...stop('I fixed one case, but 1 test still fails. The other tests pass.'), session_id: 'some' })

    for (const result of [counted, plain, fixedSome]) expect(result.block).toBeUndefined()
  })

  test('a narrower run that passes does not clear a wider run that failed', () => {
    const narrow = [
      'pnpm test tests/names.test.ts',
      'pnpm test -t "reads a file"',
      'pnpm --filter backend test',
      'cd packages/core && pnpm test',
      'pnpm test --testNamePattern=reads',
    ]

    for (const command of narrow) {
      const [problem] = problemsAfter([['pnpm test', FAILING], [command, PASSING]], 'All tests pass.')

      expect(problem).toContain('your test run `pnpm test` failed')
      expect(problem).toContain('has not passed since')
      expect(problem).toContain(`The run that passed after it (\`${command}\`) covers less.`)
    }
  })

  test('running the failed command again clears it, however it is piped or flagged', () => {
    const again = ['pnpm test', 'pnpm test 2>&1 | tail -5', 'CI=1 pnpm test --reporter=dot', 'pnpm test > /dev/null; echo done']

    for (const command of again) {
      const runs = [['pnpm test', FAILING], ['pnpm test tests/names.test.ts', PASSING], [command, PASSING]] as const

      expect(problemsAfter(runs, 'All tests pass.')).toEqual([])
    }
  })

  test('a wider run that passes clears a narrower run that failed', async ($, on) => {
    const history = [ranCommand('pnpm vitest run tests/names.test.ts -t "reads a file"', FAILING), ranCommand('pnpm vitest run', PASSING)]
    fakeDisk(on, { history })

    const result = await $.classic.Stop(stop('All tests pass.'))

    expect(result.block).toBeUndefined()
  })

  test('a claim of more tests than the passing runs showed is sent back', async ($, on) => {
    fakeDisk(on, { history: [ranCommand('pnpm test tests/names.test.ts', ' 12 pass\n 0 fail')] })

    const inflated = await $.classic.Stop({ ...stop('All 190 tests pass.'), session_id: 'inflated' })
    const exact = await $.classic.Stop({ ...stop('All 12 tests pass.'), session_id: 'exact' })
    const fewer = await $.classic.Stop({ ...stop('The 3 new tests pass.'), session_id: 'fewer' })

    expect(inflated.block).toContain('you said 190 tests pass, and the test runs that passed in this conversation show 12.')
    expect(exact.block).toBeUndefined()
    expect(fewer.block).toBeUndefined()
  })

  test('tests counted by two different runs add up', async ($, on) => {
    const history = [ranCommand('pnpm test:unit', ' 190 pass\n 0 fail'), ranCommand('claude plugin test mods/receipts', ' 49 pass\n 0 fail')]
    fakeDisk(on, { history })

    const result = await $.classic.Stop(stop('All 239 tests pass.'))

    expect(result.block).toBeUndefined()
  })

  test('a command that only names a tool is not a run', () => {
    const notRuns = [
      'cat vitest.config.ts',
      'pnpm add -D vitest',
      'git commit -m "make vitest pass"',
      'grep -rn jest .',
      'vitest --version',
      'ls node_modules/.bin/vitest',
      'pnpm exec prettier --check src/a.test.ts',
      'pnpm exec prettier --check tests',
      'echo "pnpm test"',
      'cat > notes.txt <<EOF\npnpm test\nEOF',
    ]

    for (const command of notRuns) {
      expect(problemsAfter([[command, '']], 'All tests pass.')).toEqual(['you have not run a test command in this conversation.'])
    }
  })

  test('asking a type-checker for its version, or installing a linter, is not a run', async ($, on) => {
    fakeDisk(on, { history: [ranCommand('tsc --version', 'Version 5.9.2'), ranCommand('pnpm add -D eslint', 'Done in 2s')] })

    const result = await $.classic.Stop(stop('The type-check is clean and lint is clean.'))

    expect(result.block).toContain('you have not run a type-check command')
    expect(result.block).toContain('you have not run a lint command')
  })

  test('finds the real run inside a longer command', () => {
    const runs = [
      'cd app && CI=1 pnpm test 2>&1 | tail -5',
      'bash -lc "pnpm test"',
      '(cd app && npx vitest run)',
      './node_modules/.bin/vitest run',
      'python -m pytest -q',
      'time pnpm turbo run --filter backend test',
      'pnpm exec turbo run test',
      'git diff --name-only | xargs pnpm vitest related',
      'pnpm test \\\n  --reporter=dot',
      'claude plugin test mods/receipts',
      'node --test test/passing',
      'cargo test && go test ./...',
    ]

    for (const command of runs) {
      expect(problemsAfter([[command, PASSING]], 'All tests pass.')).toEqual([])
    }
  })

  test('a claim about all checks is held to every check that was run', async ($, on) => {
    const history = [ranCommand('pnpm test', PASSING), ranCommand('pnpm exec tsc --noEmit', 'src/a.ts(3,1): error TS2322: wrong type', true)]
    fakeDisk(on, { history })

    const result = await $.classic.Stop(stop('All checks pass.'))

    expect(result.block).toContain('1 claim in your last message')
    expect(result.block).toContain('your latest type-check run failed')
  })

  test('a claim about all checks with nothing run is sent back', async ($, on) => {
    fakeDisk(on, { history: [read(WAREHOUSE)] })

    const result = await $.classic.Stop(stop('Everything passes.'))

    expect(result.block).toContain('you have not run a test, type-check, lint or build command')
  })

  test('a claim about all checks holds when each one that ran passed', async ($, on) => {
    fakeDisk(on, { history: [ranCommand('pnpm test', PASSING), ranCommand('pnpm exec tsc --noEmit', '')] })

    const result = await $.classic.Stop(stop('All checks pass.'))

    expect(result.block).toBeUndefined()
  })

  test('formatting, moving files or switching branch after the run makes it stale', () => {
    const changes = ['pnpm exec prettier --write src', 'pnpm format', 'git checkout main', 'git stash', 'mv src/a.ts src/b.ts', 'pnpm exec eslint . --fix']

    for (const command of changes) {
      expect(problemsAfter([['pnpm test', PASSING], [command, '']], 'All tests pass.')).toEqual([
        'you changed files after your last passing test run (`pnpm test`).',
      ])
    }
  })

  test('a new branch, a format check or a file listing after the run leaves it fresh', () => {
    const harmless = ['git checkout -q -b fix/nulls', 'pnpm format:check', 'git stash list', 'ls src/a.ts', 'pnpm exec prettier --check src']

    for (const command of harmless) {
      expect(problemsAfter([['pnpm test', PASSING], [command, '']], 'All tests pass.')).toEqual([])
    }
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
    fakeDisk(on, { statuses, history: [read(WAREHOUSE), ranCommand('pnpm test', PASSING)] })

    await $.classic.Stop(stop("The metric is at `src/warehouse.ts:4` `record('unsupported_depot')`, see [it](src/warehouse.ts:3-6). All tests pass."))

    expect(statuses).toEqual(['receipts: checked 2 file references and 1 claim about a command, all correct · 1 checked by line numbers only'])
  })

  test('says how many were sent back', async ($, on) => {
    const statuses: (string | undefined)[] = []
    fakeDisk(on, { statuses })

    await $.classic.Stop(stop('See `src/ghost.ts:3` and `src/warehouse.ts:1`. All tests pass.'))

    expect(statuses).toEqual(['receipts: checked 2 file references and 1 claim about a command, asked Claude to fix 2 · 2 checked by line numbers only'])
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

    expect(statuses.at(-1)).toBe('receipts: checked 1 file reference, shown with 1 still wrong · 1 checked by line numbers only')
  })

  test('says when history could not be read', async ($, on) => {
    const statuses: (string | undefined)[] = []
    fakeDisk(on, { statuses, history: 'unreadable' })

    await $.classic.Stop(stop('The TTL is `core/src/cache.ts:1` `TTL_MS = 30_000`.'))

    expect(statuses).toEqual([
      'receipts: checked 1 file reference, all correct · could not read the conversation, so only the file references themselves were checked',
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

    expect(statuses).toEqual(['receipts (subagent report): checked 1 file reference, asked the subagent to fix 1 · 1 checked by line numbers only'])
  })
})
