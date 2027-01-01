import Foundation
import MeroKit

/// Constants shared with the web app and the contract.
public enum PassConstants {
    /// The registry package and invitation-link slug (`APP_PACKAGE` / `APP_SLUG` on the web).
    public static let packageName = "com.calimero.mero-pass"
    /// How often an open vault is re-read when the node cannot stream events,
    /// and while this device waits for the vault key (the web's 5 seconds).
    public static let pollInterval: Duration = .seconds(5)
    /// Auto-lock choices in minutes, and the default (the web's `AUTO_LOCK_CHOICES`).
    public static let autoLockChoices = [1, 5, 15, 60]
    public static let defaultAutoLockMinutes = 5
    /// How long a copied secret stays on the clipboard (the web's `CLIPBOARD_CLEAR_MS`).
    public static let clipboardSeconds = 30
    /// Share-link lifetimes (the web's `ShareModal` `EXPIRY`).
    public static let shareExpiries: [(label: String, seconds: Int)] = [
        ("1 hour", 3600), ("1 day", 86_400), ("7 days", 604_800),
    ]
    /// The shortest share passphrase the web accepts.
    public static let minSharePassphrase = 6
}

/// Where a screen's first load stands.
public enum LoadPhase: Equatable, Sendable {
    case loading
    case loaded
    case failed(String)
}

/// An error already in words to show.
public enum PassModelError: Error, LocalizedError, Equatable {
    case message(String)

    public var errorDescription: String? {
        switch self {
        case .message(let text): return text
        }
    }
}

/// A failure, in words a person can act on (the web's `describeError`, for
/// what a phone can hit).
public enum PassErrorText {
    public static func describe(_ error: Error) -> String {
        if let model = error as? PassModelError { return model.errorDescription ?? "Something went wrong." }
        if let session = error as? VaultSessionError { return session.errorDescription ?? "Something went wrong." }
        if error is SignedOutError { return "You're signed out. Sign in again." }
        if error is ConfirmCancelled || error is PasskeyCancelled {
            return "You cancelled the passkey prompt, so nothing changed."
        }
        if let app = error as? AppError { return describe(app: app) }
        if error is LoginRequired { return "Your session ended. Sign in again." }
        if error is WrongNode || error is NotLeader {
            return "This node can't serve your account right now. Try again in a moment."
        }
        if let busy = error as? UnavailableError {
            return "Your cluster is unavailable (\(busy.reason)). Try again in a moment."
        }
        if let deadline = error as? ReleaseDeadlineError {
            let release = deadline.release.isEmpty ? "A node release" : "Node release \(deadline.release)"
            return "\(release) is waiting for your approval. Open Security, then Approvals."
        }
        if error is ConsentStale { return "That approval was already decided or has expired. Refresh and try again." }
        if error is NotFound { return "This vault isn't on your cluster, or you're no longer a member." }
        if let trust = error as? TeeTrustError { return "The node could not be verified: \(trust.message)" }
        if let url = error as? URLError {
            switch url.code {
            case .notConnectedToInternet, .networkConnectionLost, .dataNotAllowed:
                return "You're offline. Check your connection and try again."
            case .timedOut:
                return "The cluster took too long to answer. Try again."
            default:
                return "Couldn't reach the cluster. Try again."
            }
        }
        if error is DecodingError {
            return "The vault answered in a shape this app doesn't understand. Update the app and try again."
        }
        let text = (error as? LocalizedError)?.errorDescription ?? "\(error)"
        for (needles, words) in transient + reworded where needles.contains(where: { text.lowercased().contains($0) }) {
            return words
        }
        return text.isEmpty ? "Something went wrong. Try again." : text
    }

    /// The contract's refusals (`APP_ERROR {code, fields: {message}}`). Its messages are v1's
    /// texts, so the known ones are reworded as before; the code is the fallback.
    public static func describe(app: AppError) -> String {
        let detail = app.fields["message"]?.stringValue ?? ""
        let lower = detail.lowercased()
        for (needles, words) in reworded where needles.contains(where: { lower.contains($0) }) { return words }
        switch app.appCode {
        case "Forbidden": return detail.isEmpty ? "Your role in this vault can't do that." : sentence(detail)
        case "NotFound": return detail.isEmpty ? "That item or member isn't in this vault." : sentence(detail)
        case "Conflict": return detail.isEmpty ? "Someone changed this at the same time. Refresh and try again." : sentence(detail)
        case "BadArgs": return "This app is out of step with the vault. Update the app and try again."
        default: return detail.isEmpty ? "The vault refused that (\(app.appCode))." : sentence(detail)
        }
    }

