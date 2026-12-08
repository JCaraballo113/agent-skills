import { DOCUMENT, withoutFencedBlocks } from './receipts'

export type RunKind = 'test' | 'type-check' | 'lint' | 'build'

export type RunClaim = {
  kind: RunKind
  text: string
}

export type RunFailure = {
  claim: RunClaim
  problem: string
  reason: 'not-run' | 'failed' | 'stale'
  command?: string
  output?: string
}

type RunProblem = Omit<RunFailure, 'claim'>

export type ToolUse = {
  tool: string
  input: Record<string, unknown>
  text?: string
  isError?: boolean
  result?: unknown
}

type Run = {
  at: number
  command: string
  failure: string | undefined
}

export type RunLog = {
  uses: number
  lastCodeChangeAt: number
  latest: Partial<Record<RunKind, Run>>
}

const KINDS: readonly RunKind[] = ['test', 'type-check', 'lint', 'build']
const MAX_SHOWN_LENGTH = 100
const FILE_WRITING_TOOLS = new Set(['Write', 'Edit', 'NotebookEdit'])
const TASK_RUNNER =
  /\b(?:pnpm|npm|yarn|bun|turbo|nx|make|just|cargo|go|deno|dotnet|mvn|gradle|gradlew|rake|mix|forge|claude plugin)\b/
    .source
const SAME_COMMAND = /[^|;&\n]*/.source

const COMMANDS: Record<RunKind, RegExp> = {
  test: new RegExp(
    `${TASK_RUNNER}${SAME_COMMAND}\\b(?:test|tests|e2e|spec)\\b|\\b(?:vitest|jest|pytest|mocha|playwright|rspec|phpunit|ctest|tox|unittest)\\b|\\bnode\\s+--test\\b`,
  ),
  'type-check': new RegExp(
    `\\b(?:tsc|tsgo|mypy|pyright)\\b|${TASK_RUNNER}${SAME_COMMAND}\\b(?:typecheck|type-check|check-types|vet)\\b|\\bcargo\\s+check\\b`,
  ),
  lint: new RegExp(
    `\\b(?:eslint|oxlint|biome|ruff|rubocop|clippy|golangci-lint|stylelint|flake8|pylint)\\b|${TASK_RUNNER}${SAME_COMMAND}\\blint\\b`,
  ),
  build: new RegExp(`${TASK_RUNNER}${SAME_COMMAND}\\bbuild\\b|\\bxcodebuild\\b`),
}

const SUBJECTS: Record<RunKind, string> = {
  test: 'tests?|test suite|suite',
  'type-check': 'type-?checks?|tsc',
  lint: 'lint(?:er|ing)?|eslint',
  build: 'build',
}
const ANY_SUBJECT = [...Object.values(SUBJECTS), 'prettier|format(?:ting)?|validation'].join('|')
const QUALIFIER = '(?:(?!fail|broke|but\\b|not\\b|no\\b|except|while|though|however)[\\w-]+ ){0,2}'
const LIST_GAP = `(?:,| and| also| all| now| still| both| run| runs| --?[\\w-]+| \\(\\d[\\d,]*(?: \\w+)?\\)| \\d[\\d,]*| ${QUALIFIER}(?:${ANY_SUBJECT}))*`
const PASSED =
  '(?:pass(?:es|ed|ing)?|succeed(?:s|ed)?|(?:is|are) (?:all |now |both )?(?:clean|green|passing)|exits? (?:with )?0)\\b(?! (?:the|a|an|it|its|them|this|that|through|to|into|in|on)\\b)'

const OTHER_CLAIMS: Record<RunKind, readonly RegExp[]> = {
  test: [/\b\d+ of \d+ pass(?:es|ed|ing)?\b/i, /\b\d+ pass(?:ed)?,? (?:and )?\d+ fail/i],
  'type-check': [/\bno type errors\b/i],
  lint: [/\bno lint (?:errors|problems)\b/i],
  build: [/\b(?:builds|compiles) (?:cleanly|successfully|fine)\b/i],
}

