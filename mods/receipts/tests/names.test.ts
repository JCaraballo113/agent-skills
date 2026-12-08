import { describe, expect, test } from 'claude-code/testing'
import { findNames, isDefinitionOf } from '../hooks/names'
import { CACHE, ORDERS, ORDER_SERVICE, REVIEW, WAREHOUSE, fakeDisk, ranCommand, read, stop, used } from './fakes'

const PROJECT = { [ORDERS]: ORDER_SERVICE }
const OPENED_NOTHING = [read(WAREHOUSE), read(CACHE)]
const OPENED_ORDERS = [read(ORDERS, ORDER_SERVICE)]
const CLAIM = 'The limit is checked in `enforce()` before anything is recorded.'

function names(message: string): string[] {
  return findNames(message).map(found => found.name)
}

describe('finding names from the code', () => {
  test('reads names in backticks, calls, dotted names and bare camelCase or snake_case', () => {
    expect(names('`OrderService.enforce()` calls recordOrder and `this.limitFor(order)`, then reads TTL_MS.')).toEqual([
      'OrderService',
      'enforce',
      'recordOrder',
      'limitFor',
      'TTL_MS',
    ])
  })

  test('a plain word is a name only in backticks or written as a call', () => {
    expect(names('`enforce` is the gate.')).toEqual(['enforce'])
    expect(names('It must call enforce() first.')).toEqual(['enforce'])
    expect(names('We enforce the limit and record it.')).toEqual([])
  })

  test('reads component tags and constants in backticks', () => {
    expect(names('`<OrderCard />` reads `DEPOTS` once.')).toEqual(['OrderCard', 'DEPOTS'])
  })

  test('leaves out branch and script names, file names, file references, hosts and plurals', () => {
    expect(names('Merged to `main` and ran `build`. See quoteService.ts, `src/a.ts:3` and localhost:3000. Changed file(s).')).toEqual([])
  })

  test('leaves out short plain words, even as calls', () => {
    expect(names('`DEPOTS.get(parcel.id)` returns the depot, `id` is the key and `get()` reads it.')).toEqual(['DEPOTS'])
  })

  test('leaves out code blocks', () => {
    expect(names(['Before.', '```ts', 'recordOrder(order)', '```', 'After `limitFor`.'].join('\n'))).toEqual(['limitFor'])
  })

  test('counts each name once and says which line it was first on', () => {
    expect(findNames('First line.\n`limitFor` here.\nlimitFor() again.')).toEqual([{ name: 'limitFor', foundAtLine: 2 }])
  })
})

describe('telling where a name is defined', () => {
  const DEFINITIONS: [name: string, line: string][] = [
    ['locate', 'export function locate(parcel) {'],
    ['walk', 'export async function* walk(tree) {'],
    ['OrderService', 'export default class OrderService extends Base {'],
    ['OrderRules', 'export interface OrderRules {'],
    ['Tier', "type Tier = 'free' | 'paid'"],
    ['Side', 'export enum Side {'],
    ['TTL_MS', 'export const TTL_MS = 30_000'],
    ['TTL_MS', 'TTL_MS = 30'],
    ['send', '  const send = async (order) => {'],
    ['limitFor', 'export const limitFor = (order) => {'],
    ['enforce', '  async enforce(order) {'],
    ['recordOrder', '  private recordOrder(order) {'],
    ['enforce', '  enforce(order: Order): Promise<void> {'],
    ['enforce', '  private async enforce('],
    ['enforce', '  enforce = async (order) => {'],
    ['enforce', '  enforce: async order => {'],
    ['check_parcel', 'def check_parcel(parcel):'],
    ['check_parcel', '    async def check_parcel(self, parcel):'],
    ['OrderService', 'class OrderService(Base):'],
    ['Enforce', 'func (s *Service) Enforce(order Order) error {'],
    ['enforce', 'pub(crate) async fn enforce(order: Order) -> Result<()> {'],
    ['OrderService', 'pub struct OrderService {'],
    ['sendOrder', '    function sendOrder(uint256 amount) external returns (uint256) {'],
    ['Vault', 'contract Vault is Ownable {'],
  ]
  const OTHER_LINES: [name: string, line: string][] = [
    ['recordOrder', '    return this.recordOrder(order)'],
    ['enforce', '  enforce(order)'],
    ['enforce', '  await enforce(order, {'],
    ['enforce', '  enforce(order).then(() => {'],
    ['enforce', '  if (enforce(order)) {'],
    ['enforce', "import { enforce } from './limits'"],
    ['enforce', 'export { enforce }'],
    ['enforce', '// function enforce is gone'],
    ['enforce', "  it('enforce', function () {"],
    ['enforce', '  enforceAll(order) {'],
    ['enforce', 'export function enforceAll(order) {'],
    ['limit', '    const limit = limitFor(order)'],
    ['limitFor', '    const limit = limitFor(order)'],
    ['force', 'export function enforce(order) {'],
  ]

  for (const [name, line] of DEFINITIONS) {
    test(`"${line.trim()}" defines ${name}`, () => {
      expect(isDefinitionOf(name, line)).toBe(true)
    })
  }

  for (const [name, line] of OTHER_LINES) {
    test(`"${line.trim()}" does not define ${name}`, () => {
      expect(isDefinitionOf(name, line)).toBe(false)
    })
  }
})

