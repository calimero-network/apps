import SignCore
import SwiftUI
import UIKit

/// The brand book: blue fills with white on them, near-black ink,
/// white and very light grey surfaces, hairline borders. Android `Theme.kt`
/// holds the same values.
enum Palette {
    static let accent = Brand.accent
    static let onAccent = Brand.onAccent
    static let accentText = Brand.accentText
    static let accentSoft = Brand.accentSoft
    static let ink = Brand.ink
    static let inkSoft = Brand.body
    static let muted = Brand.muted
    static let ground = Brand.paper
    static let surface = Brand.card
    static let sunken = Brand.surface
    static let hairline = Brand.line
    static let danger = Brand.danger
    static let dangerSoft = Brand.dangerSoft
    /// Waiting on somebody: the web's `--glass-wait-ink` on a soft amber.
    static let wait = Brand.warning
    static let waitSoft = Brand.warningSoft
    /// Done: the web's `--glass-good-ink` on a soft green.
    static let good = Brand.success
    static let goodSoft = Brand.successSoft

}

extension Color {
    init(hex: UInt32) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255)
    }
}

enum Typeface {
    /// Headings: the system face, semibold. The web app ships no display face
    /// of its own, so there is none to bundle.
    static func display(_ size: CGFloat, bold: Bool = true) -> Font {
        .brand(size, bold ? .semibold : .regular)
    }
}

enum Haptics {
    static func tap() { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
    static func success() { UINotificationFeedbackGenerator().notificationOccurred(.success) }
    static func failure() { UINotificationFeedbackGenerator().notificationOccurred(.error) }
}

// MARK: - Buttons

/// Blue fill, white text: the one primary action on a screen.
struct PrimaryButtonStyle: ButtonStyle {
    var compact = false
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.brand(compact ? 15 : 17, .semibold))
            .foregroundStyle(Palette.onAccent)
            .padding(.horizontal, compact ? 16 : 20)
            .frame(maxWidth: compact ? nil : .infinity, minHeight: compact ? 34 : 50)
            .background(RoundedRectangle(cornerRadius: Brand.controlRadius, style: .continuous).fill(Palette.accent))
            .opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1) : 0.45)
    }
}

/// Outlined, for the second action.
struct SecondaryButtonStyle: ButtonStyle {
    var compact = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.brand(compact ? 15 : 17, .semibold))
            .foregroundStyle(Palette.ink)
            .padding(.horizontal, compact ? 16 : 20)
            .frame(maxWidth: compact ? nil : .infinity, minHeight: compact ? 34 : 50)
            .background(RoundedRectangle(cornerRadius: Brand.controlRadius, style: .continuous).fill(Palette.surface))
            .overlay(RoundedRectangle(cornerRadius: Brand.controlRadius, style: .continuous).stroke(Palette.hairline, lineWidth: 1))
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

// MARK: - Pieces

/// A person's (round) or a place's (rounded square) initials on a tone.
struct Avatar: View {
    let label: String
    var seed: String?
    var size: CGFloat = 40
    var square = false
    var symbol: String?

    var body: some View {
        let tone = Brand.tones[SignFormat.tone(seed ?? label)]
        ZStack {
            if square {
                RoundedRectangle(cornerRadius: size * 0.28, style: .continuous).fill(tone)
            } else {
                Circle().fill(tone)
            }
            if let symbol {
                Image(systemName: symbol).font(.system(size: size * 0.42, weight: .semibold))
            } else {
                Text(SignFormat.initials(label, id: seed ?? label))
                    .font(.brand(size * 0.38, .bold))
            }
        }
        .foregroundStyle(Palette.onAccent)
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// White, rounded, hairline-bordered.
struct Card<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        content
            .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Palette.surface))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Palette.hairline, lineWidth: 0.5))
    }
}

struct EmptyState: View {
    let symbol: String
    let title: String
    let message: String
    var action: (title: String, run: () -> Void)?

    var body: some View {
        VStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.system(size: 30, weight: .regular))
                .foregroundStyle(Palette.ink)
                .frame(width: 64, height: 64)
                .background(Circle().fill(Palette.accentSoft))
            Text(title).font(Typeface.display(20))
                .foregroundStyle(Palette.ink)
            Text(message)
                .font(.brand(15))
                .foregroundStyle(Palette.muted)
                .multilineTextAlignment(.center)
            if let action {
                Button(action.title, action: action.run)
                    .buttonStyle(PrimaryButtonStyle(compact: true))
                    .padding(.top, 4)
            }
        }
        .padding(32)
        .frame(maxWidth: .infinity)
    }
}

