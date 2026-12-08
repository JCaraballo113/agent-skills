---
name: receipts
description: Proof that an agent's claims hold up.
colors:
  brand: "#F4532F"
  brand-ink: "#1B1917"
  ground-dark: "#171615"
  ground-light: "#F6F5F3"
  raised-dark: "#232120"
  raised-light: "#EBE9E6"
  rule-dark: "#353230"
  rule-light: "#DAD7D2"
  text-dark: "#EDEAE6"
  text-light: "#1B1917"
  dim-dark: "#A9A39C"
  dim-light: "#57524C"
  faint-dark: "#8B857E"
  faint-light: "#6C6660"
  ink-dark: "#D2CDC6"
  ink-light: "#3B3733"
  correction-dark: "#FF6A4D"
  correction-light: "#C5301A"
  correction-tint-dark: "#3A1C16"
  correction-tint-light: "#FCE6DF"
  correction-line-dark: "#70301F"
  correction-line-light: "#EFB5A6"
  correction-dim-dark: "#E9B4A7"
  correction-dim-light: "#85372A"
  amber-dark: "#F2BC3F"
  amber-light: "#855A00"
  amber-tint-dark: "#33290F"
  amber-tint-light: "#FAF0D2"
  amber-line-dark: "#6C5620"
  amber-line-light: "#E3C980"
  amber-dim-dark: "#E0C993"
  amber-dim-light: "#6A5110"
typography:
  wordmark:
    fontFamily: "Bricolage Grotesque"
    fontWeight: 700
    letterSpacing: "-0.03em"
  verdict:
    fontSize: "18px"
    fontWeight: 600
  body:
    fontSize: "13px"
    fontWeight: 400
  code:
    fontSize: "12px"
    fontWeight: 400
  caption:
    fontSize: "11px"
    fontWeight: 400
rounded:
  chip: "4px"
  block: "6px"
  band: "8px"
  pane: "10px"
spacing:
  row-gap: "10px"
  pane-inset: "16px"
  margin-cell: "18px"
components:
  band-quiet:
    height: "40px"
    textColor: "{colors.text-dark}"
  band-sent-back:
    backgroundColor: "{colors.correction-tint-dark}"
    textColor: "{colors.correction-dark}"
    rounded: "{rounded.band}"
    height: "40px"
  band-let-through:
    backgroundColor: "{colors.amber-tint-dark}"
    textColor: "{colors.amber-dark}"
    rounded: "{rounded.band}"
    height: "40px"
  quote-chip:
    backgroundColor: "{colors.raised-dark}"
    textColor: "{colors.dim-dark}"
    rounded: "{rounded.chip}"
    padding: "2px 6px"
---

# receipts

The visual source is `mods/receipts/design/receipts.pen`. Its variables carry the same tokens as the frontmatter above, under shorter names with a dark and a light value each. Logo files are in `mods/receipts/design/brand/`, previews in `mods/receipts/design/exports/`.

## Overview

`receipts` borrows from a proofreader correcting a galley with a red pencil. What was wrong is struck through and the right answer is written beside it. Everything that holds up stays quiet.

The UI lives inside the Claude desktop app, so it is built from the mod API's elements and uses the app's own typefaces. The brand shows through colour, the marks, and one signature: the struck line number with its correction.

## Colors

- **Vermilion** (`brand`) is the red pencil. It is used for the logo and nothing else at that strength.
- **Correction** is vermilion tuned for text on each theme. It marks what was sent back, a wrong line, and unopened lines.
- **Amber** marks one thing: a message let through while still wrong.
- **Ink** is the tick on a claim that holds up. It is a warm neutral, so a ledger where everything holds up has no colour in it.
- **Ground**, **raised** and **rule** are warm neutrals: the pane, quoted code, and hairlines.
- On a correction or amber fill, secondary text uses the matching `-dim` colour, never a grey.

There is no blue and no green.

## Typography

- The wordmark is Bricolage Grotesque Bold, lowercase, and is used for the name only.
- Interface text is the app's own sans, shown as Inter in the design file. Rank comes from weight and colour, because the app offers only five text sizes.
- The app's own mono, shown as JetBrains Mono, is for paths, line numbers, quoted code and commands only.

## Layout

- **Words on screen are plain.** The names in this document (band, ledger, send-back, citation, unquoted) are for the people building it. The screen says: file reference, claim about a command, correct, wrong, asked to fix, shown anyway, line numbers only, details.
- **Band:** one 40 px row above the prompt: state mark, the mod's name, the verdict, counts, the send-back cells, and the ledger button.
- **Ledger pane:** verdict block, then groups in this order: Wrong, Fixed after being asked, Line numbers only, Correct. A footer says what the claims were checked against and what was not checked.
- **Problem rows** are tall: mark, claim, quoted code or command output, and one sentence naming the problem.
- **Rows that hold up** are one line with fixed columns: an 18 px margin cell for the mark, a 172 px claim column, then the quote. Long paths are cut at the start, long quotes at the end.

## Elevation & Depth

Flat. Depth comes from the raised neutral and hairlines; there are no shadows.

## Shapes

Small radii only, as listed under `rounded`. The send-back cells are 8 px squares with a 2 px radius: filled for a send-back used, outlined for one remaining.

## Components

- **Logo:** a till receipt with a tick. Vermilion shape and ink tick on any ground. Keep clear space of half the mark's width, and do not use it under 16 px.
- **Marks:** Lucide icons at 16 px. `check` correct, `x` wrong, `eye-off` lines not opened, `circle-dashed` line numbers only, `undo-2` asked to fix, `triangle-alert` shown while still wrong.
- **Correction:** the wrong number in the faint colour with a 1.5 px strike in the correction colour, then the right number in bold correction colour. Once fixed, the strike turns faint and the number turns to the text colour.
- **Ledger button:** the app's native button. It reads "Show details" or "Hide details".

## Do's and Don'ts

- Do keep the plain states unboxed: no fill and no border on the band when everything holds up.
- Do say what was skipped, in the verdict block and in the footer.
- Do keep a corrected claim in the ledger with its strike, so the send-back stays visible.
- Don't colour a claim that holds up.
- Don't use the brand vermilion for interface text; use the correction colour, which passes contrast on both themes.
- Don't put a label above a heading, a coloured stripe down a row's side, or a card inside a card.

## As built

The mod (`mods/receipts/hooks/draw.tsx`) follows this design with three changes the mod API forces:

- A mod cannot read whether the app is in its light or dark theme. Text uses the app's own theme colours (its error colour for corrections, its warning colour for let through, its secondary grey for dim text). The marks and the send-back cells are pictures with one fixed mid-tone each, chosen to pass 3:1 on both grounds.
- The loud band states have a border in the state colour, not a tinted fill.
- Sizes are in character cells, not pixels. The terminal has no pictures, so marks and cells are text there.
