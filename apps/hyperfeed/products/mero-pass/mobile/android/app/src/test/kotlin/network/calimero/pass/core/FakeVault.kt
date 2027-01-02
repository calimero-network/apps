package network.calimero.pass.core

/**
 * A shared in-memory vault, and one [VaultAPI] handle per account: the web's `FakeVault` from
 * `vaultSession.test.ts`, with the contract's rules (roles, one device row per account and
 * fingerprint, wraps that land only on a role holder's unrevoked device, what a non-admin may wrap,
 * `rotationDue` after a revocation, field-level updates). iOS `FakeVault.swift` is the same.
 */
class FakeVault(
    creator: String,
) {
    data class StoredWrap(
        val wrap: WrapRecord,
        val by: String,
    )

    data class HistoryEntry(
        val id: String,
        val field: String,
        val previous: String,
    )

    var name = "Team vault"
    var currentKey = ""
    var defaultRole = "editor"
    val roles = LinkedHashMap<String, Role>()

    /** By [DeviceRecord.id]. */
    val devices = LinkedHashMap<String, DeviceRecord>()
    val hadKey = mutableSetOf<String>()
    var rotationDue = false
    val wraps = LinkedHashMap<String, StoredWrap>()
    val secrets = LinkedHashMap<String, SecretRecord>()
    val history = mutableListOf<HistoryEntry>()
    val audit = mutableListOf<AuditRecord>()

    init {
        roles[creator] = Role.ADMIN
    }

    fun api(account: String): VaultScreenAPI = Handle(this, account)

    /** A device by who registered it. */
    fun device(
        fingerprint: String,
        account: String,
    ): DeviceRecord? = devices[deviceId(fingerprint, account)]

    /** The fingerprints given the current key. */
    fun holding(): List<String> =
        wraps.values
            .filter { it.wrap.keyId == currentKey }
            .map { it.wrap.recipient }
            .sorted()

    private fun wrapsTo(id: String) = wraps.filterValues { deviceId(it.wrap.recipient, it.wrap.account) == id }

    private fun forget(id: String) {
        wrapsTo(id).keys.forEach { wraps.remove(it) }
        devices.remove(id)
    }

    private fun revoke(id: String) {
        devices[id] = devices.getValue(id).copy(revoked = true)
        if (wrapsTo(id).isNotEmpty()) rotationDue = true
    }

    class Denied(
        message: String,
    ) : Exception(message)

    private class Handle(
        val vault: FakeVault,
        val account: String,
    ) : VaultScreenAPI {
        private fun role(): Role = vault.roles[account] ?: Role.PENDING

        private fun mustWrite() {
            if (role() != Role.ADMIN && role() != Role.EDITOR) throw Denied("view-only")
        }

        override suspend fun vaultInfo(): VaultInfoRecord =
            synchronized(vault) { VaultInfoRecord(vault.name, vault.currentKey, vault.defaultRole, account, role(), vault.rotationDue) }

        override suspend fun registerDevice(
            fingerprint: String,
            publicKey: String,
            label: String,
            kind: DeviceKind,
        ) {
            synchronized(vault) {
                val id = deviceId(fingerprint, account)
                if (vault.devices[id]?.revoked == true) throw Denied("this device was revoked")
                vault.devices.putIfAbsent(id, DeviceRecord(fingerprint, publicKey, label, kind.wire, account, vault.devices.size.toULong()))
            }
        }

        override suspend fun revokeDevice(
            fingerprint: String,
            account: String,
        ) {
            synchronized(vault) {
                val d = vault.device(fingerprint, account)?.takeIf { !it.revoked } ?: throw Denied("no such device")
                val own = account == this.account
                if (!own && role() != Role.ADMIN) throw Denied("owner or admin only")
                if (own && vault.wrapsTo(d.id).isEmpty()) vault.forget(d.id) else vault.revoke(d.id)
            }
        }

        override suspend fun listDevices(): List<DeviceRecord> = synchronized(vault) { vault.devices.values.toList() }

        override suspend fun listMembers(): List<MemberRecord> =
            synchronized(vault) {
                val out = vault.roles.map { MemberRecord(it.key, it.value, 0) }.toMutableList()
                for (d in vault.devices.values) {
                    if (out.none { it.account == d.account }) out += MemberRecord(d.account, Role.PENDING, 0)
                }
                out.map { it.copy(hadKey = it.account in vault.hadKey) }
            }

        override suspend fun keyWrapsFor(recipient: String): List<OwnWrapRecord> =
            synchronized(vault) {
                val d = vault.device(recipient, account)
                if (d == null || d.revoked) return emptyList()
                vault.wrapsTo(d.id).values.map { OwnWrapRecord(it.wrap.keyId, it.wrap.envelope) }
            }

        override suspend fun keyApprovals(): List<ApprovalRecord> =
            synchronized(vault) {
                vault.wraps.values
                    .filter { it.wrap.keyId == vault.currentKey }
                    .map { ApprovalRecord(it.wrap.recipient, it.wrap.account, it.wrap.approval) }
            }

        private fun lands(
            w: WrapRecord,
            admin: Boolean,
        ): Boolean {
            val d = vault.device(w.recipient, w.account) ?: return false
            return when {
                d.revoked || vault.roles[d.account]?.holdsKey != true -> false
                admin -> true
                else -> d.kind != DeviceKind.AGENT.wire && (w.keyId == vault.currentKey || w.account == account)
            }
        }

        override suspend fun addKeyWraps(wraps: List<WrapRecord>): Int =
            synchronized(vault) {
                if (!role().holdsKey) throw Denied("only a member with a role")
                val admin = role() == Role.ADMIN
                if (vault.rotationDue && !admin) throw Denied("the key is to change")
                wraps.count { w ->
                    val slot = listOf(w.recipient, w.account, w.keyId, account).joinToString(":")
                    if (!lands(w, admin) || slot in vault.wraps) return@count false
                    vault.wraps[slot] = StoredWrap(w, account)
                    if (vault.device(w.recipient, w.account)?.kind == DeviceKind.BROWSER.wire) vault.hadKey += w.account
                    true
                }
            }

        override suspend fun rotateKey(
            keyId: String,
            from: String,
        ) {
            synchronized(vault) {
                if (role() != Role.ADMIN) throw Denied("admin only")
                if (from != vault.currentKey) throw Denied("changed just now")
                vault.currentKey = keyId
                vault.rotationDue = false
            }
        }

        override suspend fun setRole(
            account: String,
            role: Role,
        ) {
            synchronized(vault) {
                if (role() != Role.ADMIN) throw Denied("admin only")
                vault.roles[account] = role
            }
        }

        override suspend fun removeMember(account: String) {
            synchronized(vault) {
                if (role() != Role.ADMIN) throw Denied("admin only")
                vault.roles[account] = Role.REMOVED
                for (d in vault.devices.values.toList()) if (d.account == account && !d.revoked) vault.revoke(d.id)
            }
        }

        override suspend fun listSecrets(): List<SecretRecord> = synchronized(vault) { vault.secrets.values.toList() }

        override suspend fun addSecret(
            id: String,
            kind: String,
            name: String,
            tags: String,
            fields: Map<String, String>,
        ): String =
            synchronized(vault) {
                mustWrite()
                vault.secrets[id] = SecretRecord(id, kind, name, tags, fields, 1u, account, 1u, account)
                id
            }

        override suspend fun updateSecret(
            id: String,
            name: String?,
            tags: String?,
            fields: Map<String, String>,
            rekey: Boolean,
        ) {
            synchronized(vault) {
                mustWrite()
                if (rekey && role() != Role.ADMIN) throw Denied("admin only")
                var s = vault.secrets[id] ?: throw Denied("secret not found")

                fun note(
                    field: String,
                    previous: String,
                ) {
                    if (!rekey && previous.isNotEmpty()) vault.history += HistoryEntry(id, field, previous)
                }
                if (name != null) {
                    note("name", s.name)
                    s = s.copy(name = name)
                }
                if (tags != null) {
                    note("tags", s.tags)
                    s = s.copy(tags = tags)
                }
                val next = s.fields.toMutableMap()
                for ((f, value) in fields) {
                    note(f, next[f].orEmpty())
                    if (value.isEmpty()) next.remove(f) else next[f] = value
                }
                vault.secrets[id] = s.copy(fields = next)
            }
        }

        override suspend fun trashSecret(id: String) {
            synchronized(vault) {
                mustWrite()
                vault.secrets[id]?.let { vault.secrets[id] = it.copy(trashed = true, trashedAt = 2u) }
                vault.audit += AuditRecord("trash", id, account, "", 2u, false)
            }
        }

        override suspend fun restoreSecret(id: String) {
            synchronized(vault) {
                mustWrite()
                vault.secrets[id]?.let { vault.secrets[id] = it.copy(trashed = false) }
            }
        }

        override suspend fun purgeSecret(id: String) {
            synchronized(vault) {
                if (role() != Role.ADMIN) throw Denied("admin only")
                vault.secrets.remove(id)
            }
        }

        override suspend fun auditLogs(): List<AuditRecord> = synchronized(vault) { vault.audit.toList() }

        override suspend fun setDefaultRole(role: Role) {
            synchronized(vault) {
                if (role() != Role.ADMIN) throw Denied("admin only")
                vault.defaultRole = role.wire
            }
        }

        override suspend fun forgetDevice(
            fingerprint: String,
            account: String,
        ) {
            synchronized(vault) {
                if (role() != Role.ADMIN) throw Denied("admin only")
                vault.forget(deviceId(fingerprint, account))
            }
        }

        override suspend fun secretHistory(id: String): List<RevisionRecord> =
            synchronized(vault) { vault.history.filter { it.id == id }.map { RevisionRecord(it.field, it.previous, 1u, "") } }
    }
}

val ALICE = "a".repeat(64)
val BOB = "b".repeat(64)
val CAROL = "d".repeat(64)

data class Browser(
    val fp: String,
    val device: DeviceKeyPair,
    val session: VaultSession,
)

/** A device of [account] in [vault], with a session over it. */
fun browser(
    vault: FakeVault,
    account: String,
): Browser {
    val device = DeviceKeyPair.generate()
    val fp = PassCrypto.fingerprint(device.publicRaw)
    return Browser(fp, device, VaultSession(vault.api(account), device, fp, "test"))
}
