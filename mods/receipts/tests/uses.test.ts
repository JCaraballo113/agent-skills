import { describe, expect, test } from 'claude-code/testing'
import { findUseClaims } from '../hooks/uses'
import { CACHE, JOBS, NIGHTLY_JOB, ORDERS, ORDER_SERVICE, REVIEW, fakeDisk, ranCommand, read, stop, used } from './fakes'

const PROJECT = { [ORDERS]: ORDER_SERVICE, [JOBS]: NIGHTLY_JOB }
const OPENED_ORDERS = read(ORDERS, ORDER_SERVICE)
const CLAIM = 'Nothing else calls `enforce()`.'
const SEARCHED = ranCommand(
  'git grep -n enforce',
  ['app/src/jobs.ts:5:  return orders.map(order => service.enforce(order))', 'app/src/order.service.ts:2:  async enforce(order) {'].join('\n'),
)

function claims(message: string): string[] {
  return findUseClaims(message).map(claim => claim.name)
}

describe('finding claims about where code is used', () => {
  const CLAIMS: [sentence: string, name: string][] = [
    ['Nothing else calls `enforce()`.', 'enforce'],
    ['No other code uses limitFor.', 'limitFor'],
    ['Nobody imports `OrderService` outside this file.', 'OrderService'],
    ['Only `nightly` calls `enforce`.', 'enforce'],
    ['There are no other callers of `enforce`.', 'enforce'],
    ['The only caller of `enforce` is `nightly`.', 'enforce'],
    ['`nightly` is the only place that calls `enforce`.', 'enforce'],
    ['All callers of `enforce` pass an order.', 'enforce'],
    ['Both call sites of limitFor handle the error.', 'limitFor'],
    ['`TTL_MS` is unused.', 'TTL_MS'],
    ['`recordOrder` is dead code.', 'recordOrder'],
    ['`enforce` is never called with a null order.', 'enforce'],
    ['`limitFor` is only used in `enforce`.', 'limitFor'],
    ['`enforce` is not used anywhere else.', 'enforce'],
    ["`enforce` isn't referenced anywhere.", 'enforce'],
    ['`OrderService` is no longer imported.', 'OrderService'],
    ['`enforce` has no other callers.', 'enforce'],
    ['`enforce` has exactly two call sites.', 'enforce'],
    ['`enforce` is called in only one place.', 'enforce'],
    ['`OrderService.enforce()` is called from two places.', 'enforce'],
    ['The `enforce` method is unused.', 'enforce'],
    ['`enforce` checks the limit. Nothing else calls it.', 'enforce'],
    ['`recordOrder` writes the audit row. It is never called.', 'recordOrder'],
    ['`recordOrder` writes the audit row.\nThat function is dead code.', 'recordOrder'],
  ]
  const NOT_CLAIMS = [
    'Check whether anything else calls `enforce`.',
    'If nothing else calls `enforce`, it can go.',
    'The subagent reported that nothing else calls `enforce`.',
    'Is `enforce` unused?',
    '`enforce` is not used in this branch.',
    '`enforce` calls `limitFor` first.',
    'Nothing else changed in `enforce`.',
    'Nothing else calls it.',
    'The legacy path is unused.',
    'In `OrderService`, the legacy path is unused.',
    '> Nothing else calls `enforce`.',
    '```\nNothing else calls `enforce`.\n```',
    '`enforce` checks the limit.\n\nNothing else calls it.',
  ]

  for (const [sentence, name] of CLAIMS) {
    test(`"${sentence.replace('\n', ' ')}" is a claim about ${name}`, () => {
      expect(claims(sentence)).toEqual([name])
    })
  }

  for (const sentence of NOT_CLAIMS) {
    test(`"${sentence.replace(/\n/g, ' ')}" is not a claim`, () => {
      expect(claims(sentence)).toEqual([])
    })
  }

  test('keeps the sentence, the line it is on, and one claim for each name', () => {
    expect(findUseClaims('First.\nNothing else calls `enforce()`. `enforce` is unused.')).toEqual([
      { name: 'enforce', text: 'Nothing else calls `enforce()`.', foundAtLine: 2, exceptIn: [] },
    ])
  })

  test('tells a claim that nothing uses a name from a claim about some of its uses', () => {
    const exceptIn = (message: string) => findUseClaims(message).map(claim => claim.exceptIn)

    expect(exceptIn('`TTL_MS` is unused.')).toEqual([[]])
    expect(exceptIn('`enforce` is unused, so it can go.')).toEqual([[]])
    expect(exceptIn('`enforce` has no callers.')).toEqual([[]])
    expect(exceptIn("`enforce` isn't used anywhere else.")).toEqual([[]])
    expect(exceptIn('Only `nightly` calls `enforce`.')).toEqual([undefined])
    expect(exceptIn('`enforce` is never called with a null order.')).toEqual([undefined])
    expect(exceptIn('Nothing in the jobs folder calls `enforce`.')).toEqual([undefined])
    expect(exceptIn('`OrderService` is no longer imported.')).toEqual([undefined])
    expect(exceptIn('`enforce` is unused outside its tests.')).toEqual([undefined])
  })

  test('a claim that nothing else uses a name allows the files the message names', () => {
    expect(findUseClaims('The job in jobs.ts calls `enforce`. Nothing else calls it.')).toEqual([
      { name: 'enforce', text: 'Nothing else calls it.', foundAtLine: 1, exceptIn: ['jobs.ts'] },
    ])
    expect(findUseClaims('See jobs.ts. `enforce` is unused.').map(claim => claim.exceptIn)).toEqual([[]])
  })

  test('a claim that nothing uses a name is kept over an earlier claim about some of its uses', () => {
    expect(findUseClaims('Only `nightly` calls `enforce`.\n\n`enforce` is unused.\n\n`enforce` is dead code.')).toEqual([
      { name: 'enforce', text: '`enforce` is unused.', foundAtLine: 3, exceptIn: [] },
    ])
  })
})