struct ErrorState: View {
    let message: String
    let retry: () -> Void

    var body: some View {
        VStack(spacing: 12) {
            Image(systemName: "exclamationmark.triangle")
                .font(.system(size: 26))
                .foregroundStyle(Palette.danger)
                .frame(width: 60, height: 60)
                .background(Circle().fill(Palette.dangerSoft))
            Text("Couldn't load this").font(Typeface.display(19)).foregroundStyle(Palette.ink)
            Text(message).font(.brand(15)).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
            Button("Try again", action: retry).buttonStyle(SecondaryButtonStyle(compact: true))
        }
        .padding(32)
        .frame(maxWidth: .infinity)
    }
}

/// A dismissable line at the top of a screen for a failed action.
struct NoticeBanner: View {
    let text: String
    let dismiss: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.circle.fill").foregroundStyle(Palette.danger)
            Text(text).font(.brand(14)).foregroundStyle(Palette.ink)
            Spacer(minLength: 0)
            Button(action: dismiss) {
                Image(systemName: "xmark").font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.muted)
            }
            .accessibilityLabel("Dismiss")
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Palette.dangerSoft))
        .padding(.horizontal, 16)
        .padding(.top, 8)
    }
}

/// Ids and other technical values, folded away behind "Details".
struct DetailsDisclosure: View {
    let rows: [(String, String)]
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.easeOut(duration: 0.2)) { open.toggle() }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "info.circle")
                    Text("Details")
                    Spacer()
                    Image(systemName: "chevron.down").rotationEffect(.degrees(open ? 180 : 0))
                }
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(Palette.inkSoft)
                .padding(.vertical, 12)
            }
            if open {
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(rows.filter { !$0.1.isEmpty }, id: \.0) { row in
                        CopyRow(label: row.0, value: row.1)
                    }
                }
                .padding(.bottom, 8)
            }
        }
    }
}

struct CopyRow: View {
    let label: String
    let value: String
    @State private var copied = false

    var body: some View {
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(label).font(.brand(12, .medium)).foregroundStyle(Palette.muted)
                Text(value).font(.brandMono(13)).foregroundStyle(Palette.ink)
                    .lineLimit(1).truncationMode(.middle)
            }
            Spacer()
            Button {
                UIPasteboard.general.string = value
                copied = true
                Haptics.tap()
            } label: {
                Image(systemName: copied ? "checkmark" : "doc.on.doc").font(.system(size: 14))
                    .foregroundStyle(Palette.inkSoft)
                    .frame(width: 32, height: 32)
            }
            .accessibilityLabel(copied ? "Copied" : "Copy \(label)")
        }
    }
}

/// A blue pill that says something is done or yours.
struct Badge: View {
    let text: String
    var strong = true

    var body: some View {
        Text(text)
            .font(.brand(12, .semibold))
            .foregroundStyle(Palette.ink)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(Capsule().fill(strong ? Palette.accentSoft : Palette.sunken))
    }
}

/// The sheet header every create/edit sheet shares: Cancel, a title, and the action.
struct SheetBar: View {
    let title: String
    let action: String
    let canAct: Bool
    let busy: Bool
    let cancel: () -> Void
    let act: () -> Void

    var body: some View {
        HStack {
            Button("Cancel", action: cancel)
                .font(.brand(16))
                .foregroundStyle(Palette.ink)
                .disabled(busy)
            Spacer()
            Text(title).font(.brand(16, .semibold)).foregroundStyle(Palette.ink)
            Spacer()
            Button(action: act) {
                if busy {
                    ProgressView().tint(Palette.onAccent).frame(minWidth: 44)
                } else {
                    Text(action)
                }
            }
            .buttonStyle(PrimaryButtonStyle(compact: true))
            .disabled(!canAct || busy)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .overlay(alignment: .bottom) { Rectangle().fill(Palette.hairline).frame(height: 0.5) }
    }
}

extension View {
    /// The nav bar every screen shares: white, inline, ink.
    func signNavigation(_ title: String) -> some View {
        navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Palette.surface, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
    }
}
