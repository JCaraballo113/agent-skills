import { DOCUMENT, withoutFencedBlocks } from './receipts'

export type RunKind = 'test' | 'type-check' | 'lint' | 'build'

export type RunClaim = {
  kind: RunKind
  text: string
  count?: number
  isGeneral?: boolean
}

export type RunFailure = {
  claim: RunClaim
  problem: string
  reason: 'not-run' | 'failed' | 'narrower' | 'stale' | 'count'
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
  targets: readonly string[]
  testsPassed: number
}

export type RunLog = {
  uses: number
  lastCodeChangeAt: number
  latest: Partial<Record<RunKind, Run>>
  unresolved: Partial<Record<RunKind, readonly Run[]>>
  passingTestRuns: readonly Run[]
}

type Word = {
  text: string
  isQuoted: boolean
}

const KINDS: readonly RunKind[] = ['test', 'type-check', 'lint', 'build']
const MAX_SHOWN_LENGTH = 100
const FILE_WRITING_TOOLS = new Set(['Write', 'Edit', 'NotebookEdit'])
const TASK_RUNNER =
  /\b(?:pnpm|npm|yarn|bun|turbo|nx|make|just|cargo|go|deno|dotnet|mvn|gradle|gradlew|rake|mix|forge|claude plugin)\b/
    .source
const SAME_COMMAND = /[^|;&\n]*/.source

