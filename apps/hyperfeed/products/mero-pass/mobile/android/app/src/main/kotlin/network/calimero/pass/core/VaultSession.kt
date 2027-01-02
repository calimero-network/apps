package network.calimero.pass.core

import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json

/**
 * One vault, opened with this device's key: the native twin of the web's
 * `packages/mero-pass/src/vaultSession.ts` (and of the Swift actor `VaultSession`), with the same
 * rules. Registering this device, opening the vault keys wrapped to it, bootstrapping a key for a
 * new vault, handing keys on to entitled devices, approving or denying devices, rotating,
 * recovery keys, and sealing or opening every field.
 *
 * Like the Swift actor, calls may interleave at suspension points; the only shared mutable state
 * is the [Keyring] (synchronized) and the volatile [info] / [state], each written whole.
 */
class VaultSession(
    val api: VaultAPI,
    private val device: DeviceKeyPair,
    val fingerprint: String,
    private val label: String,
    val kind: DeviceKind = DeviceKind.BROWSER,
) {
    val keyring = Keyring()

    @Volatile var info: VaultInfoRecord? = null
        private set

    @Volatile var state: SessionState = SessionState.WAITING
        private set

    private val isAgent: Boolean get() = kind == DeviceKind.AGENT
    private val current: VaultKey? get() = info?.let { keyring.get(it.currentKey) }

    val canWrite: Boolean
        get() = state == SessionState.READY && (info?.myRole == Role.ADMIN || info?.myRole == Role.EDITOR)

    val isAdmin: Boolean get() = info?.myRole == Role.ADMIN

    /** Register this device, open every key wrapped to it, and bootstrap a key for a new vault this account administers. */
    suspend fun open(): SessionState {
        api.registerDevice(fingerprint, Bytes.b64(device.publicRaw), label, kind)
        refreshKeys()
        val i = info
        if (i != null && i.currentKey.isEmpty() && isAdmin && !isAgent) bootstrap()
        return state
    }

    /** Re-read the vault info and pull in any wraps that arrived since. */
    suspend fun refreshKeys(): SessionState {
        val i = api.vaultInfo()
        info = i
        for (wrap in api.keyWrapsFor(fingerprint)) {
            if (keyring.has(wrap.keyId)) continue
            PassCrypto.unwrapVaultKey(wrap.envelope, wrap.keyId, device)?.let { keyring.add(it) }
        }
        state =
            when {
                i.currentKey.isEmpty() -> SessionState.UNINITIALISED
                keyring.has(i.currentKey) -> SessionState.READY
                else -> SessionState.WAITING
            }
        return state
    }

    private suspend fun bootstrap() {
        val key = VaultKey.generate()
        api.addKeyWraps(listOf(ownWrap(key)))
        api.rotateKey(key.keyId, "")
        keyring.add(key)
        refreshKeys()
    }

    /** [key] wrapped to one device and approved for it, by a holder of the key. */
    private fun wrapFor(
        key: VaultKey,
        account: String,
        kind: String,
        publicRaw: ByteArray,
    ): WrapRecord {
        val fp = PassCrypto.fingerprint(publicRaw)
        return WrapRecord(key.keyId, fp, account, PassCrypto.wrapVaultKey(key, publicRaw), PassCrypto.approvalFor(key, account, kind, fp))
    }

    private fun ownWrap(key: VaultKey): WrapRecord = wrapFor(key, info?.myAccount.orEmpty(), kind.wire, device.publicRaw)

    /**
     * The device ids a holder of the current key let in. Empty while this device does not hold
     * that key itself: it has nothing to check an approval with.
     */
    private suspend fun approvedDevices(devices: List<DeviceRecord>): Set<String> {
        val key = current ?: return emptySet()
        val byId = devices.associateBy { it.id }
        return api
            .keyApprovals()
            .filter { a -> byId[deviceId(a.recipient, a.account)]?.let { PassCrypto.isApproval(key, it, a.approval) } ?: false }
            .map { deviceId(it.recipient, it.account) }
            .toSet()
    }

    private data class Classified(
        val entitled: List<DeviceRecord>,
        val awaiting: List<DeviceRecord>,
        val approved: Set<String>,
    )

    private suspend fun classify(allowed: Set<String>?): Classified {
        val (devices, members) =
            coroutineScope {
                val d = async { api.listDevices() }
                val m = async { api.listMembers() }
                d.await() to m.await()
            }
        val approved = approvedDevices(devices)
        val (entitled, awaiting) = classifyDevices(devices, members, approved, allowed)
        return Classified(entitled, awaiting, approved)
    }

    /** Wraps of [key] to each of [devices] whose registered key is a real one; the rest go without. */
    private fun wrapsFor(
        key: VaultKey,
        devices: List<DeviceRecord>,
    ): List<WrapRecord> =
        devices.mapNotNull { d ->
            val publicRaw = PassCrypto.publicKeyOf(d) ?: return@mapNotNull null
            runCatching { wrapFor(key, d.account, d.kind, publicRaw) }.getOrNull()
        }

    /** Give the current key to every entitled device that lacks it: each account's first browser. */
    private suspend fun wrapToEntitled(
        key: VaultKey,
        allowed: Set<String>?,
    ): Int {
        val classified = classify(allowed)
        val wraps = wrapsFor(key, classified.entitled.filter { it.id !in classified.approved })
        return if (wraps.isEmpty()) 0 else api.addKeyWraps(wraps)
    }

    /**
     * The chores a key holder does whenever it opens the vault: admins finish removals (only
     * against a listing that includes themselves), change the key when that is due, seal anew what
     * an interrupted change left under an old one, and admit pending accounts with the default
     * role; everyone holding the current key hands it to entitled devices that lack it, unless it
     * is about to change.
     */
    suspend fun housekeep(allowed: Set<String>? = null): Chores {
        var admitted = 0
        var removed = 0
        if (isAgent) return Chores(0, 0, 0)
        val i = info
        if (isAdmin && i != null) {
            val me = i.myAccount
            val members = api.listMembers()
            if (allowed != null && me in allowed) {
                for (m in members) {
                    if (!m.role.holdsKey || m.account == me || m.account in allowed) continue
                    api.removeMember(m.account)
                    removed += 1
                }
            }
            if (removed > 0) refreshKeys()
            settleKey(allowed)
            val role = if (i.defaultRole == "viewer") Role.VIEWER else Role.EDITOR
            val agents = agentOnlyAccounts(api.listDevices())
            for (m in members) {
                if (m.role != Role.PENDING) continue
                if (allowed != null && m.account !in allowed) continue
                if (m.account in agents) continue
                api.setRole(m.account, role)
                admitted += 1
            }
        }
        return Chores(admitted, handOn(allowed), removed)
    }

    /** Hand the current key to the entitled devices that lack it, unless it is about to change. */
    private suspend fun handOn(allowed: Set<String>?): Int {
        val key = current ?: return 0
        return if (isAdmin || info?.rotationDue != true) wrapToEntitled(key, allowed) else 0
    }

    /** Change the key when that is due; otherwise finish a change that stopped before everything was sealed. */
    private suspend fun settleKey(allowed: Set<String>?) {
        val key = current ?: return
        if (info?.rotationDue == true) rotate(allowed) else reseal(key)
    }

    /**
     * Mint a new key, give it to every device still entitled, switch to it and re-seal every secret
     * under it. Admin only. Who is entitled is read from the approvals under the key being replaced,
     * so this device must hold it.
     */
    suspend fun rotate(
        allowed: Set<String>?,
        progress: ((Int, Int) -> Unit)? = null,
    ): Int {
        if (!isAdmin || isAgent) throw VaultSessionException("Only a vault Admin can rotate the key.")
        val from = requireKey().keyId
        val key = VaultKey.generate()
        val own = deviceId(fingerprint, info?.myAccount.orEmpty())
        val others = classify(allowed).entitled.filter { it.id != own }
        api.addKeyWraps(listOf(ownWrap(key)) + wrapsFor(key, others))
        api.rotateKey(key.keyId, from)
        keyring.add(key)
        refreshKeys()
        return reseal(key, progress)
    }

    /** Seal under [key] every secret that has a value under another one. */
    private suspend fun reseal(
        key: VaultKey,
        progress: ((Int, Int) -> Unit)? = null,
    ): Int {
        val records =
            api.listSecrets().filter { r ->
                (listOf(r.name, r.tags) + r.fields.values).any { env ->
                    val id = PassCrypto.keyIdOf(env)
                    id != null && id != key.keyId
                }
            }
        var done = 0
        for (r in records) {
            val plain = decrypt(r)
            if (plain.unreadable) continue
            val sealed = plain.fields.mapValues { (f, v) -> PassCrypto.sealField(key, r.id, f, v) }
            api.updateSecret(
                r.id,
                PassCrypto.sealField(key, r.id, NAME_FIELD, plain.name),
                PassCrypto.sealField(key, r.id, TAGS_FIELD, tagsJson(plain.tags)),
                sealed,
                true,
            )
            done += 1
            progress?.invoke(done, records.size)
        }
        return done
    }

    /** Wrap every key in the keyring, the current one first and old ones too, to one device. Returns how many were stored. */
    private suspend fun grant(
        account: String,
        kind: String,
        publicRaw: ByteArray,
    ): Int {
        val current = info?.currentKey.orEmpty()
        val wraps =
            (listOf(current) + keyring.ids.filter { it != current }).mapNotNull { id ->
                keyring.get(id)?.let { wrapFor(it, account, kind, publicRaw) }
            }
        return if (wraps.isEmpty()) 0 else api.addKeyWraps(wraps)
    }

    /** Register `next` and give it every key this device holds. */
    suspend fun handOver(
        publicRaw: ByteArray,
        nextFingerprint: String,
        label: String,
        kind: DeviceKind = DeviceKind.BROWSER,
    ): Int {
        api.registerDevice(nextFingerprint, Bytes.b64(publicRaw), label, kind)
        return grant(info?.myAccount.orEmpty(), kind.wire, publicRaw)
    }

    /**
     * Give this account's recovery key every key in this vault. With [replace], any other
     * recovery key the account registered here is then revoked (an admin's session changes the vault
     * key after that); without it, a different one already here wins.
     */
    suspend fun adoptRecoveryKey(
        recovery: RecoveryPublic,
        replace: Boolean = false,
    ): Int {
        val i = info
        if (state != SessionState.READY || i == null) return 0
        val me = i.myAccount
        val devices = api.listDevices()
        val others =
            devices.filter {
                it.kind == DeviceKind.RECOVERY.wire && it.account == me && !it.revoked && it.fingerprint != recovery.fingerprint
            }
        if (others.isNotEmpty() && !replace) return 0
        if (i.rotationDue && !isAdmin && !replace) return 0
        val listed = devices.firstOrNull { it.fingerprint == recovery.fingerprint && it.account == me }
        if (listed?.revoked == true) return 0
        if (listed != null && listed.id in approvedDevices(devices)) return 0
        val given = handOver(recovery.publicRaw, recovery.fingerprint, RECOVERY_LABEL, DeviceKind.RECOVERY)
        if (given == 0) return 0
        for (d in others) api.revokeDevice(d.fingerprint, me)
        return given
    }

    // ── Device approval ───────────────────────────────────────────────────────────────────────

    /** Whether this device waits for an approval rather than for any key holder. */
    suspend fun awaitingApproval(allowed: Set<String>? = null): Boolean =
        classify(allowed).awaiting.any { it.fingerprint == fingerprint && it.account == info?.myAccount }

    /** Devices this one could approve: its own account's, or everyone's for an admin. */
    suspend fun pendingApprovals(allowed: Set<String>? = null): List<DeviceRecord> {
        val i = info
        if (state != SessionState.READY || i == null || isAgent) return emptyList()
        val me = i.myAccount
        return classify(allowed).awaiting.filter {
            it.id != deviceId(fingerprint, me) && (isAdmin || (it.account == me && it.kind != DeviceKind.AGENT.wire))
        }
    }

    /**
     * Let a waiting device in: hand it every key this device holds. Refused when two waiting devices
     * show the same confirmation code, which then does not say which one is meant.
     */
    suspend fun approve(request: DeviceRecord): Int {
        if (state != SessionState.READY) throw VaultSessionException.NO_KEY
        if (isAgent) throw VaultSessionException("An agent cannot approve devices.")
        if (request.kind == DeviceKind.AGENT.wire && !isAdmin) throw VaultSessionException("Only a vault Admin can let an agent in.")
        val publicRaw = PassCrypto.publicKeyOf(request) ?: throw VaultSessionException("That device registered a key that cannot be used.")
        val code = PassCrypto.confirmationCode(request.fingerprint)
        val twin = classify(null).awaiting.any { it.fingerprint != request.fingerprint && PassCrypto.confirmationCode(it.fingerprint) == code }
        if (twin) throw VaultSessionException("Two waiting devices show the same code. Turn both down and ask again.")
        val given = grant(request.account, request.kind, publicRaw)
        if (given == 0) {
            throw VaultSessionException("That device was not let in. Turn the request down and ask again, or ask a vault Admin.")
        }
        return given
    }

    /** Turn a request down: an owner's revocation withdraws it, an admin's marks it revoked. */
    suspend fun deny(request: DeviceRecord) = api.revokeDevice(request.fingerprint, request.account)

    /** How many devices hold the current key. */
    suspend fun holders(): Holders {
        val devices = api.listDevices()
        val holding = approvedDevices(devices)
        var browsers = 0
        var recovery = 0
        var agents = 0
        for (d in devices) {
            if (d.revoked || d.id !in holding) continue
            when (d.kind) {
                DeviceKind.RECOVERY.wire -> recovery += 1
                DeviceKind.AGENT.wire -> agents += 1
                else -> browsers += 1
            }
        }
        return Holders(browsers, recovery, agents)
    }

    // ── Secrets ───────────────────────────────────────────────────────────────────────────────

    private fun open1(
        id: String,
        field: String,
        envelope: String,
    ): Pair<String, Boolean> =
        try {
            PassCrypto.openField(keyring, id, field, envelope) to true
        } catch (e: SealException) {
            "" to false
        }

    fun decrypt(r: SecretRecord): Secret {
        val (name, nameOk) = open1(r.id, NAME_FIELD, r.name)
        val (tagsRaw, tagsOk) = open1(r.id, TAGS_FIELD, r.tags)
        var unreadable = !nameOk || !tagsOk
        val tags =
            if (tagsRaw.isEmpty()) {
                emptyList()
            } else {
                runCatching { Json.decodeFromString(ListSerializer(String.serializer()), tagsRaw) }.getOrDefault(emptyList())
            }
        val fields = LinkedHashMap<String, String>()
        for ((f, env) in r.fields) {
            val (v, ok) = open1(r.id, f, env)
            unreadable = unreadable || !ok
            fields[f] = v
        }
        return Secret(
            id = r.id,
            kind = r.kind,
            name = if (nameOk) name else "Locked item",
            tags = tags,
            fields = fields,
            createdAt = r.createdAt,
            createdBy = r.createdBy,
            updatedAt = r.updatedAt,
            updatedBy = r.updatedBy,
            trashed = r.trashed,
            trashedAt = r.trashedAt,
            unreadable = unreadable,
        )
    }

    suspend fun list(): List<Secret> = api.listSecrets().map { decrypt(it) }

    private fun requireKey(): VaultKey = current ?: throw VaultSessionException.NO_KEY

    suspend fun add(draft: SecretDraft): String {
        val key = requireKey()
        val id = PassCrypto.newSecretId()
        val fields =
            draft.fields
                .filterValues { it.isNotEmpty() }
                .mapValues { (f, v) -> PassCrypto.sealField(key, id, f, v) }
        return api.addSecret(
            id,
            draft.kind,
            PassCrypto.sealField(key, id, NAME_FIELD, draft.name),
            PassCrypto.sealField(key, id, TAGS_FIELD, tagsJson(draft.tags)),
            fields,
        )
    }

    /** Write only what changed relative to [before], so an untouched field cannot overwrite a concurrent edit. */
    suspend fun update(
        before: Secret,
        after: SecretDraft,
    ) {
        val key = requireKey()
        val id = before.id
        val fields = LinkedHashMap<String, String>()
        for (f in before.fields.keys + after.fields.keys) {
            val next = after.fields[f].orEmpty()
            if (next == before.fields[f].orEmpty()) continue
            fields[f] = PassCrypto.sealField(key, id, f, next)
        }
        val name = if (after.name != before.name) PassCrypto.sealField(key, id, NAME_FIELD, after.name) else null
        val tags = if (after.tags != before.tags) PassCrypto.sealField(key, id, TAGS_FIELD, tagsJson(after.tags)) else null
        if (name == null && tags == null && fields.isEmpty()) return
        api.updateSecret(id, name, tags, fields, false)
    }

    suspend fun history(id: String): List<Revision> =
        api.secretHistory(id).map { r ->
            val (v, ok) = open1(id, r.field, r.previous)
            Revision(r.field, v, r.replacedAt, r.replacedBy, !ok)
        }

    companion object {
        private const val NAME_FIELD = "name"
        private const val TAGS_FIELD = "tags"

        /** `JSON.stringify(string[])`: no spaces, `/` not escaped. */
        fun tagsJson(tags: List<String>): String = Json.encodeToString(ListSerializer(String.serializer()), tags)
    }
}
