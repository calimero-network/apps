//! The formula engine: text → tokens → expression tree → typed value.
//!
//! One implementation serves the node (linked into the contract) and the
//! browser (through `recalc-wasm`), so both compute the same value for the
//! same workbook. Cell values cross the boundary as display strings; inside the
//! engine a value is typed ([`Value`]), so a comparison yields a boolean, an
//! error stays an error through every operator and function, and a condition
//! can never mistake the text `#VALUE!` for "true".
//!
//! [`CATALOG`] lists every function the evaluator implements, with the syntax
//! and example the app shows in its function help. The contract serves that
//! list and a test evaluates every example, so the help cannot drift from the
//! engine.

use std::borrow::Cow;
use std::cell::Cell;
use std::cmp::Ordering::{self, Equal, Greater, Less};
use std::collections::BTreeMap;
use std::ops::Range;

use crate::layout::{implicit_index, Axis, Layout};
use crate::meter::Meter;
pub use crate::meter::{MAX_FORMULA_CHARS, MAX_TEXT_CHARS};

/// Rows a sheet has, and so what a whole-column reference (`A:A`) spans.
pub const MAX_ROWS: u32 = 1000;
/// Columns a sheet has, and so what a whole-row reference (`1:1`) spans:
/// `A`..`ZZ`.
pub const MAX_COLS: u32 = 702;
/// Nesting a formula may use before it is refused; bounds the parser's
/// recursion, which runs on the contract's small wasm stack.
const MAX_DEPTH: usize = 64;
/// Date serial of 1970-01-01. Serials count days from 1899-12-30, as in every
/// other spreadsheet, so a pasted date means the same day here.
const EPOCH: i64 = 25569;

/// What a formula can see besides cells.
#[derive(Clone, Debug, Default)]
pub struct Env {
    /// Wall-clock time, in milliseconds since the Unix epoch, for `NOW()` and
    /// `TODAY()`.
    pub now_ms: u64,
    /// Named ranges: upper-case name → the reference it stands for, written as
    /// a stored formula would write it (`B2:B20`, `[sheet-id]!A1:A9`).
    pub names: BTreeMap<String, String>,
    /// Row and column order per sheet id. A sheet with no entry has the implicit
    /// layout, where row id `k` is row `k`.
    pub layouts: BTreeMap<String, Layout>,
}

impl Env {
    pub(crate) fn layout(&self, sheet: &str) -> Cow<'_, Layout> {
        match self.layouts.get(sheet) {
            Some(l) => Cow::Borrowed(l),
            None => Cow::Owned(Layout::identity(MAX_ROWS, MAX_COLS)),
        }
    }
}

/// Whether a raw cell value is a formula: it starts with `=`, after any blanks.
pub fn is_formula(raw: &str) -> bool {
    raw.trim_start().starts_with('=')
}

/// How many characters a formula has, when that is more than
/// [`MAX_FORMULA_CHARS`]. Text that is not a formula may be longer.
pub fn too_long(raw: &str) -> Option<usize> {
    if raw.len() <= MAX_FORMULA_CHARS || !is_formula(raw) {
        return None;
    }
    let chars = raw.chars().count();
    (chars > MAX_FORMULA_CHARS).then_some(chars)
}

/// A formula read once: what it computes, or the error it always shows.
pub(crate) struct Formula(Result<Expr, ErrCode>);

impl Formula {
    /// Read `raw`, a cell value that starts with `=`.
    pub(crate) fn parse(raw: &str, meter: &Meter) -> Formula {
        if too_long(raw).is_some() || !meter.spend(raw.len() * PARSE_UNITS) {
            return Formula(Err(E::Limit));
        }
        let body = raw.trim();
        let body = body.strip_prefix('=').unwrap_or(body);
        if body.trim().is_empty() {
            return Formula(Ok(Expr::Str(String::new())));
        }
        Formula(parse(body).map_err(|()| E::Parse))
    }

    /// The rectangles of cells the formula reads, with the sheet each is on.
    /// Every branch of an `IF` is included, so the dependency order is valid
    /// whichever branch runs.
    pub(crate) fn reads(&self, home: &str, env: &Env, meter: &Meter) -> Vec<(String, Rect)> {
        let mut refs = Vec::new();
        if let Ok(expr) = &self.0 {
            collect_refs(expr, env, meter, &mut refs);
        }
        refs.into_iter()
            .filter_map(|r| {
                let sheet = r.sheet.unwrap_or_else(|| home.to_string());
                let rect = resolve(&r.ends, &env.layout(&sheet)).ok()?;
                Some((sheet, rect))
            })
            .collect()
    }

    /// The value as its cell shows it, on sheet `home`.
    pub(crate) fn value(&self, home: &str, env: &Env, cells: &impl Cells, meter: &Meter) -> String {
        let ctx = Ctx {
            cells,
            env,
            home,
            meter,
            no_sheet: Cell::new(false),
        };
        let value = match &self.0 {
            Ok(expr) => ctx.eval(expr).scalar(),
            Err(e) => Value::Err(*e),
        };
        let value = match value {
            _ if meter.over() => Value::Err(E::Limit),
            // A sheet that is gone is never read as empty.
            _ if ctx.no_sheet.get() => Value::Err(E::Ref),
            v => v,
        };
        let text = value.checked().and_then(short).map(Value::display);
        let text = text.unwrap_or_else(|e| e.as_str().to_string());
        // Keeping the text costs more the longer it is.
        if meter.spend(text.len() / TEXT_KEPT) {
            text
        } else {
            E::Limit.as_str().to_string()
        }
    }
}

/// The cells of the workbook being evaluated.
pub(crate) trait Cells {
    /// Whether the workbook has this sheet.
    fn has(&self, sheet: &str) -> bool;

    /// Call `each` with every non-blank cell of `rect` on `sheet` (by position),
    /// taking its units from `meter`, until those run out.
    fn visit(
        &self,
        sheet: &str,
        rect: &Rect,
        meter: &Meter,
        each: &mut dyn FnMut(usize, usize, &Value),
    );
}

/// A rectangle of row and column positions on a sheet.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Rect {
    pub(crate) rows: Range<usize>,
    pub(crate) cols: Range<usize>,
}

/// Units to read one byte of a formula.
const PARSE_UNITS: usize = 8;
/// Bytes of text one unit copies, and keeps as a value. Going through a text
/// takes a unit a byte.
const TEXT_COPIED: usize = 32;
const TEXT_KEPT: usize = 2;
/// Units to write a number as text.
const NUMBER_TEXT: usize = 120;
/// Units to lay out `cells` of a range for a function, blanks included.
fn grid_units(cells: usize) -> usize {
    cells * 3 / 2
}

fn collect_refs(e: &Expr, env: &Env, meter: &Meter, out: &mut Vec<RefExpr>) {
    match e {
        Expr::Ref(r) => out.push((**r).clone()),
        Expr::Name(n) => out.extend(name_ref(env, n, meter)),
        Expr::Call(_, args) => args.iter().for_each(|a| collect_refs(a, env, meter, out)),
        Expr::Neg(x) => collect_refs(x, env, meter, out),
        Expr::Chain(first, steps) => {
            collect_refs(first, env, meter, out);
            for step in steps {
                if let Step::Bin(_, x) = step {
                    collect_refs(x, env, meter, out);
                }
            }
        }
        Expr::Num(_) | Expr::Str(_) | Expr::Bool(_) | Expr::Err(_) | Expr::Blank => {}
    }
}

/// The ids of the sheets a formula may read: every `[id]!` in it, and the
/// sheet of every name in `names` (see [`names_elsewhere`]) it uses.
pub(crate) fn sheets_in(raw: &str, names: &BTreeMap<String, Vec<String>>) -> Vec<String> {
    let mut out: Vec<String> = raw
        .match_indices("]!")
        .filter_map(|(end, _)| {
            let start = raw[..end].rfind(['[', ']'])?;
            raw[start..]
                .starts_with('[')
                .then(|| raw[start + 1..end].to_string())
        })
        .collect();
    if !names.is_empty() {
        let in_word = |c: char| c.is_alphanumeric() || matches!(c, '_' | '.' | '$');
        for word in raw.split(|c| !in_word(c)).filter(|w| !w.is_empty()) {
            let name = word.replace('$', "").to_ascii_uppercase();
            out.extend(names.get(&name).into_iter().flatten().cloned());
        }
    }
    out
}

/// The named ranges that are on a sheet they name, and that sheet.
pub(crate) fn names_elsewhere(env: &Env) -> BTreeMap<String, Vec<String>> {
    env.names
        .iter()
        .filter(|(_, target)| target.contains('['))
        .map(|(name, target)| (name.clone(), sheets_in(target, &BTreeMap::new())))
        .collect()
}

/// The reference a named range stands for, if the name is defined and its
/// target is a reference.
fn name_ref(env: &Env, name: &str, meter: &Meter) -> Option<RefExpr> {
    let target = env.names.get(name)?;
    if !meter.spend(target.len() * PARSE_UNITS) {
        return None;
    }
    let target = target.trim();
    match parse(target.strip_prefix('=').unwrap_or(target)) {
        Ok(Expr::Ref(r)) => Some(*r),
        _ => None,
    }
}

/// The positions a reference covers, or `#REF!` when an end names a deleted
/// row or column.
fn resolve(r: &Ends, layout: &Layout) -> Result<Rect, ErrCode> {
    let span =
        |axis: &Axis, a: &Option<String>, b: &Option<String>| -> Result<Range<usize>, ErrCode> {
            let (Some(a), Some(b)) = (a, b) else {
                // A whole column or row: every position on the other axis.
                return Ok(0..axis.len());
            };
            let i = axis.index_of(a).ok_or(E::Ref)?;
            let j = axis.index_of(b).ok_or(E::Ref)?;
            Ok(i.min(j)..i.max(j) + 1)
        };
    Ok(Rect {
        rows: span(&layout.rows, &r.r1, &r.r2)?,
        cols: span(&layout.cols, &r.c1, &r.c2)?,
    })
}

// ── Display ⇄ stored ────────────────────────────────────────────────────
//
// A person reads and types references by position (`B12` is the twelfth row
// they see). Stored formulas name rows and columns by id, so a formula keeps
// pointing at its cells when rows are inserted or deleted around them. These
// two rewrite only the reference spans of a formula, leaving everything else
// (spacing, function names, strings, `$` anchors) exactly as written.

/// A formula as typed (positions) → as stored (ids).
pub fn to_stored(formula: &str, home: &str, env: &Env) -> String {
    rewrite_refs(formula, home, env, true)
}

/// A formula as stored (ids) → as shown (positions). A reference to a deleted
/// row or column shows as `#REF!`.
pub fn to_display(formula: &str, home: &str, env: &Env) -> String {
    rewrite_refs(formula, home, env, false)
}

/// Which `$` anchors a reference end carries, read from its source text.
fn anchors(raw: &str) -> (bool, bool) {
    if let Some(body) = raw.strip_prefix('{') {
        return (body.contains("$c="), body.contains("$r="));
    }
    let col_abs = raw.starts_with('$');
    let row_abs = raw
        .char_indices()
        .any(|(i, ch)| ch == '$' && raw[i + 1..].starts_with(|d: char| d.is_ascii_digit()));
    (col_abs, row_abs)
}

fn rewrite_refs(formula: &str, home: &str, env: &Env, to_ids: bool) -> String {
    let Some(body) = formula.strip_prefix('=') else {
        return formula.to_string();
    };
    let Ok(toks) = lex(body) else {
        return formula.to_string();
    };
    let chars: Vec<char> = body.chars().collect();
    let mut out = String::from("=");
    let mut copied = 0;
    let mut i = 0;
    while i < toks.len() {
        let sheet = match &toks[i].tok {
            Tok::Sheet(id) => Some(id.as_str()),
            _ => None,
        };
        let first = i + usize::from(sheet.is_some());
        let Some(a) = toks.get(first) else { break };
        let colon = matches!(toks.get(first + 1), Some(t) if t.tok == Tok::Colon);
        let b = if colon { toks.get(first + 2) } else { None };
        let is_call = matches!(toks.get(first + 1), Some(t) if t.tok == Tok::LParen);
        let group = match (
            Anchor::from_tok(&a.tok),
            b.and_then(|b| Anchor::from_tok(&b.tok)),
        ) {
            (Some(Anchor::Cell(..)), Some(Anchor::Cell(..)))
            | (Some(Anchor::Col(_)), Some(Anchor::Col(_)))
            | (Some(Anchor::Row(_)), Some(Anchor::Row(_))) => Some(vec![a, b.unwrap_or(a)]),
            (Some(Anchor::Cell(..)), _) if !(is_call || colon && b.is_some()) => Some(vec![a]),
            _ => None,
        };
        let Some(ends) = group else {
            i += 1;
            continue;
        };
        let layout = env.layout(sheet.unwrap_or(home));
        let rewritten: Option<Vec<String>> = ends
            .iter()
            .map(|t| {
                let raw: String = chars[t.start..t.end].iter().collect();
                rewrite_end(&t.tok, &raw, &layout, to_ids)
            })
            .collect();
        let span_start = a.start;
        let span_end = ends[ends.len() - 1].end;
        out.extend(&chars[copied..span_start]);
        match rewritten {
            Some(parts) if parts.len() == 2 => {
                out.push_str(&parts[0]);
                out.push(':');
                out.push_str(&parts[1]);
            }
            Some(parts) => out.push_str(&parts[0]),
            None => out.push_str(E::Ref.as_str()),
        }
        copied = span_end;
        i = first + if ends.len() == 2 { 3 } else { 1 };
    }
    out.extend(&chars[copied..]);
    out
}

/// One reference end in the other form, or `None` when it names a row or
/// column that does not exist (deleted, or past the sheet).
fn rewrite_end(tok: &Tok, raw: &str, layout: &Layout, to_ids: bool) -> Option<String> {
    let (col_abs, row_abs) = anchors(raw);
    let anchor = Anchor::from_tok(tok)?;
    // Written ids are positions when typed, ids when stored.
    let row = |id: &str| -> Option<String> {
        if to_ids {
            layout
                .rows
                .id_at(implicit_index(id)? as usize)
                .map(Cow::into_owned)
        } else {
            layout.rows.index_of(id).map(|k| k.to_string())
        }
    };
    let col = |id: &str| -> Option<String> {
        if to_ids {
            layout
                .cols
                .id_at(implicit_index(id)? as usize)
                .map(Cow::into_owned)
        } else {
            layout.cols.index_of(id).map(|k| k.to_string())
        }
    };
    Some(match anchor {
        Anchor::Cell(r, c) => cell_text(&row(&r)?, &col(&c)?, col_abs, row_abs),
        Anchor::Col(c) => col_text(&col(&c)?, col_abs),
        Anchor::Row(r) => row_text(&row(&r)?, row_abs),
    })
}

fn dollar(abs: bool) -> &'static str {
    if abs {
        "$"
    } else {
        ""
    }
}

/// A cell by row and column id: A1 when both are implicit ids, braces otherwise.
fn cell_text(row: &str, col: &str, col_abs: bool, row_abs: bool) -> String {
    match (implicit_index(row), implicit_index(col)) {
        (Some(r), Some(c)) => format!(
            "{}{}{}{}",
            dollar(col_abs),
            col_label(c),
            dollar(row_abs),
            r + 1
        ),
        _ => format!("{{{}r={row};{}c={col}}}", dollar(row_abs), dollar(col_abs)),
    }
}

fn col_text(col: &str, abs: bool) -> String {
    match implicit_index(col) {
        Some(c) => format!("{}{}", dollar(abs), col_label(c)),
        None => format!("{{{}c={col}}}", dollar(abs)),
    }
}

fn row_text(row: &str, abs: bool) -> String {
    match implicit_index(row) {
        Some(r) => format!("{}{}", dollar(abs), r + 1),
        None => format!("{{{}r={row}}}", dollar(abs)),
    }
}

/// Whether `text` is a single cell or range reference (a named range's
/// target), in either form.
pub fn is_reference(text: &str) -> bool {
    let t = text.trim();
    matches!(parse(t.strip_prefix('=').unwrap_or(t)), Ok(Expr::Ref(_)))
}

/// Whether `name` can name a range: letters, digits, `_` and `.`, starting
/// with a letter or `_`, and not something a formula would read as a cell
/// (`Q1`), a column (`AB`) or a logical (`TRUE`).
pub fn is_valid_name(name: &str) -> bool {
    let mut chars = name.chars();
    let starts_ok = chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_');
    starts_ok
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.')
        && parse_cell_word(name).is_none()
        && col_index(name).is_none()
        && !name.eq_ignore_ascii_case("TRUE")
        && !name.eq_ignore_ascii_case("FALSE")
}

