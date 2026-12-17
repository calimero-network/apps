package network.calimero.vote.core

import com.calimero.mero.app.Organization
import com.calimero.mero.invite.InviteCodec
import com.calimero.mero.invite.InviteLink
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import network.calimero.vote.generated.Identity
import network.calimero.vote.generated.Phase
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class GroupsModelTest {
    @Test
    fun `lists workspaces with their groups and poll counts`() =
        runTest {
            val (backend, script) = makeBackend()
            backend.organizations = listOf(Organization(NS, "Team", backend.applicationId))
            backend.rootInstances = mapOf(NS to listOf(CTX))
            script.on("listPolls") { listOf(summary("p1", Phase.Voting, 1uL), summary("p2", Phase.Closed, 5uL, "Newest")) }
            val model = GroupsModel(backend, backend.applicationId)
            model.load()
            assertEquals(LoadPhase.Loaded, model.phase.value)
            val row =
                model.sections.value
                    .single()
                    .groups
                    .single()
            assertEquals(CTX, row.ref.contextId)
            assertEquals(2, row.polls)
            assertEquals(1, row.open)
            assertEquals("Newest", row.latest)
            assertEquals("Team", row.ref.workspaceName)
        }

    @Test
    fun `a new workspace founds a namespace and puts a group directly in it`() =
        runTest {
            val (backend, _) = makeBackend()
            val model = GroupsModel(backend, backend.applicationId)
            val ref = model.createWorkspace("  Board ")
            assertEquals("Board", ref.workspaceName)
            assertTrue(backend.log.contains("foundOrganization Board"))
            assertEquals(JsonObject(emptyMap()), backend.initArgs[ref.contextId])
            assertEquals(listOf(ref.contextId), backend.rootInstances[ref.namespaceId])
            try {
                model.createWorkspace(" ")
                fail("a blank name is refused")
            } catch (e: VoteModelException) {
                assertEquals("Give the workspace a name.", e.message)
            }
        }

    @Test
    fun `another group goes into the same workspace`() =
        runTest {
            val (backend, _) = makeBackend()
            backend.organizations = listOf(Organization(NS, "Team", backend.applicationId))
            val model = GroupsModel(backend, "")
            model.load()
            val ref = model.createGroup(model.sections.value.single())
            assertEquals(NS, ref.namespaceId)
            assertEquals(listOf(ref.contextId), backend.rootInstances[NS])
        }
}

class GroupModelTest {
    @Test
    fun `refresh reads who you are, the roster and the polls, newest first`() =
        runTest {
            val (backend, script) = makeBackend()
            script.on("whoami") { Identity(ME) }
            script.on("roster") { listOf(member(BOB, "Bob")) }
            script.on("listPolls") { listOf(summary("old", createdAt = 1uL), summary("new", createdAt = 9uL)) }
            val model = GroupModel(backend, group())
            model.refresh()
            assertEquals(ME, model.me.value)
            assertEquals(listOf("new", "old"), model.polls.value.map { it.pollId })
            assertNull(model.myName)
            assertEquals("Bob", model.label(BOB))
            assertEquals(listOf(ME, BOB), model.people.map { it.account })
            assertEquals(
                CTX,
                backend.recording
                    .calls("whoami")
                    .single()
                    .instanceId,
            )
        }

    @Test
    fun `set name joins the roster`() =
        runTest {
            val (backend, script) = makeBackend()
            script.on("whoami") { Identity(ME) }
            script.on("roster") { listOf(member(ME, "Ana")) }
            script.on("listPolls") { emptyList<String>() }
            val model = GroupModel(backend, group())
            model.setName(" Ana ")
            assertEquals(
                "Ana",
                backend.recording
                    .calls("setName")
                    .single()
                    .string("name"),
            )
            assertEquals("Ana", model.myName)
        }

    @Test
    fun `create poll sends the frozen definition`() =
        runTest {
            val (backend, script) = makeBackend()
            script.on("whoami") { Identity(ME) }
            script.on("roster") { emptyList<String>() }
            script.on("listPolls") { emptyList<String>() }
            script.on("createPoll") { "poll-1" }
            val model = GroupModel(backend, group())
            val draft =
                PollDraft(ME, emptyList()).copy(
                    title = " Where? ",
                    options = listOf("Lisbon", " ", "Zagreb"),
                    trustees = setOf(ME, BOB, "c1".repeat(32)),
                )
            assertEquals(2, draft.threshold)
            assertEquals("poll-1", model.createPoll(draft))
            val call = backend.recording.calls("createPoll").single()
            assertEquals("Where?", call.string("title"))
            assertEquals(listOf("Lisbon", "Zagreb"), call.arg("options")!!.jsonArray.map { it.jsonPrimitive.content })
            assertEquals(1, call.arg("minChoices")!!.jsonPrimitive.int)
            assertEquals(1, call.arg("maxChoices")!!.jsonPrimitive.int)
            assertEquals(2, call.arg("threshold")!!.jsonPrimitive.int)
            assertEquals(JsonArray(emptyList()), call.arg("voters"))

            val approval = draft.copy(mode = PollDraft.Mode.MULTI, maxChoices = 5, everyone = false, voters = setOf(BOB))
            model.createPoll(approval)
            val second = backend.recording.calls("createPoll").last()
            assertEquals(0, second.arg("minChoices")!!.jsonPrimitive.int)
            assertEquals(2, second.arg("maxChoices")!!.jsonPrimitive.int)
            assertEquals(listOf(BOB), second.arg("voters")!!.jsonArray.map { it.jsonPrimitive.content })

            try {
                model.createPoll(draft.copy(options = listOf("A", "A")))
                fail("duplicate options are refused")
            } catch (e: VoteModelException) {
                assertEquals("Two options say the same thing.", e.message)
            }
        }

