import type { On } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'
import { fakeDisk, ranCommand, stop } from './fakes'

const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const
const QUOTE = 'const depot = DEPOTS.get(parcel.depotId)'
const WRONG_LINE = `The depot lookup is at \`src/warehouse.ts:7\` \`${QUOTE}\`.`
const RIGHT_LINE = `The depot lookup is at \`src/warehouse.ts:2\` \`${QUOTE}\`.`
const FAILING_RUN = '✖ timeout is five seconds (0.3ms)\nℹ pass 1\nℹ fail 1'

const BAND = {
  plugin: 'receipts',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const PANE = {
  plugin: 'receipts',
  component: 'Pane',
  requestId: 'receipts-ledger',
  props: {
    title: 'Receipts',
    isFocused: false,
    bodyColumns: 48,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

function fakePanes(on: On): Set<string> {
  const open = new Set<string>()

  on('ui.open', (_, e) => {
    open.add(e.id)
    return { value: { isPlaced: true } }
  })
  on('ui.close', (_, e) => {
    open.delete(e.id)
    return { value: undefined }
  })
  on('ui.panes', () => ({
    value: [...open].map(id => ({ id, title: 'Receipts', isShown: true, isFocused: false, isPlaced: true })),
  }))

  return open
}

describe('the strip above the text box', () => {
  test('says Claude was asked to fix a message, on every surface', async ($, on) => {
    fakeDisk(on)
    await $.classic.Stop(stop(WRONG_LINE))

    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...BAND, surface })

      expect((await ui.find({ type: 'Text', text: /^Asked Claude/ }))?.text).toBe('Asked Claude to fix it')
      expect((await ui.find({ type: 'Text', text: /wrong$/ }))?.text).toBe('1 of 1 wrong')
      expect((await ui.find({ type: 'Text', text: /^asked/ }))?.text).toBe('asked 1 of 3 times')
      expect((await ui.find({ type: 'Button', key: 'ledger' }))?.props.label).toBe('Show details')
      await ui.unmount()
    }
  })

  test('draws its marks as pictures where the surface has them, and as text on the terminal', async ($, on) => {
    fakeDisk(on)
    await $.classic.Stop(stop(WRONG_LINE))

    const desktop = await $.ui.mount({ ...BAND, surface: 'desktop' })
    expect((await desktop.findAll({ type: 'Svg' })).map(svg => svg.props.alt)).toEqual(['Asked to fix', 'asked 1 of 3 times'])
    await desktop.unmount()

    const terminal = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect(await terminal.findAll({ type: 'Svg' })).toEqual([])
    expect((await terminal.find({ type: 'Text', text: /■/ }))?.text).toBe('■□□')
    await terminal.unmount()
  })

  test('counts what was correct, and says what was checked by line numbers only', async ($, on) => {
    fakeDisk(on)
    await $.classic.Stop(stop(`${RIGHT_LINE} See also \`src/warehouse.ts:3-6\`.`))

    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

    expect((await ui.find({ type: 'Text', text: /^All correct$/ }))?.text).toBe('All correct')
    expect((await ui.find({ type: 'Text', text: /file references/ }))?.text).toBe('2 file references · 1 by line numbers only')
    expect(await ui.find({ type: 'Text', text: /^asked/ })).toBeUndefined()
    await ui.unmount()
  })

  test('says how many fixes it took once the message is correct', async ($, on) => {
    fakeDisk(on)
    await $.classic.Stop(stop(WRONG_LINE))
    await $.classic.Stop(stop(RIGHT_LINE))

    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

    expect((await ui.find({ type: 'Text', text: /^Correct after/ }))?.text).toBe('Correct after 1 fix')
    await ui.unmount()
  })

  test('says when a message was shown while still wrong', async ($, on) => {
    fakeDisk(on)
    for (let attempt = 0; attempt < 4; attempt++) await $.classic.Stop(stop(WRONG_LINE))

    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

    expect((await ui.find({ type: 'Text', text: /^Still wrong, shown anyway$/ }))?.text).toBe('Still wrong, shown anyway')
    expect((await ui.find({ type: 'Text', text: /still wrong/ }))?.text).toBe('1 of 1 still wrong')
    expect((await ui.find({ type: 'Text', text: /^asked/ }))?.text).toBe('asked 3 of 3 times')
    await ui.unmount()
  })

  test('has no details button when there was nothing to check', async ($, on) => {
    fakeDisk(on)
    await $.classic.Stop(stop('Done.'))

    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

    expect((await ui.find({ type: 'Text', text: /Nothing/ }))?.text).toBe('Nothing to check')
    expect(await ui.find({ type: 'Button' })).toBeUndefined()
    await ui.unmount()
  })

  test('draws nothing before any message was checked', async ($, on) => {
    on('ui.render', ($, e) => {
      const { Text } = $.ui.resolve(e)

      return <Text>engine</Text>
    })

    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

    expect((await ui.find({ type: 'Text' }))?.text).toBe('engine')
    await ui.unmount()
  })

  test('its button shows the details, then hides them', async ($, on) => {
    fakeDisk(on)
    const open = fakePanes(on)
    await $.classic.Stop(stop(WRONG_LINE))

    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    await ui.press({ key: 'ledger' })

    expect([...open]).toEqual(['receipts-ledger'])
    expect((await ui.find({ type: 'Button', key: 'ledger' }))?.props.label).toBe('Hide details')

    await ui.press({ key: 'ledger' })

    expect([...open]).toEqual([])
    expect((await ui.find({ type: 'Button', key: 'ledger' }))?.props.label).toBe('Show details')
    await ui.unmount()
  })
})