const TASK_RUNNERS = wordSet('pnpm npm yarn bun turbo nx make just cargo go deno dotnet mvn gradle gradlew rake mix forge claude')
const PACKAGE_MANAGERS = wordSet('pnpm npm yarn bun pip pip3 uv cargo go deno gem bundle composer')
const NOT_A_RUN_VERBS = wordSet(
  'add install i ci remove rm uninstall update up upgrade outdated why list ls info view init create link unlink publish pack audit config store cache dedupe prune rebuild import patch login logout whoami search sync lock get mod doc fetch clean new require pip tool',
)
const OTHER_PROGRAMS = wordSet(
  'cat less more head tail grep rg ag ls echo printf which whereis type command man rm mv cp mkdir touch chmod chown ln git gh sed awk wc diff tree stat file jq yq curl wget brew apt apt-get open code cd export source kill pkill sleep tar zip unzip du df sort uniq cut tr basename dirname realpath',
)
const WRAPPERS = wordSet('time sudo env exec nohup nice')
const RUNS_ANOTHER_PROGRAM = ['exec', 'dlx', 'x']
const SHELLS = wordSet('bash sh zsh dash fish')
const ONLY_ASKS = wordSet('--version --help --init --print-config --showConfig --show-config')
const TOOLS: Record<RunKind, ReadonlySet<string>> = {
  test: wordSet('vitest jest pytest mocha playwright rspec phpunit ctest tox unittest'),
  'type-check': wordSet('tsc tsgo mypy pyright'),
  lint: wordSet('eslint oxlint biome ruff rubocop clippy golangci-lint stylelint flake8 pylint'),
  build: wordSet('xcodebuild'),
}
const SCRIPTS: Record<RunKind, ReadonlySet<string>> = {
  test: wordSet('test tests e2e spec'),
  'type-check': wordSet('typecheck type-check check-types vet'),
  lint: wordSet('lint'),
  build: wordSet('build'),
}
const PAIRS: Record<RunKind, readonly (readonly [string, string])[]> = {
  test: [['node', '--test']],
  'type-check': [['cargo', 'check']],
  lint: [],
  build: [],
}
const FLAGS_WITH_A_VALUE = wordSet(
  '-t -k -g -p -F -C -run --grep --filter --testNamePattern --testPathPattern --project --scope --workspace --cwd --prefix --dir --since --shard',
)
const NARROWING_FLAGS = new Set([...FLAGS_WITH_A_VALUE, ...wordSet('--only --changed --related --affected')])
const NOT_TARGETS = wordSet('run watch check test lint build exec ci . ./... --')
const HEREDOC = /(<<-?\s*(['"]?)(\w+)\2[^\n]*)\n[\s\S]*?\n[ \t]*\3(?=\n|$)/g
const LINE_CONTINUATION = /\\\n/g
const PIECE = /"(?:[^"\\]|\\.)*"|'[^']*'|\d*(?:>>?|<)&?\d*|&>>?|&&|\|\||[;|&\n]|[^\s"';|&<>]+/g
const PART_END = /^(?:&&|\|\||[;|&\n])$/
const REDIRECT = /^(?:\d*(?:>>?|<)&?\d*|&>>?)$/
const NAMES_A_FILE = /[<>]$/
const QUOTE = /^["']/
const BRACKETS = /^[({]+|[)}]+$/g
const ASSIGNMENT = /^\w+=/
const SHELL_COMMAND_FLAG = /^-[a-z]*c$/
const VERSION = /@[\w.-]+$/
const PATH_LIKE = /[/.]/
const SCRIPT_PARTS = /[:_-]/
const PASSED_COUNTS = [/\b(\d[\d,]*) (?:tests? )?pass(?:ed|ing)?\b/gi, /\bpass(?:ed)?:? (\d[\d,]*)\b/gi]
const CLAIMED_TESTS = [
  /\b(\d[\d,]*) (?:(?!the\b|all\b|of\b|our\b|my\b|its\b)[\w-]+ )?tests?\b/i,
  /\btests? \((\d[\d,]*)\)/i,
  /\b(\d[\d,]*) (?:of \d[\d,]* )?pass(?:es|ed|ing)?\b/i,
]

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

const STAND_IN = '(?:they|it|all of them|everything)'
const GENERAL_CLAIM = new RegExp(`\\b(?:all (?:the |of the )?checks|every check|everything)${LIST_GAP} ${PASSED}`, 'i')
const ELSEWHERE = /\b(?:CI|pipeline|workflow|GitHub|pull request|PR|remote|actions?)\b/
const ABOUT: Record<RunKind, RegExp> = {
  test: about('test'),
  'type-check': about('type-check'),
  lint: about('lint'),
  build: about('build'),
}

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
  return [
    new RegExp(`\\b(?:${SUBJECTS[kind]})${LIST_GAP} ${PASSED}`, 'i'),
    new RegExp(`\\b(?:${SUBJECTS[kind]})\\b[^.;:!?]{0,60}?(?:,| and| -| —) ${STAND_IN} (?:(?:all|now|still|both) )*${PASSED}`, 'i'),
    ...OTHER_CLAIMS[kind],
  ]
}

function about(kind: RunKind): RegExp {
  return new RegExp(`\\b(?:${SUBJECTS[kind]})\\b`, 'i')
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
const CONDITION_OR_REPORT = /\b(?:if|once|when|whether|until|unless|so that|reported|reports|says|said|claims?|claimed|according to)\b/i
const HEDGE =
  /\b(?:ensure|ensures|make sure|should|would|will|must|needs? to|expect(?:s|ed)?|want|didn't|did not|haven't|have not|hasn't|has not|not yet|can't|cannot|without)\b/i
const NOT_A_CLAIM_BEFORE = /\b(?:to|make|makes|making|get|gets|getting|let|lets)(?: the| all| all the| my| our| those)?\s*$/i
const CLAUSE_START = /,|—|–| - |\(/
const CLAUSE_END = /,|;|—|–| - |\bbut\b|\band\b|\bwhile\b|\bthough\b/i
const ADMITS_FAILURE = /\b[1-9]\d* fail|\bfail(?:s|ed|ing|ures?)\b|\bstill fail\b|\b(?:do|does|did)(?: not|n['’]t) (?:all |yet )?pass\b/i
const ALREADY_OVER =
  /\b(?:fix(?:ed|es|ing)?|resolv(?:ed?|es|ing)|repair(?:ed|s|ing)?|address(?:ed|es|ing)?|correct(?:ed|s|ing)?|was|were|had been|used to|previously|formerly|earlier|originally|initially|no longer)\b/i
const OVER_AFTERWARDS = /^\S+\s+(?:at first|before|earlier|previously|initially|originally)\b/i
const DENIED = /\b(?:no|zero|0|without|not|never|nothing)\b[^,;]*$|n['’]t\b[^,;]*$/i
const QUOTED = /"[^"\n]*"|“[^”\n]*”/g
const SENTENCE_END = /(?<=[.!?:;])\s+|\n+/
const CODE_FILE = /\.(?:tsx?|jsx?|mjs|cjs|py|rb|go|rs|java|kt|swift|c|h|cpp|cs|php|sol|sql|sh|ya?ml|toml|json)\b/.source
const IN_PLACE_EDIT = new RegExp(
  [
    /\bsed\s+(?:-[a-zA-Z]*i|--in-place)|\bperl\s+-[a-zA-Z]*i|\.write_text\(/.source,
    /\bgit\s+(?:apply|restore|merge|rebase|pull|cherry-pick|revert)\b|\bgit\s+reset\s+--hard\b/.source,
    /\bgit\s+stash\b(?!\s+(?:list|show)\b)/.source,
    /\bgit\s+(?:checkout|switch)\b(?![^|;&\n]*\s-(?:[bBcC]|-create|-orphan)\b)/.source,
    `(?<![0-9&>])>{1,2}\\s*[^\\s&|;>]+${CODE_FILE}`,
    `\\b(?:mv|cp|rm)\\s${SAME_COMMAND}${CODE_FILE}`,
    `\\b(?:prettier|biome|eslint|oxlint|ruff|stylelint|rubocop|dprint)\\b${SAME_COMMAND}\\s(?:--write|-w|--fix|--apply|--apply-unsafe)\\b`,
    /\b(?:cargo\s+fmt|go\s+fmt|gofmt\s+-w|ruff\s+format)\b/.source,
    `${TASK_RUNNER}${SAME_COMMAND}\\b(?:format|fmt)\\b(?![:\\s-]*check)`,
  ].join('|'),
)

export function emptyRunLog(): RunLog {
  return { uses: 0, lastCodeChangeAt: 0, latest: {}, unresolved: {}, passingTestRuns: [] }
}

export function noteRun(log: RunLog, use: ToolUse): void {
  log.uses += 1

  const command = use.input.command
  if (typeof command === 'string') {
    if (IN_PLACE_EDIT.test(command)) log.lastCodeChangeAt = log.uses
    if (!isFinished(use)) return

    const output = use.text ?? ''
    const parts = partsOf(command)
    for (const kind of KINDS) {
      const targets = targetsOf(kind, parts)
      if (targets === undefined) continue

      const failure = failureOf(kind, command, use.isError === true, output)
      const run = { at: log.uses, command: shown(command), failure, targets, testsPassed: failure === undefined ? testsPassedIn(output) : 0 }
      const unresolved = (log.unresolved[kind] ?? []).filter(earlier => !covers(run, earlier))

      log.latest[kind] = run
      log.unresolved[kind] = failure === undefined ? unresolved : [...unresolved, run]
      if (kind === 'test') log.passingTestRuns = [...log.passingTestRuns.filter(earlier => !hasSameTargets(run, earlier)), ...(failure === undefined ? [run] : [])]
    }

    return
  }

  const path = use.input.file_path ?? use.input.notebook_path
  if (FILE_WRITING_TOOLS.has(use.tool) && typeof path === 'string' && !DOCUMENT.test(path)) log.lastCodeChangeAt = log.uses
}

export function findRunClaims(message: string, log: RunLog = emptyRunLog()): RunClaim[] {
  const sentences = sentencesOf(message).filter(sentence => !sentence.endsWith('?'))
  const claims = new Map<RunKind, RunClaim>()

  for (const sentence of sentences) {
    for (const kind of KINDS) {
      if (claims.has(kind)) continue

      const match = firstMatch(CLAIMS[kind], sentence)
      if (match === undefined || isNotClaimed(sentence.slice(0, match.index))) continue

      const count = kind === 'test' ? claimedTests(sentence) : undefined
      claims.set(kind, { kind, text: shown(sentence), ...(count === undefined ? {} : { count }) })
    }
  }

  return KINDS.flatMap(kind => claims.get(kind) ?? generalClaim(kind, sentences, claims, log) ?? [])
}

function generalClaim(kind: RunKind, sentences: readonly string[], named: ReadonlyMap<RunKind, RunClaim>, log: RunLog): RunClaim | undefined {
  const sentence = sentences.find(candidate => {
    const match = GENERAL_CLAIM.exec(candidate)
    return match !== null && !isNotClaimed(candidate.slice(0, match.index)) && !ELSEWHERE.test(candidate)
  })
  if (sentence === undefined) return undefined

  const unnamed = KINDS.filter(other => !named.has(other))
  const isRun = log.latest[kind] !== undefined
  const isFirstOfNoneRun = named.size === 0 && unnamed[0] === kind && unnamed.every(other => log.latest[other] === undefined)

  return isRun || isFirstOfNoneRun ? { kind, text: shown(sentence), isGeneral: true } : undefined
}

function isNotClaimed(before: string): boolean {
  const clause = before.split(CLAUSE_START).at(-1) ?? ''

  return CONDITION_OR_REPORT.test(before) || HEDGE.test(clause) || NOT_A_CLAIM_BEFORE.test(before)
}

function claimedTests(sentence: string): number | undefined {
  const match = firstMatch(CLAIMED_TESTS, sentence)

  return match?.[1] === undefined ? undefined : numberIn(match[1])
}

function firstMatch(patterns: readonly RegExp[], text: string): RegExpExecArray | undefined {
  return patterns.map(pattern => pattern.exec(text)).find(found => found !== null) ?? undefined
}

export function checkRunClaims(claims: readonly RunClaim[], log: RunLog, message: string): RunFailure[] {
  return claims.flatMap(claim => {
    const problem = problemWith(claim, log, admitsFailure(claim.kind, message))
    return problem === undefined ? [] : [{ claim, ...problem }]
  })
}

function admitsFailure(kind: RunKind, message: string): boolean {
  const others = KINDS.filter(other => other !== kind)

  return sentencesOf(message)
    .flatMap(sentence => sentence.split(CLAUSE_END))
    .some(clause => {
      const failure = ADMITS_FAILURE.exec(clause)
      if (failure === null) return false

      const before = clause.slice(0, failure.index)
      const isOver = ALREADY_OVER.test(before) || DENIED.test(before) || OVER_AFTERWARDS.test(clause.slice(failure.index))

      return !isOver && (ABOUT[kind].test(clause) || !others.some(other => ABOUT[other].test(clause)))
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

function problemWith(claim: RunClaim, log: RunLog, hasAdmittedFailure: boolean): RunProblem | undefined {
  const { kind } = claim
  const latest = log.latest[kind]

  if (latest === undefined) {
    const what = claim.isGeneral === true ? 'test, type-check, lint or build' : kind
    return { reason: 'not-run', problem: `you have not run a ${what} command in this conversation.` }
  }

  const failed = (log.unresolved[kind] ?? []).at(-1)
  if (failed !== undefined) {
    if (hasAdmittedFailure) return undefined

    const { command, failure = '' } = failed
    const output = failure.replaceAll('`', '')
    if (failed === latest) {
      return { reason: 'failed', command, output, problem: `your latest ${kind} run failed (\`${command}\`: ${failure}) and your message does not say so.` }
    }
    return {
      reason: 'narrower',
      command,
      output,
      problem: `your ${kind} run \`${command}\` failed (${failure}) and has not passed since. The run that passed after it (\`${latest.command}\`) covers less. Run the failed command again, or say that it still fails.`,
    }
  }
  if (latest.at < log.lastCodeChangeAt) {
    return { reason: 'stale', command: latest.command, problem: `you changed files after your last passing ${kind} run (\`${latest.command}\`).` }
  }

  const shown = log.passingTestRuns.reduce((total, run) => total + run.testsPassed, 0)
  if (kind === 'test' && claim.count !== undefined && shown > 0 && claim.count > shown) {
    return {
      reason: 'count',
      command: latest.command,
      problem: `you said ${claim.count} tests pass, and the test runs that passed in this conversation show ${shown}.`,
    }
  }

  return undefined
}

function partsOf(command: string): Word[][] {
  const parts: Word[][] = [[]]
  let isFileName = false

  for (const [piece] of command.replace(LINE_CONTINUATION, ' ').replace(HEREDOC, '$1').matchAll(PIECE)) {
    if (PART_END.test(piece)) parts.push([])
    else if (!REDIRECT.test(piece) && !isFileName) parts.at(-1)?.push(wordOf(piece))
    isFileName = REDIRECT.test(piece) && NAMES_A_FILE.test(piece)
  }

  return parts.map(part => part.filter(word => word.text !== '')).flatMap(part => shellCommandIn(part) ?? [part])
}

function wordOf(piece: string): Word {
  return QUOTE.test(piece) ? { text: piece.slice(1, -1), isQuoted: true } : { text: piece.replace(BRACKETS, ''), isQuoted: false }
}

function shellCommandIn(part: readonly Word[]): Word[][] | undefined {
  const flag = part.findIndex(word => !word.isQuoted && SHELL_COMMAND_FLAG.test(word.text))
  const script = part[flag + 1]
  const isShell = part.some(word => !word.isQuoted && SHELLS.has(programName(word)))

  return flag >= 0 && isShell && script?.isQuoted === true ? partsOf(script.text) : undefined
}

function targetsOf(kind: RunKind, parts: readonly (readonly Word[])[]): string[] | undefined {
  let directory: string | undefined
  let targets: string[] | undefined

  for (const part of parts) {
    if (part[0]?.text === 'cd') directory = part[1]?.text

    const found = ranBy(kind, part)
    if (found !== undefined) targets = [...(targets ?? []), ...(directory === undefined ? [] : [`cd ${directory}`]), ...found]
  }

  return targets
}

function ranBy(kind: RunKind, part: readonly Word[]): string[] | undefined {
  const words = part.slice(part.findIndex(word => word.isQuoted || !(ASSIGNMENT.test(word.text) || WRAPPERS.has(word.text))))
  const program = words[0] === undefined || words[0].isQuoted ? undefined : programName(words[0])
  if (program === undefined || OTHER_PROGRAMS.has(program) || words.some(word => !word.isQuoted && ONLY_ASKS.has(word.text))) return undefined

  const verb = words.slice(1).find((word, index) => !isFlag(word) && !isFlagValue(words, index + 1))
  if (PACKAGE_MANAGERS.has(program) && verb !== undefined && NOT_A_RUN_VERBS.has(verb.text)) return undefined

  const runnersFrom = Math.max(...RUNS_ANOTHER_PROGRAM.map(verb => words.findLastIndex(word => !word.isQuoted && word.text === verb))) + 1
  const at = words.findIndex((word, index) => {
    if (word.isQuoted) return false
    if (TOOLS[kind].has(programName(word))) return true
    if (PAIRS[kind].some(([first, second]) => program === first && word.text === second)) return true

    const isScript = !isFlag(word) && !PATH_LIKE.test(word.text) && !isFlagValue(words, index) && scriptNames(word.text).some(name => SCRIPTS[kind].has(name))
    return isScript && words.slice(runnersFrom, index).some(earlier => !earlier.isQuoted && TASK_RUNNERS.has(programName(earlier)))
  })
  if (at < 0) return undefined

  const narrowing = words.flatMap((word, index) => {
    const [flag = ''] = word.text.split('=')
    if (!isFlag(word) || !NARROWING_FLAGS.has(flag)) return []

    const value = flag === word.text && FLAGS_WITH_A_VALUE.has(flag) ? words[index + 1]?.text : undefined
    return value === undefined ? [word.text] : [word.text, value]
  })
  const after = words.filter((word, index) => index > at && !isFlag(word) && !NOT_TARGETS.has(word.text) && !isFlagValue(words, index))

  return [...narrowing, ...after.map(word => word.text)]
}

function isFlag(word: Word): boolean {
  return !word.isQuoted && word.text.startsWith('-')
}

function isFlagValue(words: readonly Word[], index: number): boolean {
  const before = words[index - 1]

  return before !== undefined && isFlag(before) && FLAGS_WITH_A_VALUE.has(before.text)
}

function programName(word: Word): string {
  return (word.text.split('/').at(-1) ?? '').replace(VERSION, '')
}

function scriptNames(word: string): string[] {
  return [word, ...word.split(':'), ...word.split(SCRIPT_PARTS)]
}

function covers(later: Run, earlier: Run): boolean {
  return later.targets.every(target => earlier.targets.includes(target))
}

function hasSameTargets(one: Run, other: Run): boolean {
  return covers(one, other) && covers(other, one)
}

function testsPassedIn(output: string): number {
  return PASSED_COUNTS.flatMap(pattern => [...output.matchAll(pattern)]).reduce((total, match) => total + numberIn(match[1] ?? ''), 0)
}

function numberIn(text: string): number {
  return Number(text.replaceAll(',', '')) || 0
}

function wordSet(words: string): ReadonlySet<string> {
  return new Set(words.split(' '))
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
