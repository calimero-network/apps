//! Pure recalculation engine: workbook inputs -> computed values.

use std::borrow::Cow;
use std::cell::OnceCell;
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap};

use crate::formula::{self, is_formula, Cells, Formula, Rect, Value};
use crate::layout::Layout;
use crate::meter::Meter;

/// A cell by sheet, row id and column id (see [`crate::layout`]).
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct CellRef {
    pub sheet_id: String,
    pub row: String,
    pub col: String,
}

/// The order to compute formulas in, each after those it reads, and the ones
/// that have none: in a cycle or downstream of one. `readers[n]` lists the
/// formulas that read formula `n`. Among formulas that are ready the lowest
/// number comes first, so the order does not depend on how the cells came.
fn order(readers: &[Vec<u32>]) -> (Vec<u32>, Vec<u32>) {
    // Kahn's algorithm: waiting[n] = how many formulas n still waits for.
    let mut waiting = vec![0_u32; readers.len()];
    for n in readers.iter().flatten() {
        waiting[*n as usize] += 1;
    }
    let mut ready: BinaryHeap<Reverse<u32>> = (0..)
        .zip(&waiting)
        .filter(|(_, w)| **w == 0)
        .map(|(n, _)| Reverse(n))
        .collect();
    let mut ordered = Vec::with_capacity(readers.len());
    while let Some(Reverse(n)) = ready.pop() {
        ordered.push(n);
        for &r in &readers[n as usize] {
            waiting[r as usize] -= 1;
            if waiting[r as usize] == 0 {
                ready.push(Reverse(r));
            }
        }
    }
    let cyclic = (0..)
        .zip(&waiting)
        .filter(|(_, w)| **w > 0)
        .map(|(n, _)| n)
        .collect();
    (ordered, cyclic)
}

/// The set of sheet ids that must be evaluated to compute `requested_sheet`
/// correctly: the requested sheet plus every sheet transitively named by a
/// formula reachable from it. Sheet-level (not cell-level) reachability — a
/// touched sheet is included in full, so the result stays identical to a
/// whole-workbook evaluation.
///
/// `raw_values_of` is asked for each sheet's raw inputs once, and only for the
/// sheets the walk reaches, so a caller can load a sheet's cells when it is
/// needed instead of reading the whole workbook up front. Terminates:
/// `closure` grows monotonically and each sheet is loaded at most once.
pub fn sheet_closure<E>(
    env: &formula::Env,
    requested_sheet: &str,
    mut raw_values_of: impl FnMut(&str) -> Result<Vec<String>, E>,
) -> Result<BTreeSet<String>, E> {
    let names = formula::names_elsewhere(env);
    // BFS over the sheet reference graph from the requested sheet. The `closure`
    // set doubles as the visited set, so cross-sheet cycles terminate.
    let mut closure: BTreeSet<String> = BTreeSet::new();
    closure.insert(requested_sheet.to_string());
    let mut queue: Vec<String> = vec![requested_sheet.to_string()];
    while let Some(sheet) = queue.pop() {
        for raw in raw_values_of(&sheet)? {
            if !is_formula(&raw) {
                continue;
            }
            for target in formula::sheets_in(&raw, &names) {
                if closure.insert(target.clone()) {
                    queue.push(target);
                }
            }
        }
    }
    Ok(closure)
}

pub struct WorkbookInputs {
    pub cells: BTreeMap<CellRef, String>,
    pub sheet_ids: BTreeSet<String>,
    /// The clock and named ranges formulas see.
    pub env: formula::Env,
}

/// Every cell's value: a formula's computed one, any other cell's raw input.
pub fn evaluate(inputs: &WorkbookInputs) -> BTreeMap<CellRef, String> {
    let cells: Vec<Input<'_>> = inputs
        .cells
        .iter()
        .map(|(at, raw)| Input {
            sheet: &at.sheet_id,
            row: &at.row,
            col: &at.col,
            raw,
        })
        .collect();
    let values = compute(&cells, &inputs.sheet_ids, &inputs.env);
    inputs
        .cells
        .iter()
        .zip(values)
        .map(|((at, raw), value)| (at.clone(), value.unwrap_or_else(|| raw.clone())))
        .collect()
}

/// A stored cell, by sheet, row id and column id.
#[derive(Clone, Copy, Debug)]
pub struct Input<'a> {
    pub sheet: &'a str,
    pub row: &'a str,
    pub col: &'a str,
    pub raw: &'a str,
}

