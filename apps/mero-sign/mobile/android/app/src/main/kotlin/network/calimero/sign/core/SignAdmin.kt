package network.calimero.sign.core

import com.calimero.mero.CalimeroClient
import com.calimero.mero.allPages
import com.calimero.mero.api.models.OrgRole
import com.calimero.mero.app.MeroInstanceBackend
import com.calimero.mero.crypto.Hex
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** One app instance of Hyperfeed Sign the account reaches. (Swift `SignInstance`.) */
data class SignInstance(
    val appId: String,
    val name: String,
    /** The account that created it. */
    val owner: String,
    /** The organization it is in. */
    val org: String?,
)

/**
 * What Hyperfeed Sign needs beyond `MeroInstanceBackend`, from the signed-in `CalimeroClient`, the same calls
 * the web makes (`app/src/lib/agreements.ts`): files (the contract's `addFile` with the bytes as the
 * call's body answers the 64-hex id the contract stores; its `fileContent` view streams them back),
 * this app's instances, creating the library, and member names. The app uses
 * [ClientSignAdmin]; tests use a fake. (Swift `SignAdmin`.)
 */
interface SignAdmin {
    /**
     * Send bytes to an app instance (`addFile`). Returns the file's id as 64 lowercase hex; the node
     * keeps them once a contract method names the id.
     */
    suspend fun uploadBlob(
        data: ByteArray,
        contentType: String,
        contextId: String,
    ): String

    /** A file's bytes, streamed by the instance that holds it (`fileContent`). */
    suspend fun getBlob(
        blobId: String,
        contextId: String,
    ): ByteArray

    /** Hyperfeed Sign's instances the account reaches. */
    suspend fun instances(): List<SignInstance>

    /** The ids of the organizations the account owns. */
    suspend fun ownedOrgs(): Set<String>

    /**
     * Create an instance named [name] in [org] that only the account reaches. Without [org] the node
     * uses the account's only organization, or makes one. Returns its app id.
     */
    suspend fun createPrivateInstance(
        name: String,
        org: String?,
    ): String

    /** The name a member set for themselves in an organization. */
    suspend fun memberName(
        namespaceId: String,
        account: String,
    ): String?
}

/** [SignAdmin] over the signed-in [CalimeroClient] and the account's backend. (Swift `ClientSignAdmin`.) */
class ClientSignAdmin(
    private val backend: MeroInstanceBackend,
    private val client: CalimeroClient?,
    /** The app's package, or a bundle hash on a development cluster. */
    private val applicationId: String = SignConstants.PACKAGE_NAME,
) : SignAdmin {
    private fun signedIn(): CalimeroClient = client ?: throw SignModelException("You're signed out. Sign in again and retry.")

    private val isBundle: Boolean get() = Hex.isHex32(applicationId)

    override suspend fun uploadBlob(
        data: ByteArray,
        contentType: String,
        contextId: String,
    ): String {
        // The body travels as `application/octet-stream`; the contract keeps no type.
        val answer = signedIn().callWithBody(app = contextId, method = "addFile", data = data)
        val id = SignIds.blobHex((answer.result as? JsonPrimitive)?.takeIf { it.isString }?.content.orEmpty())
        if (id.isEmpty()) throw SignModelException("Your cluster returned a file id this app can't use.")
        return id
    }

    override suspend fun getBlob(
        blobId: String,
        contextId: String,
    ): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        signedIn()
            .viewStream(app = contextId, method = "fileContent", args = buildJsonObject { put("blobId", blobId) })
            .chunks
            .collect { out.write(it) }
        return out.toByteArray()
    }

    override suspend fun instances(): List<SignInstance> {
        val apps = signedIn().apps
        val listed =
            allPages { cursor ->
                val page =
                    if (isBundle) {
                        apps.list(bundle = applicationId, cursor = cursor)
                    } else {
                        apps.list(`package` = applicationId, cursor = cursor)
                    }
                page.items to page.next
            }
        return listed.map { SignInstance(it.appId, it.name, it.owner, it.org) }
    }

    override suspend fun ownedOrgs(): Set<String> =
        signedIn()
            .auth
            .me()
            .orgs
            .filter { it.role == OrgRole.OWNER }
            .map { it.orgId }
            .toSet()

    override suspend fun createPrivateInstance(
        name: String,
        org: String?,
    ): String =
        signedIn()
            .apps
            .create(
                name = name,
                bundle = applicationId.takeIf { isBundle },
                `package` = applicationId.takeUnless { isBundle },
                org = org,
                // No grant: nobody else in the organization reaches it.
                grants = emptyList(),
            ).appId

    override suspend fun memberName(
        namespaceId: String,
        account: String,
    ): String? = backend.listMembers(namespaceId).firstOrNull { SignIds.same(it.identity, account) }?.name
}