describe('checking that named code was opened where it is defined', () => {
  test('asks for a fix when the message names code whose definition was never opened', async ($, on) => {
    fakeDisk(on, { files: PROJECT, history: OPENED_NOTHING })

    const result = await $.classic.Stop(stop(CLAIM))

    expect(result.block).toBe(
      [
        'receipts: you named 1 piece of code in your last message without opening where it is defined.',
        '- `enforce`: defined at app/src/order.service.ts line 2',
        'Open those lines, then check what you said about each one against the code. If the code does not do what you said, fix the claim or take it out. A search hit, or a subagent\'s report, does not count as opening them.',
      ].join('\n'),
    )
  })

  test('says "they" for more than one, and names every place', async ($, on) => {
    fakeDisk(on, { files: PROJECT, history: OPENED_NOTHING })

    const result = await $.classic.Stop(stop('`OrderService.enforce()` throws over the limit, then calls recordOrder.'))

    expect(result.block).toContain('you named 3 pieces of code in your last message without opening where they are defined.')
    expect(result.block).toContain('- `OrderService`: defined at app/src/order.service.ts line 1')
    expect(result.block).toContain('- `recordOrder`: defined at app/src/order.service.ts line 10')
  })

  test('lets the message through once the definition was opened', async ($, on) => {
    const statuses: (string | undefined)[] = []
    fakeDisk(on, { files: PROJECT, history: OPENED_ORDERS, statuses })

    const result = await $.classic.Stop(stop(CLAIM))

    expect(result.block).toBeUndefined()
    expect(statuses).toEqual(['receipts: checked 1 name from the code, all correct'])
  })

  test('a search hit on the first line of a definition does not count as opening it', async ($, on) => {
    const hit = ranCommand('grep -rn enforce app', 'app/src/order.service.ts:2:  async enforce(order) {')
    fakeDisk(on, { files: PROJECT, history: [hit] })

    const result = await $.classic.Stop(stop(CLAIM))

    expect(result.block).toContain('- `enforce`: defined at app/src/order.service.ts line 2')
  })

  test('a one-line definition counts as opened when that line was seen', async ($, on) => {
    fakeDisk(on, { history: [ranCommand('grep -rn TTL_MS .', 'packages/core/src/cache.ts:1:export const TTL_MS = 30_000')] })

    const result = await $.classic.Stop(stop('The cache keeps entries for `TTL_MS`.'))

    expect(result.block).toBeUndefined()
  })

  test('code the writer wrote in this conversation counts as opened', async ($, on) => {
    const wrote = used('Write', { file_path: ORDERS, content: ORDER_SERVICE }, 'File created')
    fakeDisk(on, { files: PROJECT, history: [wrote] })

    const result = await $.classic.Stop(stop(CLAIM))

    expect(result.block).toBeUndefined()
  })

  test('opening one of several definitions is enough', async ($, on) => {
    const other = '/repo/app/src/legacy.ts'
    const legacy = 'export function enforce(order) {\n  return legacyCheck(order)\n}\n'
    fakeDisk(on, { files: { ...PROJECT, [other]: legacy }, history: [read(other, legacy)] })

    const result = await $.classic.Stop(stop(CLAIM))

    expect(result.block).toBeUndefined()
  })

  test('names every place when none of several definitions was opened', async ($, on) => {
    const other = '/repo/app/src/legacy.ts'
    const legacy = 'export function enforce(order) {\n  return legacyCheck(order)\n}\n'
    fakeDisk(on, { files: { ...PROJECT, [other]: legacy }, history: OPENED_NOTHING })

    const result = await $.classic.Stop(stop(CLAIM))

    expect(result.block).toContain('- `enforce`: defined at app/src/order.service.ts line 2 and app/src/legacy.ts line 1')
  })

  test('leaves alone names this project does not define', async ($, on) => {
    const statuses: (string | undefined)[] = []
    fakeDisk(on, { files: PROJECT, history: OPENED_NOTHING, statuses })

    const result = await $.classic.Stop(stop('`useEffect` runs after render, `Promise.all` waits for both, and GitHub shows `audit()` calls.'))

    expect(result.block).toBeUndefined()
    expect(statuses).toEqual(['receipts: nothing to check'])
  })

  test('a definition in a document does not count as the project defining it', async ($, on) => {
    fakeDisk(on, { files: { '/repo/app/notes.md': 'export function enforce(order) {\n' }, history: OPENED_NOTHING })

    const result = await $.classic.Stop(stop(CLAIM))

    expect(result.block).toBeUndefined()
  })

  test('checks names in a document the writer wrote, and says which document', async ($, on) => {
    const wrote = used('Write', { file_path: REVIEW, content: CLAIM }, 'File created')
    fakeDisk(on, { files: { ...PROJECT, [REVIEW]: CLAIM }, history: [wrote] })

    const result = await $.classic.Stop(stop('Review written.'))

    expect(result.block).toContain('- `enforce` (in review.md): defined at app/src/order.service.ts line 2')
  })

  test('is skipped when the conversation cannot be read', async ($, on) => {
    fakeDisk(on, { files: PROJECT, history: 'unreadable' })

    const result = await $.classic.Stop(stop(CLAIM))

    expect(result.block).toBeUndefined()
  })

  test('is skipped outside a git repository', async ($, on) => {
    const statuses: (string | undefined)[] = []
    fakeDisk(on, { files: PROJECT, history: OPENED_NOTHING, statuses, isRepository: false })

    const result = await $.classic.Stop(stop(CLAIM))

    expect(result.block).toBeUndefined()
    expect(statuses).toEqual(['receipts: nothing to check'])
  })

  test('counts names beside file references in the line under the text box', async ($, on) => {
    const statuses: (string | undefined)[] = []
    const passed = ranCommand('node --test', 'ℹ pass 3\nℹ fail 0')
    fakeDisk(on, { files: PROJECT, history: [read(WAREHOUSE), ...OPENED_ORDERS, passed], statuses })

    await $.classic.Stop(stop('`src/warehouse.ts:1` `export function locate(parcel) {` runs before `OrderService.enforce()`. All tests pass.'))

    expect(statuses).toEqual(['receipts: checked 1 file reference, 2 names from the code and 1 claim about a command, all correct'])
  })
})

