import Foundation
import MeroKit

/// Constants shared with the web app and the contract.
public enum VoteConstants {
    /// The registry package and invitation-link slug (`APP_SLUG` on the web).
    public static let packageName = "com.calimero.mero-vote"
    /// How often an open screen is re-read when the node cannot stream events.
    public static let pollInterval: Duration = .seconds(10)
    /// The contract's limits.
    public static let maxOptions = 16
    public static let maxTitle = 200
    public static let maxDescription = 4000
    public static let maxOption = 200
    public static let maxName = 64
    /// Proof branches one ballot may carry: `2·options + maxChoices − minChoices + 1`.
    public static let maxBallotBranches = 38
}

extension VoteClient {
    /// The vote client for one context, over the account's node session.
    public static func make(contract: any InstanceContract, contextId: String) -> VoteClient {
        VoteClient(contract: contract.bound(to: contextId))
    }
}

/// A voting group: one context running the contract, in a workspace (organization).
public struct GroupRef: Hashable, Sendable {
    public let namespaceId: String
    public let workspaceName: String
    public let contextId: String

    public init(namespaceId: String, workspaceName: String, contextId: String) {
        self.namespaceId = namespaceId
        self.workspaceName = workspaceName
        self.contextId = contextId
    }
}

/// A poll opened from a group.
public struct PollRoute: Hashable, Sendable {
    public let group: GroupRef
    public let pollId: String

    public init(group: GroupRef, pollId: String) {
        self.group = group
        self.pollId = pollId
    }
}

/// Where a screen's first load stands.
public enum LoadPhase: Equatable, Sendable {
    case loading
    case loaded
    case failed(String)
}

/// An error already in words to show.
public enum VoteModelError: Error, LocalizedError, Equatable {
    case message(String)

    public var errorDescription: String? {
        switch self {
        case .message(let text): return text
        }
    }
}

/// A failure, in words a person can act on.
public enum VoteErrorText {
    public static func describe(_ error: Error) -> String {
        if let model = error as? VoteModelError, case .message(let text) = model { return text }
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
            return "\(release) is waiting for your approval. Open Account, then Approvals."
        }
        if error is ConsentStale { return "That approval was already decided or has expired. Refresh and try again." }
        if error is NotFound { return "This voting group isn't on your cluster, or you're no longer a member." }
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
            return "The voting group answered in a shape this app doesn't understand. Update the app and try again."
        }
        let text = (error as? LocalizedError)?.errorDescription ?? "\(error)"
        return text.isEmpty ? "Something went wrong. Try again." : text
    }

    /// The contract's refusals (`APP_ERROR {code, fields}`, codes from its ABI).
    public static func describe(app: AppError) -> String {
        let detail = app.fields["message"]?.stringValue?.nilIfEmpty
        func with(_ lead: String) -> String { detail.map { "\(lead) \(sentence($0))" } ?? lead }
        switch app.appCode {
        case "Forbidden": return with("You can't do that in this voting group.")
        case "Phase": return with("The poll has moved on to another step.")
        case "Invalid": return detail.map(sentence) ?? "The voting group refused that request."
        case "Crypto": return with("A proof didn't check out.")
        case "NotFound": return "That poll isn't in this voting group."
        case "BadArgs": return "This app is out of step with the voting group. Update the app and try again."
        default:
            return detail.map(sentence) ?? (app.message.isEmpty ? "The voting group refused that (\(app.appCode))." : app.message)
        }
    }

    /// `text` with a capital first letter and a full stop.
    static func sentence(_ text: String) -> String {
        guard let first = text.first else { return text }
        let capped = first.uppercased() + text.dropFirst()
        return capped.hasSuffix(".") || capped.hasSuffix("!") || capped.hasSuffix("?") ? capped : capped + "."
    }
}

/// Words and small numbers shared by the screens (Kotlin `VoteFormat`).
public enum VoteFormat {
    public static func phaseLabel(_ phase: Phase) -> String {
        switch phase {
        case .keyCeremony: return "Key ceremony"
        case .voting: return "Voting"
        case .closing: return "Closing"
        case .closed: return "Closed"
        }
    }

    /// The four steps a poll moves through, as the progress strip labels them.
    public static let steps: [(Phase, String)] = [
        (.keyCeremony, "Key ceremony"), (.voting, "Voting"), (.closing, "Closing"), (.closed, "Tally"),
    ]

    public static func stepIndex(_ phase: Phase) -> Int {
        steps.firstIndex { $0.0 == phase } ?? 0
    }

    /// "Pick exactly one." and the like, from the poll's bounds.
    public static func ruleText(min: UInt32, max: UInt32) -> String {
        if min == 1 && max == 1 { return "Pick exactly one." }
        if min == 0 { return "Pick up to \(max)." }
        return "Pick between \(min) and \(max)."
    }

    public static func isSingleChoice(_ def: PollDefinition) -> Bool { def.minChoices == 1 && def.maxChoices == 1 }

    /// `abcdef…1234`, as the web shortens ids.
    public static func short(_ id: String) -> String {
        id.count > 11 ? "\(id.prefix(6))…\(id.suffix(4))" : id
    }

    public static func initial(_ name: String) -> String {
        name.trimmingCharacters(in: .whitespaces).first.map { String($0).uppercased() } ?? "?"
    }

    public static func count(_ n: Int, _ one: String, _ many: String) -> String {
        "\(n) \(n == 1 ? one : many)"
    }

    /// A stable avatar tone index for a seed.
    public static func tone(_ seed: String, tones: Int = 6) -> Int {
        var h: UInt32 = 2_166_136_261
        for b in seed.utf8 {
            h ^= UInt32(b)
            h = h &* 16_777_619
        }
        return Int(h % UInt32(tones))
    }

    /// A planned close (milliseconds since the epoch), in the device's words.
    public static func date(ms: UInt64) -> String {
        let date = Date(timeIntervalSince1970: TimeInterval(ms) / 1000)
        let f = DateFormatter()
        f.dateStyle = .medium
        f.timeStyle = .short
        return f.string(from: date)
    }

    /// A share of the counted ballots, rounded (approval polls can sum past 100%).
    public static func percent(_ count: UInt64, of total: UInt64) -> Int {
        total == 0 ? 0 : Int((100 * Double(count) / Double(total)).rounded())
    }
}

extension String {
    var nilIfEmpty: String? {
        let trimmed = trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}