/// `A` → 0, `Z` → 25, `AA` → 26. `None` past [`MAX_COLS`] or for anything
/// that is not letters.
pub fn col_index(label: &str) -> Option<u32> {
    if label.is_empty() || label.len() > 3 || !label.chars().all(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    let n = label.chars().fold(0u32, |n, c| {
        n * 26 + (c.to_ascii_uppercase() as u32 - 'A' as u32 + 1)
    });
    (n <= MAX_COLS).then(|| n - 1)
}

/// 0 → `A`, 25 → `Z`, 26 → `AA`.
pub fn col_label(index: u32) -> String {
    let mut n = index + 1;
    let mut out = Vec::new();
    while n > 0 {
        let rem = (n - 1) % 26;
        out.push(char::from(b'A' + rem as u8));
        n = (n - 1) / 26;
    }
    out.iter().rev().collect()
}

/// A number as a cell shows it: at most 15 significant digits, so `0.1+0.2`
/// is `0.3`, and scientific notation outside 1e-10..1e15.
pub fn format_num(n: f64) -> String {
    if !n.is_finite() {
        return E::Num.as_str().to_string();
    }
    if n == 0.0 {
        return "0".to_string();
    }
    // A whole number below 1e15 is its own digits.
    if n.fract() == 0.0 && n.abs() < 1e15 {
        return (n as i64).to_string();
    }
    // The leading digit's exponent, from Rust's own formatter rather than
    // `log10`, whose last bit can differ between the node and the browser.
    let exp: i32 = format!("{:e}", n.abs())
        .split_once('e')
        .and_then(|(_, e)| e.parse().ok())
        .unwrap_or(0);
    if !(-10..15).contains(&exp) {
        let s = format!("{n:.14e}");
        let (mantissa, e) = s.split_once('e').unwrap_or((&s, "0"));
        let e: i32 = e.parse().unwrap_or(0);
        let sign = if e < 0 { '-' } else { '+' };
        return format!("{}E{sign}{:02}", trim_zeros(mantissa), e.abs());
    }
    let decimals = (14 - exp).max(0) as usize;
    trim_zeros(&format!("{n:.decimals$}")).to_string()
}

fn trim_zeros(s: &str) -> &str {
    if s.contains('.') {
        s.trim_end_matches('0').trim_end_matches('.')
    } else {
        s
    }
}

// ── Errors ──────────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ErrCode {
    Div0,
    Val,
    Ref,
    Name,
    Num,
    Na,
    Null,
    Cycle,
    Parse,
    /// Past a limit of the evaluation ([`crate::meter`]).
    Limit,
}
type E = ErrCode;

impl ErrCode {
    const ALL: [ErrCode; 10] = [
        E::Div0,
        E::Val,
        E::Ref,
        E::Name,
        E::Num,
        E::Na,
        E::Null,
        E::Cycle,
        E::Parse,
        E::Limit,
    ];

    fn as_str(self) -> &'static str {
        match self {
            E::Div0 => "#DIV/0!",
            E::Val => "#VALUE!",
            E::Ref => "#REF!",
            E::Name => "#NAME?",
            E::Num => "#NUM!",
            E::Na => "#N/A",
            E::Null => "#NULL!",
            E::Cycle => "#CYCLE!",
            E::Parse => "#ERROR!",
            E::Limit => "#LIMIT!",
        }
    }

    fn parse(s: &str) -> Option<ErrCode> {
        Self::ALL.into_iter().find(|e| e.as_str() == s)
    }
}

// ── Tokens ──────────────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq)]
enum Tok {
    Num(f64),
    Str(String),
    /// A name, a function name, a cell (`B12`) or a column (`B`).
    Word(String),
    /// `[sheet-id]!`, which qualifies the reference after it.
    Sheet(String),
    /// `{r=ID;c=ID}`, `{c=ID}` or `{r=ID}`: a cell, column or row by id, for
    /// rows and columns added after the implicit layout (see [`crate::layout`]).
    IdRef {
        row: Option<String>,
        col: Option<String>,
    },
    Err(ErrCode),
    Op(Op),
    LParen,
    RParen,
    Comma,
    Colon,
    Percent,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Op {
    Add,
    Sub,
    Mul,
    Div,
    Pow,
    Cat,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
}

impl Op {
    /// Left and right binding power. Comparison binds loosest, then `&`, then
    /// `+ -`, `* /`, and `^`; all are left-associative, as in Excel.
    fn binding(self) -> (u8, u8) {
        match self {
            Op::Eq | Op::Ne | Op::Lt | Op::Le | Op::Gt | Op::Ge => (1, 2),
            Op::Cat => (3, 4),
            Op::Add | Op::Sub => (5, 6),
            Op::Mul | Op::Div => (7, 8),
            Op::Pow => (9, 10),
        }
    }
}

/// Binding power of a unary sign's operand: tighter than every binary
/// operator, so `-2^2` is 4 as in Excel.
const UNARY: u8 = 11;

/// A token and the characters it came from, for rewriting references in
/// place ([`to_stored`], [`to_display`]).
struct Lexed {
    tok: Tok,
    /// Char offsets into the source.
    start: usize,
    end: usize,
}

fn tokenize(src: &str) -> Result<Vec<Tok>, ()> {
    Ok(lex(src)?.into_iter().map(|l| l.tok).collect())
}

fn lex(src: &str) -> Result<Vec<Lexed>, ()> {
    let c: Vec<char> = src.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < c.len() {
        let ch = c[i];
        let start = i;
        let tok = match ch {
            // `$` anchors a reference for fill and copy; it never changes
            // which cell is read. It belongs to the word or row number after
            // it, and is dropped anywhere else.
            '$' if c.get(i + 1).is_some_and(|n| n.is_ascii_digit()) => {
                i += 1;
                lex_number(&c, &mut i)?
            }
            '$' => {
                i += 1;
                if !c.get(i).is_some_and(|n| n.is_alphabetic()) {
                    continue;
                }
                lex_word(&c, &mut i)
            }
            _ if ch.is_whitespace() => {
                i += 1;
                continue;
            }
            '"' => {
                let mut s = String::new();
                i += 1;
                loop {
                    match c.get(i) {
                        None => return Err(()),
                        Some('"') if c.get(i + 1) == Some(&'"') => {
                            s.push('"');
                            i += 2;
                        }
                        Some('"') => {
                            i += 1;
                            break;
                        }
                        Some(&x) => {
                            s.push(x);
                            i += 1;
                        }
                    }
                }
                Tok::Str(s)
            }
            '[' => {
                let end = i + 1 + c[i + 1..].iter().position(|&x| x == ']').ok_or(())?;
                if c.get(end + 1) != Some(&'!') {
                    return Err(());
                }
                i = end + 2;
                Tok::Sheet(c[start + 1..end].iter().collect())
            }
            '{' => {
                let end = i + 1 + c[i + 1..].iter().position(|&x| x == '}').ok_or(())?;
                let body: String = c[i + 1..end].iter().collect();
                i = end + 1;
                let (mut row, mut col) = (None, None);
                for part in body.split(';') {
                    let (key, id) = part
                        .trim()
                        .trim_start_matches('$')
                        .split_once('=')
                        .ok_or(())?;
                    let id = id.trim();
                    if id.is_empty() || !id.chars().all(|x| x.is_ascii_alphanumeric()) {
                        return Err(());
                    }
                    match key.trim() {
                        "r" if row.is_none() => row = Some(id.to_string()),
                        "c" if col.is_none() => col = Some(id.to_string()),
                        _ => return Err(()),
                    }
                }
                Tok::IdRef { row, col }
            }
            '#' => {
                let rest: String = c[i..].iter().take(8).collect();
                let rest = rest.to_ascii_uppercase();
                let code = ErrCode::ALL
                    .into_iter()
                    .find(|e| rest.starts_with(e.as_str()))
                    .ok_or(())?;
                i += code.as_str().len();
                Tok::Err(code)
            }
            '0'..='9' | '.' => lex_number(&c, &mut i)?,
            _ if ch.is_alphabetic() || ch == '_' => lex_word(&c, &mut i),
            _ => {
                let (tok, len) = match (ch, c.get(i + 1)) {
                    ('(', _) => (Tok::LParen, 1),
                    (')', _) => (Tok::RParen, 1),
                    (',' | ';', _) => (Tok::Comma, 1),
                    (':', _) => (Tok::Colon, 1),
                    ('%', _) => (Tok::Percent, 1),
                    ('+', _) => (Tok::Op(Op::Add), 1),
                    ('-', _) => (Tok::Op(Op::Sub), 1),
                    ('*', _) => (Tok::Op(Op::Mul), 1),
                    ('/', _) => (Tok::Op(Op::Div), 1),
                    ('^', _) => (Tok::Op(Op::Pow), 1),
                    ('&', _) => (Tok::Op(Op::Cat), 1),
                    ('=', _) => (Tok::Op(Op::Eq), 1),
                    ('<', Some('=')) => (Tok::Op(Op::Le), 2),
                    ('<', Some('>')) => (Tok::Op(Op::Ne), 2),
                    ('<', _) => (Tok::Op(Op::Lt), 1),
                    ('>', Some('=')) => (Tok::Op(Op::Ge), 2),
                    ('>', _) => (Tok::Op(Op::Gt), 1),
                    _ => return Err(()),
                };
                i += len;
                tok
            }
        };
        out.push(Lexed { tok, start, end: i });
    }
    Ok(out)
}

fn lex_number(c: &[char], i: &mut usize) -> Result<Tok, ()> {
    let start = *i;
    while *i < c.len() && (c[*i].is_ascii_digit() || c[*i] == '.') {
        *i += 1;
    }
    if matches!(c.get(*i), Some('e' | 'E')) {
        let mut j = *i + 1;
        if matches!(c.get(j), Some('+' | '-')) {
            j += 1;
        }
        if c.get(j).is_some_and(char::is_ascii_digit) {
            while c.get(j).is_some_and(char::is_ascii_digit) {
                j += 1;
            }
            *i = j;
        }
    }
    let text: String = c[start..*i].iter().collect();
    Ok(Tok::Num(text.parse().map_err(|_| ())?))
}

fn lex_word(c: &[char], i: &mut usize) -> Tok {
    let mut w = String::new();
    while *i < c.len() && (c[*i].is_alphanumeric() || matches!(c[*i], '_' | '.' | '$')) {
        if c[*i] != '$' {
            w.push(c[*i]);
        }
        *i += 1;
    }
    Tok::Word(w)
}

// ── Expression tree ─────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq)]
enum Expr {
    Num(f64),
    Str(String),
    Bool(bool),
    Err(ErrCode),
    /// An argument left empty, as in `IF(A1,,2)`.
    Blank,
    Ref(Box<RefExpr>),
    Name(String),
    Call(String, Vec<Expr>),
    Neg(Box<Expr>),
    /// A value and what follows it, applied left to right: `a+b-c%`. Kept as a
    /// list, so a long sum is no deeper than a short one.
    Chain(Box<Expr>, Vec<Step>),
}

#[derive(Clone, Debug, PartialEq)]
enum Step {
    Percent,
    Bin(Op, Expr),
}

/// A reference to cells, on the formula's own sheet when it names none.
#[derive(Clone, Debug, PartialEq)]
struct RefExpr {
    sheet: Option<String>,
    ends: Ends,
}

/// A rectangle of cells between two row ids and two column ids. `None` on an
/// axis means all of it: `A:A` has no rows, `1:1` no columns.
#[derive(Clone, Debug, PartialEq)]
struct Ends {
    r1: Option<String>,
    c1: Option<String>,
    r2: Option<String>,
    c2: Option<String>,
}

/// One end of a range, by id: a cell, a whole column, or a whole row.
enum Anchor {
    Cell(String, String),
    Col(String),
    Row(String),
}

impl Anchor {
    /// In stored form, `B12` is row id `11`, column id `1`: an implicit id.
    fn from_tok(t: &Tok) -> Option<Anchor> {
        match t {
            Tok::Word(w) => {
                if let Some((r, c)) = parse_cell_word(w) {
                    Some(Anchor::Cell(r.to_string(), c.to_string()))
                } else {
                    col_index(w).map(|c| Anchor::Col(c.to_string()))
                }
            }
            Tok::Num(n) => row_number(*n).map(|r| Anchor::Row(r.to_string())),
            Tok::IdRef {
                row: Some(r),
                col: Some(c),
            } => Some(Anchor::Cell(r.clone(), c.clone())),
            Tok::IdRef {
                row: None,
                col: Some(c),
            } => Some(Anchor::Col(c.clone())),
            Tok::IdRef {
                row: Some(r),
                col: None,
            } => Some(Anchor::Row(r.clone())),
            _ => None,
        }
    }
}

/// `B12` → (11, 1): the 0-based row and column an A1 word names.
fn parse_cell_word(w: &str) -> Option<(u32, u32)> {
    let split = w.find(|c: char| c.is_ascii_digit())?;
    let (letters, digits) = w.split_at(split);
    let col = col_index(letters)?;
    if !digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let row: u32 = digits.parse().ok()?;
    row.checked_sub(1).map(|r| (r, col))
}

/// A 1-based row number written as a literal (`3` in `3:5`) → 0-based.
fn row_number(n: f64) -> Option<u32> {
    (n.fract() == 0.0 && (1.0..=f64::from(u32::MAX)).contains(&n)).then(|| n as u32 - 1)
}

fn parse(src: &str) -> Result<Expr, ()> {
    let mut p = Parser {
        toks: tokenize(src)?,
        pos: 0,
        depth: 0,
    };
    let e = p.expr(0)?;
    if p.pos != p.toks.len() {
        return Err(());
    }
    Ok(e)
}

struct Parser {
    toks: Vec<Tok>,
    pos: usize,
    depth: usize,
}

impl Parser {
    fn peek(&self) -> Option<&Tok> {
        self.toks.get(self.pos)
    }

    fn next(&mut self) -> Option<Tok> {
        let t = self.toks.get(self.pos).cloned();
        if t.is_some() {
            self.pos += 1;
        }
        t
    }

    fn eat(&mut self, t: &Tok) -> bool {
        let hit = self.peek() == Some(t);
        if hit {
            self.pos += 1;
        }
        hit
    }

    fn expr(&mut self, min_bp: u8) -> Result<Expr, ()> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(());
        }
        let first = self.prefix()?;
        let mut steps = Vec::new();
        loop {
            match self.peek() {
                Some(Tok::Percent) => {
                    self.pos += 1;
                    steps.push(Step::Percent);
                }
                Some(Tok::Op(op)) => {
                    let op = *op;
                    let (l, r) = op.binding();
                    if l < min_bp {
                        break;
                    }
                    self.pos += 1;
                    steps.push(Step::Bin(op, self.expr(r)?));
                }
                _ => break,
            }
        }
        self.depth -= 1;
        Ok(if steps.is_empty() {
            first
        } else {
            Expr::Chain(Box::new(first), steps)
        })
    }

    fn prefix(&mut self) -> Result<Expr, ()> {
        match self.next().ok_or(())? {
            Tok::Num(_) if self.peek() == Some(&Tok::Colon) => {
                self.pos -= 1;
                self.reference(None)
            }
            Tok::Num(n) => Ok(Expr::Num(n)),
            Tok::Str(s) => Ok(Expr::Str(s)),
            Tok::Err(e) => Ok(Expr::Err(e)),
            Tok::Sheet(id) => self.reference(Some(id)),
            Tok::IdRef { .. } => {
                self.pos -= 1;
                self.reference(None)
            }
            Tok::Word(w) if self.eat(&Tok::LParen) => {
                let mut args = Vec::new();
                if !self.eat(&Tok::RParen) {
                    loop {
                        if matches!(self.peek(), Some(Tok::Comma | Tok::RParen)) {
                            args.push(Expr::Blank);
                        } else {
                            args.push(self.expr(0)?);
                        }
                        if self.eat(&Tok::RParen) {
                            break;
                        }
                        if !self.eat(&Tok::Comma) {
                            return Err(());
                        }
                    }
                }
                Ok(Expr::Call(w.to_ascii_uppercase(), args))
            }
            Tok::Word(w) if w.eq_ignore_ascii_case("TRUE") => Ok(Expr::Bool(true)),
            Tok::Word(w) if w.eq_ignore_ascii_case("FALSE") => Ok(Expr::Bool(false)),
            Tok::Word(_) => {
                self.pos -= 1;
                self.reference(None)
            }
            Tok::LParen => {
                let e = self.expr(0)?;
                if !self.eat(&Tok::RParen) {
                    return Err(());
                }
                Ok(e)
            }
            Tok::Op(Op::Sub) => Ok(Expr::Neg(Box::new(self.expr(UNARY)?))),
            Tok::Op(Op::Add) => self.expr(UNARY),
            _ => Err(()),
        }
    }

    /// A cell, a range, or (unqualified) a named range.
    fn reference(&mut self, sheet: Option<String>) -> Result<Expr, ()> {
        let first = self.next().ok_or(())?;
        let start = Anchor::from_tok(&first);
        if self.peek() == Some(&Tok::Colon) {
            let end = self.toks.get(self.pos + 1).and_then(Anchor::from_tok);
            let (r1, c1, r2, c2) = match (start, end) {
                (Some(Anchor::Cell(r1, c1)), Some(Anchor::Cell(r2, c2))) => {
                    (Some(r1), Some(c1), Some(r2), Some(c2))
                }
                (Some(Anchor::Col(c1)), Some(Anchor::Col(c2))) => (None, Some(c1), None, Some(c2)),
                (Some(Anchor::Row(r1)), Some(Anchor::Row(r2))) => (Some(r1), None, Some(r2), None),
                _ => return Err(()),
            };
            self.pos += 2;
            return Ok(Expr::Ref(Box::new(RefExpr {
                sheet,
                ends: Ends { r1, c1, r2, c2 },
            })));
        }
        match (start, first) {
            (Some(Anchor::Cell(r, c)), _) => Ok(Expr::Ref(Box::new(RefExpr {
                sheet,
                ends: Ends {
                    r1: Some(r.clone()),
                    c1: Some(c.clone()),
                    r2: Some(r),
                    c2: Some(c),
                },
            }))),
            (_, Tok::Word(w)) if sheet.is_none() => Ok(Expr::Name(w.to_ascii_uppercase())),
            _ => Err(()),
        }
    }
}

// ── Values ──────────────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Value {
    Num(f64),
    Str(String),
    Bool(bool),
    Err(ErrCode),
    Empty,
    Grid(Grid),
}

/// The cells of a range, row-major.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Grid {
    rows: usize,
    cols: usize,
    cells: Vec<Value>,
}

impl Grid {
    fn get(&self, r: usize, c: usize) -> &Value {
        &self.cells[r * self.cols + c]
    }

    fn row(&self, r: usize) -> Value {
        Value::Grid(Grid {
            rows: 1,
            cols: self.cols,
            cells: self.cells[r * self.cols..(r + 1) * self.cols].to_vec(),
        })
    }

