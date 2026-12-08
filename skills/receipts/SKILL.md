---
name: receipts
description: Cite code as receipts, `path:line` followed by the exact code in its own backticks, so the receipts mod can check every citation against the files on disk. Use when writing a code review, audit, bug report or findings, and when briefing a subagent whose report cites code.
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

The `receipts` mod runs when Claude or a subagent finishes a message. For each receipt in that final message it checks that:

1. the file exists;
2. the lines exist;
3. the quoted code is within two lines of the cited range.

If any fail, the message goes back with a list of each failure and where the quote actually is. Fix the line numbers or the quote, or drop the claim. After three send-backs in a row, it lets the message through and shows a notice.

A subagent's report is checked before its spawner reads it. So when you brief a subagent, ask for every finding as a receipt.

## What it cannot check

A real quote with a wrong conclusion passes. A receipt proves the line says what you quoted, not that the line means what you claimed. Before writing a claim someone will act on, follow the code one step further: open the function it calls, the value it reads, the caller that handles its result.

## Install the mod

The skill describes the format; the mod enforces it. Install it from this marketplace:

```
/plugin install receipts@jcaraballo
```
