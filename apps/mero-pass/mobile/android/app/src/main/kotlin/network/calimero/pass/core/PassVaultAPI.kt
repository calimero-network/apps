package network.calimero.pass.core

import com.calimero.mero.app.InstanceContract
import network.calimero.pass.generated.KeyWrapInput
import network.calimero.pass.generated.client.PassClient

/** The vault client for one context, over the account's session. */
fun passClient(
    contract: InstanceContract,
    contextId: String,
): PassClient = PassClient(contract.bound(contextId))

/**
 * The generated client, adapted to the narrow [VaultAPI] a session needs (the web's
 * `vaultApi.ts`), plus the calls the screens make directly. (Swift `PassVaultAPI`.)
 */
class PassVaultAPI(
    val client: PassClient,
) : VaultScreenAPI {
    constructor(contract: InstanceContract, contextId: String) : this(passClient(contract, contextId))

    override suspend fun vaultInfo(): VaultInfoRecord {
        val i = client.vaultInfo()
        return VaultInfoRecord(i.name, i.currentKey, i.defaultRole, i.myAccount, Role.of(i.myRole), i.rotationDue)
    }

    override suspend fun registerDevice(
        fingerprint: String,
        publicKey: String,
        label: String,
        kind: DeviceKind,
    ) = client.registerDevice(fingerprint, publicKey, label, kind.wire)

    override suspend fun revokeDevice(
        fingerprint: String,
        account: String,
    ) = client.revokeDevice(fingerprint, account)

    override suspend fun forgetDevice(
        fingerprint: String,
        account: String,
    ) = client.forgetDevice(fingerprint, account)

    override suspend fun listDevices(): List<DeviceRecord> =
        client.listDevices().map { DeviceRecord(it.fingerprint, it.publicKey, it.label, it.kind, it.account, it.addedAt, it.revoked) }

    override suspend fun listMembers(): List<MemberRecord> =
        client.listMembers().map { MemberRecord(it.account, Role.of(it.role), it.devices.toInt(), it.hadKey) }

    override suspend fun keyWrapsFor(recipient: String): List<OwnWrapRecord> =
        client.keyWrapsFor(recipient).map { OwnWrapRecord(it.keyId, it.envelope) }

    override suspend fun keyApprovals(): List<ApprovalRecord> =
        client.keyApprovals().map { ApprovalRecord(it.recipient, it.account, it.approval) }

    override suspend fun addKeyWraps(wraps: List<WrapRecord>): Int =
        client.addKeyWraps(wraps.map { KeyWrapInput(it.keyId, it.recipient, it.account, it.envelope, it.approval) }).toInt()

    override suspend fun rotateKey(
        keyId: String,
        from: String,
    ) = client.rotateKey(keyId, from)

    override suspend fun setRole(
        account: String,
        role: Role,
    ) = client.setRole(account, role.wire)

    override suspend fun removeMember(account: String) = client.removeMember(account)

    override suspend fun listSecrets(): List<SecretRecord> =
        client.listSecrets().map {
            SecretRecord(it.id, it.kind, it.name, it.tags, it.fields, it.createdAt, it.createdBy, it.updatedAt, it.updatedBy, it.trashed, it.trashedAt)
        }

    override suspend fun addSecret(
        id: String,
        kind: String,
        name: String,
        tags: String,
        fields: Map<String, String>,
    ): String = client.addSecret(id, kind, name, tags, fields)

    override suspend fun updateSecret(
        id: String,
        name: String?,
        tags: String?,
        fields: Map<String, String>,
        rekey: Boolean,
    ) = client.updateSecret(id, name, tags, fields, rekey)

    override suspend fun secretHistory(id: String): List<RevisionRecord> =
        client.secretHistory(id).map { RevisionRecord(it.field, it.previous, it.replacedAt, it.replacedBy) }

    override suspend fun trashSecret(id: String) = client.trashSecret(id)

    override suspend fun restoreSecret(id: String) = client.restoreSecret(id)

    override suspend fun purgeSecret(id: String) = client.purgeSecret(id)

    override suspend fun auditLogs(): List<AuditRecord> =
        client.getAuditLogs().map { AuditRecord(it.action, it.target, it.account, it.device, it.timestamp, it.redacted) }

    override suspend fun setDefaultRole(role: Role) = client.setDefaultRole(role.wire)
}
