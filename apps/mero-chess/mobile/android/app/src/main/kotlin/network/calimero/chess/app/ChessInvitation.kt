package network.calimero.chess.app

import com.calimero.mero.app.OrgInvitation
import com.calimero.mero.invite.InviteCodec
import com.calimero.mero.invite.InviteLink
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * An invitation to one table, as the Kotlin SDK's [OrgInvitation] link payload, so a link made on
 * the phone opens in the browser and the other way round:
 *
 * - payload: JSON `{"invitation": "inv_…", "orgId": "<org>", "instanceId": "<table>", "name": "<club, optional>"}`
 * - token: `base58(deflate(payload))` ([InviteCodec])
 * - link: `https://links.calimero.network/com.calimero.mero-chess/join?invitation=<token>`
 *
 * On Calimero 1.0 the invitation is an org invite token (`POST /orgs/{org}/invites`), redeemed with
 * `POST /invites/{token}/redeem`. It admits to the ORG (one link lets someone into every table in
 * it); the instance id says which app instance (table) to open once in. A bearer secret: anyone
 * holding the link can join until it expires. Pre-1.0 signed group invitations are refused.
 * (Swift `ChessInvitation`.)
 */
data class ChessInvitation(
    /** The invite, with [instanceId] set. */
    val invitation: OrgInvitation,
    val orgId: String,
    val instanceId: String,
) {
    /** The shareable link. */
    fun link(): String = invitation.copy(orgId = orgId, instanceId = instanceId).link(ChessConstants.PACKAGE_NAME)

    companion object {
        /** The invitation for [instanceId], built from an invite the node minted for [orgId]. */
        fun of(
            minted: OrgInvitation,
            orgId: String,
            instanceId: String,
        ): ChessInvitation = ChessInvitation(minted.copy(orgId = orgId, instanceId = instanceId), orgId, instanceId)

        /**
         * A pasted link, a deep link or a bare token; null when it is not a Hyperfeed Chess invitation
         * (another app's link is refused: redeeming it would join that app's org).
         */
        fun parse(input: String): ChessInvitation? {
            val token = InviteLink.tokenFromPasted(input.trim(), ChessConstants.PACKAGE_NAME) ?: return null
            val json = InviteCodec.decode(token) ?: return null
            return parseJson(json)
        }

        /** The decoded payload: the token from the string `invitation`, the org from `orgId`, the table from `instanceId`. */
        fun parseJson(json: String): ChessInvitation? {
            val fields = runCatching { Json.parseToJsonElement(json) as? JsonObject }.getOrNull() ?: return null
            val orgId = fields.text("orgId") ?: return null
            val instanceId = fields.text("instanceId") ?: return null
            val token = fields.text("invitation") ?: return null
            return of(OrgInvitation(orgId, token, name = fields.text("name")), orgId, instanceId)
        }

        private fun JsonObject.text(key: String): String? =
            (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.takeIf { it.isNotEmpty() }
    }
}
