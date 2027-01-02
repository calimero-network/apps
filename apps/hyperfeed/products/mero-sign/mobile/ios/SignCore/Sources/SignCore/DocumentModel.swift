import Foundation
import MeroKit

/// Someone whose signature a document waits for, or who signed it.
public struct SignerRow: Identifiable, Equatable, Sendable {
    public let account: String
    public let name: String?
    public let isMe: Bool
    /// Milliseconds since the epoch, when they signed.
    public let signedAt: UInt64?
    /// Whether the document waited on them when it was uploaded.
    public let required: Bool

    public var id: String { account }
    public var displayName: String { name ?? SignIds.short(account) }
}

/// Where signing stands, step by step: consent, pick a signature, place it, send.
public enum SigningStep: Equatable, Sendable {
    case idle
    /// Asking the contract who you are and whether you consented.
    case checking
    /// You have not consented to sign this document electronically yet.
    case consent
    /// Draw a signature or pick a saved one.
    case choose
    /// Put it on the page.
    case placing
    /// Stamping, uploading and recording.
    case submitting
    case done
}

/// One document: who signs it, its PDF, and signing it.
///
/// Signing does what the web's viewer does, in order (`PDFViewer`,
/// `ConsentModal`, `DocumentService.signDocument`):
///
/// 1. `whoami` for your ACCOUNT, then `hasConsented(account, document)`.
/// 2. If not, the consent disclosure; accepting calls `setConsent(document)`
///    (no user argument: the contract records it for the caller).
/// 3. Draw a signature, or pick one from the library in the private context.
/// 4. Place it on a page.
/// 5. Send the PNG to the agreement's instance (`addFile`), and
///    `signDocument(document, hash, marks)` records where it is on the file
///    whose SHA-256 is `hash`.
/// 6. `markParticipantSigned(document)`.
///
/// The agreement keeps the file as it was uploaded; ``pdf`` is that file with
/// everyone's signatures drawn on it.
@MainActor
public final class DocumentModel: ObservableObject {
    @Published public private(set) var entry: DocumentEntry?
    @Published public private(set) var signers: [SignerRow] = []
    @Published public private(set) var phase: LoadPhase = .loading

    /// The document as shown and shared: the uploaded file with the signatures on it.
    @Published public private(set) var pdf: Data?
    @Published public private(set) var pdfError: String?
    @Published public private(set) var integrityWarning: String?
    @Published public private(set) var isLoadingPDF = false

    @Published public private(set) var step: SigningStep = .idle
    @Published public private(set) var savedSignatures: [SavedSignature] = []
    @Published public private(set) var libraryLoading = false
    /// The PNG chosen in step 3, and whether it was drawn just now.
    @Published public private(set) var chosenSignature: Data?
    @Published public private(set) var chosenIsNew = false
    @Published public var error: String?

    public let directory: AgreementDirectory
    public let names: NameDirectory
    public let agreement: AgreementRef
    public let documentId: String
    private let stamper: any PDFStamping

    /// What ``pdf`` shows: the file's hash, and who signed it.
    private struct Shown: Equatable {
        let hash: String
        let signers: [String]
    }
    private var shown: Shown?
    /// The uploaded file is the one the agreement recorded, so it can be signed.
    private var intact = false

    public init(
        directory: AgreementDirectory, names: NameDirectory, agreement: AgreementRef, documentId: String,
        stamper: any PDFStamping = PDFStamper(), initial: DocumentEntry? = nil
    ) {
        self.directory = directory
        self.names = names
        self.agreement = agreement
        self.documentId = documentId
        self.stamper = stamper
        self.entry = initial
    }

    private var client: SignClient { directory.client(agreement.contextId) }
    private var admin: any SignAdmin { directory.store.admin }

    // MARK: Loading

    public func load() async {
        if entry == nil { phase = .loading }
        do {
            let snapshot = try await directory.snapshot(agreement)
            guard let found = snapshot.documents.first(where: { $0.document.id == documentId }) else {
                phase = .failed("This document isn't in the agreement any more.")
                return
            }
            var signatures = entry?.signatures ?? []
            do { signatures = try await client.getDocumentSignatures(documentId: documentId) } catch {
                self.error = SignErrorText.describe(error)
            }
            let read = DocumentEntry(
                agreement: found.agreement, document: found.document, signatures: signatures, me: found.me,
                myLevel: found.myLevel)
            entry = read
            phase = .loaded
            await loadSigners(read)
        } catch {
            phase = entry == nil ? .failed(SignErrorText.describe(error)) : .loaded
            if entry != nil { self.error = SignErrorText.describe(error) }
        }
    }

    private func loadSigners(_ entry: DocumentEntry) async {
        var accounts: [String] = entry.document.requiredSigners.map { ContractBytes.text($0).hex }
        for signature in entry.signatures where !accounts.contains(where: { SignIds.same(ContractBytes.text(signature.signer), $0) }) {
            accounts.append(SignIds.hex(ContractBytes.text(signature.signer)))
        }
        var rows: [SignerRow] = []
        for account in accounts {
            let signed = entry.signatures.first { SignIds.same(ContractBytes.text($0.signer), account) }
            rows.append(
                SignerRow(
                    account: account, name: await names.name(of: account, in: agreement.namespaceId),
                    isMe: SignIds.same(account, entry.me), signedAt: signed?.signedAt,
                    required: entry.document.requiredSigners.contains { SignIds.same(ContractBytes.text($0), account) }))
        }
        signers = rows
    }

