package network.calimero.sign.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

/**
 * The brand book: blue fills with white on them, near-black ink, white and very light
 * grey surfaces, hairline borders. iOS `Theme.swift` holds the same values.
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

    /** Waiting on somebody: the web's `--glass-wait-ink` on a soft amber. */
    val Wait: Color get() = Brand.warning
    val WaitSoft: Color get() = Brand.warningSoft

    /** Done: the web's `--glass-good-ink` on a soft green. */
    val Good: Color get() = Brand.success
    val GoodSoft: Color get() = Brand.successSoft
}

/** Headings: the brand's face. (iOS `Typeface.display`.) */
val Display = Brand.sans

@Composable
fun SignTheme(content: @Composable () -> Unit) {
    BrandTheme(content = content)
}