    fn col(&self, c: usize) -> Value {
        Value::Grid(Grid {
            rows: self.rows,
            cols: 1,
            cells: (0..self.rows).map(|r| self.get(r, c).clone()).collect(),
        })
    }
}

fn parse_number(t: &str) -> Option<f64> {
    t.parse::<f64>().ok().filter(|n| n.is_finite())
}

fn bool_text(b: bool) -> &'static str {
    if b {
        "TRUE"
    } else {
        "FALSE"
    }
}

impl Value {
    /// A cell's stored or computed string, typed.
    pub(crate) fn from_cell(s: &str) -> Value {
        let t = s.trim();
        if t.is_empty() {
            Value::Empty
        } else if let Some(e) = ErrCode::parse(t) {
            Value::Err(e)
        } else if t.eq_ignore_ascii_case("TRUE") {
            Value::Bool(true)
        } else if t.eq_ignore_ascii_case("FALSE") {
            Value::Bool(false)
        } else if let Some(n) = parse_number(t) {
            Value::Num(n)
        } else {
            Value::Str(s.to_string())
        }
    }

    /// Units to copy this value out of its cell.
    pub(crate) fn read_units(&self) -> usize {
        3 + self.text_len() / TEXT_COPIED
    }

    fn text_len(&self) -> usize {
        match self {
            Value::Str(s) => s.len(),
            _ => 0,
        }
    }

    /// A single value: a one-cell range becomes its cell, a larger one
    /// `#VALUE!`.
    fn scalar(self) -> Value {
        match self {
            Value::Grid(g) if g.cells.len() == 1 => {
                g.cells.into_iter().next().unwrap_or(Value::Empty)
            }
            Value::Grid(_) => Value::Err(E::Val),
            v => v,
        }
    }

    fn checked(self) -> Result<Value, ErrCode> {
        match self {
            Value::Err(e) => Err(e),
            v => Ok(v),
        }
    }

    fn display(self) -> String {
        match self.scalar() {
            Value::Num(n) => format_num(n),
            Value::Str(s) => s,
            Value::Bool(b) => bool_text(b).to_string(),
            Value::Err(e) => e.as_str().to_string(),
            // An empty cell read by a formula shows as zero.
            Value::Empty => "0".to_string(),
            Value::Grid(_) => E::Val.as_str().to_string(),
        }
    }

    fn num(&self) -> Result<f64, ErrCode> {
        match self {
            Value::Num(n) => Ok(*n),
            Value::Bool(b) => Ok(f64::from(u8::from(*b))),
            Value::Empty => Ok(0.0),
            Value::Str(s) => parse_number(s.trim()).ok_or(E::Val),
            Value::Err(e) => Err(*e),
            Value::Grid(_) => Err(E::Val),
        }
    }

    fn text(&self) -> Result<String, ErrCode> {
        match self {
            Value::Num(n) => Ok(format_num(*n)),
            Value::Str(s) => Ok(s.clone()),
            Value::Bool(b) => Ok(bool_text(*b).to_string()),
            Value::Empty => Ok(String::new()),
            Value::Err(e) => Err(*e),
            Value::Grid(_) => Err(E::Val),
        }
    }

    fn truthy(&self) -> Result<bool, ErrCode> {
        match self {
            Value::Num(n) => Ok(*n != 0.0),
            Value::Bool(b) => Ok(*b),
            Value::Empty => Ok(false),
            Value::Str(s) if s.eq_ignore_ascii_case("TRUE") => Ok(true),
            Value::Str(s) if s.eq_ignore_ascii_case("FALSE") => Ok(false),
            Value::Str(_) | Value::Grid(_) => Err(E::Val),
            Value::Err(e) => Err(*e),
        }
    }
}

/// `v`, unless it is text longer than a formula may make.
fn short(v: Value) -> Result<Value, ErrCode> {
    match &v {
        Value::Str(s) if s.len() > MAX_TEXT_CHARS => fits(s.chars().count()).map(|()| v),
        _ => Ok(v),
    }
}

/// Units to sort `n` things: more than going through them once.
fn sort_units(n: usize) -> usize {
    n * (n.max(1).ilog2() as usize + 1) / 4
}

/// Whether a text of `chars` characters is one a formula may make.
fn fits(chars: usize) -> Result<(), ErrCode> {
    if chars > MAX_TEXT_CHARS {
        Err(E::Val)
    } else {
        Ok(())
    }
}

fn same_kind(a: &Value, b: &Value) -> bool {
    std::mem::discriminant(a) == std::mem::discriminant(b)
}

/// Spreadsheet ordering: numbers before text before logicals, text compared
/// case-insensitively, and an empty cell equal to the other side's zero.
fn compare(a: &Value, b: &Value) -> Ordering {
    let zero = |other: &Value| match other {
        Value::Str(_) => Value::Str(String::new()),
        Value::Bool(_) => Value::Bool(false),
        _ => Value::Num(0.0),
    };
    let (a, b) = match (a, b) {
        (Value::Empty, o) => (zero(o), o.clone()),
        (o, Value::Empty) => (o.clone(), zero(o)),
        _ => (a.clone(), b.clone()),
    };
    let rank = |v: &Value| match v {
        Value::Num(_) => 0,
        Value::Str(_) => 1,
        _ => 2,
    };
    match (&a, &b) {
        (Value::Num(x), Value::Num(y)) => x.partial_cmp(y).unwrap_or(Equal),
        (Value::Str(x), Value::Str(y)) => x.to_lowercase().cmp(&y.to_lowercase()),
        (Value::Bool(x), Value::Bool(y)) => x.cmp(y),
        _ => rank(&a).cmp(&rank(&b)),
    }
}

/// Whether a comparison operator holds for an ordering.
fn holds(op: Op, o: Ordering) -> bool {
    match op {
        Op::Eq => o == Equal,
        Op::Ne => o != Equal,
        Op::Lt => o == Less,
        Op::Le => o != Greater,
        Op::Gt => o == Greater,
        Op::Ge => o != Less,
        _ => false,
    }
}

fn number(n: f64) -> Result<Value, ErrCode> {
    if n.is_finite() {
        Ok(Value::Num(n))
    } else {
        Err(E::Num)
    }
}

fn power(base: f64, exp: f64) -> Result<f64, ErrCode> {
    if base == 0.0 && exp == 0.0 {
        return Err(E::Num);
    }
    let r = libm::pow(base, exp);
    if r.is_finite() {
        Ok(r)
    } else if base == 0.0 {
        Err(E::Div0)
    } else {
        Err(E::Num)
    }
}

/// A 1-based position argument.
fn index(n: f64) -> Result<usize, ErrCode> {
    if n >= 1.0 {
        Ok(n as usize)
    } else {
        Err(E::Val)
    }
}

/// A whole-number argument small enough to do date arithmetic on.
fn int_arg(n: f64) -> Result<i64, ErrCode> {
    if n.abs() < 1e9 {
        Ok(n.trunc() as i64)
    } else {
        Err(E::Num)
    }
}

/// Nudge a value that binary floating point left a hair off a whole or half
/// number back onto it, so `ROUND(2.675, 2)` is 2.68 and `INT(0.1*3*10)` is 3,
/// as a spreadsheet user reads them.
fn snap(x: f64) -> f64 {
    let h = (x * 2.0).round() / 2.0;
    if (x - h).abs() <= 1e-12 * x.abs().max(1.0) {
        h
    } else {
        x
    }
}

/// Apply `f` (round, trunc, away-from-zero) at `digits` decimal places.
fn round_to(n: f64, digits: f64, f: fn(f64) -> f64) -> f64 {
    let d = digits.trunc().clamp(-15.0, 15.0) as i32;
    let scale = libm::pow(10.0, f64::from(d.abs()));
    if d >= 0 {
        f(snap(n * scale)) / scale
    } else {
        f(snap(n / scale)) * scale
    }
}

fn away_from_zero(x: f64) -> f64 {
    if x.fract() == 0.0 {
        x
    } else {
        x.trunc() + x.signum()
    }
}

fn mean(v: &[f64]) -> Result<Value, ErrCode> {
    if v.is_empty() {
        return Err(E::Div0);
    }
    number(v.iter().sum::<f64>() / v.len() as f64)
}

/// Sample variance.
fn variance(v: &[f64]) -> Result<f64, ErrCode> {
    if v.len() < 2 {
        return Err(E::Div0);
    }
    let m = v.iter().sum::<f64>() / v.len() as f64;
    Ok(v.iter().map(|x| (x - m) * (x - m)).sum::<f64>() / (v.len() - 1) as f64)
}

// ── Matching ────────────────────────────────────────────────────────────

/// A text pattern: `*` matches any run, `?` one character, `~` escapes the
/// next; case-insensitive; the whole text must match.
struct Pattern(Vec<Part>);

#[derive(PartialEq)]
enum Part {
    Lit(char),
    One,
    Any,
}

impl Pattern {
    /// Nothing, and the formula is over, when `meter` runs out.
    fn new(pattern: &str, meter: &Meter) -> Pattern {
        let mut parts = Vec::new();
        if !meter.spend(3 * pattern.len()) {
            return Pattern(parts);
        }
        let mut it = pattern.chars().flat_map(char::to_lowercase);
        while let Some(c) = it.next() {
            parts.push(match c {
                '*' => Part::Any,
                '?' => Part::One,
                '~' => Part::Lit(it.next().unwrap_or('~')),
                c => Part::Lit(c),
            });
        }
        Pattern(parts)
    }

    fn matches(&self, text: &str, meter: &Meter) -> bool {
        // Most texts differ in their first character.
        if let (Some(Part::Lit(want)), Some(c)) = (self.0.first(), text.chars().next()) {
            if c.to_lowercase().next() != Some(*want) {
                return false;
            }
        }
        if !meter.spend(text.len()) {
            return false;
        }
        let mut lower = Vec::with_capacity(text.len());
        text.chars().for_each(|c| push_lower(&mut lower, c));
        self.matches_lower(&lower, meter)
    }

    /// Match text already in lower case.
    fn matches_lower(&self, t: &[char], meter: &Meter) -> bool {
        let pat = &self.0;
        let (mut pi, mut ti) = (0, 0);
        let mut back: Option<(usize, usize)> = None;
        let mut steps = 0_usize;
        while ti < t.len() {
            steps += 1;
            if steps.is_multiple_of(8) && !meter.spend(8) {
                return false;
            }
            match pat.get(pi) {
                // Everything left matches.
                Some(Part::Any) if pi + 1 == pat.len() => return true,
                Some(Part::Any) => {
                    back = Some((pi, ti));
                    pi += 1;
                }
                Some(Part::One) => {
                    pi += 1;
                    ti += 1;
                }
                Some(Part::Lit(c)) if *c == t[ti] => {
                    pi += 1;
                    ti += 1;
                }
                _ => match back {
                    Some((bp, bt)) => {
                        pi = bp + 1;
                        ti = bt + 1;
                        back = Some((bp, bt + 1));
                    }
                    None => return false,
                },
            }
        }
        pat[pi..].iter().all(|p| *p == Part::Any)
    }
}

/// A `COUNTIF`-style criterion: `">5"`, `"<>done"`, `"a*"`, or a plain value.
struct Criterion {
    op: Op,
    val: Value,
    /// `val` as a pattern, when it is text.
    pattern: Pattern,
}

impl Criterion {
    fn new(v: Value, meter: &Meter) -> Criterion {
        let Value::Str(s) = v else {
            return Criterion {
                op: Op::Eq,
                val: v,
                pattern: Pattern(Vec::new()),
            };
        };
        let (op, rest) = [
            ("<=", Op::Le),
            (">=", Op::Ge),
            ("<>", Op::Ne),
            ("<", Op::Lt),
            (">", Op::Gt),
            ("=", Op::Eq),
        ]
        .into_iter()
        .find_map(|(p, op)| s.strip_prefix(p).map(|r| (op, r)))
        .unwrap_or((Op::Eq, s.as_str()));
        let val = if rest.is_empty() {
            Value::Empty
        } else {
            Value::from_cell(rest)
        };
        let pattern = match &val {
            Value::Str(s) => Pattern::new(s, meter),
            _ => Pattern(Vec::new()),
        };
        Criterion { op, val, pattern }
    }

