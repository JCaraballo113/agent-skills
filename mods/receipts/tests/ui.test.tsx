import type { On } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'
import { fakeDisk, ranCommand, stop } from './fakes'

const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const
const QUOTE = 'const chain = CHAINS.get(wallet.chainId)'
const WRONG_LINE = `The chain lookup is at \`src/screening.ts:7\` \`${QUOTE}\`.`
const RIGHT_LINE = `The chain lookup is at \`src/screening.ts:2\` \`${QUOTE}\`.`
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

describe('the band above the prompt', () => {
  test('says a message was sent back, on every surface', async ($, on) => {
    fakeDisk(on)
    await $.classic.Stop(stop(WRONG_LINE))

    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...BAND, surface })

      expect((await ui.find({ type: 'Text', text: /^Sent back$/ }))?.text).toBe('Sent back')
      expect((await ui.find({ type: 'Text', text: /hold up/ }))?.text).toBe('1 of 1 does not hold up')
      expect((await ui.find({ type: 'Text', text: /send-back/ }))?.text).toBe('send-back 1 of 3')
      expect((await ui.find({ type: 'Button', key: 'ledger' }))?.props.label).toBe('Open ledger')
      await ui.unmount()
    }
  })

  test('draws its marks as pictures where the surface has them, and as text on the terminal', async ($, on) => {
    fakeDisk(on)
    await $.classic.Stop(stop(WRONG_LINE))

    const desktop = await $.ui.mount({ ...BAND, surface: 'desktop' })
    expect((await desktop.findAll({ type: 'Svg' })).map(svg => svg.props.alt)).toEqual(['Sent back', 'send-back 1 of 3'])
    await desktop.unmount()

    const terminal = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect(await terminal.findAll({ type: 'Svg' })).toEqual([])
    expect((await terminal.find({ type: 'Text', text: /■/ }))?.text).toBe('■□□')
    await terminal.unmount()
  })

  test('counts what held up, and says what was unquoted', async ($, on) => {
    fakeDisk(on)
    await $.classic.Stop(stop(`${RIGHT_LINE} See also \`src/screening.ts:3-6\`.`))

    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

    expect((await ui.find({ type: 'Text', text: /hold up/ }))?.text).toBe('All hold up')
    expect((await ui.find({ type: 'Text', text: /citations/ }))?.text).toBe('2 citations · 1 unquoted')
    expect(await ui.find({ type: 'Text', text: /send-back/ })).toBeUndefined()
    await ui.unmount()
  })

  test('says how many send-backs it took once the message holds up', async ($, on) => {
    fakeDisk(on)
    await $.classic.Stop(stop(WRONG_LINE))
    await $.classic.Stop(stop(RIGHT_LINE))

    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

    expect((await ui.find({ type: 'Text', text: /Holds up/ }))?.text).toBe('Holds up after 1 send-back')
    await ui.unmount()
  })

  test('says when a message was let through still wrong', async ($, on) => {
    fakeDisk(on)
    for (let attempt = 0; attempt < 4; attempt++) await $.classic.Stop(stop(WRONG_LINE))

    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

    expect((await ui.find({ type: 'Text', text: /^Let through$/ }))?.text).toBe('Let through')
    expect((await ui.find({ type: 'Text', text: /still wrong/ }))?.text).toBe('1 of 1 still wrong')
    expect((await ui.find({ type: 'Text', text: /send-back/ }))?.text).toBe('send-back 3 of 3')
    await ui.unmount()
  })

  test('has no ledger button when there was nothing to check', async ($, on) => {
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

  test('its button opens the ledger, then closes it', async ($, on) => {
    fakeDisk(on)
    const open = fakePanes(on)
    await $.classic.Stop(stop(WRONG_LINE))

    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    await ui.press({ key: 'ledger' })

    expect([...open]).toEqual(['receipts-ledger'])
    expect((await ui.find({ type: 'Button', key: 'ledger' }))?.props.label).toBe('Close ledger')

    await ui.press({ key: 'ledger' })

    expect([...open]).toEqual([])
    expect((await ui.find({ type: 'Button', key: 'ledger' }))?.props.label).toBe('Open ledger')
    await ui.unmount()
  })
})

describe('the ledger pane', () => {
  test('strikes the wrong line and writes the right one beside it, on every surface', async ($, on) => {
    fakeDisk(on)
    await $.classic.Stop(stop(WRONG_LINE))

    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, surface })

      expect((await ui.find({ type: 'Text', text: /^Do not hold up$/ }))?.text).toBe('Do not hold up')
      expect((await ui.find({ type: 'Text', text: /^7$/ }))?.props.strikethrough).toBe(true)
      expect((await ui.find({ type: 'Text', text: /^2$/ }))?.props.weight).toBe('bold')
      expect((await ui.find({ type: 'Text', text: /quoted text/ }))?.text).toBe('The quoted text is at line 2, not 7.')
      expect((await ui.find({ type: 'Text', text: /Not checked/ }))?.text).toBe(
        'Not checked: reasoning. A correct quote with a wrong conclusion passes.',
      )
      await ui.unmount()
    }
  })

  test('keeps a corrected citation, with its strike, after the message holds up', async ($, on) => {
    fakeDisk(on)
    await $.classic.Stop(stop(WRONG_LINE))
    await $.classic.Stop(stop(RIGHT_LINE))

    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

    expect((await ui.find({ type: 'Text', text: /^Fixed after a send-back$/ }))?.text).toBe('Fixed after a send-back')
    expect((await ui.find({ type: 'Text', text: /^7$/ }))?.props.strikethrough).toBe(true)
    expect((await ui.find({ type: 'Text', text: /Corrected/ }))?.text).toBe('Corrected after a send-back.')
    expect(await ui.find({ type: 'Text', text: /^Hold up$/ })).toBeUndefined()
    await ui.unmount()
  })

  test('forgets the corrections once a later message is checked', async ($, on) => {
    fakeDisk(on)
    await $.classic.Stop(stop(WRONG_LINE))
    await $.classic.Stop(stop(RIGHT_LINE))
    await $.classic.Stop(stop(RIGHT_LINE))

    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

    expect(await ui.find({ type: 'Text', text: /^Fixed after a send-back$/ })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: /^Hold up$/ }))?.text).toBe('Hold up')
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

  test('says what was skipped when history could not be read', async ($, on) => {
    fakeDisk(on, { history: 'unreadable' })
    await $.classic.Stop(stop(RIGHT_LINE))

    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

    expect((await ui.find({ type: 'Text', text: /^History unreadable/ }))?.props.color).toBe('warning')
    await ui.unmount()
  })

  test('says so when no message was checked yet', async $ => {
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

    expect((await ui.find({ type: 'Text' }))?.text).toBe('No message has been checked in this session yet.')
    await ui.unmount()
  })

  test('declines a ledger an earlier version stored', async ($, on) => {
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

    expect(result.text).toBe('Receipts ledger opened.')
    expect([...open]).toEqual(['receipts-ledger'])
  })
})
