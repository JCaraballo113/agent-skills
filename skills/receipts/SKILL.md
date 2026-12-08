---
name: receipts
description: Point at code with file references the receipts plugin can check, `path:line` followed by the exact code in its own backticks, and report a test, type-check, lint or build result only from a run of your own. Use when writing a code review, audit, bug report or findings, when reporting that checks pass, and when briefing a subagent whose report points at code.
---

# Receipts

Back every claim about code with a file reference: where the code is, and what it says there. The receipts plugin checks each one against the real file, so a wrong one comes back to you to fix.

## How to write a file reference

- **Where:** `path:line` or `path:start-end`. A `:column` after the line is fine, and so is `path#L12-L15`.
- **Where and what:** the place, then the exact code from those lines in its own backticks: `src/a.ts:12` `const b = 2`. Write it this way for every claim about what code does or says. A place with no quote only proves the lines exist.
- **The quote** comes right after the place: after a space, after a colon, or at the start of the next line. Copy whole words exactly as the file has them, at least four characters. A shorter quote can show a reference is wrong but cannot show it is right.
- **Long quotes:** cut the middle with `…`. The parts must appear in that order.
- **Links:** a markdown link whose target is `path:line`, like `[the filter](src/filter.ts:40)`, is a file reference too.
- **Paths:** absolute, relative to the working directory, or the end of a path git tracks (`core/src/cache.ts` finds `packages/core/src/cache.ts`).
- **Backticks around the place are optional.** A `path:line` written as plain words, in brackets, or inside a longer piece of inline code is checked the same way.
- **Left alone:** everything inside a fenced code block, URLs, and things that only look like `name:number`: hosts with ports (`localhost:3000`), image tags, times. Put stack traces and examples in a fenced code block.

## What the plugin checks

The plugin runs when Claude or a subagent finishes a message. It checks every file reference in that message, and every one in the documents (`.md`, `.mdx`, `.txt`) that agent wrote or edited with the Write and Edit tools. In a document it only edited, it checks the lines its edits touched. For each file reference it checks that:

1. the file exists;
2. the lines exist;
3. the quoted code is within two lines of the lines named;
4. the agent itself saw those lines in this conversation: it read them, found them in a search, saw them in a diff, or wrote them.

If any check fails, the message comes back with each problem listed and, when the quote is somewhere else in the file, the lines where the quote really is. Fix the line numbers or the quote, open the lines you pointed at without reading, or take the claim out. After asking three times in a row, the plugin shows the message as it is, with a notice.

A subagent's report is checked before the agent that started it reads it. So when you brief a subagent, ask for every finding as a file reference with a quote.

A subagent's report does not count as opening the lines. Before you repeat a subagent's finding as your own, open the lines it points at and check the claim against them.

## Claims that a command passed

The plugin also reads the final message for a claim that tests, the type-check, lint or the build passed ("all 28 tests pass", "typecheck and lint are clean", "tsc exits 0"). It checks each claim against the commands that agent ran in this conversation:

1. it ran a command of that kind;
2. the latest such run passed: no error exit, no failure line in the output, and for a test run behind a pipe, a result line in the output it kept;
3. no code file changed after that run.

Report a failing run as failing and the message goes through. For a result you did not produce, name who did: "the subagent reported that the tests pass". A plan or a condition ("once the tests pass") is not a claim.

## What it cannot check

A real quote with a wrong conclusion passes. A file reference proves the line says what you quoted and that you saw it, not that the line means what you claimed. Before writing a claim someone will act on, follow the code one step further: open the function it calls, the value it reads, the caller that handles its result.

Other limits:

- A file reference inside a fenced code block is not checked, and a code block that is never closed hides everything after it.
- A made-up path with no usual file ending (`tools/run:10`) is not checked: it looks the same as a host with a port.
- A document written by a shell command is not checked. Write documents that carry file references with the Write and Edit tools.
- A run in the background backs no claim. Run the check in the foreground before you report it.
- Claims about pushes, merges and deploys are not checked.

## Install the plugin

The skill describes how to write file references; the plugin checks them. Install it from this marketplace:

```
/plugin install receipts@jcaraballo
```