const CLAIMS: Record<RunKind, readonly RegExp[]> = {
  test: claimPatterns('test'),
  'type-check': claimPatterns('type-check'),
  lint: claimPatterns('lint'),
  build: claimPatterns('build'),
}

function claimPatterns(kind: RunKind): RegExp[] {
  return [new RegExp(`\\b(?:${SUBJECTS[kind]})${LIST_GAP} ${PASSED}`, 'i'), ...OTHER_CLAIMS[kind]]
}

const FAILURES: Record<RunKind, readonly RegExp[]> = {
  test: [
    /^\s*[1-9]\d*\s+(?:fail|failed|failing|failures?)\b/i,
    /\b[1-9]\d* failed\b/i,
    /\bfail(?:ed|ures?)?:? [1-9]\d*\b/i,
    /^\s*(?:FAIL|not ok|✗|✖|×|\(fail\))(?:\s|$)/,
    /\b(?:AssertionError|ERR_ASSERTION)\b/,
  ],
  'type-check': [/\berror TS\d+/, /\bFound [1-9]\d* errors?\b/, /\berror\[E\d+\]/],
  lint: [/\b[1-9]\d* (?:problems?|errors?)\b/i, /^\s*✖/],
  build: [/\b(?:build failed|failed to compile|compilation failed)\b/i, /\berror TS\d+/, /\bERR!/],
}

const PASSING_LINE = /^\s*(?:\(pass\)|✓|✔|PASS\b|ok\b)/i
const NONZERO_EXIT = /\bexit(?:ed with| code| status)?:? [1-9]\d*\b/i
const HIDES_EXIT_STATUS = /(?<!\|)\|(?!\|)/
const TEST_RESULT = /\b\d+ (?:tests? )?pass(?:ed|ing)?\b|\bpass(?:ed)?:? \d+|\bPASS\b|\bpassed\b|✓|✔|^\s*ok\b/im
export const NOT_A_CLAIM =
  /\b(?:if|once|when|whether|until|unless|ensure|ensures|make sure|should|would|will|must|needs? to|so that|expect(?:s|ed)?|want|reported|reports|says|said|claims?|claimed|according to|didn't|did not|haven't|have not|hasn't|has not|not yet|can't|cannot|without)\b/i