describe('checking a claim about where code is used', () => {
  test('asks for a fix when a line where the name appears was never looked at', async ($, on) => {
    fakeDisk(on, { files: PROJECT, history: [OPENED_ORDERS] })

    const result = await $.classic.Stop(stop(CLAIM))

    expect(result.block).toBe(
      [
        'receipts: 1 claim about where a name is used does not hold up.',
        '- `enforce` ("Nothing else calls `enforce()`."): not looked at: app/src/jobs.ts line 5',
        'Search the project for each name and read every line the search finds, then fix the claim if it is wrong. A list of matching files, or a search that was cut short, does not count.',
      ].join('\n'),
    )
  })

  test('lets the claim through once every line was seen in a search', async ($, on) => {
    const statuses: (string | undefined)[] = []
    fakeDisk(on, { files: PROJECT, history: [OPENED_ORDERS, read(JOBS, NIGHTLY_JOB), SEARCHED], statuses })

    const result = await $.classic.Stop(stop('Only `nightly` calls `enforce()`.'))

    expect(result.block).toBeUndefined()
    expect(statuses.at(-1)).toContain('1 claim about where code is used, all correct')
  })

  test('a list of matching files does not count as looking at the lines', async ($, on) => {
    const listed = ranCommand('git grep -l enforce', 'app/src/jobs.ts\napp/src/order.service.ts')
    fakeDisk(on, { files: PROJECT, history: [OPENED_ORDERS, listed] })

    const result = await $.classic.Stop(stop(CLAIM))

    expect(result.block).toContain('not looked at: app/src/jobs.ts line 5')
  })

  test('names up to three places and counts the rest', async ($, on) => {
    fakeDisk(on, { files: PROJECT, history: [read(JOBS, NIGHTLY_JOB)] })

    const result = await $.classic.Stop(stop('`OrderService` is only used in `nightly`. `limitFor` has exactly two call sites.'))

    expect(result.block).toContain('receipts: 2 claims about where a name is used do not hold up.')
    expect(result.block).toContain('- `OrderService` ("`OrderService` is only used in `nightly`."): not looked at: app/src/order.service.ts line 1')
    expect(result.block).toContain('- `limitFor` ("`limitFor` has exactly two call sites."): not looked at: app/src/order.service.ts line 3 and app/src/order.service.ts line 16')
  })

  test('a claim that nothing uses a name is sent back when the search finds a use', async ($, on) => {
    fakeDisk(on, { files: PROJECT, history: [OPENED_ORDERS, read(JOBS, NIGHTLY_JOB), SEARCHED] })

    const result = await $.classic.Stop(stop('`enforce` is unused.'))

    expect(result.block).toBe(
      [
        'receipts: 1 claim about where a name is used does not hold up.',
        '- `enforce` ("`enforce` is unused."): used at: app/src/jobs.ts line 5',
        'Search the project for each name and read every line the search finds, then fix the claim if it is wrong. A list of matching files, or a search that was cut short, does not count.',
        'Where the name is used, do not say that nothing uses it. Say what uses it, or say "nothing else" and name each file where it is still used.',
      ].join('\n'),
    )
  })

  test('saying nothing else uses it is sent back when the message does not name the file that does', async ($, on) => {
    fakeDisk(on, { files: PROJECT, history: [OPENED_ORDERS, read(JOBS, NIGHTLY_JOB), SEARCHED] })

    const result = await $.classic.Stop(stop(CLAIM))

    expect(result.block).toContain('- `enforce` ("Nothing else calls `enforce()`."): used at: app/src/jobs.ts line 5')
  })

  test('saying nothing else uses it holds when the message names the file that does', async ($, on) => {
    fakeDisk(on, { files: PROJECT, history: [OPENED_ORDERS, read(JOBS, NIGHTLY_JOB), SEARCHED] })

    const result = await $.classic.Stop(stop('`nightly` in jobs.ts calls `enforce()`. Nothing else calls it.'))

    expect(result.block).toBeUndefined()
  })

  test('the line that defines a name, a comment and an import are not uses', async ($, on) => {
    const notes = '/repo/app/src/notes.ts'
    const lines = "// TTL_MS is described here\nimport { TTL_MS } from '../../packages/core/src/cache'\n"
    fakeDisk(on, { files: { [notes]: lines }, history: [read(CACHE), read(notes, lines)] })

    const result = await $.classic.Stop(stop('`TTL_MS` is unused.'))

    expect(result.block).toBeUndefined()
  })

  test('a name that appears only in documents has nothing left to look at', async ($, on) => {
    fakeDisk(on, { files: { '/repo/app/notes.md': 'oldHelper() used to live here\n' }, history: [] })

    const result = await $.classic.Stop(stop('`oldHelper` is no longer used anywhere.'))

    expect(result.block).toBeUndefined()
  })

  test('checks a claim in a document the writer wrote, and says which document', async ($, on) => {
    const wrote = used('Write', { file_path: REVIEW, content: CLAIM }, 'File created')
    fakeDisk(on, { files: { ...PROJECT, [REVIEW]: CLAIM }, history: [OPENED_ORDERS, wrote] })

    const result = await $.classic.Stop(stop('Review written.'))

    expect(result.block).toContain('- `enforce` (in review.md, "Nothing else calls `enforce()`."): not looked at: app/src/jobs.ts line 5')
  })

  test('is skipped when the conversation cannot be read', async ($, on) => {
    fakeDisk(on, { files: PROJECT, history: 'unreadable' })

    const result = await $.classic.Stop(stop(CLAIM))

    expect(result.block).toBeUndefined()
  })

  test('is skipped outside a git repository', async ($, on) => {
    fakeDisk(on, { files: PROJECT, history: [OPENED_ORDERS], isRepository: false })

    const result = await $.classic.Stop(stop(CLAIM))

    expect(result.block).toBeUndefined()
  })

  test('searches the project once for a message with names and claims', async ($, on) => {
    const commands: string[] = []
    fakeDisk(on, { files: PROJECT, history: [OPENED_ORDERS, SEARCHED], commands })

    await $.classic.Stop(stop('`limitFor` reads the tier. Only `nightly` calls `enforce()`.'))

    expect(commands.filter(command => command.startsWith('git grep '))).toHaveLength(1)
  })
})

