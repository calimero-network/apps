//! A value as a cell's display format shows it, for a document that shows a
//! range with no page of this workbook open. The page's own `formatValue`
//! (`app/src/spreadsheet/format.ts`) is the full version, and what it sends
//! replaces this. What this cannot format it leaves as the plain value.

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
const MAX_DECIMALS: usize = 10;

/// `value` in `format`: `number:2`, `currency:EUR:0`, `percent:1`, `date:long`.
pub fn format_value(value: &str, format: &str) -> String {
    let mut parts = format.trim().split(':');
    let (kind, a, b) = (
        parts.next().unwrap_or(""),
        parts.next().unwrap_or(""),
        parts.next().unwrap_or(""),
    );
    if kind == "date" {
        return date(value, a).unwrap_or_else(|| value.to_owned());
    }
    let Some(n) = value.trim().parse::<f64>().ok().filter(|n| n.is_finite()) else {
        return value.to_owned();
    };
    let sign = if n < 0.0 { "-" } else { "" };
    let n = n.abs();
    match kind {
        "number" => format!("{sign}{}", grouped(n, decimals(a, 2))),
        "percent" => format!("{sign}{}%", grouped(n * 100.0, decimals(a, 0))),
        "currency" => {
            let code = if a.is_empty() { "USD" } else { a }.to_uppercase();
            let amount = grouped(n, decimals(b, 2));
            match symbol(&code) {
                Some(symbol) => format!("{sign}{symbol}{amount}"),
                None => format!("{sign}{code}\u{a0}{amount}"),
            }
        }
        _ => value.to_owned(),
    }
}

fn decimals(asked: &str, fallback: usize) -> usize {
    asked
        .parse()
        .ok()
        .filter(|d| *d <= MAX_DECIMALS)
        .unwrap_or(fallback)
}

fn symbol(code: &str) -> Option<&'static str> {
    Some(match code {
        "USD" => "$",
        "EUR" => "€",
        "GBP" => "£",
        "JPY" => "¥",
        "INR" => "₹",
        "CAD" => "CA$",
        "AUD" => "A$",
        _ => return None,
    })
}

/// A number of at least zero with commas between its thousands.
fn grouped(n: f64, decimals: usize) -> String {
    let text = format!("{n:.decimals$}");
    let (whole, rest) = text.split_at(text.find('.').unwrap_or(text.len()));
    let mut out = String::new();
    for (i, digit) in whole.chars().enumerate() {
        if i > 0 && (whole.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(digit);
    }
    out + rest
}

/// A `YYYY-MM-DD` date in one of the date styles.
fn date(value: &str, style: &str) -> Option<String> {
    let mut parts = value.trim().split('-');
    let (y, m, d) = (parts.next()?, parts.next()?, parts.next()?);
    let digits = |s: &str, len: usize| s.len() == len && s.bytes().all(|b| b.is_ascii_digit());
    if parts.next().is_some() || !digits(y, 4) || !digits(m, 2) || !digits(d, 2) {
        return None;
    }
    let month = MONTHS.get(m.parse::<usize>().ok()?.checked_sub(1)?)?;
    let day: u8 = d.parse().ok().filter(|d| (1..=31).contains(d))?;
    Some(match style {
        "us" => format!("{m}/{d}/{y}"),
        "eu" => format!("{d}/{m}/{y}"),
        "long" => format!("{day} {month} {y}"),
        _ => format!("{y}-{m}-{d}"),
    })
}

#[cfg(test)]
mod tests {
    use super::format_value;

    /// The page's own answers for the same input (`format.test.ts`).
    #[test]
    fn values_look_as_the_page_shows_them() {
        for (value, format, shown) in [
            ("1234567.891", "number", "1,234,567.89"),
            ("999", "number:0", "999"),
            ("-1200", "currency", "-$1,200.00"),
            ("1200", "currency:eur:0", "€1,200"),
            ("1200", "currency:CHF", "CHF\u{a0}1,200.00"),
            ("0.256", "percent:1", "25.6%"),
            ("2027-03-05", "date:long", "5 March 2027"),
            ("2027-03-05", "date:us", "03/05/2027"),
        ] {
            assert_eq!(format_value(value, format), shown, "{value} as {format}");
        }
    }

    #[test]
    fn what_has_no_such_format_stays_as_it_is() {
        for (value, format) in [
            ("#REF!", "number"),
            ("", "currency"),
            ("12", ""),
            ("soon", "date"),
            ("2027-13-05", "date:long"),
            ("NaN", "number"),
        ] {
            assert_eq!(format_value(value, format), value);
        }
    }
}
