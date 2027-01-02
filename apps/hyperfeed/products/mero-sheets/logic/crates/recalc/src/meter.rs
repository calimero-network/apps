//! What one evaluation may do before it stops.
//!
//! Every read of a workbook evaluates its formulas inside one run of the
//! contract, which has a fixed allowance of work and memory. The evaluator
//! counts what it does against a [`Meter`], so a formula that asks for too much
//! shows `#LIMIT!` in its own cell and every other cell is still read. The
//! browser runs the same code over the same cells, so it stops at the same
//! place.
//!
//! A unit is about 100 of the runtime's fuel. The constants are checked by
//! `tests/harness.rs`, which reads workbooks at the limits from the built
//! contract.

use std::cell::Cell;

/// The longest formula kept, in characters of its stored form.
pub const MAX_FORMULA_CHARS: usize = 16_384;
/// The longest text a formula may make, in characters; longer is `#VALUE!`.
pub const MAX_TEXT_CHARS: usize = 32_767;

/// Units for a whole read, a tenth of a run's fuel left aside.
const WORKBOOK_UNITS: usize = 1_800_000;
/// Units reading and answering one non-blank cell takes, for every ten bytes
/// of its raw value, and more when it is a formula. What is left is for
/// computing.
const CELL_UNITS: usize = 400;
const TEN_BYTES_UNITS: usize = 6;
const FORMULA_CELL_UNITS: usize = 150;
/// Units one formula may use.
const FORMULA_UNITS: usize = 500_000;
/// Units each formula has whatever the others used, enough for everyday
/// arithmetic.
const OWN_UNITS: usize = 100;

pub(crate) struct Meter {
    /// What is left of [`OWN_UNITS`], of [`FORMULA_UNITS`] and of the
    /// workbook's units.
    own: Cell<usize>,
    formula: Cell<usize>,
    workbook: Cell<usize>,
    over: Cell<bool>,
}

impl Meter {
    /// For a workbook of `cells` non-blank cells with `bytes` of raw values,
    /// `formulas` of them formulas.
    pub(crate) fn new(cells: usize, bytes: usize, formulas: usize) -> Meter {
        let taken = cells
            .saturating_mul(CELL_UNITS)
            .saturating_add((bytes / 10).saturating_mul(TEN_BYTES_UNITS))
            .saturating_add(formulas.saturating_mul(FORMULA_CELL_UNITS + OWN_UNITS));
        Meter {
            own: Cell::new(0),
            formula: Cell::new(0),
            workbook: Cell::new(WORKBOOK_UNITS.saturating_sub(taken)),
            over: Cell::new(false),
        }
    }

    /// Start on another formula.
    pub(crate) fn begin(&self) {
        self.own.set(OWN_UNITS);
        self.formula.set(FORMULA_UNITS);
        self.over.set(false);
    }

    /// Take `units` before doing the work they stand for. `false`: that is
    /// past a limit, and the formula's value is `#LIMIT!` whatever comes next.
    pub(crate) fn spend(&self, units: usize) -> bool {
        if self.over.get() {
            return false;
        }
        let from_own = units.min(self.own.get());
        let shared = units - from_own;
        match (
            self.formula.get().checked_sub(units),
            self.workbook.get().checked_sub(shared),
        ) {
            (Some(formula), Some(workbook)) => {
                self.own.set(self.own.get() - from_own);
                self.formula.set(formula);
                self.workbook.set(workbook);
                true
            }
            _ => {
                self.over.set(true);
                false
            }
        }
    }

    /// Whether the formula went past a limit.
    pub(crate) fn over(&self) -> bool {
        self.over.get()
    }
}