/// What each of `cells` shows, in their order: a formula's value, `None` for
/// a cell that is not a formula and shows its raw input.
///
/// A formula past a limit ([`crate::meter`]) shows `#LIMIT!`.
pub fn compute(
    cells: &[Input<'_>],
    sheet_ids: &BTreeSet<String>,
    env: &formula::Env,
) -> Vec<Option<String>> {
    let mut book = Book::new(cells, sheet_ids, env);

    // Formulas are numbered by sheet, row id and column id.
    let mut formulas: Vec<u32> = (0..)
        .zip(cells)
        .filter(|(_, c)| is_formula(c.raw))
        .map(|(i, _)| i)
        .collect();
    formulas.sort_unstable_by_key(|&i| {
        let c = &cells[i as usize];
        (book.sheet_of[i as usize], c.row, c.col)
    });
    let filled = cells.iter().filter(|c| !c.raw.is_empty()).count();
    let bytes = cells.iter().map(|c| c.raw.len()).sum();
    let meter = Meter::new(filled, bytes, formulas.len());

    // Which formulas read which: only formula cells matter for the order, so
    // a range costs what it has of them, not its size.
    let mut on_sheet: Vec<Places> = book.sheets.iter().map(|_| Places::default()).collect();
    for (n, &i) in (0..).zip(&formulas) {
        if let Some(at) = book.place(i) {
            on_sheet[book.sheet_of[i as usize]].0.push((at, n));
        }
    }
    on_sheet.iter_mut().for_each(Places::sort);
    let mut parsed: Vec<Option<Formula>> = Vec::with_capacity(formulas.len());
    let mut readers: Vec<Vec<u32>> = vec![Vec::new(); formulas.len()];
    for (n, &i) in (0..).zip(&formulas) {
        let c = &cells[i as usize];
        meter.begin();
        let formula = Formula::parse(c.raw, &meter);
        let mut reads: Vec<u32> = Vec::new();
        for (sheet, rect) in formula.reads(c.sheet, env, &meter) {
            if let Some(s) = book.numbers.get(sheet.as_str()) {
                on_sheet[*s].visit(&rect, &meter, 2, &mut |_, _, p| reads.push(p));
            }
        }
        parsed.push((!meter.over()).then_some(formula));
        if !meter.over() {
            for p in reads {
                readers[p as usize].push(n);
            }
        }
    }

    let (ordered, cyclic) = order(&readers);
    for n in cyclic {
        book.set(formulas[n as usize], "#CYCLE!".to_string());
    }
    // Each formula once, after every formula it reads.
    for n in ordered {
        let i = formulas[n as usize];
        meter.begin();
        let value = match &parsed[n as usize] {
            Some(f) => f.value(cells[i as usize].sheet, env, &book, &meter),
            None => "#LIMIT!".to_string(),
        };
        book.set(i, value);
    }
    book.computed
}

/// Where things are on one sheet: a position packed by [`at`], and a number.
/// Sorted by position, so a range finds what it covers without going through
/// its blanks.
#[derive(Default)]
struct Places(Vec<(u64, u32)>);

/// A row and column position as one sortable number, column first.
fn at(row: usize, col: usize) -> u64 {
    ((col as u64) << 32) | row as u64
}

impl Places {
    fn sort(&mut self) {
        self.0.sort_unstable();
    }

    /// Call `each` with everything in `rect`, taking `units` for each; stops
    /// at a limit.
    fn visit(
        &self,
        rect: &Rect,
        meter: &Meter,
        units: usize,
        each: &mut dyn FnMut(usize, usize, u32),
    ) {
        let from = |row: usize, col: usize| {
            let key = at(row, col);
            self.0.partition_point(|(k, _)| *k < key)
        };
        let mut i = from(rect.rows.start, rect.cols.start);
        while let Some(&(key, n)) = self.0.get(i) {
            let (row, col) = (key as u32 as usize, (key >> 32) as usize);
            if col >= rect.cols.end {
                return;
            }
            if row < rect.rows.start {
                i = from(rect.rows.start, col);
            } else if row >= rect.rows.end {
                i = from(rect.rows.start, col + 1);
            } else {
                if !meter.spend(units) {
                    return;
                }
                each(row, col, n);
                i += 1;
                continue;
            }
            if !meter.spend(2) {
                return;
            }
        }
    }
}

/// The cells being evaluated and what is computed of them so far.
struct Book<'a> {
    cells: &'a [Input<'a>],
    sheet_ids: &'a BTreeSet<String>,
    /// Sheets with cells, numbered in the order of their ids.
    numbers: BTreeMap<&'a str, usize>,
    sheets: Vec<(Cow<'a, Layout>, Places)>,
    /// The number of each cell's sheet.
    sheet_of: Vec<usize>,
    computed: Vec<Option<String>>,
    /// Each cell's value with its type, from the first time it is read.
    typed: Vec<OnceCell<Value>>,
}