    /// The uploaded file, read through the agreement's instance and checked
    /// against the hash recorded for it, with the signatures on it.
    public func loadPDF(force: Bool = false) async {
        guard let entry else { return }
        let wanted = Shown(hash: entry.document.hash, signers: entry.signatures.map(\.signer))
        if !force, pdf != nil, shown == wanted { return }
        isLoadingPDF = true
        pdfError = nil
        defer { isLoadingPDF = false }
        let blobId = SignIds.blobHex(ContractBytes.text(entry.document.pdfBlobId))
        guard !blobId.isEmpty else {
            pdfError = "This document has no readable file recorded against it."
            return
        }
        do {
            let original = try await admin.getBlob(blobId, contextId: agreement.contextId)
            let mismatch = DocumentHash.integrityWarning(bytes: original, recordedHash: entry.document.hash)
            let (signed, missing) = await withSignatures(original, entry.signatures)
            intact = mismatch == nil
            integrityWarning = mismatch ?? missing
            pdf = signed
            shown = wanted
        } catch {
            pdfError = SignErrorText.describe(error)
        }
    }

    /// `original` with each signature's marks drawn on it, and whose could not be.
    private func withSignatures(_ original: Data, _ signatures: [DocumentSignature]) async -> (Data, String?) {
        var pdf = original
        var missing: [String] = []
        for signature in signatures {
            do {
                for mark in signature.marks {
                    let png = try await admin.getBlob(mark.image, contextId: agreement.contextId)
                    pdf = try stamper.stamp(pdf: pdf, signaturePNG: png, at: SignaturePlacement(mark: mark))
                }
            } catch {
                let account = SignIds.hex(ContractBytes.text(signature.signer))
                missing.append(await names.name(of: account, in: agreement.namespaceId) ?? SignIds.short(account))
            }
        }
        guard !missing.isEmpty else { return (pdf, nil) }
        return (pdf, "The signature of \(missing.joined(separator: " and ")) could not be drawn on this copy.")
    }

    // MARK: Signing

    /// Step 1: who you are, and whether you consented to this document.
    public func beginSigning() async {
        guard let entry, entry.canSign else { return }
        error = nil
        step = .checking
        do {
            let me = SignIds.hex(ContractBytes.text(try await client.whoami()))
            let consented = try await client.hasConsented(userIdStr: me, documentId: documentId)
            step = consented ? .choose : .consent
            if consented { await loadLibrary() }
        } catch {
            step = .idle
            self.error = SignErrorText.describe(error)
        }
    }

    /// Step 2: record your consent (`set_consent`), then go on to choose.
    public func giveConsent() async {
        error = nil
        do {
            try await client.setConsent(documentId: documentId)
            step = .choose
            await loadLibrary()
        } catch {
            self.error = SignErrorText.describe(error)
        }
    }

    /// The saved signatures, for step 3.
    public func loadLibrary() async {
        libraryLoading = true
        defer { libraryLoading = false }
        savedSignatures = (try? await directory.store.signatures()) ?? []
    }

    /// Step 3: a signature, drawn now (`isNew`) or from the library.
    public func choose(png: Data, isNew: Bool) {
        chosenSignature = png
        chosenIsNew = isNew
        step = .placing
    }

    /// Back from placing to choosing.
    public func backToChoose() {
        step = .choose
    }

    public func cancelSigning() {
        step = .idle
        chosenSignature = nil
        chosenIsNew = false
    }

    /// Steps 4–6. `saveToLibrary` also keeps a newly drawn signature in your
    /// private library, after the document is signed.
    public func submit(placement: SignaturePlacement, saveToLibrary: Bool) async {
        guard let entry, let png = chosenSignature else { return }
        guard pdf != nil, shown?.hash == entry.document.hash else {
            error = "The document is still loading. Try again in a moment."
            return
        }
        guard intact else {
            error = integrityWarning
            return
        }
        error = nil
        step = .submitting
        do {
            let image = SignIds.blobHex(
                try await admin.uploadBlob(png, contentType: "image/png", contextId: agreement.contextId))
            guard !image.isEmpty else {
                throw SignModelError.message("Your cluster returned a file id this app can't use.")
            }
            try await client.signDocument(
                documentId: documentId, hash: entry.document.hash, marks: [placement.mark(image: image)])
            try await client.markParticipantSigned(documentId: documentId)
            if saveToLibrary, chosenIsNew {
                let name = "Signature \(savedSignatures.count + 1)"
                _ = try? await directory.store.saveSignature(png: png, name: name)
            }
            chosenSignature = nil
            step = .done
            await load()
            await loadPDF(force: true)
        } catch {
            if SignErrorText.isConflict(error) {
                // It takes no more signatures, or has yours: shown as it is now.
                step = .idle
                await load()
                await loadPDF(force: true)
            } else {
                step = .placing
            }
            self.error = SignErrorText.describe(error)
        }
    }

    public func finish() {
        step = .idle
        chosenIsNew = false
    }
}
