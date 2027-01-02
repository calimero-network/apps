package network.calimero.sign.core

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import network.calimero.sign.generated.ContractBytes
import network.calimero.sign.generated.DocumentSignature

/** Someone whose signature a document waits for, or who signed it. (Swift `SignerRow`.) */
data class SignerRow(
    val account: String,
    val name: String?,
    val isMe: Boolean,
    /** Milliseconds since the epoch, when they signed. */
    val signedAt: ULong?,
    val required: Boolean,
) {
    val displayName: String get() = name ?: SignIds.short(account)
}

/** Where signing stands: consent, pick a signature, place it, send. (Swift `SigningStep`.) */
enum class SigningStep { IDLE, CHECKING, CONSENT, CHOOSE, PLACING, SUBMITTING, DONE }

/**
 * One document: who signs it, its PDF, and signing it, in the web viewer's order — `whoami`,
 * `hasConsented`, `setConsent`, choose, place, send the signature's PNG to the agreement's instance,
 * `signDocument(document, hash, marks)`, `markParticipantSigned`. The agreement keeps the file as it
 * was uploaded; [pdf] is that file with everyone's signatures drawn on it.
 * (Swift `DocumentModel`.)
 */
class DocumentModel(
    val directory: AgreementDirectory,
    val names: NameDirectory,
    val agreement: AgreementRef,
    val documentId: String,
    private val stamper: PdfStamping,
    initial: DocumentEntry? = null,
) {
    private val _entry = MutableStateFlow(initial)
    val entry: StateFlow<DocumentEntry?> = _entry.asStateFlow()
    private val _signers = MutableStateFlow<List<SignerRow>>(emptyList())
    val signers: StateFlow<List<SignerRow>> = _signers.asStateFlow()
    private val _phase = MutableStateFlow<LoadPhase>(LoadPhase.Loading)
    val phase: StateFlow<LoadPhase> = _phase.asStateFlow()

    /** The document as shown and shared: the uploaded file with the signatures on it. */
    private val _pdf = MutableStateFlow<ByteArray?>(null)
    val pdf: StateFlow<ByteArray?> = _pdf.asStateFlow()

    /** What [pdf] shows: the file's hash, and who signed it. */
    private var shown: Pair<String, List<String>>? = null

    /** The uploaded file is the one the agreement recorded, so it can be signed. */
    private var intact = false
    private val _pdfError = MutableStateFlow<String?>(null)
    val pdfError: StateFlow<String?> = _pdfError.asStateFlow()
    private val _integrityWarning = MutableStateFlow<String?>(null)
    val integrityWarning: StateFlow<String?> = _integrityWarning.asStateFlow()

    private val _step = MutableStateFlow(SigningStep.IDLE)
    val step: StateFlow<SigningStep> = _step.asStateFlow()
    private val _savedSignatures = MutableStateFlow<List<SavedSignature>>(emptyList())
    val savedSignatures: StateFlow<List<SavedSignature>> = _savedSignatures.asStateFlow()
    private val _libraryLoading = MutableStateFlow(false)
    val libraryLoading: StateFlow<Boolean> = _libraryLoading.asStateFlow()
    private val _chosenSignature = MutableStateFlow<ByteArray?>(null)
    val chosenSignature: StateFlow<ByteArray?> = _chosenSignature.asStateFlow()
    private val _chosenIsNew = MutableStateFlow(false)
    val chosenIsNew: StateFlow<Boolean> = _chosenIsNew.asStateFlow()
    val error = MutableStateFlow<String?>(null)

    private val client get() = directory.client(agreement.contextId)
    private val admin get() = directory.store.admin

    suspend fun load() {
        if (_entry.value == null) _phase.value = LoadPhase.Loading
        attempt { directory.snapshot(agreement) }
            .onSuccess { snapshot ->
                val found = snapshot.documents.firstOrNull { it.document.id == documentId }
                if (found == null) {
                    _phase.value = LoadPhase.Failed("This document isn't in the agreement any more.")
                    return
                }
                val signatures = attempt { client.getDocumentSignatures(documentId) }
                signatures.onFailure { error.value = SignErrorText.describe(it) }
                val entry = found.copy(signatures = signatures.getOrDefault(_entry.value?.signatures.orEmpty()))
                _entry.value = entry
                _phase.value = LoadPhase.Loaded
                loadSigners(entry)
            }.onFailure {
                if (_entry.value == null) {
                    _phase.value = LoadPhase.Failed(SignErrorText.describe(it))
                } else {
                    _phase.value = LoadPhase.Loaded
                    error.value = SignErrorText.describe(it)
                }
            }
    }

    private suspend fun loadSigners(entry: DocumentEntry) {
        val accounts =
            entry.document.requiredSigners
                .map { ContractBytes.Text(it).hex }
                .toMutableList()
        entry.signatures.forEach { s -> if (accounts.none { SignIds.same(ContractBytes.Text(s.signer), it) }) accounts += SignIds.hex(ContractBytes.Text(s.signer)) }
        _signers.value =
            accounts.map { account ->
                SignerRow(
                    account = account,
                    name = names.name(account, agreement.namespaceId),
                    isMe = SignIds.same(account, entry.me),
                    signedAt = entry.signatures.firstOrNull { SignIds.same(ContractBytes.Text(it.signer), account) }?.signedAt,
                    required = entry.document.requiredSigners.any { SignIds.same(ContractBytes.Text(it), account) },
                )
            }
    }

    /** The uploaded file, read through the agreement's instance and checked against its hash, with the signatures on it. */
    suspend fun loadPdf(force: Boolean = false) {
        val entry = _entry.value ?: return
        val wanted = entry.document.hash to entry.signatures.map { it.signer }
        if (!force && _pdf.value != null && shown == wanted) return
        _pdfError.value = null
        val blobId = SignIds.blobHex(ContractBytes.Text(entry.document.pdfBlobId))
        if (blobId.isEmpty()) {
            _pdfError.value = "This document has no readable file recorded against it."
            return
        }
        attempt { admin.getBlob(blobId, agreement.contextId) }
            .onSuccess { original ->
                val mismatch = DocumentHash.integrityWarning(original, entry.document.hash)
                val (signed, missing) = withSignatures(original, entry.signatures)
                intact = mismatch == null
                _integrityWarning.value = mismatch ?: missing
                _pdf.value = signed
                shown = wanted
            }.onFailure { _pdfError.value = SignErrorText.describe(it) }
    }

    /** [original] with each of [signatures]' marks drawn on it, and whose could not be. */
    private suspend fun withSignatures(
        original: ByteArray,
        signatures: List<DocumentSignature>,
    ): Pair<ByteArray, String?> {
        var pdf = original
        val missing = mutableListOf<String>()
        for (signature in signatures) {
            attempt {
                for (mark in signature.marks) {
                    pdf = stamper.stamp(pdf, admin.getBlob(mark.image, agreement.contextId), SignaturePlacement.of(mark))
                }
            }.onFailure {
                val account = SignIds.hex(ContractBytes.Text(signature.signer))
                missing += names.name(account, agreement.namespaceId) ?: SignIds.short(account)
            }
        }
        if (missing.isEmpty()) return pdf to null
        return pdf to "The signature of ${missing.joinToString(" and ")} could not be drawn on this copy."
    }

    /** Step 1: who you are, and whether you consented to this document. */
    suspend fun beginSigning() {
        val entry = _entry.value ?: return
        if (!entry.canSign) return
        error.value = null
        _step.value = SigningStep.CHECKING
        attempt {
            val me = SignIds.hex(ContractBytes.Text(client.whoami()))
            client.hasConsented(me, documentId)
        }.onSuccess { consented ->
            _step.value = if (consented) SigningStep.CHOOSE else SigningStep.CONSENT
            if (consented) loadLibrary()
        }.onFailure {
            _step.value = SigningStep.IDLE
            error.value = SignErrorText.describe(it)
        }
    }

    /** Step 2: record your consent (`set_consent`), then choose. */
    suspend fun giveConsent() {
        error.value = null
        attempt { client.setConsent(documentId) }
            .onSuccess {
                _step.value = SigningStep.CHOOSE
                loadLibrary()
            }.onFailure { error.value = SignErrorText.describe(it) }
    }

    suspend fun loadLibrary() {
        _libraryLoading.value = true
        _savedSignatures.value = attempt { directory.store.signatures() }.getOrDefault(emptyList())
        _libraryLoading.value = false
    }

    /** Step 3: a signature, drawn now ([isNew]) or from the library. */
    fun choose(
        png: ByteArray,
        isNew: Boolean,
    ) {
        _chosenSignature.value = png
        _chosenIsNew.value = isNew
        _step.value = SigningStep.PLACING
    }

    fun backToChoose() {
        _step.value = SigningStep.CHOOSE
    }

    fun cancelSigning() {
        _step.value = SigningStep.IDLE
        _chosenSignature.value = null
        _chosenIsNew.value = false
    }

    /**
     * Steps 4–6: the PNG goes to the agreement, and `signDocument` records where it is on the file
     * whose hash is the one shown. [saveToLibrary] also keeps a newly drawn signature, after the
     * document is signed.
     */
    suspend fun submit(
        placement: SignaturePlacement,
        saveToLibrary: Boolean,
    ) {
        val entry = _entry.value ?: return
        val png = _chosenSignature.value ?: return
        if (_pdf.value == null || shown?.first != entry.document.hash) {
            error.value = "The document is still loading. Try again in a moment."
            return
        }
        if (!intact) {
            error.value = _integrityWarning.value
            return
        }
        error.value = null
        _step.value = SigningStep.SUBMITTING
        attempt {
            val image = SignIds.blobHex(admin.uploadBlob(png, "image/png", agreement.contextId))
            if (image.isEmpty()) throw SignModelException("Your cluster returned a file id this app can't use.")
            client.signDocument(documentId, entry.document.hash, listOf(placement.mark(image)))
            client.markParticipantSigned(documentId)
            if (saveToLibrary && _chosenIsNew.value) {
                attempt { directory.store.saveSignature(png, "Signature ${_savedSignatures.value.size + 1}") }
            }
        }.onSuccess {
            _chosenSignature.value = null
            _step.value = SigningStep.DONE
            load()
            loadPdf(force = true)
        }.onFailure {
            if (SignErrorText.isConflict(it)) {
                // It takes no more signatures, or has yours: shown as it is now.
                _step.value = SigningStep.IDLE
                load()
                loadPdf(force = true)
            } else {
                _step.value = SigningStep.PLACING
            }
            error.value = SignErrorText.describe(it)
        }
    }

    fun finish() {
        _step.value = SigningStep.IDLE
        _chosenIsNew.value = false
    }
}
