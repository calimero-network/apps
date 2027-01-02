package network.calimero.pass.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

/**
 * The brand book: blue fills with white on them, near-black ink, white and very light
 * grey surfaces, hairline borders. iOS `Theme.swift` holds the same values. Headings are the
 * system face, semibold: the web app ships no display face of its own.
 */
object Palette {
    val Accent: Color get() = Brand.accent
    val OnAccent: Color get() = Brand.onAccent
    val AccentText: Color get() = Brand.accentText
    val AccentSoft: Color get() = Brand.accentSoft
    val Ink: Color get() = Brand.ink
    val InkSoft: Color get() = Brand.body
    val Muted: Color get() = Brand.muted
    val Ground: Color get() = Brand.paper
    val Surface: Color get() = Brand.card
    val Sunken: Color get() = Brand.surface
    val Hairline: Color get() = Brand.line
    val Danger: Color get() = Brand.danger
    val DangerSoft: Color get() = Brand.dangerSoft
    val Warn: Color get() = Brand.warning
    val WarnSoft: Color get() = Brand.warningSoft
    val Good: Color get() = Brand.success

    /** A tile's colour, the same one for the same name. White sits on all of them. */
    fun tile(name: String): Color = Brand.tone(name)

    /** Strength meter colour for a 0–4 score. */
    fun strength(score: Int): Color =
        when {
            score <= 1 -> Danger
            score == 2 -> Warn
            else -> Good
        }
}

@Composable
fun PassTheme(content: @Composable () -> Unit) {
    BrandTheme(content = content)
}
