package network.calimero.sheets.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * The brand book: blue fills with white on them, near-black text, white cards with hairline
 * borders on a very light grey ground. The same values as the iOS app's `Theme`.
 */
object Palette {
    val accent: Color get() = Brand.accent
    val accentSoft: Color get() = Brand.accentSoft
    val onAccent: Color get() = Brand.onAccent
    val accentText: Color get() = Brand.accentText
    val ink: Color get() = Brand.ink
    val ground: Color get() = Brand.paper
    val surface: Color get() = Brand.card
    val sunken: Color get() = Brand.surface
    val line: Color get() = Brand.line
    val lineStrong: Color get() = Brand.line
    val text2: Color get() = Brand.body
    val text3: Color get() = Brand.muted
    val danger: Color get() = Brand.danger

    val radius = 14.dp
    val gutter = 16.dp

    /** Chart series, in the web's categorical order (`--c-series-1…8` in `app/src/index.css`). */
    val series =
        listOf(0xFF2A78D6, 0xFFEB6834, 0xFF1BAF7A, 0xFFEDA100, 0xFFE87BA4, 0xFF008300, 0xFF4A3AA7, 0xFFE34948).map { Color(it) }

    /** Grid chrome: header fill, and the comment marker. */
    val header: Color get() = Brand.surface
    val marker: Color get() = Brand.warning

    /** Letters on a swatch: the swatches are light in both themes. */
    val onSwatch = Color(0xFF131215)

    /** The web's six label and avatar swatches. */
    val swatches =
        listOf(0xFFC3D6F8, 0xFFD8D8D0, 0xFFA9C4F4, 0xFFE1EAFB, 0xFFC9C9BF, 0xFF8FB2F0).map { Color(it) }

    val semibold = FontWeight.SemiBold

    fun heading(size: Int): TextUnit = size.sp
}

@Composable
fun SheetsTheme(content: @Composable () -> Unit) {
    BrandTheme(content = content)
}