    fn matches(&self, cell: &Value, meter: &Meter) -> bool {
        match (&self.val, cell) {
            (Value::Empty, c) => {
                let blank = matches!(c, Value::Empty) || matches!(c, Value::Str(s) if s.is_empty());
                match self.op {
                    Op::Eq => blank,
                    Op::Ne => !blank,
                    _ => false,
                }
            }
            (Value::Str(_), Value::Str(s)) if self.op == Op::Eq => self.pattern.matches(s, meter),
            (Value::Str(_), Value::Str(s)) if self.op == Op::Ne => !self.pattern.matches(s, meter),
            (Value::Num(want), Value::Str(s)) => parse_number(s.trim())
                .map_or(self.op == Op::Ne, |n| {
                    holds(self.op, compare(&Value::Num(n), &Value::Num(*want)))
                }),
            (want, got) if same_kind(want, got) => {
                comparable(want, got, meter) && holds(self.op, compare(got, want))
            }
            _ => self.op == Op::Ne,
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Find {
    /// Equal value.
    Exact,
    /// Equal value, text matched with wildcards.
    Wild,
    /// Largest value `<=` the needle in an ascending list.
    SortedLe,
    /// Smallest value `>=` the needle in a descending list.
    SortedGe,
    /// Equal, else the largest smaller value, in any order.
    NextSmaller,
    /// Equal, else the smallest larger value, in any order.
    NextLarger,
}

/// Add `c` in lower case, which can be more than one character.
fn push_lower(out: &mut Vec<char>, c: char) {
    if c.is_ascii() {
        out.push(c.to_ascii_lowercase());
    } else {
        out.extend(c.to_lowercase());
    }
}

/// Take the units to compare two values; `false` past a limit.
fn comparable(a: &Value, b: &Value, meter: &Meter) -> bool {
    meter.spend(a.text_len() + b.text_len())
}

/// Where `needle` is in `hay`; `None` too when the search went past a limit.
fn find(needle: &Value, hay: &[Value], mode: Find, meter: &Meter) -> Option<usize> {
    let same = |v: &Value| same_kind(v, needle) && comparable(v, needle, meter);
    let eq = |v: &Value| same(v) && compare(v, needle) == Equal;
    match mode {
        Find::Exact => hay.iter().position(eq),
        Find::Wild => {
            let pattern = match needle {
                Value::Str(p) => Some(Pattern::new(p, meter)),
                _ => None,
            };
            hay.iter().position(|v| match (&pattern, v) {
                (Some(p), Value::Str(s)) => p.matches(s, meter),
                _ => eq(v),
            })
        }
        Find::SortedLe | Find::SortedGe => {
            let stop = if mode == Find::SortedLe {
                Greater
            } else {
                Less
            };
            let mut best = None;
            for (i, v) in hay.iter().enumerate() {
                if !same(v) {
                    continue;
                }
                if compare(v, needle) == stop {
                    break;
                }
                best = Some(i);
            }
            best
        }
        Find::NextSmaller | Find::NextLarger => hay.iter().position(eq).or_else(|| {
            let want = if mode == Find::NextSmaller {
                Less
            } else {
                Greater
            };
            hay.iter()
                .enumerate()
                .filter(|(_, v)| same(v) && compare(v, needle) == want)
                .reduce(|best, cur| {
                    if comparable(cur.1, best.1, meter) && compare(cur.1, best.1) == want.reverse()
                    {
                        cur
                    } else {
                        best
                    }
                })
                .map(|(i, _)| i)
        }),
    }
}

// ── Dates ───────────────────────────────────────────────────────────────

const MONTHS: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];
const WEEKDAYS: [&str; 7] = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];

/// Days from 1970-01-01 to a proleptic Gregorian date (H. Hinnant's
/// algorithm).
fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let m = i64::from(m);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + i64::from(d) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// The inverse of [`days_from_civil`].
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = yoe + era * 400;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// The serial of year `y`, month `m`, day `d`, where an out-of-range month or
/// day rolls over as in `DATE(2026, 13, 1)`.
fn date_serial(y: i64, m: i64, d: i64) -> Result<f64, ErrCode> {
    let y = y + (m - 1).div_euclid(12);
    let m = (m - 1).rem_euclid(12) + 1;
    if !(1900..=9999).contains(&y) {
        return Err(E::Num);
    }
    let s = days_from_civil(y, m as u32, 1) + d - 1 + EPOCH;
    if s < 0 {
        Err(E::Num)
    } else {
        Ok(s as f64)
    }
}

fn ymd(serial: f64) -> Result<(i64, u32, u32), ErrCode> {
    if !(0.0..2_958_466.0).contains(&serial) {
        return Err(E::Num);
    }
    Ok(civil_from_days(serial.floor() as i64 - EPOCH))
}

/// Seconds past midnight.
fn seconds_of(serial: f64) -> i64 {
    ((serial.fract() * 86_400.0).round() as i64).rem_euclid(86_400)
}

/// `2026-09-25`, optionally followed by ` 14:30` or `T14:30:05`.
fn parse_iso_date(s: &str) -> Option<f64> {
    let (date, time) = match s.split_once([' ', 'T']) {
        Some((d, t)) => (d, Some(t)),
        None => (s, None),
    };
    let mut p = date.split('-');
    let y: i64 = p.next()?.parse().ok()?;
    let m: u32 = p.next()?.parse().ok()?;
    let d: u32 = p.next()?.parse().ok()?;
    if p.next().is_some()
        || !(1..=12).contains(&m)
        || !(1..=31).contains(&d)
        || !(1900..=9999).contains(&y)
    {
        return None;
    }
    let mut serial = (days_from_civil(y, m, d) + EPOCH) as f64;
    if let Some(t) = time {
        let mut q = t.split(':');
        let h: f64 = q.next()?.parse().ok()?;
        let mi: f64 = q.next()?.parse().ok()?;
        let sec: f64 = q.next().map_or(Some(0.0), |x| x.parse().ok())?;
        serial += (h * 3600.0 + mi * 60.0 + sec) / 86_400.0;
    }
    Some(serial)
}

/// A date argument: a serial, or an ISO date typed as text.
fn date_arg(v: &Value) -> Result<f64, ErrCode> {
    match v {
        Value::Str(s) => parse_iso_date(s.trim())
            .or_else(|| parse_number(s.trim()))
            .ok_or(E::Val),
        v => v.num(),
    }
}

/// Text as `VALUE()` reads it: `1,234`, `$5`, `12%`, or an ISO date.
fn parse_value_text(s: &str) -> Option<f64> {
    let mut t = s.trim();
    let mut percents = 0;
    while let Some(p) = t.strip_suffix('%') {
        t = p.trim();
        percents += 1;
    }
    let scaled = |n: f64| (0..percents).fold(n, |n, _| n / 100.0);
    let plain: String = t.chars().filter(|c| !matches!(c, ',' | '$')).collect();
    parse_number(&plain)
        .or_else(|| parse_iso_date(t))
        .map(scaled)
}

// ── TEXT() formats ──────────────────────────────────────────────────────

fn text_format(v: &Value, fmt: &str) -> Result<String, ErrCode> {
    let n = match v {
        Value::Str(s) => match parse_value_text(s) {
            Some(n) => n,
            None => return Ok(s.clone()),
        },
        v => v.num()?,
    };
    if fmt.contains(['0', '#']) {
        Ok(format_pattern(n, fmt))
    } else if fmt.to_ascii_lowercase().contains(['y', 'm', 'd', 'h', 's']) {
        format_date(n, fmt)
    } else {
        Ok(fmt.to_string())
    }
}

/// `0`, `0.00`, `#,##0`, `0.0%`, `$#,##0.00`: digits between the first and last
/// `0`/`#`, literal text around them.
fn format_pattern(n: f64, fmt: &str) -> String {
    let chars: Vec<char> = fmt.chars().collect();
    let digit = |c: &char| matches!(c, '0' | '#');
    let first = chars.iter().position(digit).unwrap_or(0);
    let last = chars.iter().rposition(digit).unwrap_or(0);
    let prefix: String = chars[..first].iter().collect();
    let suffix: String = chars[last + 1..].iter().collect();
    let body: String = chars[first..=last].iter().collect();
    let n = if fmt.contains('%') { n * 100.0 } else { n };
    let (int_pat, frac_pat) = body.split_once('.').unwrap_or((&body, ""));
    let decimals = frac_pat.chars().filter(digit).count();
    let min_frac = frac_pat.chars().filter(|&c| c == '0').count();
    let min_int = int_pat.chars().filter(|&c| c == '0').count();
    let rounded = round_to(n.abs(), decimals as f64, f64::round);
    let s = format!("{rounded:.decimals$}");
    let (ip, fp) = s.split_once('.').unwrap_or((&s, ""));
    let ip = ip.trim_start_matches('0');
    let mut ip = "0".repeat(min_int.saturating_sub(ip.len())) + ip;
    if int_pat.contains(',') {
        let digits: Vec<char> = ip.chars().collect();
        ip = digits
            .rchunks(3)
            .rev()
            .map(|c| c.iter().collect::<String>())
            .collect::<Vec<_>>()
            .join(",");
    }
    let mut fp = fp.to_string();
    while fp.len() > min_frac && fp.ends_with('0') {
        fp.pop();
    }
    let sign = if n < 0.0 && rounded != 0.0 { "-" } else { "" };
    let dot = if fp.is_empty() { "" } else { "." };
    format!("{sign}{prefix}{ip}{dot}{fp}{suffix}")
}

/// `yyyy-mm-dd`, `d mmm yyyy`, `dddd`, `hh:mm:ss`. An `m` after an hour or
/// before a second is minutes, as in every spreadsheet.
fn format_date(serial: f64, fmt: &str) -> Result<String, ErrCode> {
    let (y, m, d) = ymd(serial)?;
    let secs = seconds_of(serial);
    let weekday = (serial.floor() as i64 - EPOCH + 4).rem_euclid(7) as usize;
    let month = MONTHS[m as usize - 1];
    let pad = |v: i64, run: usize| {
        if run >= 2 {
            format!("{v:02}")
        } else {
            v.to_string()
        }
    };
    let chars: Vec<char> = fmt.chars().collect();
    let mut out = String::new();
    let mut after_hour = false;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i].to_ascii_lowercase();
        let run = chars[i..]
            .iter()
            .take_while(|x| x.to_ascii_lowercase() == c)
            .count();
        match c {
            'y' if run <= 2 => out += &format!("{:02}", y % 100),
            'y' => out += &y.to_string(),
            'm' => {
                let before_second = chars[i + run..]
                    .iter()
                    .find(|x| x.is_ascii_alphabetic())
                    .is_some_and(|x| x.eq_ignore_ascii_case(&'s'));
                out += &match run {
                    1 | 2 if after_hour || before_second => pad(secs / 60 % 60, run),
                    1 | 2 => pad(i64::from(m), run),
                    3 => month[..3].to_string(),
                    _ => month.to_string(),
                };
            }
            'd' => {
                out += &match run {
                    1 | 2 => pad(i64::from(d), run),
                    3 => WEEKDAYS[weekday][..3].to_string(),
                    _ => WEEKDAYS[weekday].to_string(),
                }
            }
            'h' => out += &pad(secs / 3600, run),
            's' => out += &pad(secs % 60, run),
            _ => out.extend(&chars[i..i + run]),
        }
        if matches!(c, 'y' | 'm' | 'd' | 'h' | 's') {
            after_hour = c == 'h';
        }
        i += run;
    }
    Ok(out)
}

// ── Evaluation ──────────────────────────────────────────────────────────

struct Ctx<'a, C> {
    cells: &'a C,
    env: &'a Env,
    home: &'a str,
    meter: &'a Meter,
    /// The formula read a sheet that does not exist.
    no_sheet: Cell<bool>,
}