describe('claims about where code is used, in the details panel', () => {
  const PANE = {
    plugin: 'receipts',
    component: 'Pane',
    requestId: 'receipts-ledger',
    surface: 'desktop',
    props: { title: 'Receipts', isFocused: false, bodyColumns: 48, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
  } as const

  test('says which places were not looked at', async ($, on) => {
    fakeDisk(on, { files: PROJECT, history: [OPENED_ORDERS] })
    await $.classic.Stop(stop(CLAIM))

    const ui = await $.ui.mount(PANE)

    expect((await ui.find({ type: 'Text', text: /^Nothing else/ }))?.text).toBe('Nothing else calls `enforce()`.')
    expect((await ui.find({ type: 'Text', text: /also appears/ }))?.text).toBe(
      'enforce also appears at app/src/jobs.ts line 5. That line was not looked at in this conversation.',
    )
    await ui.unmount()
  })

  test('says where a name is used when the message said nothing uses it', async ($, on) => {
    fakeDisk(on, { files: PROJECT, history: [OPENED_ORDERS, SEARCHED] })
    await $.classic.Stop(stop(CLAIM))

    const ui = await $.ui.mount(PANE)

    expect((await ui.find({ type: 'Text', text: /is used at/ }))?.text).toBe('enforce is used at app/src/jobs.ts line 5.')
    await ui.unmount()
  })

  test('lists a claim as correct, with how many places were seen', async ($, on) => {
    fakeDisk(on, { files: PROJECT, history: [OPENED_ORDERS, SEARCHED] })
    await $.classic.Stop(stop('Only `nightly` calls `enforce()`.'))

    const ui = await $.ui.mount(PANE)

    expect((await ui.find({ type: 'Text', text: /places seen/ }))?.text).toBe('enforce: all 2 places seen')
    await ui.unmount()
  })
})
