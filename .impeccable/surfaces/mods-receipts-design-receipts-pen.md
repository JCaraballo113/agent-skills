---
version: 1
slug: "mods-receipts-design-receipts-pen"
primary_target: "mods/receipts/design/receipts.pen"
related_targets: []
---

# Receipts band and ledger

Scope: the `receipts` mod's two surfaces in the Claude desktop app: a band above the prompt and a ledger pane beside the chat. Mode: Operate. Design lives in `mods/receipts/design/receipts.pen`; no mod code draws it yet.

Audience and job: John, mid-session, wants to know in one glance whether the last message's claims were checked and held up, and to open the ledger when they did not.

Constraints: built from mod elements only (Box, Text, Button, Code, Svg). Type is the host's sans and mono in five sizes, so rank is carried by weight and colour. Terms come from PRODUCT.md.

## Direction contract

seed: b02a6ef6de187e6c6622d11db3da5427 (assigned 4 of 7: the proofreader's marked galley)

THESIS: A claim is corrected the way a proofreader corrects a galley: the wrong figure is struck and the right one written beside it. Refuses the red-cross/green-tick test-runner list and the literal paper till receipt.

OWN-WORLD: Warm charcoal ground (warm white on the light theme), vermilion red-pencil as the one brand colour and for corrections, amber for let through, a warm neutral ink for marks that hold up. No blue, no green. Hairline rules, no cards. A fixed margin cell on every row holds the mark.

STORY: John sees what was checked, what was wrong and what the right answer is, then trusts or re-reads the message accordingly.

FIRST VIEWPORT: The app's transcript with the band directly above the prompt (mark, verdict, counts, send-back cells, ledger button) and the ledger pane at the right: verdict block, then Do not hold up, Fixed after a send-back, Unquoted and Hold up groups, and a footer on what was and was not checked.

SIGNATURE: The struck line number with its correction beside it (the wrong number struck, the right one in vermilion), repeated for every kind of correction.

RAISES: fixed columns on every row whatever its state (from the split-flap board); a sent-back claim stays in the ledger struck, never removed (from the ticket wallet); one mark per fixed cell, filled when it holds and hollow when it was not checked (from the timetable).

RISK: Without green, "holds up" is quiet by design; a reader used to test runners may look for it.

Unresolved: whether the mod should keep per-send-back history, which the send-back cells and the Fixed group need.
