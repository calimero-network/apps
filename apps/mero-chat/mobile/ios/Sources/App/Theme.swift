import SwiftUI
import UIKit

/// The app's names for the brand book's colours (`Brand.swift`), light and dark.
enum Theme {
    static let ground = Brand.paper
    static let surface = Brand.card
    static let surfaceSolid = Brand.card
    static let sunken = Brand.surface
    static let ink = Brand.ink
    static let ink2 = Brand.body
    static let muted = Brand.muted
    static let line = Brand.line
    static let lineStrong = Brand.line
    static let onInk = Brand.onInk
    /// Links, and text on a blue tint. `accentSolid` is the fill of a main action.
    static let accent = Brand.accentText
    static let accentSoft = Brand.accentSoft
    static let accentSolid = Brand.accent
    static let onAccent = Brand.onAccent
    static let waitBg = Brand.warningSoft
    static let waitInk = Brand.warning
    static let badBg = Brand.dangerSoft
    static let badInk = Brand.danger
    static let chatCard = Brand.card
    static let scrim = Color.black.opacity(0.45)
    static let online = Brand.success

    /// `color-mix(in srgb, ink X%, transparent)`.
    static func ink(_ percent: Double) -> Color { ink.opacity(percent / 100) }
    /// `color-mix(in srgb, accent X%, transparent)`.
    static func accent(_ percent: Double) -> Color { accent.opacity(percent / 100) }

    // MARK: Type

    /// Inter Tight, the brand's face.
    static func font(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        .brand(size, weight)
    }

    /// The uppercase section labels ("CHANNELS", "YOUR NAME").
    static func label(_ text: String, size: CGFloat = 11, opacity: Double = 30) -> some View {
        Text(text.uppercased())
            .font(font(size, .bold))
            .tracking(size * 0.07)
            .foregroundStyle(ink(opacity))
    }
}

// MARK: - Colors

extension Color {
    init(hex: UInt32, alpha: Double = 1) {
        self.init(
            .sRGB, red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255, opacity: alpha)
    }

    /// `#rrggbb` (the avatar palette).
    init(hexString: String) {
        self.init(hex: UInt32(hexString.trimmingCharacters(in: CharacterSet(charactersIn: "#")), radix: 16) ?? 0)
    }
}

// MARK: - Theme choice

/// Light (the default) or dark, kept under the web app's key.
enum ThemeChoice: String {
    case light
    case dark

    static let storageKey = "mero-chat:theme"

    var scheme: ColorScheme { self == .dark ? .dark : .light }
    var toggled: ThemeChoice { self == .dark ? .light : .dark }
}

// MARK: - Ground

/// The page background.
struct GroundBackground: View {
    var body: some View { Theme.ground.ignoresSafeArea() }
}

// MARK: - Surfaces

extension View {
    /// A flat card: bubbles, the composer, the selected row.
    func chatCard(radius: CGFloat = 14) -> some View {
        background(
            RoundedRectangle(cornerRadius: radius, style: .continuous)
                .fill(Theme.chatCard)
                .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).stroke(Theme.line, lineWidth: 1))
        )
    }

    /// A menu or dialog card: surface-solid with the pop shadow.
    func popCard(radius: CGFloat = 14) -> some View {
        background(
            RoundedRectangle(cornerRadius: radius, style: .continuous)
                .fill(Theme.surfaceSolid)
                .shadow(color: Color.black.opacity(0.16), radius: 20, y: 12)
                .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).stroke(Theme.line, lineWidth: 1))
        )
    }
}

/// A control's 8pt corners.
private let control = RoundedRectangle(cornerRadius: Brand.controlRadius, style: .continuous)

/// The main action: white on solid blue.
struct InkButtonStyle: ButtonStyle {
    var fullWidth = true
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Theme.font(14, .bold))
            .foregroundStyle(isEnabled ? Theme.onAccent : Theme.muted)
            .padding(.horizontal, 18)
            .frame(maxWidth: fullWidth ? .infinity : nil, minHeight: 40)
            .background(control.fill(isEnabled ? Theme.accentSolid : Theme.sunken))
            .opacity(configuration.isPressed ? 0.85 : 1)
    }
}