const NOT_A_CLAIM_BEFORE = /\b(?:to|make|makes|making|get|gets|getting|let|lets)(?: the| all| all the| my| our| those)?\s*$/i
const ADMITS_FAILURE = /\b[1-9]\d* fail|\bfail(?:s|ed|ing|ures)\b/i
const QUOTED = /"[^"\n]*"|“[^”\n]*”/g
const SENTENCE_END = /(?<=[.!?:;])\s+|\n+/
const IN_PLACE_EDIT =
  /\bsed\s+(?:-[a-zA-Z]*i|--in-place)|\bperl\s+-[a-zA-Z]*i|\.write_text\(|\bgit\s+(?:apply|restore|merge|rebase|pull|cherry-pick|revert)\b|\bgit\s+reset\s+--hard\b|\bgit\s+stash\s+(?:pop|apply)\b|(?<![0-9&>])>{1,2}\s*[^\s&|;>]+\.(?:tsx?|jsx?|mjs|cjs|py|rb|go|rs|java|kt|swift|c|h|cpp|cs|php|sol|sql|sh|ya?ml|toml|json)\b/

export function emptyRunLog(): RunLog {
  return { uses: 0, lastCodeChangeAt: 0, latest: {} }
}

export function noteRun(log: RunLog, use: ToolUse): void {
  log.uses += 1

  const command = use.input.command
  if (typeof command === 'string') {
    if (IN_PLACE_EDIT.test(command)) log.lastCodeChangeAt = log.uses
    if (!isFinished(use)) return

    const output = use.text ?? ''
    for (const kind of KINDS) {
      if (!COMMANDS[kind].test(command)) continue

      log.latest[kind] = { at: log.uses, command: shown(command), failure: failureOf(kind, command, use.isError === true, output) }
    }

    return
  }

  const path = use.input.file_path ?? use.input.notebook_path
  if (FILE_WRITING_TOOLS.has(use.tool) && typeof path === 'string' && !DOCUMENT.test(path)) log.lastCodeChangeAt = log.uses
}

export function findRunClaims(message: string): RunClaim[] {
  const claims = new Map<RunKind, RunClaim>()

  for (const sentence of sentencesOf(message)) {
    if (sentence.endsWith('?')) continue

    for (const kind of KINDS) {
      if (claims.has(kind)) continue

      const match = CLAIMS[kind].map(pattern => pattern.exec(sentence)).find(found => found !== null)
      if (match === undefined || match === null) continue
      const before = sentence.slice(0, match.index)
      if (NOT_A_CLAIM.test(before) || NOT_A_CLAIM_BEFORE.test(before)) continue

      claims.set(kind, { kind, text: shown(sentence) })
    }
  }

  return KINDS.flatMap(kind => claims.get(kind) ?? [])
}

export function checkRunClaims(claims: readonly RunClaim[], log: RunLog, message: string): RunFailure[] {
  const hasAdmittedFailure = ADMITS_FAILURE.test(message)

  return claims.flatMap(claim => {
    const problem = problemWith(claim.kind, log, hasAdmittedFailure)
    return problem === undefined ? [] : [{ claim, ...problem }]
  })
}

export function commandFor(log: RunLog, kind: RunKind): string | undefined {
  return log.latest[kind]?.command
}

export function describeRunFailures(failures: readonly RunFailure[]): string {
  const subject = failures.length === 1 ? '1 claim in your last message about a command\'s result does' : `${failures.length} claims in your last message about a command's result do`

  return [
    `receipts: ${subject} not match what you ran in this conversation.`,
    ...failures.map(({ claim, problem }) => `- "${claim.text}": ${problem}`),
    'Run the command now and report what it printed. If you did not run it, say so plainly, or say who reported the result.',
  ].join('\n')
}

function problemWith(kind: RunKind, log: RunLog, hasAdmittedFailure: boolean): RunProblem | undefined {
  const latest = log.latest[kind]

  if (latest === undefined) {
    return { reason: 'not-run', problem: `you have not run a ${kind} command in this conversation.` }
  }

  const { command, failure } = latest
  if (failure !== undefined) {
    if (hasAdmittedFailure) return undefined
    return {
      reason: 'failed',
      command,
      output: failure.replaceAll('`', ''),
      problem: `your latest ${kind} run failed (\`${command}\`: ${failure}) and your message does not say so.`,
    }
  }
  if (latest.at < log.lastCodeChangeAt) {
    return { reason: 'stale', command, problem: `you changed files after your last passing ${kind} run (\`${command}\`).` }
  }

  return undefined
}

function isFinished(use: ToolUse): boolean {
  if (use.input.run_in_background === true) return false

  const result = use.result
  if (typeof result !== 'object' || result === null) return true

  const isInBackground = 'backgroundTaskId' in result && result.backgroundTaskId !== undefined
  const isInterrupted = 'interrupted' in result && result.interrupted === true

  return !isInBackground && !isInterrupted
}

function failureOf(kind: RunKind, command: string, isError: boolean, output: string): string | undefined {
  const patterns = [...FAILURES[kind], NONZERO_EXIT]
  const line = output
    .split('\n')
    .find(candidate => !PASSING_LINE.test(candidate) && patterns.some(pattern => pattern.test(candidate)))

  if (line !== undefined) return `\`${shown(line)}\``
  if (isError) return 'it exited with an error'

  const isResultHidden = kind === 'test' && HIDES_EXIT_STATUS.test(command) && !TEST_RESULT.test(output)
  return isResultHidden ? 'a pipe hid its exit status and the output you kept shows no result' : undefined
}

function sentencesOf(message: string): string[] {
  return withoutFencedBlocks(message)
    .split('\n')
    .filter(line => !/^\s*>/.test(line))
    .join('\n')
    .replace(QUOTED, '')
    .replace(/[`*_]/g, '')
    .split(SENTENCE_END)
    .map(sentence => sentence.trim())
    .filter(sentence => sentence !== '')
}

function shown(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > MAX_SHOWN_LENGTH ? `${flat.slice(0, MAX_SHOWN_LENGTH)}…` : flat
}