impl<C: Cells> Ctx<'_, C> {
    /// Take units for work about to be done.
    fn spend(&self, units: usize) -> Result<(), ErrCode> {
        if self.meter.spend(units) {
            Ok(())
        } else {
            Err(E::Limit)
        }
    }

    /// Take units for going through `v`, when it is text.
    fn taken(&self, v: &Value) -> Result<(), ErrCode> {
        self.spend(v.text_len())
    }

    /// `v` as text.
    fn text_of(&self, v: &Value) -> Result<String, ErrCode> {
        self.spend(match v {
            Value::Num(_) => NUMBER_TEXT,
            v => v.text_len(),
        })?;
        v.text()
    }

    fn eval(&self, e: &Expr) -> Value {
        if let Err(e) = self.spend(3) {
            return Value::Err(e);
        }
        match e {
            Expr::Num(n) => Value::Num(*n),
            Expr::Str(s) => Value::Str(s.clone()),
            Expr::Bool(b) => Value::Bool(*b),
            Expr::Err(e) => Value::Err(*e),
            Expr::Blank => Value::Empty,
            Expr::Ref(r) => self.range(r).unwrap_or_else(Value::Err),
            Expr::Name(n) => match name_ref(self.env, n, self.meter) {
                Some(r) => self.range(&r).unwrap_or_else(Value::Err),
                None => Value::Err(E::Name),
            },
            Expr::Call(name, args) => self
                .call(name, args)
                .and_then(short)
                .unwrap_or_else(Value::Err),
            Expr::Neg(x) => self
                .scalar(x)
                .num()
                .map_or_else(Value::Err, |n| Value::Num(-n)),
            Expr::Chain(first, steps) => self.chain(first, steps).unwrap_or_else(Value::Err),
        }
    }

    fn scalar(&self, e: &Expr) -> Value {
        self.eval(e).scalar()
    }

    /// The sheet a reference is on and the positions it covers.
    fn rect<'r>(&'r self, r: &'r RefExpr) -> Result<(&'r str, Rect), ErrCode> {
        let sheet = r.sheet.as_deref().unwrap_or(self.home);
        let rect = resolve(&r.ends, &self.env.layout(sheet))?;
        if r.sheet.is_some() && !self.cells.has(sheet) {
            self.no_sheet.set(true);
        }
        Ok((sheet, rect))
    }

    /// A range's numbers, row by row, without its blanks; the first error in
    /// it is the result.
    fn numbers_in(&self, r: &RefExpr, out: &mut Vec<f64>) -> Result<(), ErrCode> {
        let (sheet, rect) = self.rect(r)?;
        let mut found: Vec<(usize, usize, Result<f64, ErrCode>)> = Vec::new();
        self.cells
            .visit(sheet, &rect, self.meter, &mut |r, c, v| match v {
                Value::Num(n) => found.push((r, c, Ok(*n))),
                Value::Err(e) => found.push((r, c, Err(*e))),
                _ => {}
            });
        if rect.cols.len() > 1 {
            self.spend(sort_units(found.len()))?;
            found.sort_unstable_by_key(|(r, c, _)| (*r, *c));
        }
        self.spend(0)?;
        for (_, _, v) in found {
            out.push(v?);
        }
        Ok(())
    }

    fn range(&self, r: &RefExpr) -> Result<Value, ErrCode> {
        let (sheet, rect) = self.rect(r)?;
        let (rows, cols) = (rect.rows.len(), rect.cols.len());
        self.spend(grid_units(rows * cols))?;
        let mut cells = vec![Value::Empty; rows * cols];
        let (top, left) = (rect.rows.start, rect.cols.start);
        self.cells.visit(sheet, &rect, self.meter, &mut |r, c, v| {
            cells[(r - top) * cols + (c - left)] = v.clone();
        });
        self.spend(0)?;
        Ok(Value::Grid(Grid { rows, cols, cells }))
    }

    /// `a+b-c%`, left to right. The first error is the result.
    fn chain(&self, first: &Expr, steps: &[Step]) -> Result<Value, ErrCode> {
        let mut x = self.scalar(first).checked()?;
        for step in steps {
            x = match step {
                Step::Percent => Value::Num(x.num()? / 100.0),
                Step::Bin(op, e) => self.binary(*op, x, self.scalar(e).checked()?)?,
            };
        }
        Ok(x)
    }

    fn binary(&self, op: Op, x: Value, y: Value) -> Result<Value, ErrCode> {
        let (p, q) = match op {
            Op::Cat => return short(Value::Str(self.text_of(&x)? + &self.text_of(&y)?)),
            Op::Eq | Op::Ne | Op::Lt | Op::Le | Op::Gt | Op::Ge => {
                self.taken(&x)?;
                self.taken(&y)?;
                return Ok(Value::Bool(holds(op, compare(&x, &y))));
            }
            Op::Add | Op::Sub | Op::Mul | Op::Div | Op::Pow => (x.num()?, y.num()?),
        };
        number(match op {
            Op::Add => p + q,
            Op::Sub => p - q,
            Op::Mul => p * q,
            Op::Div if q == 0.0 => return Err(E::Div0),
            Op::Div => p / q,
            _ => power(p, q)?,
        })
    }

    fn grid_of(&self, e: &Expr) -> Result<Grid, ErrCode> {
        match self.eval(e) {
            Value::Grid(g) => Ok(g),
            Value::Err(e) => Err(e),
            v => Ok(Grid {
                rows: 1,
                cols: 1,
                cells: vec![v],
            }),
        }
    }

    /// A one-row or one-column range, as a list.
    fn vector_of(&self, e: &Expr) -> Result<Vec<Value>, ErrCode> {
        let g = self.grid_of(e)?;
        if g.rows == 1 || g.cols == 1 {
            Ok(g.cells)
        } else {
            Err(E::Val)
        }
    }

    /// The numbers an aggregate reads: a range gives only its numeric cells
    /// (text, logicals and blanks are skipped), a value typed into the call is
    /// coerced, so `SUM("3", TRUE)` is 4. An error anywhere is the result.
    fn numbers(&self, args: &[Expr]) -> Result<Vec<f64>, ErrCode> {
        let mut out = Vec::new();
        for a in args {
            // A range is read without its blanks: they add nothing here.
            let range = match a {
                Expr::Ref(r) => Some((**r).clone()),
                Expr::Name(n) => name_ref(self.env, n, self.meter),
                _ => None,
            };
            if let Some(r) = range {
                self.numbers_in(&r, &mut out)?;
                continue;
            }
            match self.eval(a) {
                Value::Grid(g) => {
                    for v in g.cells {
                        match v {
                            Value::Num(n) => out.push(n),
                            Value::Err(e) => return Err(e),
                            _ => {}
                        }
                    }
                }
                Value::Empty => {}
                v => out.push(v.num()?),
            }
        }
        Ok(out)
    }

    /// The texts a join reads, with no more characters than its result may
    /// have.
    fn texts(&self, args: &[Expr]) -> Result<Vec<String>, ErrCode> {
        let mut out = Vec::new();
        let mut chars = 0;
        let mut add = |v: &Value| -> Result<(), ErrCode> {
            let s = self.text_of(v)?;
            chars += s.chars().count();
            fits(chars)?;
            out.push(s);
            Ok(())
        };
        for a in args {
            match self.eval(a) {
                Value::Grid(g) => g.cells.iter().try_for_each(&mut add)?,
                v => add(&v)?,
            }
        }
        Ok(out)
    }

    fn bools(&self, args: &[Expr]) -> Result<Vec<bool>, ErrCode> {
        let mut out = Vec::new();
        for a in args {
            match self.eval(a) {
                Value::Grid(g) => {
                    for v in &g.cells {
                        match v {
                            Value::Num(_) | Value::Bool(_) => out.push(v.truthy()?),
                            Value::Err(e) => return Err(*e),
                            _ => {}
                        }
                    }
                }
                Value::Empty => {}
                v => out.push(v.truthy()?),
            }
        }
        if out.is_empty() {
            Err(E::Val)
        } else {
            Ok(out)
        }
    }

    /// Which cells of the ranges in `(range, criterion)` pairs meet every
    /// criterion, and the ranges' shape.
    fn mask(&self, pairs: &[Expr]) -> Result<(Vec<bool>, (usize, usize)), ErrCode> {
        if pairs.is_empty() || !pairs.len().is_multiple_of(2) {
            return Err(E::Val);
        }
        let mut mask: Vec<bool> = Vec::new();
        let mut shape = (0, 0);
        for (i, pair) in pairs.chunks(2).enumerate() {
            let g = self.grid_of(&pair[0])?;
            let crit = Criterion::new(self.scalar(&pair[1]).checked()?, self.meter);
            if i == 0 {
                shape = (g.rows, g.cols);
                mask = vec![true; g.cells.len()];
            } else if shape != (g.rows, g.cols) {
                return Err(E::Val);
            }
            self.spend(4 * g.cells.len())?;
            for (m, v) in mask.iter_mut().zip(&g.cells) {
                *m &= crit.matches(v, self.meter);
            }
        }
        Ok((mask, shape))
    }

    /// The numeric cells of `target` where `mask` holds.
    fn masked(
        &self,
        target: &Expr,
        mask: &[bool],
        shape: (usize, usize),
    ) -> Result<Vec<f64>, ErrCode> {
        let g = self.grid_of(target)?;
        if (g.rows, g.cols) != shape {
            return Err(E::Val);
        }
        Ok(g.cells
            .iter()
            .zip(mask)
            .filter_map(|(v, m)| match v {
                Value::Num(n) if *m => Some(*n),
                _ => None,
            })
            .collect())
    }

    fn now(&self) -> f64 {
        self.env.now_ms as f64 / 86_400_000.0 + EPOCH as f64
    }

    fn call(&self, name: &str, a: &[Expr]) -> Result<Value, ErrCode> {
        let n = a.len();
        let arity = |lo: usize, hi: usize| {
            if (lo..=hi).contains(&n) {
                Ok(())
            } else {
                Err(E::Val)
            }
        };
        let given = |i: usize| i < n && a[i] != Expr::Blank;
        let val = |i: usize| self.scalar(&a[i]).checked();
        let num = |i: usize| self.scalar(&a[i]).num();
        let text = |i: usize| self.text_of(&self.scalar(&a[i]));
        let truthy = |i: usize| self.scalar(&a[i]).truthy();
        let num_or = |i: usize, d: f64| if given(i) { num(i) } else { Ok(d) };
        let date = |i: usize| {
            let v = self.scalar(&a[i]);
            self.taken(&v)?;
            date_arg(&v)
        };
        // Sorting takes more than going through a list once.
        let sorted = |mut v: Vec<f64>| -> Result<Vec<f64>, ErrCode> {
            self.spend(sort_units(v.len()))?;
            v.sort_unstable_by(f64::total_cmp);
            Ok(v)
        };
        let chars = |i: usize| {
            let t = text(i)?;
            self.spend(t.len())?;
            Ok::<_, ErrCode>(t.chars().collect::<Vec<char>>())
        };
        let str_of = |c: &[char]| Value::Str(c.iter().collect());

        match name {
            // ── Math ──
            "ABS" => {
                arity(1, 1)?;
                number(num(0)?.abs())
            }
            "CEILING" | "FLOOR" => {
                arity(1, 2)?;
                let (x, s) = (num(0)?, num_or(1, 1.0)?);
                if s == 0.0 {
                    return if name == "CEILING" {
                        number(0.0)
                    } else {
                        Err(E::Div0)
                    };
                }
                let q = snap(x / s);
                number(
                    if name == "CEILING" {
                        q.ceil()
                    } else {
                        q.floor()
                    } * s,
                )
            }
            "EXP" => {
                arity(1, 1)?;
                number(libm::exp(num(0)?))
            }
            "INT" => {
                arity(1, 1)?;
                number(snap(num(0)?).floor())
            }
            "LN" | "LOG10" => {
                arity(1, 1)?;
                let x = num(0)?;
                if x <= 0.0 {
                    return Err(E::Num);
                }
                number(if name == "LN" {
                    libm::log(x)
                } else {
                    libm::log10(x)
                })
            }
            "LOG" => {
                arity(1, 2)?;
                let (x, b) = (num(0)?, num_or(1, 10.0)?);
                if x <= 0.0 || b <= 0.0 {
                    Err(E::Num)
                } else if b == 1.0 {
                    Err(E::Div0)
                } else if b == 10.0 {
                    number(libm::log10(x))
                } else {
                    number(libm::log(x) / libm::log(b))
                }
            }
            "MOD" => {
                arity(2, 2)?;
                let (x, d) = (num(0)?, num(1)?);
                if d == 0.0 {
                    return Err(E::Div0);
                }
                number(x - d * snap(x / d).floor())
            }
            "PI" => {
                arity(0, 0)?;
                number(std::f64::consts::PI)
            }
            "POWER" => {
                arity(2, 2)?;
                number(power(num(0)?, num(1)?)?)
            }
            "PRODUCT" => {
                let v = self.numbers(a)?;
                number(if v.is_empty() {
                    0.0
                } else {
                    v.iter().product()
                })
            }
            "ROUND" | "ROUNDDOWN" | "ROUNDUP" | "TRUNC" => {
                if name == "TRUNC" {
                    arity(1, 2)?;
                } else {
                    arity(2, 2)?;
                }
                let f: fn(f64) -> f64 = match name {
                    "ROUND" => f64::round,
                    "ROUNDUP" => away_from_zero,
                    _ => f64::trunc,
                };
                number(round_to(num(0)?, num_or(1, 0.0)?, f))
            }
            "SIGN" => {
                arity(1, 1)?;
                let x = num(0)?;
                number(if x == 0.0 { 0.0 } else { x.signum() })
            }
            "SQRT" => {
                arity(1, 1)?;
                let x = num(0)?;
                if x < 0.0 {
                    return Err(E::Num);
                }
                number(x.sqrt())
            }
            "SUM" => number(self.numbers(a)?.iter().sum()),
            "SUMIF" | "AVERAGEIF" => {
                arity(2, 3)?;
                let (mask, shape) = self.mask(&a[..2])?;
                let v = self.masked(if given(2) { &a[2] } else { &a[0] }, &mask, shape)?;
                if name == "SUMIF" {
                    number(v.iter().sum())
                } else {
                    mean(&v)
                }
            }
            "SUMIFS" | "AVERAGEIFS" => {
                if n < 3 || n.is_multiple_of(2) {
                    return Err(E::Val);
                }
                let (mask, shape) = self.mask(&a[1..])?;
                let v = self.masked(&a[0], &mask, shape)?;
                if name == "SUMIFS" {
                    number(v.iter().sum())
                } else {
                    mean(&v)
                }
            }
            "SUMPRODUCT" => {
                let grids = a
                    .iter()
                    .map(|e| self.grid_of(e))
                    .collect::<Result<Vec<_>, _>>()?;
                let Some(first) = grids.first() else {
                    return Err(E::Val);
                };
                if grids
                    .iter()
                    .any(|g| (g.rows, g.cols) != (first.rows, first.cols))
                {
                    return Err(E::Val);
                }
                let mut total = 0.0;
                for i in 0..first.cells.len() {
                    let mut p = 1.0;
                    for g in &grids {
                        match &g.cells[i] {
                            Value::Num(x) => p *= x,
                            Value::Err(e) => return Err(*e),
                            _ => p = 0.0,
                        }
                    }
                    total += p;
                }
                number(total)
            }

            // ── Statistical ──
            "AVERAGE" => mean(&self.numbers(a)?),
            "COUNT" | "COUNTA" => {
                let mut count = 0;
                for e in a {
                    match self.eval(e) {
                        Value::Grid(g) => {
                            count += g
                                .cells
                                .iter()
                                .filter(|v| match v {
                                    Value::Num(_) => true,
                                    Value::Empty => false,
                                    _ => name == "COUNTA",
                                })
                                .count();
                        }
                        Value::Empty if *e == Expr::Blank => {}
                        v if name == "COUNTA" || matches!(v, Value::Num(_) | Value::Bool(_)) => {
                            count += 1
                        }
                        v => count += usize::from(v.num().is_ok()),
                    }
                }
                number(count as f64)
            }
            "COUNTBLANK" => {
                arity(1, 1)?;
                let g = self.grid_of(&a[0])?;
                let blank = |v: &&Value| {
                    matches!(v, Value::Empty) || matches!(v, Value::Str(s) if s.is_empty())
                };
                number(g.cells.iter().filter(blank).count() as f64)
            }
            "COUNTIF" | "COUNTIFS" => {
                if name == "COUNTIF" {
                    arity(2, 2)?;
                }
                let (mask, _) = self.mask(a)?;
                number(mask.iter().filter(|m| **m).count() as f64)
            }
            "LARGE" | "SMALL" => {
                arity(2, 2)?;
                let v = self.numbers(&a[..1])?;
                let k = index(num(1)?).map_err(|_| E::Num)?;
                if k > v.len() {
                    return Err(E::Num);
                }
                let v = sorted(v)?;
                number(if name == "LARGE" {
                    v[v.len() - k]
                } else {
                    v[k - 1]
                })
            }
            "MAX" | "MIN" => {
                let v = self.numbers(a)?;
                let pick = if name == "MAX" { f64::max } else { f64::min };
                number(v.into_iter().reduce(pick).unwrap_or(0.0))
            }
            "MEDIAN" => {
                let v = self.numbers(a)?;
                if v.is_empty() {
                    return Err(E::Num);
                }
                let v = sorted(v)?;
                let mid = v.len() / 2;
                number(if v.len() % 2 == 0 {
                    (v[mid - 1] + v[mid]) / 2.0
                } else {
                    v[mid]
                })
            }
            "STDEV" => number(variance(&self.numbers(a)?)?.sqrt()),
            "VAR" => number(variance(&self.numbers(a)?)?),

            // ── Logical ──
            "AND" => Ok(Value::Bool(self.bools(a)?.iter().all(|b| *b))),
            "OR" => Ok(Value::Bool(self.bools(a)?.iter().any(|b| *b))),
            "XOR" => Ok(Value::Bool(
                self.bools(a)?.iter().filter(|b| **b).count() % 2 == 1,
            )),
            "TRUE" | "FALSE" => {
                arity(0, 0)?;
                Ok(Value::Bool(name == "TRUE"))
            }
            "IF" => {
                arity(2, 3)?;
                if truthy(0)? {
                    Ok(self.eval(&a[1]))
                } else if given(2) {
                    Ok(self.eval(&a[2]))
                } else {
                    Ok(Value::Bool(false))
                }
            }
            "IFERROR" | "IFNA" => {
                arity(2, 2)?;
                match self.scalar(&a[0]) {
                    Value::Err(e) if name == "IFERROR" || e == E::Na => Ok(self.eval(&a[1])),
                    v => Ok(v),
                }
            }
            "IFS" => {
                if n == 0 || !n.is_multiple_of(2) {
                    return Err(E::Val);
                }
                for pair in a.chunks(2) {
                    if self.scalar(&pair[0]).truthy()? {
                        return Ok(self.eval(&pair[1]));
                    }
                }
                Err(E::Na)
            }
            "NOT" => {
                arity(1, 1)?;
                Ok(Value::Bool(!truthy(0)?))
            }
            "SWITCH" => {
                if n < 3 {
                    return Err(E::Val);
                }
                let key = val(0)?;
                for pair in a[1..].chunks(2) {
                    let [case, result] = pair else {
                        return Ok(self.eval(&pair[0]));
                    };
                    let c = self.scalar(case).checked()?;
                    self.taken(&c)?;
                    self.taken(&key)?;
                    if same_kind(&c, &key) && compare(&c, &key) == Equal {
                        return Ok(self.eval(result));
                    }
                }
                Err(E::Na)
            }

            // ── Lookup ──
            "CHOOSE" => {
                if n < 2 {
                    return Err(E::Val);
                }
                let i = index(num(0)?)?;
                if i >= n {
                    return Err(E::Val);
                }
                Ok(self.eval(&a[i]))
            }
            "COLUMNS" | "ROWS" => {
                arity(1, 1)?;
                let g = self.grid_of(&a[0])?;
                number(if name == "ROWS" { g.rows } else { g.cols } as f64)
            }
            "HLOOKUP" | "VLOOKUP" => {
                arity(3, 4)?;
                let needle = val(0)?;
                let t = self.grid_of(&a[1])?;
                let k = index(num(2)?)?;
                let approx = if given(3) { truthy(3)? } else { true };
                let vertical = name == "VLOOKUP";
                let (len, width) = if vertical {
                    (t.rows, t.cols)
                } else {
                    (t.cols, t.rows)
                };
                if k > width {
                    return Err(E::Ref);
                }
                let keys: Vec<Value> = (0..len)
                    .map(|i| if vertical { t.get(i, 0) } else { t.get(0, i) }.clone())
                    .collect();
                let mode = if approx { Find::SortedLe } else { Find::Wild };
                let pos = find(&needle, &keys, mode, self.meter).ok_or(E::Na)?;
                Ok(if vertical {
                    t.get(pos, k - 1)
                } else {
                    t.get(k - 1, pos)
                }
                .clone())
            }
            "INDEX" => {
                arity(2, 3)?;
                let g = self.grid_of(&a[0])?;
                let (r, c) = if n == 2 && g.rows == 1 {
                    (1.0, num(1)?)
                } else {
                    (num(1)?, num_or(2, 1.0)?)
                };
                let (r, c) = (index(r)?, index(c)?);
                if r > g.rows || c > g.cols {
                    return Err(E::Ref);
                }
                Ok(g.get(r - 1, c - 1).clone())
            }
            "MATCH" => {
                arity(2, 3)?;
                let needle = val(0)?;
                let hay = self.vector_of(&a[1])?;
                let t = num_or(2, 1.0)?;
                let mode = if t > 0.0 {
                    Find::SortedLe
                } else if t < 0.0 {
                    Find::SortedGe
                } else {
                    Find::Wild
                };
                let pos = find(&needle, &hay, mode, self.meter).ok_or(E::Na)?;
                number((pos + 1) as f64)
            }
            "XLOOKUP" => {
                arity(3, 6)?;
                let needle = val(0)?;
                let keys = self.vector_of(&a[1])?;
                let out = self.grid_of(&a[2])?;
                let mode = match num_or(4, 0.0)? as i64 {
                    0 => Find::Exact,
                    -1 => Find::NextSmaller,
                    1 => Find::NextLarger,
                    2 => Find::Wild,
                    _ => return Err(E::Val),
                };
                let pos = if num_or(5, 1.0)? < 0.0 {
                    let rev: Vec<Value> = keys.iter().rev().cloned().collect();
                    find(&needle, &rev, mode, self.meter).map(|i| keys.len() - 1 - i)
                } else {
                    find(&needle, &keys, mode, self.meter)
                };
                let Some(pos) = pos else {
                    return if given(3) {
                        Ok(self.eval(&a[3]))
                    } else {
                        Err(E::Na)
                    };
                };
                if out.rows == keys.len() {
                    Ok(out.row(pos))
                } else if out.cols == keys.len() {
                    Ok(out.col(pos))
                } else {
                    Err(E::Val)
                }
            }

            // ── Text ──
            "CONCAT" | "CONCATENATE" => Ok(Value::Str(self.texts(a)?.concat())),
            "EXACT" => {
                arity(2, 2)?;
                Ok(Value::Bool(text(0)? == text(1)?))
            }
            "FIND" | "SEARCH" => {
                arity(2, 3)?;
                let needle = text(0)?;
                let hay = text(1)?;
                let start = index(num_or(2, 1.0)?)?;
                let chars = hay.chars().count();
                if start > chars + 1 {
                    return Err(E::Val);
                }
                let found = if name == "FIND" {
                    let from = hay
                        .char_indices()
                        .nth(start - 1)
                        .map_or(hay.len(), |(at, _)| at);
                    hay[from..]
                        .find(&needle)
                        .map(|at| start - 1 + hay[from..from + at].chars().count())
                } else {
                    self.spend(3 * hay.len())?;
                    let pattern = Pattern::new(&format!("{needle}*"), self.meter);
                    // One character can be several in lower case.
                    let mut lower = Vec::with_capacity(chars);
                    let mut starts = Vec::with_capacity(chars + 1);
                    for c in hay.chars() {
                        starts.push(lower.len());
                        push_lower(&mut lower, c);
                    }
                    starts.push(lower.len());
                    (start - 1..=chars)
                        .find(|&i| pattern.matches_lower(&lower[starts[i]..], self.meter))
                };
                found.map_or(Err(E::Val), |i| number((i + 1) as f64))
            }
            "LEFT" | "RIGHT" => {
                arity(1, 2)?;
                let t = chars(0)?;
                let k = num_or(1, 1.0)?;
                if k < 0.0 {
                    return Err(E::Val);
                }
                let k = (k as usize).min(t.len());
                Ok(str_of(if name == "LEFT" {
                    &t[..k]
                } else {
                    &t[t.len() - k..]
                }))
            }
            "LEN" => {
                arity(1, 1)?;
                number(chars(0)?.len() as f64)
            }
            "LOWER" => {
                arity(1, 1)?;
                Ok(Value::Str(text(0)?.to_lowercase()))
            }
            "UPPER" => {
                arity(1, 1)?;
                Ok(Value::Str(text(0)?.to_uppercase()))
            }
            "PROPER" => {
                arity(1, 1)?;
                let mut out = String::new();
                let mut start = true;
                let t = text(0)?;
                self.spend(3 * t.len())?;
                for c in t.chars() {
                    if start {
                        out.extend(c.to_uppercase());
                    } else {
                        out.extend(c.to_lowercase());
                    }
                    start = !c.is_alphabetic();
                }
                Ok(Value::Str(out))
            }
            "MID" | "REPLACE" => {
                if name == "MID" {
                    arity(3, 3)?;
                } else {
                    arity(4, 4)?;
                }
                let t = chars(0)?;
                let s = index(num(1)?)?;
                let k = num(2)?;
                if k < 0.0 {
                    return Err(E::Val);
                }
                let from = (s - 1).min(t.len());
                let to = from.saturating_add(k as usize).min(t.len());
                if name == "MID" {
                    return Ok(str_of(&t[from..to]));
                }
                let mut out: String = t[..from].iter().collect();
                out += &text(3)?;
                out.extend(&t[to..]);
                Ok(Value::Str(out))
            }
            "REPT" => {
                arity(2, 2)?;
                let (t, k) = (text(0)?, num(1)?);
                if k < 0.0 || t.chars().count() as f64 * k.trunc() > 32_767.0 {
                    return Err(E::Val);
                }
                Ok(Value::Str(t.repeat(k as usize)))
            }
            "SUBSTITUTE" => {
                arity(3, 4)?;
                let (t, old, new) = (text(0)?, text(1)?, text(2)?);
                if old.is_empty() {
                    return Ok(Value::Str(t));
                }
                let count = |s: &str| s.chars().count();
                let times = t.matches(&old).count();
                fits(count(&t) - times * count(&old) + times * count(&new))?;
                if !given(3) {
                    return Ok(Value::Str(t.replace(&old, &new)));
                }
                let k = index(num(3)?)?;
                Ok(Value::Str(match t.match_indices(&old).nth(k - 1) {
                    Some((i, _)) => format!("{}{new}{}", &t[..i], &t[i + old.len()..]),
                    None => t,
                }))
            }
            "TEXT" => {
                arity(2, 2)?;
                let (v, format) = (val(0)?, text(1)?);
                self.taken(&v)?;
                fits(format.chars().count())?;
                Ok(Value::Str(text_format(&v, &format)?))
            }
            "TEXTJOIN" => {
                if n < 3 {
                    return Err(E::Val);
                }
                let delim = text(0)?;
                let skip_empty = truthy(1)?;
                let parts: Vec<String> = self
                    .texts(&a[2..])?
                    .into_iter()
                    .filter(|s| !(skip_empty && s.is_empty()))
                    .collect();
                fits(delim.chars().count() * parts.len().saturating_sub(1))?;
                Ok(Value::Str(parts.join(&delim)))
            }
            "TRIM" => {
                arity(1, 1)?;
                Ok(Value::Str(
                    text(0)?
                        .split(' ')
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                        .join(" "),
                ))
            }
            "VALUE" => {
                arity(1, 1)?;
                let v = val(0)?;
                self.taken(&v)?;
                match v {
                    Value::Str(s) => number(parse_value_text(&s).ok_or(E::Val)?),
                    v => number(v.num()?),
                }
            }

            // ── Date ──
            "DATE" => {
                arity(3, 3)?;
                let y = int_arg(num(0)?)?;
                // Two-digit and pre-1900 years count from 1900, as in Excel.
                let y = if (0..1900).contains(&y) { y + 1900 } else { y };
                number(date_serial(y, int_arg(num(1)?)?, int_arg(num(2)?)?)?)
            }
            "DAY" | "MONTH" | "YEAR" => {
                arity(1, 1)?;
                let (y, m, d) = ymd(date(0)?)?;
                number(match name {
                    "DAY" => f64::from(d),
                    "MONTH" => f64::from(m),
                    _ => y as f64,
                })
            }
            "DAYS" => {
                arity(2, 2)?;
                number(date(0)?.floor() - date(1)?.floor())
            }
            "EDATE" | "EOMONTH" => {
                arity(2, 2)?;
                let (y, m, d) = ymd(date(0)?)?;
                let m = i64::from(m) + int_arg(num(1)?)?;
                let next = date_serial(y, m + 1, 1)?;
                if name == "EOMONTH" {
                    return number(next - 1.0);
                }
                let first = date_serial(y, m, 1)?;
                number(first + f64::from(d).min(next - first) - 1.0)
            }
            "HOUR" | "MINUTE" | "SECOND" => {
                arity(1, 1)?;
                let s = date(0)?;
                if s < 0.0 {
                    return Err(E::Num);
                }
                let secs = seconds_of(s);
                number(match name {
                    "HOUR" => secs / 3600,
                    "MINUTE" => secs / 60 % 60,
                    _ => secs % 60,
                } as f64)
            }
            "NOW" => {
                arity(0, 0)?;
                number(self.now())
            }
            "TODAY" => {
                arity(0, 0)?;
                number(self.now().floor())
            }
            "WEEKDAY" => {
                arity(1, 2)?;
                let days = date(0)?.floor() as i64 - EPOCH;
                let sunday0 = (days + 4).rem_euclid(7);
                let monday0 = (sunday0 + 6) % 7;
                number(match num_or(1, 1.0)? as i64 {
                    1 => sunday0 + 1,
                    2 => monday0 + 1,
                    3 => monday0,
                    _ => return Err(E::Num),
                } as f64)
            }

            // ── Information ──
            "ISBLANK" | "ISERROR" | "ISNA" | "ISNUMBER" | "ISTEXT" => {
                arity(1, 1)?;
                let v = self.scalar(&a[0]);
                Ok(Value::Bool(match name {
                    "ISBLANK" => v == Value::Empty,
                    "ISERROR" => matches!(v, Value::Err(_)),
                    "ISNA" => v == Value::Err(E::Na),
                    "ISNUMBER" => matches!(v, Value::Num(_)),
                    _ => matches!(v, Value::Str(_)),
                }))
            }
            "NA" => {
                arity(0, 0)?;
                Err(E::Na)
            }
            _ => Err(E::Name),
        }
    }
}

