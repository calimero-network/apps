---
title: Recalc engine
layout: default
nav_order: 3
---

# Recalc engine

The recalc engine is the pure evaluator behind every computed cell in
mero-sheets. It has no CRDT awareness and no I/O: given a snapshot of raw
cell inputs, it returns computed values. That purity is deliberate — it is
what lets the exact same code run on the node (native Rust, evaluating on
read) and in the browser (compiled to WASM, evaluating instantly on every
keystroke), and guarantees the two always agree.

## Functions

The engine implements 94 functions across math, statistics, logic, lookup,
text, dates and information: `SUM`/`SUMIFS`/`SUMPRODUCT`, `COUNTIF(S)`,
`AVERAGEIF(S)`, `MEDIAN`, `STDEV`, `IF`/`IFS`/`IFERROR`/`SWITCH`,
`VLOOKUP`/`HLOOKUP`/`XLOOKUP`/`INDEX`/`MATCH`, `TEXT`/`TEXTJOIN`/`SUBSTITUTE`,
`DATE`/`EDATE`/`EOMONTH`/`TODAY`/`NOW`, and more. The list lives in one
place, `CATALOG` in `logic/crates/recalc/src/formula.rs`: the contract's
`get_functions` serves it, the browser reads it from the WASM engine for the
function help and autocomplete, and a test evaluates every entry's example,
so the help can never list a function the engine does not implement.

Arguments can be single cell references, ranges or literals mixed together,
as in Excel or Google Sheets. A range passed to an aggregate contributes only
its numbers (text and blanks are skipped); a value typed into the call is
coerced, so `SUM("3", TRUE)` is 4. Criteria take the usual forms: `">5"`,
`"<>done"`, `"a*"` (wildcards `*` and `?`, `~` to escape).

## Values and operators

Inside the engine a value is typed — number, text, logical, error, or empty —
so operators behave as a spreadsheet user expects: `+ - * / ^`, `&` for text,
`%` as a suffix, and the comparisons `= <> < <= > >=`, which yield `TRUE` or
`FALSE` (text compares case-insensitively; numbers sort before text before
logicals). `-2^2` is 4 and `2^3^2` is 64, as in Excel. Numbers display with at
most 15 significant digits, so `=0.1+0.2` shows `0.3`.

Dates are serial numbers counting days from 1899-12-30, the convention every
spreadsheet shares, so a date pasted from elsewhere means the same day here.
`TODAY()` and `NOW()` read the clock in UTC: the node's execution time on the
node, the browser's clock in the browser.

Transcendental math (`EXP`, `LN`, `LOG`, `POWER`, `^`) goes through the pure
Rust `libm` crate rather than std, so the node, the browser and native tests
share one implementation. std's versions come precompiled with an opcode
cargo-mero's `wasm-opt` rejects (see `logic/wasm-rustflags`).

## Ranges

A range is written `A1:B2` and expands to every cell in that rectangle.
Whole-column (`A:A`) and whole-row ranges are also supported, but
whole-column expansion is capped at `MAX_ROWS = 1000` rows — a formula that
needs to sum more than 1000 rows in a single column should use an explicit
range instead. Column references run from `A` to `ZZ` (`MAX_COLS = 702`),
and a whole-row range (`1:1`) spans all of them. A range is kept as a
rectangle: only the cells in it that hold something are read, and only the
formulas in it are dependencies, so `=SUM(A:Z)` costs what the sheet holds, not
what it could hold. A function that works on the shape of a range
(`COUNTBLANK`, `SUMPRODUCT`, a lookup) lays out its blank cells too.

## Named ranges

A name stands for a reference: define `Costs` as `B2:B20` and write
`=SUM(Costs)`. Names are shared by everyone in the workbook
(`set_named_range` / `get_named_ranges` on the contract), stored with their
target in id form so they follow inserted and deleted rows, and resolved by the
engine through `Env::names`. A name must not read as a cell (`Q1`), a column
(`AB`) or a logical, and an unknown name evaluates to `#NAME?`.

## Rows and columns by id

References are resolved through each sheet's layout: which row id and column
id sit at each position (`layout.rs`). A single-cell reference names ids
directly; a range names its two corner ids and spans everything between them
in the current order, so a row inserted inside a range is part of it, as in
any spreadsheet. `to_display` and `to_stored` rewrite only the reference spans
of a formula (spacing, strings, function names and `$` anchors stay as
typed), converting between positions (what a person types) and ids (what is
stored).

## Cross-sheet references