describe('the details panel', () => {
  test('strikes the wrong line and writes the right one beside it, on every surface', async ($, on) => {
    fakeDisk(on)
    await $.classic.Stop(stop(WRONG_LINE))

    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, surface })

      expect((await ui.find({ type: 'Text', text: /^Wrong$/ }))?.text).toBe('Wrong')
      expect((await ui.find({ type: 'Text', text: /^7$/ }))?.props.strikethrough).toBe(true)
      expect((await ui.find({ type: 'Text', text: /^2$/ }))?.props.weight).toBe('bold')
      expect((await ui.find({ type: 'Text', text: /quoted text/ }))?.text).toBe('The quoted text is at line 2, not 7.')
      expect((await ui.find({ type: 'Text', text: /Not checked/ }))?.text).toBe(
        "Not checked: Claude's reasoning. A correct quote can still come with a wrong conclusion.",
      )
      await ui.unmount()
    }
  })

  test('keeps a fixed file reference, with its strike, after the message is correct', async ($, on) => {
    fakeDisk(on)
    await $.classic.Stop(stop(WRONG_LINE))
    await $.classic.Stop(stop(RIGHT_LINE))

    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

    expect((await ui.find({ type: 'Text', text: /^Fixed after being asked$/ }))?.text).toBe('Fixed after being asked')
    expect((await ui.find({ type: 'Text', text: /^7$/ }))?.props.strikethrough).toBe(true)
    expect((await ui.find({ type: 'Text', text: /^Fixed after being asked\.$/ }))?.text).toBe('Fixed after being asked.')
    expect(await ui.find({ type: 'Text', text: /^Correct$/ })).toBeUndefined()
    await ui.unmount()
  })

  test('forgets the corrections once a later message is checked', async ($, on) => {
    fakeDisk(on)
    await $.classic.Stop(stop(WRONG_LINE))
    await $.classic.Stop(stop(RIGHT_LINE))
    await $.classic.Stop(stop(RIGHT_LINE))

    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

    expect(await ui.find({ type: 'Text', text: /^Fixed after being asked$/ })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: /^Correct$/ }))?.text).toBe('Correct')
    await ui.unmount()
  })

  test('shows the command and the failing line behind a wrong run claim', async ($, on) => {
    fakeDisk(on, { history: [ranCommand('node --test', FAILING_RUN, true)] })
    await $.classic.Stop(stop('All tests pass.'))

    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

    expect((await ui.find({ type: 'Text', text: /^\$/ }))?.text).toBe('$ node --test')
    expect((await ui.find({ type: 'Text', text: /timeout/ }))?.text).toBe('✖ timeout is five seconds (0.3ms)')
    expect((await ui.find({ type: 'Text', text: /latest test run/ }))?.text).toBe(
      'The latest test run failed and the message does not say so.',
    )
    await ui.unmount()
  })

  test('says when a narrower run passed after a wider one failed', async ($, on) => {
    fakeDisk(on, { history: [ranCommand('node --test', FAILING_RUN, true), ranCommand('node --test test/one.test.mjs', 'ℹ pass 1\nℹ fail 0')] })
    await $.classic.Stop(stop('All tests pass.'))

    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

    expect((await ui.find({ type: 'Text', text: /^\$/ }))?.text).toBe('$ node --test')
    expect((await ui.find({ type: 'Text', text: /has not passed since/ }))?.text).toBe(
      'A test run failed and has not passed since. The run that passed after it covers less.',
    )
    await ui.unmount()
  })

  test('says what was skipped when history could not be read', async ($, on) => {
    fakeDisk(on, { history: 'unreadable' })
    await $.classic.Stop(stop(RIGHT_LINE))

    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

    expect((await ui.find({ type: 'Text', text: /^Could not read/ }))?.props.color).toBe('warning')
    await ui.unmount()
  })

  test('says so when no message was checked yet', async $ => {
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

    expect((await ui.find({ type: 'Text' }))?.text).toBe('No message has been checked in this session yet.')
    await ui.unmount()
  })

  test('declines details an earlier version stored', async ($, on) => {
    on('state.get', () => ({ value: { value: { shape: 'ledger-0', value: { outcome: 'sent-back' } }, version: 1 } }))

    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

    expect((await ui.find({ type: 'Text' }))?.text).toBe('No message has been checked in this session yet.')
    await ui.unmount()
  })

  test('the /receipts command opens it', async ($, on) => {
    const open = fakePanes(on)
    on('command.register', () => ({ value: { command: 'receipts' } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))

    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    const result = await $.command.run({
      command: 'receipts',
      args: '',
      origin: { kind: 'composer' },
      presentation: { isFullscreen: false, columns: 120 },
    })

    expect(result.text).toBe('Receipts details opened.')
    expect([...open]).toEqual(['receipts-ledger'])
  })
})