    /// `text` with a capital first letter and a full stop.
    static func sentence(_ text: String) -> String {
        guard let first = text.first else { return text }
        let capped = first.uppercased() + text.dropFirst()
        return capped.hasSuffix(".") || capped.hasSuffix("!") || capped.hasSuffix("?") ? capped : capped + "."
    }

    /// The web's `TRANSIENT`: refusals that clear on their own while a vault
    /// just joined syncs, said in words.
    private static let transient: [([String], String)] = [
        (["not a member of this context"], "Your account has not finished joining the vault yet."),
        (["awaiting state sync", "uninitialized"], "The vault is still being set up on the cluster."),
        (["group key not yet delivered", "groupkeypending"], "The vault is still waiting for the team key."),
        (["no owned identity"], "Your account has no identity in the vault yet."),
    ]

    private static let reworded: [([String], String)] = [
        (["http 403", "forbidden"], "This session is not allowed to do that."),
        (["view-only"], "Your role in this vault can read, not change, its items."),
        (["only a vault admin", "admin only"], "Only a vault Admin can do that."),
        (["needs at least one admin"], "A vault needs at least one Admin. Promote someone else first."),
    ]

    /// A refusal that clears on its own while a vault just joined syncs.
    public static func isTransient(_ error: Error) -> Bool {
        let text = ((error as? LocalizedError)?.errorDescription ?? "\(error)").lowercased()
        return transient.contains { $0.0.contains { text.contains($0) } }
    }
}

extension String {
    var nilIfBlank: String? {
        let trimmed = trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}

/// What this phone remembers outside the Keychain: never a secret.
public protocol PassPreferences: AnyObject, Sendable {
    var autoLockMinutes: Int { get set }
    /// The public half of an account's recovery key, once one was made or used
    /// here, so vaults opened later are given it too. Per account: a phone two
    /// people sign in on never puts one's recovery key into the other's vaults.
    func recoveryKey(of account: String) -> RecoveryPublic?
    func rememberRecoveryKey(_ key: RecoveryPublic, of account: String)
    /// Forget every recovery key remembered here, whoever's it is. The vaults keep theirs.
    func forgetRecoveryKeys()
}

public final class DefaultsPreferences: PassPreferences, @unchecked Sendable {
    private let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    public var autoLockMinutes: Int {
        get {
            let v = defaults.integer(forKey: "pass.autoLockMinutes")
            return PassConstants.autoLockChoices.contains(v) ? v : PassConstants.defaultAutoLockMinutes
        }
        set { defaults.set(newValue, forKey: "pass.autoLockMinutes") }
    }

    private static let recoveryPrefix = "pass.recoveryKey"

    private func recoverySlot(_ account: String) -> String { "\(Self.recoveryPrefix).\(account)" }

    public func recoveryKey(of account: String) -> RecoveryPublic? {
        defaults.data(forKey: recoverySlot(account)).flatMap { try? JSONDecoder().decode(RecoveryPublic.self, from: $0) }
    }

    public func rememberRecoveryKey(_ key: RecoveryPublic, of account: String) {
        if let data = try? JSONEncoder().encode(key) { defaults.set(data, forKey: recoverySlot(account)) }
    }

    public func forgetRecoveryKeys() {
        for slot in defaults.dictionaryRepresentation().keys where slot.hasPrefix(Self.recoveryPrefix) {
            defaults.removeObject(forKey: slot)
        }
    }
}

public final class MemoryPreferences: PassPreferences, @unchecked Sendable {
    public var autoLockMinutes = PassConstants.defaultAutoLockMinutes
    private var recoveryKeys: [String: RecoveryPublic] = [:]
    public init() {}

    public func recoveryKey(of account: String) -> RecoveryPublic? { recoveryKeys[account] }
    public func rememberRecoveryKey(_ key: RecoveryPublic, of account: String) { recoveryKeys[account] = key }
    public func forgetRecoveryKeys() { recoveryKeys = [:] }
}
