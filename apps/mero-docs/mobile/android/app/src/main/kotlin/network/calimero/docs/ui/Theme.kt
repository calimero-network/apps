@file:Suppress("MatchingDeclarationName")

package network.calimero.docs.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * The brand book: blue fills with white on them, near-black text, white and very light grey
 * surfaces, hairline borders, rounded cards. iOS's `Theme.swift` holds the same values.
 */
object DocsTheme {
    val accent: Color get() = Brand.accent
    val accentSoft: Color get() = Brand.accentSoft
    val onAccent: Color get() = Brand.onAccent
    val accentText: Color get() = Brand.accentText
    val ink: Color get() = Brand.ink
    val ink2: Color get() = Brand.body
    val muted: Color get() = Brand.muted
    val faint: Color get() = Brand.muted
    val ground: Color get() = Brand.paper
    val surface: Color get() = Brand.card
    val sunken: Color get() = Brand.surface
    val line: Color get() = Brand.line
    val lineStrong: Color get() = Brand.line
    val danger: Color get() = Brand.danger

    /** Link text: the web's accent ink (`--primary-ink`). */
    val link: Color get() = Brand.accentText

    /** A block with comments on it, tinted like the web's section wash. */
    val commentWash: Color get() = Brand.accentSoft
    val codeGround: Color get() = Brand.surface

    val radius: Dp = 14.dp
    val hairline: Dp = 0.75.dp
    val cardShape = RoundedCornerShape(14.dp)

    /** Headings: the system face, semibold (the Hyperfeed Docs web app ships no Power Grotesk; it sets Inter). */
    fun heading(size: Int) = TextStyle(fontFamily = Brand.sans, fontSize = size.sp, fontWeight = FontWeight.SemiBold, color = ink)

    fun body(
        size: Int = 15,
        weight: FontWeight = FontWeight.Normal,
        color: Color = ink2,
    ) = TextStyle(fontFamily = Brand.sans, fontSize = size.sp, fontWeight = weight, color = color)

    /** A colour per member, stable and identical on iOS. */
    fun memberColor(id: String): Color = Brand.tone(id)
}

@Composable
fun DocsMaterialTheme(content: @Composable () -> Unit) {
    BrandTheme(content = content)
}

/** Blue fill, white text: the primary action. */
@Composable
fun PrimaryButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    fullWidth: Boolean = true,
    content: @Composable () -> Unit,
) {
    Button(
        onClick = onClick,
        enabled = enabled,
        shape = Brand.controlShape,
        colors =
            ButtonDefaults.buttonColors(
                containerColor = DocsTheme.accent,
                contentColor = DocsTheme.onAccent,
                disabledContainerColor = DocsTheme.accent.copy(alpha = 0.45f),
                disabledContentColor = DocsTheme.onAccent,
            ),
        contentPadding = PaddingValues(horizontal = 20.dp),
        modifier = modifier.then(if (fullWidth) Modifier.fillMaxWidth() else Modifier).defaultMinSize(minHeight = 50.dp),
    ) { content() }
}

/** White fill, hairline border. */
@Composable
fun SecondaryButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    fullWidth: Boolean = true,
    content: @Composable () -> Unit,
) {
    OutlinedButton(
        onClick = onClick,
        shape = RoundedCornerShape(8.dp),
        border = BorderStroke(DocsTheme.hairline, DocsTheme.lineStrong),
        colors = ButtonDefaults.outlinedButtonColors(containerColor = DocsTheme.surface, contentColor = DocsTheme.ink),
        modifier = modifier.then(if (fullWidth) Modifier.fillMaxWidth() else Modifier).defaultMinSize(minHeight = 44.dp),
    ) { content() }
}

/** A white card with a hairline border. */
fun Modifier.card(padding: Dp = 16.dp): Modifier =
    this
        .background(DocsTheme.surface, DocsTheme.cardShape)
        .border(DocsTheme.hairline, DocsTheme.line, DocsTheme.cardShape)
        .padding(padding)
