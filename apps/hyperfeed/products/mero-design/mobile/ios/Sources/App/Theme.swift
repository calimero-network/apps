import DesignCore
import SwiftUI
import UIKit

/// The brand book: blue fills with white on them, near-black text,
/// white and very light grey surfaces, hairline borders, rounded cards.
/// Android's `Theme.kt` holds the same values.
enum Theme {
    static let accentSoft = Brand.accentSoft
    static let accent = Brand.accent
    static let onAccent = Brand.onAccent
    static let accentText = Brand.accentText
    static let ink = Brand.ink
    static let ink2 = Brand.body
    static let muted = Brand.muted
    static let faint = Brand.muted
    static let ground = Brand.paper
    static let surface = Brand.card
    static let sunken = Brand.surface
    static let line = Brand.line
    static let lineStrong = Brand.line
    static let danger = Brand.danger
    static let boardGround = Brand.surface
    /// Present mode's backdrop.
    static let stage = Color(hex: 0x111113)

    static let radius: CGFloat = 14
    static let hairline: CGFloat = 0.75

    /// Headings: the system face, semibold (the web ships no Power Grotesk).
    static func heading(_ size: CGFloat) -> Font { .brand(size, .semibold) }
    static func body(_ size: CGFloat = 15, _ weight: Font.Weight = .regular) -> Font { .brand(size, weight) }

    /// A colour per member, stable across launches and identical on Android.
    static func memberColor(_ id: String) -> Color { Brand.tone(id) }
}

extension Color {
    init(hex: UInt32, alpha: Double = 1) {
        self.init(
            .sRGB, red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255, opacity: alpha)
    }

    init(_ c: RGBA) { self.init(.sRGB, red: c.r, green: c.g, blue: c.b, opacity: c.a) }
}

/// Blue fill, white text: the primary action.
struct PrimaryButtonStyle: ButtonStyle {
    var fullWidth = true
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Theme.body(16, .semibold))
            .foregroundStyle(Theme.onAccent)
            .padding(.horizontal, 20)
            .frame(maxWidth: fullWidth ? .infinity : nil, minHeight: 50)
            .background(Theme.accent.opacity(enabled ? 1 : 0.45), in: RoundedRectangle(cornerRadius: Brand.controlRadius, style: .continuous))
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/// White fill, hairline border.
struct SecondaryButtonStyle: ButtonStyle {
    var fullWidth = true

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Theme.body(15, .semibold))
            .foregroundStyle(Theme.ink)
            .padding(.horizontal, 18)
            .frame(maxWidth: fullWidth ? .infinity : nil, minHeight: 44)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(Theme.lineStrong, lineWidth: Theme.hairline))
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

extension View {
    /// A white card with a hairline border.
    func card(padding: CGFloat = 16) -> some View {
        self.padding(padding)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).stroke(Theme.line, lineWidth: Theme.hairline))
    }
}

enum Haptics {
    static func tap() { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
    static func success() { UINotificationFeedbackGenerator().notificationOccurred(.success) }
    static func error() { UINotificationFeedbackGenerator().notificationOccurred(.error) }
}