impl<'a> Book<'a> {
    fn new(cells: &'a [Input<'a>], sheet_ids: &'a BTreeSet<String>, env: &'a formula::Env) -> Self {
        // Cells come sheet by sheet, so most name the sheet of the one before.
        let runs = || cells.chunk_by(|a, b| a.sheet == b.sheet);
        let mut numbers: BTreeMap<&str, usize> = runs().map(|run| (run[0].sheet, 0)).collect();
        numbers.values_mut().zip(0..).for_each(|(n, i)| *n = i);
        let sheet_of = runs()
            .flat_map(|run| std::iter::repeat_n(numbers[run[0].sheet], run.len()))
            .collect();
        let sheets = numbers
            .keys()
            .map(|sheet| (env.layout(sheet), Places::default()))
            .collect();
        let mut book = Book {
            cells,
            sheet_ids,
            numbers,
            sheets,
            sheet_of,
            computed: vec![None; cells.len()],
            typed: vec![OnceCell::new(); cells.len()],
        };
        for i in 0..cells.len() as u32 {
            if let Some(at) = book.place(i) {
                book.sheets[book.sheet_of[i as usize]].1 .0.push((at, i));
            }
        }
        book.sheets.iter_mut().for_each(|(_, p)| p.sort());
        book
    }

    /// Where cell `i` is, unless its row or column is deleted.
    fn place(&self, i: u32) -> Option<u64> {
        let c = &self.cells[i as usize];
        let layout = &self.sheets[self.sheet_of[i as usize]].0;
        Some(at(
            layout.rows.index_of(c.row)?,
            layout.cols.index_of(c.col)?,
        ))
    }

    fn set(&mut self, i: u32, value: String) {
        self.computed[i as usize] = Some(value);
    }
}

