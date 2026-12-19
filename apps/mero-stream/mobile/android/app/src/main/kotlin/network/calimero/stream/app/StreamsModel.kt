package network.calimero.stream.app

import com.calimero.mero.app.MeroInstanceBackend
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import network.calimero.stream.core.ErrorText
import network.calimero.stream.core.StreamInvitation

/** A stream: an organization you invite people to. Each room in it is one call. */
data class StreamInfo(
    val id: String,
    val name: String,
    val memberCount: Int = 0,
    val roomCount: Int? = null,
) {
    /** The web's fallback for an unnamed namespace. */
    val title: String get() = name.trim().ifEmpty { "Stream ${id.take(6)}" }
}

/**
 * A room: an app instance in the stream's organization, which is its call. Everyone in the
 * organization reaches every room in it (the web's model).
 */
data class RoomSummary(
    /** The app instance's id. */
    val id: String,
    val namespaceId: String,
    val name: String,
) {
    /** The call's app instance: the room itself. */
    val contextId: String? get() = id

    val title: String get() = name.trim().ifEmpty { "Room ${id.take(6)}" }
}

/** Where redeeming an invitation lands: a stream's rooms, or straight into a call. */
sealed interface InvitationLanding {
    data class Stream(
        val stream: StreamInfo,
    ) : InvitationLanding

    data class Room(
        val stream: StreamInfo,
        val room: RoomSummary,
    ) : InvitationLanding
}

private val byTitle = compareBy(String.CASE_INSENSITIVE_ORDER) { s: StreamInfo -> s.title }

/** The stream list (the web's `/streams`): the account's organizations, creating, inviting, joining. */
class StreamsModel(
    val backend: MeroInstanceBackend,
) {
    private val _streams = MutableStateFlow<List<StreamInfo>>(emptyList())
    val streams: StateFlow<List<StreamInfo>> = _streams.asStateFlow()
    private val _hasLoaded = MutableStateFlow(false)
    val hasLoaded: StateFlow<Boolean> = _hasLoaded.asStateFlow()
    private val _isLoading = MutableStateFlow(false)
    val isLoading: StateFlow<Boolean> = _isLoading.asStateFlow()
    private val _isWorking = MutableStateFlow(false)
    val isWorking: StateFlow<Boolean> = _isWorking.asStateFlow()
    val error = MutableStateFlow<String?>(null)

    /** Something to point out that is not an error. */
    val notice = MutableStateFlow<String?>(null)

    suspend fun load() {
        _isLoading.value = true
        try {
            val namespaces = backend.listOrganizations()
            _streams.value =
                coroutineScope {
                    namespaces
                        .map { ns ->
                            async {
                                val rooms = runCatching { backend.listInstanceEntries(ns.id).size }.getOrNull()
                                StreamInfo(ns.id, ns.name.orEmpty(), ns.memberCount, rooms)
                            }
                        }.awaitAll()
                }.sortedWith(byTitle)
            error.value = null
        } catch (e: Exception) {
            error.value = ErrorText.describe(e)
        } finally {
            _isLoading.value = false
            _hasLoaded.value = true
        }
    }

    /** Create a stream (an organization the account owns). Returns it, or null with [error] set. */
    suspend fun create(name: String): StreamInfo? {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return null
        _isWorking.value = true
        return try {
            val founded = backend.foundOrganization(trimmed)
            val stream = StreamInfo(founded.orgId, trimmed, memberCount = 1, roomCount = 0)
            _streams.value = (_streams.value.filter { it.id != stream.id } + stream).sortedWith(byTitle)
            error.value = null
            stream
        } catch (e: Exception) {
            error.value = ErrorText.describe(e)
            null
        } finally {
            _isWorking.value = false
        }
    }

    /** A link that joins the whole stream and lands on its rooms. Minting it asks for the passkey (the node's step-up). */
    suspend fun inviteLink(stream: StreamInfo): String? {
        _isWorking.value = true
        return try {
            val minted = backend.createInvitation(stream.id)
            StreamInvitation(minted, StreamInvitation.Kind.NAMESPACE, namespaceName = stream.title).link()
        } catch (e: Exception) {
            error.value = ErrorText.describe(e)
            null
        } finally {
            _isWorking.value = false
        }
    }

    /** Redeem an invitation. Null with [error] set when the node refused. */
    suspend fun join(invitation: StreamInvitation): InvitationLanding? {
        _isWorking.value = true
        return try {
            backend.joinOrganization(invitation.namespaceId, invitation.invitation)
            val stream = StreamInfo(invitation.namespaceId, invitation.namespaceName.orEmpty())
            if (_streams.value.none { it.id == stream.id }) _streams.value = _streams.value + stream
            error.value = null
            val roomId = invitation.roomId
            if (invitation.opensRoom && roomId != null) {
                InvitationLanding.Room(
                    stream,
                    RoomSummary(roomId, invitation.namespaceId, invitation.roomName.orEmpty()),
                )
            } else {
                InvitationLanding.Stream(stream)
            }
        } catch (e: Exception) {
            error.value = ErrorText.describe(e)
            null
        } finally {
            _isWorking.value = false
        }
    }
}