/// The secondary button: a card fill with a line ring.
struct SecondaryButtonStyle: ButtonStyle {
    var fullWidth = true

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Theme.font(14, .semibold))
            .foregroundStyle(Theme.ink)
            .padding(.horizontal, 18)
            .frame(maxWidth: fullWidth ? .infinity : nil, minHeight: 40)
            .background(control.fill(Theme.surfaceSolid))
            .overlay(control.stroke(Theme.lineStrong, lineWidth: 1))
            .opacity(configuration.isPressed ? 0.85 : 1)
    }
}

/// A destructive button (sign out): the error ink on its tint, with a ring strong
/// enough to read as a button in both themes.
struct DestructiveButtonStyle: ButtonStyle {
    var fullWidth = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Theme.font(14, .semibold))
            .foregroundStyle(Theme.badInk)
            .padding(.horizontal, 16)
            .frame(maxWidth: fullWidth ? .infinity : nil, minHeight: 40)
            .background(control.fill(Theme.badBg))
            .overlay(control.stroke(Theme.badInk.opacity(0.35), lineWidth: 1))
            .opacity(configuration.isPressed ? 0.8 : 1)
    }
}

/// The web app's text field: 40 high, 8pt corners, a 1px border.
struct ChatFieldStyle: TextFieldStyle {
    func _body(configuration: TextField<Self._Label>) -> some View {
        configuration
            .font(Theme.font(14))
            .foregroundStyle(Theme.ink)
            .padding(.horizontal, 12)
            .frame(minHeight: 40)
            .background(RoundedRectangle(cornerRadius: 8).fill(Theme.surfaceSolid))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.lineStrong, lineWidth: 1))
    }
}

// MARK: - Avatar

/// `IdentityAvatar`: initials on the name's palette color, or a person glyph for a name that is really an id.
struct AvatarView: View {
    let name: String
    var size: CGFloat = 32

    var body: some View {
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        let placeholder = ChatFormat.isPlaceholderName(trimmed)
        ZStack {
            Circle().fill(trimmed.isEmpty ? Theme.sunken : Color(hexString: ChatFormat.avatarColor(for: trimmed)))
            if placeholder {
                Image(systemName: "person.fill")
                    .resizable()
                    .scaledToFit()
                    .frame(width: size * 0.5, height: size * 0.5)
                    .foregroundStyle(trimmed.isEmpty ? Theme.ink2 : .white)
            } else {
                Text(ChatFormat.initials(trimmed))
                    .font(Theme.font(size * 0.36, .bold))
                    .foregroundStyle(.white)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// A dismissable error or notice line, styled as the web app's banners.
struct Banner: View {
    enum Kind { case error, notice }

    let kind: Kind
    let text: String
    var onDismiss: (() -> Void)?

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: kind == .error ? "exclamationmark.triangle.fill" : "info.circle.fill")
                .font(.system(size: 13))
            Text(text)
                .font(Theme.font(13))
                .frame(maxWidth: .infinity, alignment: .leading)
                .textSelection(.enabled)
            if let onDismiss {
                Button(action: onDismiss) {
                    Image(systemName: "xmark").font(.system(size: 11, weight: .semibold))
                }
                .accessibilityLabel("Dismiss")
            }
        }
        .foregroundStyle(kind == .error ? Theme.badInk : Theme.accent)
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(
            RoundedRectangle(cornerRadius: 8).fill(kind == .error ? Theme.badBg : Theme.accent(10))
        )
        .accessibilityIdentifier(kind == .error ? "errorBanner" : "noticeBanner")
    }
}

/// Close the keyboard, whichever field has it.
@MainActor func hideKeyboard() {
    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
}

extension View {
    /// Close the keyboard whenever `value` changes: a panel, dialog or screen opened or closed.
    func hidesKeyboard<V: Equatable>(when value: V) -> some View {
        onChange(of: value) { _ in hideKeyboard() }
    }
}
