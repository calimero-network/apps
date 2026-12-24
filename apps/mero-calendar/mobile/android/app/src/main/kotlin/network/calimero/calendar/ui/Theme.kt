package network.calimero.calendar.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** The brand book: blue fills with white on them, near-black ink text, white cards on a light ground, hairlines. */
object Tokens {
    val accent: Color get() = Brand.accent
    val accentSoft: Color get() = Brand.accentSoft
    val onAccent: Color get() = Brand.onAccent
    val accentText: Color get() = Brand.accentText
    val ink: Color get() = Brand.ink
    val ground: Color get() = Brand.paper
    val surface: Color get() = Brand.card
    val sunken: Color get() = Brand.surface
    val line: Color get() = Brand.line
    val muted: Color get() = Brand.muted
    val faint: Color get() = Brand.muted
    val danger: Color get() = Brand.danger
    val now: Color get() = Brand.danger

    val cardRadius = 14.dp
    val fieldRadius = 12.dp
    val gutter = 16.dp
    val hairline = 1.dp

    val title get() = TextStyle(fontFamily = Brand.sans, fontSize = 28.sp, fontWeight = FontWeight.SemiBold, color = ink, letterSpacing = (-0.4).sp)
    val heading get() = TextStyle(fontFamily = Brand.sans, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, color = ink)
    val body get() = TextStyle(fontFamily = Brand.sans, fontSize = 15.sp, color = ink)
    val caption get() = TextStyle(fontFamily = Brand.sans, fontSize = 13.sp, color = muted)
    val label get() = TextStyle(fontFamily = Brand.sans, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = muted, letterSpacing = 0.6.sp)

    /** An event color from its stored `#rrggbb`, the default blue when unreadable. */
    fun eventColor(hex: String): Color {
        val clean = hex.trim().removePrefix("#")
        val value = clean.toLongOrNull(16) ?: return Color(0xFF3B6FE0)
        return if (clean.length == 6) Color(0xFF000000 or value) else Color(0xFF3B6FE0)
    }
}

@Composable
fun CalendarTheme(content: @Composable () -> Unit) {
    BrandTheme(content = content)
}