impl Cells for Book<'_> {
    fn has(&self, sheet: &str) -> bool {
        self.sheet_ids.contains(sheet)
    }

    fn visit(
        &self,
        sheet: &str,
        rect: &Rect,
        meter: &Meter,
        each: &mut dyn FnMut(usize, usize, &Value),
    ) {
        if let Some(s) = self.numbers.get(sheet) {
            self.sheets[*s].1.visit(rect, meter, 0, &mut |row, col, i| {
                let i = i as usize;
                let value = self.typed[i].get_or_init(|| {
                    Value::from_cell(self.computed[i].as_deref().unwrap_or(self.cells[i].raw))
                });
                if meter.spend(value.read_units()) {
                    each(row, col, value);
                }
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cr(sheet: &str, row: u32, col: u32) -> CellRef {
        CellRef {
            sheet_id: sheet.into(),
            row: row.to_string(),
            col: col.to_string(),
        }
    }

    fn inputs(pairs: &[(CellRef, &str)]) -> BTreeMap<CellRef, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.clone(), v.to_string()))
            .collect()
    }

    fn closure_of(cells: &BTreeMap<CellRef, String>, sheet: &str) -> BTreeSet<String> {
        sheet_closure(&formula::Env::default(), sheet, |s| {
            Ok::<_, ()>(
                cells
                    .iter()
                    .filter(|(k, _)| k.sheet_id == s)
                    .map(|(_, v)| v.clone())
                    .collect(),
            )
        })
        .unwrap()
    }

    #[test]
    fn closure_excludes_independent_sheets() {
        // S1 only self-references; S2 is unrelated → closure(S1) = {S1}.
        let cells = inputs(&[
            (cr("S1", 0, 0), "=A2"),
            (cr("S1", 1, 0), "5"),
            (cr("S2", 0, 0), "9"),
        ]);
        assert_eq!(
            closure_of(&cells, "S1"),
            ["S1".to_string()].into_iter().collect()
        );
    }

    #[test]
    fn closure_includes_directly_referenced_sheet() {
        let cells = inputs(&[(cr("S1", 0, 0), "=[S2]!A1"), (cr("S2", 0, 0), "5")]);
        assert_eq!(
            closure_of(&cells, "S1"),
            ["S1".to_string(), "S2".to_string()].into_iter().collect()
        );
    }

    #[test]
    fn closure_is_transitive_and_drops_unrelated() {
        // S1 → S2 → S3 chained; S4 unrelated.
        let cells = inputs(&[
            (cr("S1", 0, 0), "=[S2]!A1"),
            (cr("S2", 0, 0), "=[S3]!A1"),
            (cr("S3", 0, 0), "5"),
            (cr("S4", 0, 0), "9"),
        ]);
        assert_eq!(
            closure_of(&cells, "S1"),
            ["S1", "S2", "S3"].iter().map(|s| s.to_string()).collect()
        );
    }

    #[test]
    fn closure_of_sheet_with_no_cells_is_self() {
        let cells = inputs(&[(cr("S2", 0, 0), "9")]);
        assert_eq!(
            closure_of(&cells, "S1"),
            ["S1".to_string()].into_iter().collect()
        );
    }

    #[test]
    fn closure_handles_cross_sheet_cycle() {
        // S1 ↔ S2 mutually reference; closure(S1) must include both and terminate.
        let cells = inputs(&[(cr("S1", 0, 0), "=[S2]!A1"), (cr("S2", 0, 0), "=[S1]!A1")]);
        assert_eq!(
            closure_of(&cells, "S1"),
            ["S1".to_string(), "S2".to_string()].into_iter().collect()
        );
    }

    #[test]
    fn a_formula_comes_after_those_it_reads() {
        // 0 reads 1, 1 reads 2.
        assert_eq!(order(&[vec![], vec![0], vec![1]]), (vec![2, 1, 0], vec![]));
    }

    #[test]
    fn a_cycle_and_what_reads_it_have_no_order() {
        // 0 reads itself, 1 reads 0, 2 stands alone.
        assert_eq!(order(&[vec![0, 1], vec![], vec![]]), (vec![2], vec![0, 1]));
    }

    #[test]
    fn formulas_that_are_ready_go_by_number() {
        // 3 reads 0 twice; 1 and 2 stand alone.
        assert_eq!(
            order(&[vec![3, 3], vec![], vec![], vec![]]),
            (vec![0, 1, 2, 3], vec![])
        );
    }

    #[test]
    fn closure_finds_every_way_to_name_a_sheet() {
        let names = [
            ("FAR".to_string(), "[S4]!A1:A9".to_string()),
            ("NEAR".to_string(), "A1:A9".to_string()),
        ];
        let env = formula::Env {
            names: names.into_iter().collect(),
            ..formula::Env::default()
        };
        let closure = |raw: &str| {
            let raws = |s: &str| {
                Ok::<_, ()>(if s == "S1" {
                    vec![raw.to_string()]
                } else {
                    vec![]
                })
            };
            let found = sheet_closure(&env, "S1", raws).unwrap();
            found.into_iter().collect::<Vec<_>>().join(" ")
        };
        assert_eq!(closure("=\"[\"&[S2]!A1+SUM([S3]!A:A)"), "S1 S2 S3");
        assert_eq!(closure("=SUM(far)+Near+Farther"), "S1 S4");
        assert_eq!(closure("=SUM(Near)"), "S1");
        assert_eq!(closure("[S2]!A1"), "S1");
    }
}

#[cfg(test)]
mod eval_tests {
    use super::*;

    fn inputs(sheets: &[&str], cells: &[(&str, u32, u32, &str)]) -> WorkbookInputs {
        WorkbookInputs {
            cells: cells
                .iter()
                .map(|(s, r, c, v)| {
                    (
                        CellRef {
                            sheet_id: (*s).into(),
                            row: r.to_string(),
                            col: c.to_string(),
                        },
                        (*v).into(),
                    )
                })
                .collect(),
            sheet_ids: sheets.iter().map(|s| (*s).to_string()).collect(),
            env: formula::Env::default(),
        }
    }
    fn get(out: &BTreeMap<CellRef, String>, s: &str, r: u32, c: u32) -> String {
        out.get(&CellRef {
            sheet_id: s.into(),
            row: r.to_string(),
            col: c.to_string(),
        })
        .cloned()
        .unwrap_or_default()
    }

    #[test]
    fn literal_and_chain() {
        // A1=1, A2=A1+4, A3=SUM(A1,A2). Single pass in dependency order.
        let inp = inputs(
            &["s"],
            &[
                ("s", 0, 0, "1"),
                ("s", 1, 0, "=A1+4"),
                ("s", 2, 0, "=SUM(A1,A2)"),
            ],
        );
        let out = evaluate(&inp);
        assert_eq!(get(&out, "s", 0, 0), "1");
        assert_eq!(get(&out, "s", 1, 0), "5");
        assert_eq!(get(&out, "s", 2, 0), "6");
    }

