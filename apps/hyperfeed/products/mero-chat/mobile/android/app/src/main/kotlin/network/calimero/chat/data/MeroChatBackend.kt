package network.calimero.chat.data

import com.calimero.mero.app.AppInstanceEntry
import com.calimero.mero.app.MeroInstanceBackend
import com.calimero.mero.app.OrgInvitation
import com.calimero.mero.app.Organization
import com.calimero.mero.app.Team
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.serialization.json.JsonObject
import network.calimero.chat.generated.client.ChatClient

/**
 * [ChatBackend] over mero-kotlin's app layer ([MeroInstanceBackend]: in the app `CalimeroAppBackend`
 * over a `CalimeroClient`, in tests mero-testkit's `InMemoryAppBackend`). (Swift
 * `CloudChatBackend`.)
 *
 * - contract calls: the generated [ChatClient] over the backend's contract, bound to the app
 *   instance (views and calls on `/apps/{app}`, sealed);
 * - workspaces: `listOrganizations` / `foundOrganization` (orgs whose metadata names chat);
 * - channels: the org's own app instances (open channels and DMs, as the web makes them) and its
 *   teams' (private channels);
 * - invitations: org invite tokens; live updates: `events(contextId)`.
 */
@Suppress("TooManyFunctions")
class MeroChatBackend(
    private val app: MeroInstanceBackend,
) : ChatBackend {
    override val accountId: String? get() = app.account

    override fun chat(contextId: String): ChatClient = ChatClient(app, contextId)

    override suspend fun listWorkspaces(): List<Organization> = app.listOrganizations()

    override suspend fun listTeams(orgId: String): List<Team> = app.listTeams(orgId)

    override suspend fun listGroupContexts(groupId: String): List<AppInstanceEntry> = app.listInstanceEntries(groupId)

    override suspend fun isMember(contextId: String): Boolean = app.isMember(contextId)

    override suspend fun joinChannel(contextId: String) = app.joinInstance(contextId)

    override suspend fun createTeam(
        orgId: String,
        name: String,
        public: Boolean,
    ): String = app.createTeam(orgId, name, public)

    override suspend fun createInstance(
        groupId: String,
        name: String,
        initArgs: JsonObject,
    ): String = app.createInstance(groupId, ChatInvites.APP_SLUG, name, initArgs)

    override suspend fun foundWorkspace(name: String): FoundWorkspace {
        val founded = app.foundOrganization(name)
        return FoundWorkspace(founded.orgId, founded.nameError?.let { "Its name could not be set: $it" })
    }

    override suspend fun createInvitation(orgId: String): OrgInvitation = app.createInvitation(orgId)

    override suspend fun joinWorkspace(
        orgId: String,
        invitation: OrgInvitation,
    ): JoinedWorkspace {
        val joined = app.joinOrganization(orgId, invitation)
        return JoinedWorkspace(joined.orgId.ifEmpty { orgId }, joined.published)
    }

    override fun changes(contextId: String): Flow<Unit>? = if (app.canSubscribe) app.events(contextId).map { } else null
}