    @Test
    fun `trustee note warns as the web does`() {
        val solo = PollDraft(ME, emptyList())
        assertTrue(solo.trusteeNote(ME)!!.second)
        val all = solo.copy(trustees = setOf(ME, BOB), thresholdPick = 2)
        assertEquals("All 2 must take part to count: most private, least available." to false, all.trusteeNote(ME))
        assertEquals(true, all.copy(thresholdPick = 1).trusteeNote(ME)!!.second)
    }

    @Test
    fun `invite link carries the group and parses back`() =
        runTest {
            val (backend, _) = makeBackend()
            val link = GroupModel(backend, group()).inviteLink()
            assertTrue(link.startsWith("https://links.calimero.network/com.calimero.mero-vote/join?invitation="))
            val parsed = VoteInvitation.parse(link)
            assertNotNull(parsed)
            assertEquals(CTX, parsed!!.contextId)
            assertEquals(NS, parsed.namespaceId)
        }
}

class InvitationModelTest {
    private fun token(namespaceId: String = NS) =
        VoteInvitation(
            com.calimero.mero.testkit.InMemoryAppBackend
                .invitation(namespaceId),
            CTX,
        ).token()

    @Test
    fun `refuses another app's link and accepts this app's`() {
        val model = InvitationModel()
        assertFalse(model.open(InviteLink.invitation(token(), "com.calimero.mero-forum")))
        assertTrue(model.stage.value is InvitationModel.Stage.Failed)
        assertTrue(model.open(InviteLink.invitation(token(), VoteConstants.PACKAGE_NAME)))
        assertEquals(InvitationModel.Stage.Confirm, model.stage.value)
        assertTrue(model.open(token()))
        assertNull(VoteInvitation.parse("not an invitation"))
    }

    @Test
    fun `reads the web app's invite links`() {
        val web = VoteInvitation.parse("https://vote.example.com/?invite=inv_abc123")!!
        assertEquals("inv_abc123", web.invitation.token)
        assertNull(web.contextId)
        assertEquals("inv_abc123", VoteInvitation.parse("inv_abc123")!!.invitation.token)
        assertNull(VoteInvitation.parse("https://vote.example.com/?other=1"))
    }

    @Test
    fun `refuses pre-1_0 signed invitations`() {
        val pre10 = """{"invitation":{"invitation":{"group_id":[1]},"inviter_signature":"ff"},"orgId":"ab","instanceId":"cd"}"""
        assertNull(VoteInvitation.parse(pre10))
        val orgOnly = VoteInvitation.parse("""{"invitation":"inv_x","orgId":"ab"}""")
        assertNotNull(orgOnly)
        assertNull(orgOnly!!.contextId)
    }

    @Test
    fun `a web link joins the org the node names`() =
        runTest {
            val (backend, _) = makeBackend()
            val model = InvitationModel(retryDelayMs = 0)
            assertTrue(model.open("https://vote.example.com/?invite=inv_abc123"))
            model.accept(backend = { backend }, didJoin = {})
            assertTrue(model.stage.value is InvitationModel.Stage.JoinedWorkspace)
        }

    @Test
    fun `reads the web's payload`() {
        val json = InviteCodec.decode(token())!!
        assertTrue(json.contains("\"orgId\""))
        assertTrue(json.contains("\"instanceId\""))
        assertEquals(CTX, VoteInvitation.parseJson(json)!!.contextId)
    }

    @Test
    fun `joins the workspace, then the group`() =
        runTest {
            val (backend, _) = makeBackend()
            backend.hasRelay = false
            val model = InvitationModel(retryDelayMs = 0)
            model.open(token())
            var joined = false
            model.accept(backend = { backend }, didJoin = { joined = true })
            assertTrue(joined)
            val stage = model.stage.value as InvitationModel.Stage.Joined
            assertEquals(GroupRef(NS, "Workspace", CTX), stage.group)
            val log = backend.log
            assertTrue(log.indexOf("joinOrganization $NS") < log.indexOf("joinInstance $CTX"))
            assertTrue(CTX in backend.members)
        }

    @Test
    fun `a failed join says why`() =
        runTest {
            val (backend, _) = makeBackend()
            backend.failure = java.io.IOException("offline")
            val model = InvitationModel(retryDelayMs = 0)
            model.open(token())
            model.accept(backend = { backend }, didJoin = {})
            assertEquals(InvitationModel.Stage.Failed("Couldn't reach the cluster. Try again."), model.stage.value)
        }
}