    #[test]
    fn cross_sheet_and_unknown_sheet() {
        let inp = inputs(
            &["s", "data"],
            &[
                ("data", 0, 0, "10"),
                ("s", 0, 0, "=[data]!A1*2"),
                ("s", 1, 0, "=[gone]!A1"),
            ],
        );
        let out = evaluate(&inp);
        assert_eq!(get(&out, "s", 0, 0), "20");
        assert_eq!(get(&out, "s", 1, 0), "#REF!");
    }

    #[test]
    fn cycle_and_downstream_are_cycle_error() {
        // B1 references itself; C1 references B1 → both #CYCLE!.
        let inp = inputs(&["s"], &[("s", 0, 1, "=SUM(A1,B1)"), ("s", 0, 2, "=B1+1")]);
        let out = evaluate(&inp);
        assert_eq!(get(&out, "s", 0, 1), "#CYCLE!");
        assert_eq!(get(&out, "s", 0, 2), "#CYCLE!");
    }

    #[test]
    fn deterministic_regardless_of_insertion_order() {
        let a = inputs(
            &["s"],
            &[("s", 0, 0, "1"), ("s", 1, 0, "=A1+1"), ("s", 2, 0, "=A2+1")],
        );
        let b = inputs(
            &["s"],
            &[("s", 2, 0, "=A2+1"), ("s", 1, 0, "=A1+1"), ("s", 0, 0, "1")],
        );
        assert_eq!(evaluate(&a), evaluate(&b));
    }
}

#[cfg(test)]
mod limit_tests {
    use super::*;

    fn run(cells: &[(u32, u32, String)]) -> Vec<String> {
        let ids: Vec<(String, String)> = cells
            .iter()
            .map(|(r, c, _)| (r.to_string(), c.to_string()))
            .collect();
        let inputs: Vec<Input<'_>> = cells
            .iter()
            .zip(&ids)
            .map(|((_, _, raw), (row, col))| Input {
                sheet: "s",
                row,
                col,
                raw,
            })
            .collect();
        let sheets = ["s".to_string()].into();
        compute(&inputs, &sheets, &formula::Env::default())
            .into_iter()
            .zip(cells)
            .map(|(v, (_, _, raw))| v.unwrap_or_else(|| raw.clone()))
            .collect()
    }

    /// 200 running totals and column sums beside 600 numbers.
    fn everyday() -> Vec<(u32, u32, String)> {
        let mut cells: Vec<_> = (0..600).map(|r| (r, 1, (r + 1).to_string())).collect();
        cells.extend((0..200).map(|r| (r, 0, format!("=SUM(B:B)-SUM(B$1:B{})", r + 1))));
        cells
    }

    #[test]
    fn a_costly_formula_leaves_its_neighbours_alone() {
        let mut cells = everyday();
        cells.push((999, 701, "=COUNTBLANK(C:ZY)".into()));
        cells.push((998, 701, "=ZZ1000+1".into()));
        let out = run(&cells);
        for r in 0..200 {
            assert_eq!(out[600 + r], (180_300 - (r + 1) * (r + 2) / 2).to_string());
        }
        assert_eq!(out[800], "#LIMIT!");
        assert_eq!(out[801], "#LIMIT!");
    }

    #[test]
    fn many_costly_formulas_leave_everyday_arithmetic() {
        // 300 that each lay out 24,000 cells, and a small one after them.
        let mut cells: Vec<_> = (0..300)
            .map(|r| (r, 0, "=COUNTBLANK(C:Z)".to_string()))
            .collect();
        cells.push((900, 0, "=2*3+A900".into()));
        let out = run(&cells);
        assert_eq!(out[0], "24000");
        assert_eq!(out[299], "#LIMIT!");
        assert_eq!(out[300], "6");
    }

    #[test]
    fn formulas_that_all_read_each_other_are_settled() {
        // Every one of 1,000 formulas reads all 1,000 of column A.
        let cells: Vec<_> = (0..1000).map(|r| (r, 0, "=SUM(A:A)".to_string())).collect();
        let out = run(&cells);
        assert!(out.iter().all(|v| v == "#CYCLE!" || v == "#LIMIT!"));
    }

    #[test]
    fn text_kept_by_formulas_is_bounded() {
        let mut cells = vec![(0, 0, "x".repeat(30_000))];
        cells.extend((1..1000).map(|r| (r, 0, "=A$1".to_string())));
        let out = run(&cells);
        let kept: usize = out[1..].iter().filter(|v| v.len() == 30_000).count();
        assert!((20..300).contains(&kept), "{kept}");
        assert_eq!(out[999], "#LIMIT!");
    }
}
