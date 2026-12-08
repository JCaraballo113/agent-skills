import type { Elements, RenderElement } from 'claude-code'
import type { Entry, Ledger } from '../types'
import { checkedCount, counts, detail, headline, sendBackLabel, SKIPPED } from './ledger'
import { CELLS_HEIGHT, cellsGlyphs, cellsSvg, cellsWidth, GLYPHS, LOGO_SVG, markSvg, NAMES, type Sign } from './marks'

export type Table = Pick<Elements['terminal'], 'Box' | 'Text' | 'Button'> & { Svg?: Elements['desktop']['Svg'] }

type Tone = 'error' | 'warning'

const MARK_SIZE = 14
const LOGO_SIZE = 20
const MARK_CELLS = 2
const CLAIM_SHARE = 0.45
const MAX_CLAIM_CELLS = 32
const MIN_CLAIM_CELLS = 12
const MAX_HELD_ROWS = 200

export function drawBand(t: Table, ledger: Ledger, isLedgerOpen: boolean, onToggle: () => unknown): RenderElement {
  const { Box, Text, Button } = t
  const tone = toneOf(ledger)
  const tally = counts(ledger)
  const hasLedger = checkedCount(ledger) > 0 || ledger.fixed.length > 0
  const frame = tone !== undefined && t.Svg !== undefined ? { borderStyle: 'round', borderColor: tone, paddingX: 1 } : {}

  return (
    <Box flexDirection="row" alignItems="center" gap={1} {...frame}>
      {mark(t, signOf(ledger))}
      <Text weight="semibold">Receipts</Text>
      <Text weight="medium" color={tone ?? 'text'}>
        {headline(ledger)}
      </Text>
      {tally !== '' && (
        <Text color="inactive" wrap="truncate-end">
          {tally}
        </Text>
      )}
      <Box flexGrow={1} />
      {ledger.sendBacks > 0 && sendBacks(t, ledger)}
      {hasLedger && <Button key="ledger" label={isLedgerOpen ? 'Hide details' : 'Show details'} onPress={onToggle} />}
    </Box>
  )
}

export function drawLedger(t: Table, ledger: Ledger | null, columns: number): RenderElement {
  const { Box, Text } = t

  if (ledger === null) {
    return (
      <Box flexDirection="column" paddingX={1}>
        <Text color="inactive">No message has been checked in this session yet.</Text>
      </Box>
    )
  }

  const tone = toneOf(ledger)
  const claimCells = Math.max(MIN_CLAIM_CELLS, Math.min(MAX_CLAIM_CELLS, Math.floor(columns * CLAIM_SHARE)))
  const wrongTitle = ledger.outcome === 'let-through' ? 'Still wrong' : 'Wrong'
  const hidden = ledger.held.length - MAX_HELD_ROWS

  return (
    <Box flexDirection="column" gap={1} paddingX={1}>
      <Box flexDirection="column">
        <Box flexDirection="row" alignItems="center" gap={1}>
          {t.Svg !== undefined && <t.Svg source={LOGO_SVG} alt="Receipts" width={LOGO_SIZE} height={LOGO_SIZE} />}
          <Text size="heading" weight="semibold" color={tone ?? 'text'}>
            {headline(ledger)}
          </Text>
        </Box>
        <Text color="inactive">{[counts(ledger), detail(ledger)].filter(part => part !== '').join('. ')}</Text>
        {ledger.sendBacks > 0 && sendBacks(t, ledger)}
        {!ledger.hasReadHistory && <Text color="warning">{SKIPPED}</Text>}
      </Box>
      {group(t, wrongTitle, ledger.wrong, entry => problemRow(t, entry, tone ?? 'error'))}
      {group(t, 'Fixed after being asked', ledger.fixed, entry => problemRow(t, entry, undefined))}
      {group(
        t,
        'Line numbers only',
        ledger.unquoted,
        entry => heldRow(t, entry, claimCells),
        'No code was quoted, or the quote was too short to prove anything, so only the line numbers were checked.',
      )}
      {group(
        t,
        'Correct',
        ledger.held.slice(0, MAX_HELD_ROWS),
        entry => heldRow(t, entry, claimCells),
        hidden > 0 ? `and ${hidden} more are correct.` : undefined,
        ledger.held.length,
      )}
      <Box flexDirection="column">
        <Text size="caption" color="inactive">
          Checked against: the files on disk, the lines Claude opened in this conversation, and the commands it ran.
        </Text>
        <Text size="caption" color="inactive">
          Not checked: Claude's reasoning. A correct quote can still come with a wrong conclusion.
        </Text>
      </Box>
    </Box>
  )
}