// ── Catalog ─────────────────────────────────────────────────────────────

/// One function the engine implements, as the function help shows it.
#[derive(Clone, Copy, Debug)]
pub struct FnInfo {
    pub name: &'static str,
    pub category: &'static str,
    pub syntax: &'static str,
    pub description: &'static str,
    pub example: &'static str,
}

macro_rules! catalog {
    ($($name:literal, $cat:literal, $syntax:literal, $desc:literal, $ex:literal;)*) => {
        &[$(FnInfo { name: $name, category: $cat, syntax: $syntax, description: $desc, example: $ex },)*]
    };
}

/// Every function [`evaluate`] implements, sorted by name.
pub const CATALOG: &[FnInfo] = catalog! {
    "ABS", "Math", "ABS(number)", "The number without its sign.", "=ABS(-4)";
    "AND", "Logical", "AND(logical1, [logical2], ...)", "TRUE when every argument is true.", "=AND(A1>0, B1>0)";
    "AVERAGE", "Statistical", "AVERAGE(value1, [value2], ...)", "The mean of the numbers.", "=AVERAGE(A1:A10)";
    "AVERAGEIF", "Statistical", "AVERAGEIF(range, criterion, [average_range])", "The mean of the cells that meet a criterion.", "=AVERAGEIF(A1:A10, \">0\")";
    "AVERAGEIFS", "Statistical", "AVERAGEIFS(average_range, range1, criterion1, ...)", "The mean of the cells that meet every criterion.", "=AVERAGEIFS(C1:C10, A1:A10, \"East\", B1:B10, \">5\")";
    "CEILING", "Math", "CEILING(number, [significance])", "Rounds up to the nearest multiple of significance.", "=CEILING(4.2, 0.5)";
    "CHOOSE", "Lookup", "CHOOSE(index, value1, [value2], ...)", "The value at a 1-based position in the list.", "=CHOOSE(2, \"low\", \"mid\", \"high\")";
    "COLUMNS", "Lookup", "COLUMNS(range)", "How many columns a range has.", "=COLUMNS(A1:D1)";
    "CONCAT", "Text", "CONCAT(text1, [text2], ...)", "Joins text, including every cell of a range.", "=CONCAT(A1, \" \", B1)";
    "CONCATENATE", "Text", "CONCATENATE(text1, [text2], ...)", "Joins text.", "=CONCATENATE(\"Q\", 3)";
    "COUNT", "Statistical", "COUNT(value1, [value2], ...)", "How many values are numbers.", "=COUNT(A1:A10)";
    "COUNTA", "Statistical", "COUNTA(value1, [value2], ...)", "How many values are not empty.", "=COUNTA(A1:A10)";
    "COUNTBLANK", "Statistical", "COUNTBLANK(range)", "How many cells of a range are empty.", "=COUNTBLANK(A1:A10)";
    "COUNTIF", "Statistical", "COUNTIF(range, criterion)", "How many cells meet a criterion such as \">5\" or \"a*\".", "=COUNTIF(A1:A10, \">5\")";
    "COUNTIFS", "Statistical", "COUNTIFS(range1, criterion1, [range2, criterion2], ...)", "How many rows meet every criterion.", "=COUNTIFS(A1:A10, \"East\", B1:B10, \">5\")";
    "DATE", "Date", "DATE(year, month, day)", "The date serial for a year, month and day.", "=DATE(2026, 9, 25)";
    "DAY", "Date", "DAY(date)", "The day of the month, 1 to 31.", "=DAY(DATE(2026, 9, 25))";
    "DAYS", "Date", "DAYS(end_date, start_date)", "Days between two dates.", "=DAYS(DATE(2026, 12, 25), DATE(2026, 9, 25))";
    "EDATE", "Date", "EDATE(start_date, months)", "The same day a number of months away.", "=EDATE(DATE(2026, 1, 31), 1)";
    "EOMONTH", "Date", "EOMONTH(start_date, months)", "The last day of the month a number of months away.", "=EOMONTH(DATE(2026, 2, 10), 0)";
    "EXACT", "Text", "EXACT(text1, text2)", "TRUE when two texts match exactly, case included.", "=EXACT(\"Ada\", \"ada\")";
    "EXP", "Math", "EXP(number)", "e raised to a power.", "=EXP(1)";
    "FALSE", "Logical", "FALSE()", "The logical value FALSE.", "=FALSE()";
    "FIND", "Text", "FIND(find_text, within_text, [start])", "Where text first appears, case-sensitive.", "=FIND(\"l\", \"hello\")";
    "FLOOR", "Math", "FLOOR(number, [significance])", "Rounds down to the nearest multiple of significance.", "=FLOOR(4.7, 0.5)";
    "HLOOKUP", "Lookup", "HLOOKUP(value, table, row, [approximate])", "Finds a value in a table's first row and returns the cell in the given row.", "=HLOOKUP(\"Q2\", A1:D3, 2, FALSE)";
    "HOUR", "Date", "HOUR(time)", "The hour, 0 to 23.", "=HOUR(NOW())";
    "IF", "Logical", "IF(condition, value_if_true, [value_if_false])", "One value when a condition holds, another when it does not.", "=IF(A1>100, \"over\", \"ok\")";
    "IFERROR", "Logical", "IFERROR(value, value_if_error)", "The value, or a fallback when it is an error.", "=IFERROR(A1/B1, 0)";
    "IFNA", "Logical", "IFNA(value, value_if_na)", "The value, or a fallback when it is #N/A.", "=IFNA(MATCH(\"x\", A1:A5, 0), \"missing\")";
    "IFS", "Logical", "IFS(condition1, value1, [condition2, value2], ...)", "The value for the first condition that holds.", "=IFS(A1>90, \"A\", A1>80, \"B\", TRUE, \"C\")";
    "INDEX", "Lookup", "INDEX(range, row, [column])", "The cell at a row and column of a range.", "=INDEX(A1:C5, 2, 3)";
    "INT", "Math", "INT(number)", "Rounds down to a whole number.", "=INT(7.8)";
    "ISBLANK", "Information", "ISBLANK(value)", "TRUE when the cell is empty.", "=ISBLANK(A1)";
    "ISERROR", "Information", "ISERROR(value)", "TRUE when the value is any error.", "=ISERROR(1/0)";
    "ISNA", "Information", "ISNA(value)", "TRUE when the value is #N/A.", "=ISNA(NA())";
    "ISNUMBER", "Information", "ISNUMBER(value)", "TRUE when the value is a number.", "=ISNUMBER(A1)";
    "ISTEXT", "Information", "ISTEXT(value)", "TRUE when the value is text.", "=ISTEXT(\"a\")";
    "LARGE", "Statistical", "LARGE(range, k)", "The k-th largest number.", "=LARGE(A1:A10, 2)";
    "LEFT", "Text", "LEFT(text, [count])", "The first characters of a text.", "=LEFT(\"Calimero\", 4)";
    "LEN", "Text", "LEN(text)", "How many characters a text has.", "=LEN(\"sheets\")";
    "LN", "Math", "LN(number)", "The natural logarithm.", "=LN(10)";
    "LOG", "Math", "LOG(number, [base])", "The logarithm in a base, 10 by default.", "=LOG(8, 2)";
    "LOG10", "Math", "LOG10(number)", "The base-10 logarithm.", "=LOG10(1000)";
    "LOWER", "Text", "LOWER(text)", "The text in lower case.", "=LOWER(\"ABC\")";
    "MATCH", "Lookup", "MATCH(value, range, [match_type])", "The position of a value in a row or column: 0 exact, 1 largest not above, -1 smallest not below.", "=MATCH(\"b\", A1:A5, 0)";
    "MAX", "Statistical", "MAX(value1, [value2], ...)", "The largest number.", "=MAX(A1:A10)";
    "MEDIAN", "Statistical", "MEDIAN(value1, [value2], ...)", "The middle number.", "=MEDIAN(1, 3, 2, 4)";
    "MID", "Text", "MID(text, start, count)", "Characters from the middle of a text.", "=MID(\"Calimero\", 3, 4)";
    "MIN", "Statistical", "MIN(value1, [value2], ...)", "The smallest number.", "=MIN(A1:A10)";
    "MINUTE", "Date", "MINUTE(time)", "The minute, 0 to 59.", "=MINUTE(NOW())";
    "MOD", "Math", "MOD(number, divisor)", "The remainder, with the divisor's sign.", "=MOD(10, 3)";
    "MONTH", "Date", "MONTH(date)", "The month, 1 to 12.", "=MONTH(TODAY())";
    "NA", "Information", "NA()", "The #N/A error, for a value that is not available.", "=NA()";
    "NOT", "Logical", "NOT(logical)", "The opposite logical value.", "=NOT(A1>5)";
    "NOW", "Date", "NOW()", "The current date and time (UTC).", "=NOW()";
    "OR", "Logical", "OR(logical1, [logical2], ...)", "TRUE when any argument is true.", "=OR(A1>5, B1>5)";
    "PI", "Math", "PI()", "The number pi.", "=PI()";
    "POWER", "Math", "POWER(base, exponent)", "A number raised to a power; the same as ^.", "=POWER(2, 10)";
    "PRODUCT", "Math", "PRODUCT(value1, [value2], ...)", "The numbers multiplied together.", "=PRODUCT(A1:A3)";
    "PROPER", "Text", "PROPER(text)", "Capitalises the first letter of each word.", "=PROPER(\"ada lovelace\")";
    "REPLACE", "Text", "REPLACE(text, start, count, new_text)", "Replaces characters at a position.", "=REPLACE(\"2025\", 4, 1, \"6\")";
    "REPT", "Text", "REPT(text, times)", "The text repeated.", "=REPT(\"*\", 5)";
    "RIGHT", "Text", "RIGHT(text, [count])", "The last characters of a text.", "=RIGHT(\"Calimero\", 4)";
    "ROUND", "Math", "ROUND(number, digits)", "Rounds to a number of decimal places, halves away from zero.", "=ROUND(2.675, 2)";
    "ROUNDDOWN", "Math", "ROUNDDOWN(number, digits)", "Rounds toward zero.", "=ROUNDDOWN(3.99, 1)";
    "ROUNDUP", "Math", "ROUNDUP(number, digits)", "Rounds away from zero.", "=ROUNDUP(3.01, 1)";
    "ROWS", "Lookup", "ROWS(range)", "How many rows a range has.", "=ROWS(A1:A10)";
    "SEARCH", "Text", "SEARCH(find_text, within_text, [start])", "Where text first appears, ignoring case; * and ? are wildcards.", "=SEARCH(\"L?O\", \"hello\")";
    "SECOND", "Date", "SECOND(time)", "The second, 0 to 59.", "=SECOND(NOW())";
    "SIGN", "Math", "SIGN(number)", "1, 0 or -1 by the number's sign.", "=SIGN(-3)";
    "SMALL", "Statistical", "SMALL(range, k)", "The k-th smallest number.", "=SMALL(A1:A10, 2)";
    "SQRT", "Math", "SQRT(number)", "The square root.", "=SQRT(16)";
    "STDEV", "Statistical", "STDEV(value1, [value2], ...)", "The sample standard deviation.", "=STDEV(A1:A10)";
    "SUBSTITUTE", "Text", "SUBSTITUTE(text, old, new, [instance])", "Replaces occurrences of a text, or only the n-th.", "=SUBSTITUTE(\"a-b-c\", \"-\", \"/\")";
    "SUM", "Math", "SUM(value1, [value2], ...)", "Adds the numbers.", "=SUM(A1:A10)";
    "SUMIF", "Math", "SUMIF(range, criterion, [sum_range])", "Adds the cells that meet a criterion.", "=SUMIF(A1:A10, \">0\")";
    "SUMIFS", "Math", "SUMIFS(sum_range, range1, criterion1, ...)", "Adds the cells that meet every criterion.", "=SUMIFS(C1:C10, A1:A10, \"East\", B1:B10, \">5\")";
    "SUMPRODUCT", "Math", "SUMPRODUCT(range1, [range2], ...)", "Multiplies ranges cell by cell and adds the products.", "=SUMPRODUCT(A1:A3, B1:B3)";
    "SWITCH", "Logical", "SWITCH(value, case1, result1, ..., [default])", "The result for the first case equal to the value.", "=SWITCH(A1, 1, \"one\", 2, \"two\", \"many\")";
    "TEXT", "Text", "TEXT(value, format)", "A number or date as text, e.g. \"#,##0.00\", \"0%\", \"yyyy-mm-dd\".", "=TEXT(1234.5, \"#,##0.00\")";
    "TEXTJOIN", "Text", "TEXTJOIN(delimiter, ignore_empty, text1, ...)", "Joins text with a delimiter.", "=TEXTJOIN(\", \", TRUE, A1:A5)";
    "TODAY", "Date", "TODAY()", "Today's date (UTC).", "=TODAY()";
    "TRIM", "Text", "TRIM(text)", "Removes extra spaces.", "=TRIM(\"  a   b  \")";
    "TRUE", "Logical", "TRUE()", "The logical value TRUE.", "=TRUE()";
    "TRUNC", "Math", "TRUNC(number, [digits])", "Cuts off decimals without rounding.", "=TRUNC(8.97, 1)";
    "UPPER", "Text", "UPPER(text)", "The text in upper case.", "=UPPER(\"abc\")";
    "VALUE", "Text", "VALUE(text)", "The number a text spells, such as \"1,234\" or \"12%\".", "=VALUE(\"12%\")";
    "VAR", "Statistical", "VAR(value1, [value2], ...)", "The sample variance.", "=VAR(A1:A10)";
    "VLOOKUP", "Lookup", "VLOOKUP(value, table, column, [approximate])", "Finds a value in a table's first column and returns the cell in the given column.", "=VLOOKUP(\"apple\", A1:C10, 3, FALSE)";
    "WEEKDAY", "Date", "WEEKDAY(date, [type])", "The day of the week: 1 = Sunday (type 1) or 1 = Monday (type 2).", "=WEEKDAY(TODAY())";
    "XLOOKUP", "Lookup", "XLOOKUP(value, lookup_range, return_range, [if_not_found], [match_mode], [search_mode])", "Finds a value in one range and returns the matching cell of another.", "=XLOOKUP(\"apple\", A1:A10, C1:C10, \"none\")";
    "XOR", "Logical", "XOR(logical1, [logical2], ...)", "TRUE when an odd number of arguments are true.", "=XOR(TRUE, FALSE)";
    "YEAR", "Date", "YEAR(date)", "The year.", "=YEAR(TODAY())";
};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::{implicit_pos, AxisEntry};

    /// Cells by a getter that takes `None` for the formula's own sheet, `s`,
    /// and a row and column id.
    struct Getter<'a, G> {
        env: &'a Env,
        get: G,
    }

    impl<G: Fn(Option<&str>, &str, &str) -> Option<String>> Cells for Getter<'_, G> {
        fn has(&self, _sheet: &str) -> bool {
            true
        }

        fn visit(
            &self,
            sheet: &str,
            rect: &Rect,
            meter: &Meter,
            each: &mut dyn FnMut(usize, usize, &Value),
        ) {
            let layout = self.env.layout(sheet);
            for r in rect.rows.clone() {
                for c in rect.cols.clone() {
                    let (row, col) = (layout.rows.id_at(r).unwrap(), layout.cols.id_at(c).unwrap());
                    let Some(found) = (self.get)((sheet != "s").then_some(sheet), &row, &col)
                    else {
                        continue;
                    };
                    let value = Value::from_cell(&found);
                    if meter.spend(value.read_units()) {
                        each(r, c, &value);
                    }
                }
            }
        }
    }

    /// Evaluate a formula alone, on sheet `s`.
    fn evaluate_with(
        formula: &str,
        home: &str,
        env: &Env,
        get: impl Fn(Option<&str>, &str, &str) -> Option<String>,
    ) -> String {
        let meter = Meter::new(0, 0, 1);
        meter.begin();
        Formula::parse(formula, &meter).value(home, env, &Getter { env, get }, &meter)
    }

    /// Every cell a formula reads, as `(sheet_id, row_id, col_id)`.
    fn precedents_with(formula: &str, home: &str, env: &Env) -> Vec<(String, String, String)> {
        if !is_formula(formula) {
            return Vec::new();
        }
        let meter = Meter::new(0, 0, 1);
        meter.begin();
        let mut out = Vec::new();
        for (sheet, rect) in Formula::parse(formula, &meter).reads(home, env, &meter) {
            let layout = env.layout(&sheet);
            for r in rect.rows {
                for c in rect.cols.clone() {
                    let (row, col) = (layout.rows.id_at(r).unwrap(), layout.cols.id_at(c).unwrap());
                    out.push((sheet.clone(), row.into_owned(), col.into_owned()));
                }
            }
        }
        out
    }

    /// Evaluate on sheet `s` with the implicit layout, where row id `k` is row
    /// `k`, so a getter can take positions.
    fn eval_env(
        formula: &str,
        env: &Env,
        gv: impl Fn(Option<&str>, u32, u32) -> Option<String>,
    ) -> String {
        evaluate_with(formula, "s", env, |s, r, c| {
            gv(s, r.parse().ok()?, c.parse().ok()?)
        })
    }

    fn evaluate(formula: &str, gv: impl Fn(Option<&str>, u32, u32) -> Option<String>) -> String {
        eval_env(formula, &Env::default(), gv)
    }

    /// Precedents with the implicit layout, as positions.
    fn precedents_in(formula: &str, home: &str, env: &Env) -> Vec<(String, u32, u32)> {
        precedents_with(formula, home, env)
            .into_iter()
            .map(|(s, r, c)| (s, r.parse().unwrap(), c.parse().unwrap()))
            .collect()
    }

    fn precedents(formula: &str, home: &str) -> Vec<(String, u32, u32)> {
        precedents_in(formula, home, &Env::default())
    }

    /// A getter over `(row, col, value)` cells on the formula's own sheet.
    fn cells(list: &[(u32, u32, &str)]) -> impl Fn(Option<&str>, u32, u32) -> Option<String> {
        let map: BTreeMap<(u32, u32), String> = list
            .iter()
            .map(|(r, c, v)| ((*r, *c), v.to_string()))
            .collect();
        move |_s, r, c| map.get(&(r, c)).cloned()
    }

    fn none(_s: Option<&str>, _r: u32, _c: u32) -> Option<String> {
        None
    }

    #[test]
    fn if_tests_comparisons_not_text() {
        let gv = cells(&[(0, 0, "10")]);
        assert_eq!(evaluate("=IF(A1>5, \"big\", \"small\")", &gv), "big");
        assert_eq!(evaluate("=IF(A1<5, \"big\", \"small\")", &gv), "small");
        assert_eq!(evaluate("=IF(A1=10, 1, 0)", &gv), "1");
        assert_eq!(evaluate("=IF(A1>5, \"yes\")", &gv), "yes");
        assert_eq!(evaluate("=IF(A1>50, \"yes\")", &gv), "FALSE");
        // An error in the condition is the result, never "true".
        assert_eq!(evaluate("=IF(1/0>1, \"a\", \"b\")", &gv), "#DIV/0!");
        assert_eq!(evaluate("=IF(\"abc\", 1, 2)", &gv), "#VALUE!");
    }

    #[test]
    fn comparisons() {
        assert_eq!(evaluate("=1<2", none), "TRUE");
        assert_eq!(evaluate("=\"a\"=\"A\"", none), "TRUE");
        assert_eq!(evaluate("=\"b\">\"a\"", none), "TRUE");
        assert_eq!(evaluate("=2<>2", none), "FALSE");
        assert_eq!(evaluate("=\"x\">5", none), "TRUE");
        assert_eq!(evaluate("=3>=3", none), "TRUE");
        assert_eq!(evaluate("=A1=0", none), "TRUE");
    }

    #[test]
    fn division_by_zero() {
        let gv = cells(&[(0, 0, "4")]);
        assert_eq!(evaluate("=1/0", &gv), "#DIV/0!");
        assert_eq!(evaluate("=A1/B1", &gv), "#DIV/0!");
        assert_eq!(evaluate("=AVERAGE(C1:C3)", &gv), "#DIV/0!");
        assert_eq!(evaluate("=MOD(5, 0)", &gv), "#DIV/0!");
    }

    #[test]
    fn errors_propagate() {
        let gv = cells(&[(0, 0, "#DIV/0!"), (1, 0, "3")]);
        assert_eq!(evaluate("=A1+1", &gv), "#DIV/0!");
        assert_eq!(evaluate("=SUM(A1:A2)", &gv), "#DIV/0!");
        assert_eq!(evaluate("=\"x\"&A1", &gv), "#DIV/0!");
        assert_eq!(evaluate("=IFERROR(A1, 0)", &gv), "0");
        assert_eq!(evaluate("=ISERROR(A1)", &gv), "TRUE");
        assert_eq!(evaluate("=IFNA(A1, 0)", &gv), "#DIV/0!");
    }

    #[test]
    fn operators() {
        assert_eq!(evaluate("=2^3", none), "8");
        assert_eq!(evaluate("=-2^2", none), "4");
        assert_eq!(evaluate("=2^3^2", none), "64");
        assert_eq!(evaluate("=50%", none), "0.5");
        assert_eq!(evaluate("=\"a\"&\"b\"&1", none), "ab1");
        assert_eq!(evaluate("=1+2&3", none), "33");
        assert_eq!(evaluate("=0.1+0.2", none), "0.3");
        assert_eq!(evaluate("=10/4", none), "2.5");
        assert_eq!(evaluate("=1/3", none), "0.333333333333333");
        assert_eq!(evaluate("=1.5e3", none), "1500");
        assert_eq!(evaluate("=10^20", none), "1E+20");
        assert_eq!(evaluate("=\"say \"\"hi\"\"\"", none), "say \"hi\"");
        assert_eq!(evaluate("=TRUE+1", none), "2");
    }

    #[test]
    fn syntax_and_name_errors() {
        assert_eq!(evaluate("=1+", none), "#ERROR!");
        assert_eq!(evaluate("=SUM(1", none), "#ERROR!");
        assert_eq!(evaluate("=(1", none), "#ERROR!");
        assert_eq!(evaluate("=FOO(1)", none), "#NAME?");
        assert_eq!(evaluate("=nonsense", none), "#NAME?");
        assert_eq!(evaluate("=SUM()", none), "0");
        assert_eq!(evaluate("=ABS()", none), "#VALUE!");
        let deep = format!("={}1{}", "(".repeat(200), ")".repeat(200));
        assert_eq!(evaluate(&deep, none), "#ERROR!");
    }

    #[test]
    fn columns_beyond_z() {
        let gv = cells(&[(0, 26, "7"), (0, 25, "1"), (0, 27, "2")]);
        assert_eq!(evaluate("=AA1*2", &gv), "14");
        assert_eq!(evaluate("=aa1*2", &gv), "14");
        assert_eq!(evaluate("=SUM(Z1:AB1)", &gv), "10");
        assert_eq!(col_index("A"), Some(0));
        assert_eq!(col_index("Z"), Some(25));
        assert_eq!(col_index("AA"), Some(26));
        assert_eq!(col_index("ZZ"), Some(701));
        assert_eq!(col_index("AAA"), None);
        assert_eq!(col_label(0), "A");
        assert_eq!(col_label(26), "AA");
        assert_eq!(col_label(701), "ZZ");
        assert_eq!(precedents("=SUM(Z1:AB1)", "s").len(), 3);
    }

    #[test]
    fn conditional_aggregates() {
        let gv = cells(&[
            (0, 0, "5"),
            (1, 0, "10"),
            (2, 0, "15"),
            (3, 0, "x"),
            (0, 1, "1"),
            (1, 1, "2"),
            (2, 1, "3"),
            (3, 1, "4"),
        ]);
        assert_eq!(evaluate("=COUNTIF(A1:A4, \">5\")", &gv), "2");
        assert_eq!(evaluate("=SUMIF(A1:A4, \">=10\", B1:B4)", &gv), "5");
        assert_eq!(evaluate("=COUNTIF(A1:A4, \"x\")", &gv), "1");
        assert_eq!(evaluate("=COUNTIF(A1:A4, \"<>5\")", &gv), "3");
        assert_eq!(evaluate("=COUNTIF(A1:A4, 10)", &gv), "1");
        assert_eq!(
            evaluate("=COUNTIFS(A1:A4, \">1\", B1:B4, \"<3\")", &gv),
            "2"
        );
        assert_eq!(evaluate("=AVERAGEIF(A1:A4, \">0\")", &gv), "10");
        assert_eq!(
            evaluate("=SUMIFS(B1:B4, A1:A4, \">5\", A1:A4, \"<20\")", &gv),
            "5"
        );
        assert_eq!(evaluate("=COUNTIF(A1:A4, \"?\")", &gv), "1");
    }

    #[test]
    fn counts() {
        let gv = cells(&[(0, 0, "5"), (1, 0, "x"), (2, 0, "TRUE")]);
        assert_eq!(evaluate("=COUNT(A1:A5)", &gv), "1");
        assert_eq!(evaluate("=COUNTA(A1:A5)", &gv), "3");
        assert_eq!(evaluate("=COUNTBLANK(A1:A5)", &gv), "2");
        assert_eq!(evaluate("=COUNT(1, \"2\", \"x\")", &gv), "2");
    }

    #[test]
    fn lookups() {
        let gv = cells(&[
            (0, 0, "apple"),
            (0, 1, "1"),
            (1, 0, "banana"),
            (1, 1, "2"),
            (2, 0, "cherry"),
            (2, 1, "3"),
            (0, 3, "10"),
            (1, 3, "20"),
            (2, 3, "30"),
        ]);
        assert_eq!(evaluate("=VLOOKUP(\"banana\", A1:B3, 2, FALSE)", &gv), "2");
        assert_eq!(evaluate("=VLOOKUP(\"kiwi\", A1:B3, 2, FALSE)", &gv), "#N/A");
        assert_eq!(
            evaluate("=VLOOKUP(\"apple\", A1:B3, 5, FALSE)", &gv),
            "#REF!"
        );
        assert_eq!(evaluate("=MATCH(\"cher*\", A1:A3, 0)", &gv), "3");
        assert_eq!(evaluate("=MATCH(25, D1:D3)", &gv), "2");
        assert_eq!(evaluate("=MATCH(5, D1:D3)", &gv), "#N/A");
        assert_eq!(evaluate("=INDEX(A1:B3, 3, 1)", &gv), "cherry");
        assert_eq!(evaluate("=INDEX(A1:B3, 9, 1)", &gv), "#REF!");
        assert_eq!(evaluate("=XLOOKUP(\"apple\", A1:A3, B1:B3)", &gv), "1");
        assert_eq!(
            evaluate("=XLOOKUP(\"x\", A1:A3, B1:B3, \"none\")", &gv),
            "none"
        );
        assert_eq!(evaluate("=XLOOKUP(25, D1:D3, A1:A3, , -1)", &gv), "banana");
        assert_eq!(evaluate("=XLOOKUP(25, D1:D3, A1:A3, , 1)", &gv), "cherry");
        assert_eq!(evaluate("=HLOOKUP(10, D1:D3, 2, FALSE)", &gv), "20");
        assert_eq!(evaluate("=CHOOSE(2, \"a\", \"b\")", &gv), "b");
        assert_eq!(evaluate("=ROWS(A1:B3)&\"x\"&COLUMNS(A1:B3)", &gv), "3x2");
    }

    #[test]
    fn logic() {
        let gv = cells(&[(0, 0, "10")]);
        assert_eq!(evaluate("=AND(TRUE, 1)", &gv), "TRUE");
        assert_eq!(evaluate("=OR(FALSE, 0)", &gv), "FALSE");
        assert_eq!(evaluate("=XOR(TRUE, TRUE)", &gv), "FALSE");
        assert_eq!(evaluate("=NOT(0)", &gv), "TRUE");
        assert_eq!(evaluate("=IFS(A1>20, \"a\", A1>5, \"b\")", &gv), "b");
        assert_eq!(evaluate("=IFS(A1>20, \"a\")", &gv), "#N/A");
        assert_eq!(evaluate("=SWITCH(2, 1, \"one\", 2, \"two\")", &gv), "two");
        assert_eq!(evaluate("=SWITCH(9, 1, \"one\", \"other\")", &gv), "other");
    }

    #[test]
    fn math() {
        let gv = cells(&[(0, 0, "2"), (1, 0, "3"), (0, 1, "4"), (1, 1, "5")]);
        assert_eq!(evaluate("=ROUND(2.675, 2)", &gv), "2.68");
        assert_eq!(evaluate("=ROUND(-2.5, 0)", &gv), "-3");
        assert_eq!(evaluate("=ROUND(1234, -2)", &gv), "1200");
        assert_eq!(evaluate("=ROUNDUP(1.21, 1)", &gv), "1.3");
        assert_eq!(evaluate("=ROUNDDOWN(1.29, 1)", &gv), "1.2");
        assert_eq!(evaluate("=INT(-1.5)", &gv), "-2");
        assert_eq!(evaluate("=MOD(-7, 3)", &gv), "2");
        assert_eq!(evaluate("=SQRT(-1)", &gv), "#NUM!");
        assert_eq!(evaluate("=POWER(2, 10)", &gv), "1024");
        assert_eq!(evaluate("=SUMPRODUCT(A1:A2, B1:B2)", &gv), "23");
        assert_eq!(evaluate("=MEDIAN(1, 3, 2, 4)", &gv), "2.5");
        assert_eq!(evaluate("=LARGE(A1:B2, 1)", &gv), "5");
        assert_eq!(evaluate("=SMALL(A1:B2, 2)", &gv), "3");
        assert_eq!(evaluate("=VAR(1, 2, 3, 4)", &gv), "1.66666666666667");
        assert_eq!(evaluate("=CEILING(4.2, 0.5)", &gv), "4.5");
        assert_eq!(evaluate("=FLOOR(4.7, 0.5)", &gv), "4.5");
        assert_eq!(evaluate("=LOG(8, 2)", &gv), "3");
        assert_eq!(evaluate("=SUM(\"3\", TRUE)", &gv), "4");
    }

    #[test]
    fn text() {
        assert_eq!(evaluate("=LEFT(\"hello\", 2)", none), "he");
        assert_eq!(evaluate("=RIGHT(\"hello\", 3)", none), "llo");
        assert_eq!(evaluate("=MID(\"hello\", 2, 3)", none), "ell");
        assert_eq!(evaluate("=PROPER(\"ada lovelace\")", none), "Ada Lovelace");
        assert_eq!(evaluate("=TRIM(\"  a   b \")", none), "a b");
        assert_eq!(
            evaluate("=SUBSTITUTE(\"a-b-c\", \"-\", \"+\")", none),
            "a+b+c"
        );
        assert_eq!(
            evaluate("=SUBSTITUTE(\"a-b-c\", \"-\", \"+\", 2)", none),
            "a-b+c"
        );
        assert_eq!(evaluate("=REPLACE(\"2025\", 4, 1, \"6\")", none), "2026");
        assert_eq!(evaluate("=FIND(\"l\", \"hello\")", none), "3");
        assert_eq!(evaluate("=FIND(\"L\", \"hello\")", none), "#VALUE!");
        assert_eq!(evaluate("=SEARCH(\"L?O\", \"hello\")", none), "3");
        assert_eq!(evaluate("=TEXT(1234.5, \"#,##0.00\")", none), "1,234.50");
        assert_eq!(evaluate("=TEXT(0.256, \"0.0%\")", none), "25.6%");
        assert_eq!(evaluate("=TEXT(-5, \"$0.00\")", none), "-$5.00");
        assert_eq!(evaluate("=TEXT(3.1, \"0.##\")", none), "3.1");
        assert_eq!(
            evaluate("=TEXTJOIN(\", \", TRUE, \"a\", \"\", \"b\")", none),
            "a, b"
        );
        assert_eq!(evaluate("=LEN(\"héllo\")", none), "5");
        assert_eq!(evaluate("=VALUE(\"1,234\")", none), "1234");
        assert_eq!(evaluate("=VALUE(\"12%\")", none), "0.12");
        assert_eq!(evaluate("=REPT(\"ab\", 3)", none), "ababab");
        assert_eq!(evaluate("=EXACT(\"a\", \"A\")", none), "FALSE");
        assert_eq!(evaluate("=CONCAT(\"Q\", 3, TRUE)", none), "Q3TRUE");
    }

    #[test]
    fn dates() {
        assert_eq!(evaluate("=DATE(2026, 9, 25)", none), "46290");
        assert_eq!(evaluate("=YEAR(46290)", none), "2026");
        assert_eq!(evaluate("=MONTH(46290)", none), "9");
        assert_eq!(evaluate("=DAY(46290)", none), "25");
        assert_eq!(evaluate("=WEEKDAY(46290)", none), "6");
        assert_eq!(evaluate("=WEEKDAY(46290, 2)", none), "5");
        assert_eq!(
            evaluate("=DATE(2026, 13, 1)=DATE(2027, 1, 1)", none),
            "TRUE"
        );
        assert_eq!(
            evaluate("=EOMONTH(DATE(2026, 2, 10), 0)=DATE(2026, 2, 28)", none),
            "TRUE"
        );
        assert_eq!(
            evaluate("=EDATE(DATE(2026, 1, 31), 1)=DATE(2026, 2, 28)", none),
            "TRUE"
        );
        assert_eq!(
            evaluate("=DAYS(DATE(2026, 12, 25), DATE(2026, 9, 25))", none),
            "91"
        );
        assert_eq!(evaluate("=TEXT(46290, \"yyyy-mm-dd\")", none), "2026-09-25");
        assert_eq!(
            evaluate("=TEXT(46290, \"d mmm yyyy\")", none),
            "25 Sep 2026"
        );
        assert_eq!(evaluate("=TEXT(46290, \"dddd\")", none), "Friday");
        assert_eq!(evaluate("=TEXT(46290.5625, \"hh:mm\")", none), "13:30");
        assert_eq!(evaluate("=YEAR(\"2026-09-25\")", none), "2026");
        assert_eq!(evaluate("=DATE(26, 1, 1)=DATE(1926, 1, 1)", none), "TRUE");

        // 2026-09-25T12:00:00Z.
        let env = Env {
            now_ms: 1_790_337_600_000,
            ..Env::default()
        };
        assert_eq!(eval_env("=TODAY()", &env, none), "46290");
        assert_eq!(eval_env("=NOW()", &env, none), "46290.5");
        assert_eq!(eval_env("=HOUR(NOW())", &env, none), "12");
    }

    #[test]
    fn named_ranges() {
        let gv = cells(&[(0, 1, "1"), (1, 1, "2"), (2, 1, "3")]);
        let env = Env {
            names: [("COSTS".to_string(), "B1:B3".to_string())].into(),
            ..Env::default()
        };
        assert_eq!(eval_env("=SUM(Costs)", &env, &gv), "6");
        assert_eq!(eval_env("=SUM(Other)", &env, &gv), "#NAME?");
        let mut p = precedents_in("=SUM(costs)", "s1", &env);
        p.sort();
        assert_eq!(
            p,
            vec![
                ("s1".into(), 0, 1),
                ("s1".into(), 1, 1),
                ("s1".into(), 2, 1)
            ]
        );
    }

    #[test]
    fn a_long_row_of_operators_is_no_deeper_than_a_short_one() {
        assert_eq!(evaluate(&format!("=1{}", "+1".repeat(8000)), none), "8001");
        assert_eq!(evaluate(&format!("=0{}", "%".repeat(8000)), none), "0");
        assert_eq!(evaluate("=10-2-3%*100+1", none), "6");
        assert_eq!(evaluate("=1/0+A1%", none), "#DIV/0!");
    }

    #[test]
    fn a_formula_past_its_length_is_a_limit_error() {
        let long = format!("=1{}", "+1".repeat(MAX_FORMULA_CHARS / 2));
        assert_eq!(too_long(&long), Some(MAX_FORMULA_CHARS + 2));
        assert_eq!(evaluate(&long, none), "#LIMIT!");
        // Characters, not bytes; and only formulas.
        let accents = format!("=\"{}\"", "é".repeat(MAX_FORMULA_CHARS - 3));
        assert_eq!(too_long(&accents), None);
        assert_eq!(too_long(&"x".repeat(MAX_FORMULA_CHARS + 1)), None);
        assert_eq!(too_long(&format!("  {long}")), Some(MAX_FORMULA_CHARS + 4));
    }

    #[test]
    fn text_longer_than_a_cell_holds_is_a_value_error() {
        let long = "x".repeat(20_000);
        let gv = cells(&[(0, 0, &long), (1, 0, "xy"), (2, 0, "~")]);
        for f in [
            "=A1&A1",
            "=CONCAT(A1, A1)",
            "=CONCATENATE(A1, \"a\", A1)",
            "=TEXTJOIN(A1, TRUE, 1, 2, 3)",
            "=SUBSTITUTE(A1, \"x\", \"xy\")",
            "=REPT(A1, 2)",
            "=REPLACE(A1, 1, 0, A1)",
        ] {
            assert_eq!(evaluate(f, &gv), "#VALUE!", "{f}");
            assert_eq!(evaluate(&format!("=LEN({})", &f[1..]), &gv), "#VALUE!");
        }
        assert_eq!(evaluate("=LEN(A1&LEFT(A1, 12767))", &gv), "32767");
        assert_eq!(evaluate("=LEN(SUBSTITUTE(A1, \"x\", \"y\"))", &gv), "20000");
        assert_eq!(evaluate("=LEN(TEXTJOIN(\"-\", TRUE, A1:A3))", &gv), "20005");
        // A cell's own text is not cut, only what a formula makes of it.
        let longer = "x".repeat(40_000);
        let gv = cells(&[(0, 0, &longer)]);
        assert_eq!(evaluate("=A1", &gv), "#VALUE!");
        assert_eq!(evaluate("=LEN(A1)", &gv), "40000");
    }

    #[test]
    fn work_past_a_formulas_share_is_a_limit_error() {
        let digits = "9".repeat(30_000);
        let gv = |_: Option<&str>, r: u32, c: u32| match (r, c) {
            (_, 0) => Some("a".repeat(30_000)),
            (0, 1) => Some(format!("{}b", "a".repeat(15_000))),
            (1, 1) => Some("*a*b*a*c".into()),
            (2, 1) => Some("%".repeat(30_000)),
            (3, 1) => Some(format!("{}{digits}", "0".repeat(2_000))),
            _ => None,
        };
        for f in [
            "=COUNTBLANK(C:ZZ)",
            "=MEDIAN(ROWS(C:ZZ), C:ZZ, D:ZZ)",
            "=SUMPRODUCT(C:ZZ, C:ZZ, C:ZZ)",
            "=COUNTIF(A:A, \"*a*a*a*b\")",
            "=COUNTIF(A:A, B1)",
            "=SEARCH(B2, A1)",
            "=MATCH(A1&\"\", A:A, 1)",
            // Past a limit, a fallback does not hide it.
            "=IFERROR(COUNTBLANK(C:ZZ), 0)",
        ] {
            assert_eq!(evaluate(f, gv), "#LIMIT!", "{f}");
        }
        assert_eq!(evaluate("=FIND(B1, A1)", gv), "#VALUE!");
        assert_eq!(evaluate("=VALUE(B3)", gv), "#VALUE!");
        assert_eq!(evaluate("=LEN(TEXT(1, REPT(\"0\", 30000)))", gv), "30000");
        assert_eq!(evaluate("=SUM(C:ZZ)", gv), "0");
        assert_eq!(evaluate("=COUNTBLANK(C:IV)", gv), "254000");
    }

    #[test]
    fn search_and_find_count_characters() {
        let gv = cells(&[(0, 0, "aÉbéb"), (1, 0, "İxé")]);
        assert_eq!(evaluate("=FIND(\"b\", A1)", &gv), "3");
        assert_eq!(evaluate("=FIND(\"b\", A1, 4)", &gv), "5");
        assert_eq!(evaluate("=FIND(\"\", A1, 6)", &gv), "6");
        assert_eq!(evaluate("=FIND(\"b\", A1, 7)", &gv), "#VALUE!");
        assert_eq!(evaluate("=SEARCH(\"é\", A1)", &gv), "2");
        assert_eq!(evaluate("=SEARCH(\"é?\", A1, 3)", &gv), "4");
        assert_eq!(evaluate("=SEARCH(\"x\", A2)", &gv), "2");
        assert_eq!(evaluate("=VALUE(\"12%%\")", &gv), "0.0012");
    }

    #[test]
    fn catalog_is_sorted_and_every_example_is_implemented() {
        assert!(CATALOG.windows(2).all(|w| w[0].name < w[1].name));
        for f in CATALOG {
            let out = evaluate(f.example, none);
            assert!(
                out != "#NAME?" && out != "#ERROR!",
                "{} example gave {out}",
                f.name
            );
            assert!(f.syntax.starts_with(f.name), "{} syntax", f.name);
            assert!(
                f.example.contains(&format!("{}(", f.name)),
                "{} example",
                f.name
            );
        }
    }

    #[test]
    fn precedents_single_and_range() {
        // A range expands to every member cell; a lone ref is one cell.
        let mut p = precedents("=A1+B2", "s1");
        p.sort();
        assert_eq!(p, vec![("s1".into(), 0, 0), ("s1".into(), 1, 1)]);

        let mut r = precedents("=SUM(A1:A3)", "s1");
        r.sort();
        assert_eq!(
            r,
            vec![
                ("s1".into(), 0, 0),
                ("s1".into(), 1, 0),
                ("s1".into(), 2, 0)
            ]
        );
    }

    #[test]
    fn precedents_ignores_function_names_and_strings() {
        // SUM/IF are names, not refs; "A1" inside a string literal is text.
        let mut p = precedents("=IF(A1, \"B2\", C3)", "s1");
        p.sort();
        assert_eq!(p, vec![("s1".into(), 0, 0), ("s1".into(), 2, 2)]); // A1 and C3 only
    }

    #[test]
    fn precedents_cross_sheet_and_absolute() {
        // [id]! qualifies the sheet; $ anchors are irrelevant to dependency.
        let mut p = precedents("=[data]!A1 + $B$2", "s1");
        p.sort();
        assert_eq!(p, vec![("data".into(), 0, 0), ("s1".into(), 1, 1)]);
    }

    #[test]
    fn precedents_non_formula_is_empty() {
        assert!(precedents("42", "s1").is_empty());
        assert!(precedents("hello", "s1").is_empty());
    }

    #[test]
    fn error_tokens_propagate_verbatim() {
        // A formula whose reference shifted out of range is stored as `=#REF!`;
        // it must display `#REF!`.
        assert_eq!(evaluate("=#REF!", none), "#REF!");
        assert_eq!(evaluate("=#DIV/0!", none), "#DIV/0!");
        assert_eq!(evaluate("=#NAME?", none), "#NAME?");
    }

    #[test]
    fn dollar_preserved_inside_string_literals() {
        // `$` is stripped only as an absolute-ref anchor — never inside a string.
        assert_eq!(evaluate("=\"$5\"", none), "$5");
        assert_eq!(evaluate("=\"Total $\"", none), "Total $");
        let gv1 = |_s: Option<&str>, _r: u32, _c: u32| Some("9".to_string());
        assert_eq!(evaluate("=$A$1", gv1), "9");
        assert_eq!(evaluate("=A$1+$A1", gv1), "18");
    }

    #[test]
    fn formula_arithmetic_literals() {
        assert_eq!(evaluate("=3+4", none), "7");
        assert_eq!(evaluate("=SUM(3+4)", none), "7");
        assert_eq!(evaluate("=10-4", none), "6");
        assert_eq!(evaluate("=2*3", none), "6");
        assert_eq!(evaluate("=8/2", none), "4");
        assert_eq!(evaluate("=(1+2)*3", none), "9");
        assert_eq!(evaluate("=2+3*4", none), "14"); // precedence
    }

    #[test]
    fn formula_whole_column_and_row_refs() {
        // Column A (col 0): A1=1, A2=2, A3=3.  Row 5 (index 4): B5=10, C5=20.
        let gv = cells(&[
            (0, 0, "1"),
            (1, 0, "2"),
            (2, 0, "3"),
            (4, 1, "10"),
            (4, 2, "20"),
        ]);
        assert_eq!(evaluate("=SUM(A:A)", &gv), "6");
        assert_eq!(evaluate("=COUNT(A:A)", &gv), "3");
        assert_eq!(evaluate("=AVERAGE(A:A)", &gv), "2");
        assert_eq!(evaluate("=MAX(A:A)", &gv), "3");
        assert_eq!(evaluate("=MIN(A:A)", &gv), "1");
        assert_eq!(evaluate("=SUM(5:5)", &gv), "30");
        assert_eq!(evaluate("=COUNT(5:5)", &gv), "2");
        assert_eq!(evaluate("=SUM(A:B)", &gv), "16");
    }

    #[test]
    fn formula_arithmetic_with_cells_and_args() {
        let gv = cells(&[(0, 0, "10"), (1, 0, "20")]);
        assert_eq!(evaluate("=A1+A2", &gv), "30");
        assert_eq!(evaluate("=A1*2", &gv), "20");
        assert_eq!(evaluate("=SUM(A1, A2, 5)", &gv), "35");
        assert_eq!(evaluate("=SUM(A1:A2)", &gv), "30");
        assert_eq!(evaluate("=SUM(A1:A2)+100", &gv), "130");
        assert_eq!(evaluate("=A3", &gv), "0");
    }

    #[test]
    fn format_num_is_fifteen_digits() {
        assert_eq!(format_num(2.5), "2.5");
        assert_eq!(format_num(-0.0), "0");
        assert_eq!(format_num(123_456_789_012_345.0), "123456789012345");
        assert_eq!(format_num(1e15), "1E+15");
        assert_eq!(format_num(1.5e-11), "1.5E-11");
        assert_eq!(format_num(0.000_1), "0.0001");
    }

    /// Sheet `s` with a new row `nab` inserted between rows 1 and 2, and
    /// implicit row 4 deleted.
    fn edited() -> Env {
        let rows = Axis::build(
            &[
                AxisEntry {
                    id: "nab".into(),
                    pos: format!("{}5", implicit_pos(1)),
                    deleted: false,
                },
                AxisEntry {
                    id: "4".into(),
                    pos: implicit_pos(4),
                    deleted: true,
                },
            ],
            MAX_ROWS,
        );
        let mut env = Env::default();
        let _ = env.layouts.insert(
            "s".into(),
            Layout {
                rows,
                cols: Axis::Identity(MAX_COLS),
            },
        );
        env
    }

    /// A getter over `(row id, col id, value)` cells.
    fn by_id(list: &[(&str, &str, &str)]) -> impl Fn(Option<&str>, &str, &str) -> Option<String> {
        let map: BTreeMap<(String, String), String> = list
            .iter()
            .map(|(r, c, v)| ((r.to_string(), c.to_string()), v.to_string()))
            .collect();
        move |_s, r, c| map.get(&(r.to_string(), c.to_string())).cloned()
    }

    #[test]
    fn a_range_takes_in_an_inserted_row() {
        let env = edited();
        let gv = by_id(&[
            ("0", "0", "1"),
            ("1", "0", "2"),
            ("nab", "0", "10"),
            ("2", "0", "3"),
        ]);
        // Stored `A1:A3` names row ids 0 and 2, which now span the new row.
        assert_eq!(evaluate_with("=SUM(A1:A3)", "s", &env, &gv), "16");
        assert_eq!(evaluate_with("={r=nab;c=0}*2", "s", &env, &gv), "20");
        assert_eq!(evaluate_with("=SUM(A:A)", "s", &env, &gv), "16");
    }

    #[test]
    fn a_reference_to_a_deleted_row_is_ref_error() {
        let env = edited();
        let gv = by_id(&[("4", "0", "7")]);
        assert_eq!(evaluate_with("=A5", "s", &env, &gv), "#REF!");
        assert_eq!(evaluate_with("=SUM(A1:A5)", "s", &env, &gv), "#REF!");
    }

    #[test]
    fn precedents_follow_the_layout() {
        let env = edited();
        let p = precedents_with("=SUM(A2:A3)", "s", &env);
        let rows: Vec<&str> = p.iter().map(|(_, r, _)| r.as_str()).collect();
        assert_eq!(rows, ["1", "nab", "2"]);
    }

    #[test]
    fn display_and_stored_forms_round_trip() {
        let env = edited();
        // Visible rows: 0, 1, nab, 2, 3, 5, …
        assert_eq!(to_stored("=A3*2", "s", &env), "={r=nab;c=0}*2");
        assert_eq!(to_display("={r=nab;c=0}*2", "s", &env), "=A3*2");
        // Implicit row 2 now shows as row 4.
        assert_eq!(to_display("=SUM(A1:A3)", "s", &env), "=SUM(A1:A4)");
        assert_eq!(to_stored("=SUM(A1:A4)", "s", &env), "=SUM(A1:A3)");
        // Anchors, spacing and strings survive; a function name is not a ref.
        assert_eq!(
            to_stored("= $A$3 + LOG10(B1) & \"A3\"", "s", &env),
            "= {$r=nab;$c=0} + LOG10(B1) & \"A3\""
        );
        assert_eq!(
            to_display("= {$r=nab;$c=0} + LOG10(B1)", "s", &env),
            "= $A$3 + LOG10(B1)"
        );
        // Whole rows and columns.
        assert_eq!(to_stored("=SUM(3:4)", "s", &env), "=SUM({r=nab}:3)");
        assert_eq!(to_display("=SUM(A:B)", "s", &env), "=SUM(A:B)");
        // A deleted row shows as #REF!; other sheets use their own layout.
        assert_eq!(to_display("=A5+1", "s", &env), "=#REF!+1");
        assert_eq!(to_display("=[t]!A3", "s", &env), "=[t]!A3");
        // Half-typed formulas still convert; text that does not lex (an open
        // string) and non-formulas are left alone.
        assert_eq!(to_stored("=A3+(", "s", &env), "={r=nab;c=0}+(");
        assert_eq!(to_stored("=A3&\"", "s", &env), "=A3&\"");
        assert_eq!(to_stored("A3", "s", &env), "A3");
    }

    #[test]
    fn the_implicit_layout_changes_nothing() {
        let env = Env::default();
        for f in [
            "=SUM(A1:B3)",
            "=$A$1+C$4",
            "=[x]!B2",
            "=SUM(A:A)+SUM(2:2)",
            "=IF(A1>1,\"B2\",C3)",
        ] {
            assert_eq!(to_stored(f, "s", &env), f);
            assert_eq!(to_display(f, "s", &env), f);
        }
    }

    #[test]
    fn names_and_references_are_validated() {
        assert!(is_valid_name("Costs"));
        assert!(is_valid_name("_tax.rate"));
        for bad in ["", "1st", "Q1", "AB", "true", "a b", "a-b"] {
            assert!(!is_valid_name(bad), "{bad}");
        }
        assert!(is_reference("A1"));
        assert!(is_reference("=[s1]!B2:C9"));
        assert!(is_reference("{r=nab;c=0}"));
        assert!(!is_reference("A1+1"));
        assert!(!is_reference("Costs"));
    }
}
