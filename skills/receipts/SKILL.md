---
name: receipts
description: Cite code as receipts, `path:line` followed by the exact code in its own backticks, so the receipts mod can check every citation against the files on disk, and report a test, type-check, lint or build result only from a run of your own. Use when writing a code review, audit, bug report or findings, when reporting that checks pass, and when briefing a subagent whose report cites code.
---

# Receipts

A receipt is a citation a script can check: where the code is, and what it says there. Write every claim about code as a receipt.

## The format

- **Location:** `path:line` or `path:start-end`, in backticks. A `:column` after the line is fine.
- **Location and quote:** the location, a space, then the exact code in its own backticks: `src/a.ts:12` `const b = 2`. Use this form for every claim about what code does or says. A location alone only proves the line exists.
- **Long quotes:** cut the middle with `…`. The parts must appear in that order.
- **Links:** a markdown link whose target is `path:line`, like `[the filter](src/filter.ts:40)`, counts as a location.
- **Paths:** absolute, relative to the working directory, or the end of a path git tracks (`core/src/cache.ts` finds `packages/core/src/cache.ts`).
- **Not checked:** code fences, URLs, and hosts with ports (`localhost:3000`). Quote stack traces and examples inside a fence.

## What the mod checks

The `receipts` mod runs when Claude or a subagent finishes a message. It checks every receipt in that final message, and every receipt in the documents (`.md`, `.mdx`, `.txt`) that agent wrote or edited with the Write and Edit tools. In a document it only edited, it checks the lines its edits touched. For each receipt it checks that:

1. the file exists;
2. the lines exist;
3. the quoted code is within two lines of the cited range;
4. the agent itself saw the cited lines in this conversation: it read them, found them in a search, saw them in a diff, or wrote them.

If any fail, the message goes back with a list of each failure and where the quote actually is. Fix the line numbers or the quote, read the lines you cited unread, or drop the claim. After three send-backs in a row, it lets the message through and shows a notice.

A subagent's report is checked before its spawner reads it. So when you brief a subagent, ask for every finding as a receipt.

A subagent's report is not a read. Before you repeat a subagent's finding under your own receipt, open the lines it cites and check the claim against them.

## Claims about a run

The mod also reads the final message for a claim that tests, the type-check, lint or the build passed ("all 28 tests pass", "typecheck and lint are clean", "tsc exits 0"). It holds each claim to the commands that agent ran in this conversation:

1. it ran a command of that kind;
2. the latest such run passed: no error exit, no failure line in the output, and for a test run behind a pipe, a result line in the output it kept;
3. no code file changed after that run.

Report a failing run as failing and the message goes through. For a result you did not produce, name who did: "the subagent reported that the tests pass". A plan or a condition ("once the tests pass") is not a claim.

## What it cannot check

A real quote with a wrong conclusion passes. A receipt proves the line says what you quoted and that you saw it, not that the line means what you claimed. Before writing a claim someone will act on, follow the code one step further: open the function it calls, the value it reads, the caller that handles its result.

A document written by a shell command is not checked; write documents that carry receipts with the Write and Edit tools.

A run in the background backs no claim; run the check in the foreground before you report it. Claims about pushes, merges and deploys are not checked.

## Install the mod

The skill describes the format; the mod enforces it. Install it from this marketplace:

```
/plugin install receipts@jcaraballo
```