function group(
  t: Table,
  title: string,
  entries: readonly Entry[],
  row: (entry: Entry) => RenderElement,
  note?: string,
  count = entries.length,
): RenderElement | false {
  const { Box, Text } = t
  if (count === 0) return false

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={1}>
        <Text weight="semibold">{title}</Text>
        <Text color="inactive" tabular>
          {count}
        </Text>
      </Box>
      {entries.map(row)}
      {note !== undefined && (
        <Text size="caption" color="inactive">
          {note}
        </Text>
      )}
    </Box>
  )
}

function problemRow(t: Table, entry: Entry, tone: Tone | undefined): RenderElement {
  const { Box, Text } = t

  return (
    <Box flexDirection="row" gap={1} marginTop={1}>
      <Box width={MARK_CELLS} flexShrink={0}>
        {mark(t, entry.mark)}
      </Box>
      <Box flexDirection="column" flexGrow={1} flexShrink={1}>
        <Box flexDirection="row" gap={1}>
          {claim(t, entry, tone)}
          {entry.writtenIn !== undefined && (
            <Text size="caption" color="inactive">
              written in {entry.writtenIn}
            </Text>
          )}
        </Box>
        {entry.code !== undefined && (
          <Text mono color="inactive" wrap="truncate-end">
            {entry.code}
          </Text>
        )}
        {entry.output !== undefined && (
          <Text mono color={tone ?? 'inactive'} wrap="truncate-end">
            {entry.output}
          </Text>
        )}
        {entry.problem !== undefined && <Text color={tone === undefined ? 'inactive' : 'text'}>{entry.problem}</Text>}
      </Box>
    </Box>
  )
}

function heldRow(t: Table, entry: Entry, claimCells: number): RenderElement {
  const { Box, Text } = t

  return (
    <Box flexDirection="row" gap={1}>
      <Box width={MARK_CELLS} flexShrink={0}>
        {mark(t, entry.mark)}
      </Box>
      <Box width={claimCells} flexShrink={0}>
        {claim(t, entry, undefined)}
      </Box>
      {entry.code !== undefined && (
        <Text mono color="inactive" wrap="truncate-end">
          {entry.code}
        </Text>
      )}
    </Box>
  )
}

function claim(t: Table, entry: Entry, tone: Tone | undefined): RenderElement {
  const { Box, Text } = t

  if (entry.kind === 'command' || entry.kind === 'use') return <Text wrap="truncate-end">{entry.claim}</Text>
  if (entry.kind === 'name') {
    return (
      <Text mono wrap="truncate-end">
        {entry.claim}
      </Text>
    )
  }

  return (
    <Box flexDirection="row">
      <Text mono wrap="truncate-start">
        {entry.claim}:
      </Text>
      {entry.struckLines !== undefined && (
        <Text mono strikethrough color="inactive">
          {entry.struckLines}
        </Text>
      )}
      {entry.struckLines !== undefined && entry.lines !== undefined && <Text mono> </Text>}
      {entry.lines !== undefined && (
        <Text mono {...(entry.struckLines !== undefined && tone !== undefined ? { weight: 'bold' as const, color: tone } : {})}>
          {entry.lines}
        </Text>
      )}
    </Box>
  )
}

function sendBacks(t: Table, ledger: Ledger): RenderElement {
  const { Box, Text } = t
  const isAmber = ledger.outcome === 'let-through'
  const label = sendBackLabel(ledger)

  return (
    <Box flexDirection="row" alignItems="center" gap={1}>
      {t.Svg === undefined ? (
        <Text color={isAmber ? 'warning' : 'error'}>{cellsGlyphs(ledger.sendBacks, ledger.maxSendBacks)}</Text>
      ) : (
        <t.Svg
          source={cellsSvg(ledger.sendBacks, ledger.maxSendBacks, isAmber)}
          alt={label}
          width={cellsWidth(ledger.maxSendBacks)}
          height={CELLS_HEIGHT}
        />
      )}
      <Text color="inactive">{label}</Text>
    </Box>
  )
}

function mark(t: Table, sign: Sign): RenderElement {
  if (t.Svg !== undefined) return <t.Svg source={markSvg(sign)} alt={NAMES[sign]} width={MARK_SIZE} height={MARK_SIZE} />

  const colors: Partial<Record<Sign, Tone>> = { wrong: 'error', unopened: 'error', 'sent-back': 'error', 'let-through': 'warning' }
  const color = colors[sign]

  return <t.Text {...(color === undefined ? { color: 'inactive' } : { color })}>{GLYPHS[sign]}</t.Text>
}

function toneOf(ledger: Ledger): Tone | undefined {
  if (ledger.outcome === 'sent-back') return 'error'
  if (ledger.outcome === 'let-through') return 'warning'

  return undefined
}

function signOf(ledger: Ledger): Sign {
  if (ledger.outcome === 'sent-back') return 'sent-back'
  if (ledger.outcome === 'let-through') return 'let-through'

  return checkedCount(ledger) === 0 ? 'unquoted' : 'holds'
}