describe('named code in the details panel', () => {
  const PANE = {
    plugin: 'receipts',
    component: 'Pane',
    requestId: 'receipts-ledger',
    surface: 'desktop',
    props: { title: 'Receipts', isFocused: false, bodyColumns: 48, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
  } as const

  test('says where an unopened name is defined', async ($, on) => {
    fakeDisk(on, { files: PROJECT, history: OPENED_NOTHING })
    await $.classic.Stop(stop(CLAIM))

    const ui = await $.ui.mount(PANE)

    expect((await ui.find({ type: 'Text', text: /^enforce$/ }))?.props.mono).toBe(true)
    expect((await ui.find({ type: 'Text', text: /^Defined at/ }))?.text).toBe(
      'Defined at app/src/order.service.ts line 2. Those lines were not opened in this conversation.',
    )
    await ui.unmount()
  })

  test('lists an opened name as correct, with where it is defined', async ($, on) => {
    fakeDisk(on, { files: PROJECT, history: OPENED_ORDERS })
    await $.classic.Stop(stop(CLAIM))

    const ui = await $.ui.mount(PANE)

    expect((await ui.find({ type: 'Text', text: /^Correct$/ }))?.text).toBe('Correct')
    expect((await ui.find({ type: 'Text', text: /order\.service/ }))?.text).toBe('app/src/order.service.ts:2')
    await ui.unmount()
  })
})
