# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

John, a developer who runs Claude Code agents and subagents on real codebases, mostly in the Claude desktop app's Code tab. He reads agent reports (code reviews, findings, "tests pass" summaries) and acts on them. He wants proof that what an agent claims holds up, without re-checking every citation himself.

## Product Purpose

This repo holds agent skills and Claude Code mods. The only part with a user interface is the `receipts` mod (`mods/receipts`).

`receipts` runs when Claude or a subagent finishes a message. It checks that message's claims against evidence the session already holds, and sends the message back when a claim does not hold up:

- every `path:line` citation, in the message and in the documents the agent wrote: the file exists, the lines exist, quoted code is within two lines of the cited range;
- the agent itself saw the cited lines (read, searched, saw in a diff, or wrote them); a subagent's report is not a read;
- every function, class, type or constant the message names that the project defines: the agent saw the lines where it is defined;
- every claim about where a name is used ("nothing else calls it", "it is unused", "all callers…"): the agent saw every line of code where the name appears;
- a claim that nothing uses a name ("it is unused", "no callers") matches the search: no line uses the name, or for "nothing else" the message names the files that do;
- a claim that tests, the type-check, lint or the build passed matches the commands the agent ran: a real run of that kind, the latest one passed, no failed run of the same or wider reach is still open, no code changed after it, and no more tests are claimed than the passing runs showed.

Success is that a false or unchecked claim never reaches John looking like a checked one, and that he can see at a glance what was checked.

## Positioning

The checks are mechanical and run outside the model's context, so they cannot be forgotten the way a prompt rule can. The mod writes the tally itself; the model cannot inflate it.

## Operating Context

- Runs inside Claude Code sessions; John watches it in the desktop app.
- A mod can draw in two places that matter here: a strip above the prompt, and a pane beside the chat. Both are built from the mod API's elements (Box, Text, Button, Code, Progress, Svg and similar), not from free HTML.
- The mod draws a band above the prompt with the verdict on the last message, and a ledger pane (the band's button, or `/receipts`) that lists every citation and claim. It also keeps the older plain status line.
- A send-back reaches the agent as text; the agent then fixes the message.

## Capabilities and Constraints

- Terms: **citation** (a `path:line`, with or without quoted code), **run claim** (tests, type-check, lint or build passed), **sent back**, **let through** (after three send-backs in a row), **unquoted** (a citation with no quoted code), **unopened** (cited lines the agent never saw).
- Those terms are for this document and the code. On screen and in messages to the agent, use plain words a newcomer understands: **file reference** (citation), **claim about a command** (run claim), **asked to fix** (sent back), **shown anyway** (let through), **line numbers only** (unquoted), **lines not opened** (unopened), **name from the code** (a named function, class, type or constant), **claim about where code is used** ("nothing else calls it"), **correct** and **wrong**, **details** (the ledger).
- Per message the mod knows: each citation and its problem if any, each name from the code and where it is defined, each claim about where a name is used and the lines not looked at, each run claim and its problem if any, the matching command and its outcome, whether it could read the agent's history, and whether the report came from a subagent.
- It cannot judge reasoning: a correct quote with a wrong conclusion passes.
- The UI wanted: a strip above the prompt for a quick read, and a side-pane ledger listing every citation and claim with its verdict.

## Evidence on Hand

- Source: `mods/receipts/hooks/` (`receipts.ts`, `seen.ts`, `names.ts`, `uses.ts`, `runs.ts`, `tally.ts`, `ledger.ts`, `marks.ts`, `draw.tsx`, `register.ts`), 219 tests in `mods/receipts/tests/`, and generated tests in `oracles/`.
- The format and the checks are described in `skills/receipts/SKILL.md`.
- Brand and UI design: `mods/receipts/design/receipts.pen`, logo files in `mods/receipts/design/brand/`, tokens and rules in `DESIGN.md`.

## Product Principles

1. Evidence over assertion: show what was checked and what it was checked against.
2. The mod speaks plainly and never overstates: "checked" means checked; what it skipped, it says it skipped.
3. Quiet when everything holds up, unmissable when something was sent back or let through.
4. The agent's work is the subject; the mod's UI stays out of its way.