A formula can reference a cell in another sheet with the `[id]!A1` syntax,
where `id` is the target sheet's id. This lets a summary sheet aggregate
totals computed elsewhere in the same workbook. If the referenced sheet id doesn't exist, the reference
evaluates to `#REF!` rather than failing the whole computation.

## Errors

Errors are values in the family spreadsheet users already recognize:
`#DIV/0!`, `#VALUE!` (a value of the wrong type), `#NAME?` (an unknown
function or name), `#N/A` (a lookup that found nothing), `#NUM!`, `#REF!` for
a reference to a cell or sheet that doesn't exist, `#ERROR!` for a formula
that does not parse, `#LIMIT!` for a formula past one of the limits below, and
`#CYCLE!` for a cell that participates in — or depends on — a circular
reference. An error in an `IF` condition is the
result; it is never read as "true". Because evaluation
walks a topologically sorted dependency graph, cycle detection is exact: a
cell either has a well-defined evaluation order or it doesn't, with no
heuristic iteration limit involved. An error value read by a downstream
formula propagates, the same way `#DIV/0!` or `#VALUE!` would.

## Limits

A read of the workbook computes its formulas in one run of the contract, which
has a fixed allowance of work and memory. So each formula has a share
(`meter.rs`), and one that asks for more shows an error in its own cell while
every other cell is still read:

- **Length:** a formula is at most 16,384 characters as stored. A longer one is
  refused when it is written; one already stored shows `#LIMIT!`.
- **Work:** what a formula reads, compares and writes is counted. Past its
  share, or when the workbook's formulas together have used theirs, a formula
  shows `#LIMIT!`, which `IFERROR` in the same formula does not hide. The
  workbook's share is smaller the more cells it holds, and every formula keeps
  enough of its own for everyday arithmetic. As a guide, 1,000 numbers with 400
  sums over their whole column is about as much as one workbook computes.
- **Text:** a formula makes at most 32,767 characters, as in Excel; more is
  `#VALUE!`.
- **Long chains:** `=A1+A2+…` is read and computed in a loop, so its length is
  bounded only by the formula's. Functions and brackets inside one another keep
  their own limit, past which the formula is `#ERROR!`.

Raw values are not counted against a formula, but a workbook still has to fit
in one read: about 4,000 filled cells, fewer when many of them are formulas.

## How evaluation works

Evaluation happens in three phases. First, every formula is parsed, once, to
find what it reads — single references, ranges, and cross-sheet refs —
producing a dependency graph of the formulas. Second, that graph is
topologically sorted (using an iterative algorithm, not recursion, since
the runtime has no deep-stack guarantee), which also identifies any cell
that cannot be ordered because it sits on a cycle. Third, cells are
evaluated once each, strictly in dependency order, so every formula sees
its precedents' already-computed values. There is no fixed-point sweep and
no re-evaluation pass — a single, terminating walk over an acyclic graph.

This replaces an older design where every mutation re-evaluated the entire
workbook repeatedly until values stopped changing. That approach was both
slow (cost scaled with cell count times iteration count on every write) and
fragile under collaboration, since a merged CRDT update had no hook to
trigger recomputation on a peer that hadn't made the edit itself. The
current model stores only raw inputs in replicated state and derives
computed values fresh on every read — see [Architecture](architecture) for
why that split exists.

## One engine, two homes

The evaluator lives in its own dependency-free Rust crate (`recalc`),
compiled to two targets. On the node, it runs natively as part of the
`logic/` WASM application bundle, deriving values whenever a peer reads a
sheet — the authoritative computation used for late joiners and
cross-client verification. In the browser, the identical crate is compiled
to a small WASM module (`recalc-wasm`) and loaded by the `app/` client,
which keeps a warm, in-memory copy of every sheet's raw inputs and
re-derives affected values locally, in-process, on every keystroke — with
zero network round trip.

Because both the node and the client run the same deterministic function
over the same inputs, limits included, their outputs agree by construction: there is no
reconciliation logic between two independently-implemented engines, only
the client's usual job of merging its own optimistic, not-yet-synced edits
with whatever the node's replicated state confirms. The client-side WASM
artifact is built ahead of time and committed to the repo (see
[Contributing](contributing)) so that deploys don't need a Rust toolchain
on the build machine — only the prebuilt `.wasm` and its glue code, bundled
like any other client asset.

The crate also holds the conditions that conditional formats and data
validation test values with (`rules.rs`: comparisons, between, text
matches, one of a list, a number, a checkbox). The contract uses them to
refuse a value a strict validation would not accept, and the browser uses
them, through `recalc-wasm`'s `condition_matches`, to colour and mark cells.
