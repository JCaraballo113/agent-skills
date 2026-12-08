---
name: receipts
description: Point at code with file references the receipts plugin can check, `path:line` followed by the exact code in its own backticks, open where a function or type is defined before you say what it does, look at every place a name appears before you say where it is used, and report a test, type-check, lint or build result only from a run of your own. Use when writing a code review, audit, bug report or findings, when reporting that checks pass, and when briefing a subagent whose report points at code.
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

## Names from the code

The plugin also reads the final message, and the documents that agent wrote, for names from the code: a function, class, type or constant that this project defines. Saying what a piece of code does without opening where it is defined is a guess. So for each name the plugin finds where the project defines it, and checks that the agent saw those lines in this conversation: the line that defines the name and the lines right under it, up to five in all, stopping at the first empty line.

- **What counts as a name:** a word in backticks (`enforce`, `OrderService`, `TTL_MS`), a call with or without backticks (`enforce()`), a name after a dot or `this.` (`service.enforce()`), a component tag (`<OrderCard />`), and any camelCase or snake_case word, in backticks or not.
- **Defined in more than one place:** opening one of them is enough.
- **A search hit is not enough.** A search shows the first line of a function, not what it does. Open the function.
- **Code you wrote counts.** Lines you wrote or edited in this conversation are lines you saw.
- **Left alone:** names this project does not define (library and language names), plain words outside backticks, words under four letters, branch and script names (`main`, `build`), file names, everything inside a fenced code block, and a name inside a longer piece of quoted code (`const total = enforce(order)`).

If a name fails, the message comes back with the place each one is defined. Open those lines, then check what you said about the code against them. If the code does not do what you said, fix the claim or take it out.

## Claims about where code is used

The plugin also reads the final message, and the documents that agent wrote, for a claim about where a name from the code is used: "nothing else calls `enforce()`", "`limitFor` is unused", "the only caller of `enforce` is the nightly job", "all callers of `enforce` pass an order", "`enforce` has two call sites". A claim like that is about every place the name appears, so it is a guess unless you looked at every one. The plugin searches the project for the name as a whole word, and checks that the agent saw every line of code the search finds in this conversation.

- **How to back the claim:** search the whole project for the name with a search that prints the matching lines, and read all of them. Lines you read in a file, saw in a diff, or wrote count too.
- **Not enough:** a list of matching files, a search cut short, or a search of one folder when the name also appears in another.
- **"It" works.** In "`enforce` checks the limit. Nothing else calls it." the claim is about `enforce`: the last name written before it in the same paragraph.
- **One claim for each name:** the first one written.
- **Keep the claim on one line.** A sentence that runs over two lines is not read.
- **Left alone:** a question, a condition or a plan ("if nothing else calls it", "check whether anything uses it"), a report of what someone else said ("the subagent reported that nothing calls it"), "not used" with no word like "anywhere" ("not used in this branch"), a claim that names no code ("the legacy path is unused"), lines in documents, and everything inside a fenced code block or a quoted line (`>`).

If a claim fails, the message comes back with the lines that were not looked at. Read them, then fix the claim if it is wrong.

## Claims that a command passed

The plugin also reads the final message for a claim that tests, the type-check, lint or the build passed ("all 28 tests pass", "typecheck and lint are clean", "tsc exits 0"). It checks each claim against the commands that agent ran in this conversation:

1. it ran a command of that kind;
2. the latest such run passed: no error exit, no failure line in the output, and for a test run behind a pipe, a result line in the output it kept;
3. no code file changed after that run.

Report a failing run as failing and the message goes through. For a result you did not produce, name who did: "the subagent reported that the tests pass". A plan or a condition ("once the tests pass") is not a claim.

## What it cannot check

A real quote with a wrong conclusion passes. A file reference proves the line says what you quoted and that you saw it, not that the line means what you claimed. In the same way, opening where a function is defined proves you saw it, not that what you said about it is true. And seeing every line where a name appears proves you looked, not that you counted the callers right. Before writing a claim someone will act on, follow the code one step further: open the function it calls, the value it reads, the caller that handles its result.

Other limits:

- A file reference inside a fenced code block is not checked, and a code block that is never closed hides everything after it.
- A made-up path with no usual file ending (`tools/run:10`) is not checked: it looks the same as a host with a port.
- Names from the code, and claims about where code is used, are only checked inside a git repository.
- The search finds a name as it is written. Code that reaches it another way is not found: a name built from a string, an export under another name, a call through an interface.
- The plugin knows the usual ways to define a function, class, type or constant in TypeScript, JavaScript, Python, Go, Rust and Solidity. It does not find methods in Java, C# or C++, so those names are not checked.
- A made-up name is not checked: it looks the same as a library name the project does not define.
- A document written by a shell command is not checked. Write documents that carry file references with the Write and Edit tools.
- A run in the background backs no claim. Run the check in the foreground before you report it.
- Claims about pushes, merges and deploys are not checked.

## Install the plugin

The skill describes how to write file references; the plugin checks them. Install it from this marketplace:

```
/plugin install receipts@jcaraballo
```
