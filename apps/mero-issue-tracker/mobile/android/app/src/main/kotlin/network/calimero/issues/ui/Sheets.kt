package network.calimero.issues.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.Group
import androidx.compose.material.icons.outlined.PersonAdd
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import network.calimero.issues.app.IssuesAppViewModel
import network.calimero.issues.contract.IssueView
import network.calimero.issues.core.IssueDraft
import network.calimero.issues.core.IssuesModel
import network.calimero.issues.core.SectionsDraft
import network.calimero.issues.core.Tracker
import network.calimero.issues.core.TrackerFormat
import network.calimero.issues.core.TrackerInvitation
import network.calimero.issues.core.WorkspaceModel
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import kotlin.coroutines.cancellation.CancellationException

/** Sheet chrome: title bar with Cancel, a scrolling body, a pinned primary button. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SheetScaffold(
    title: String,
    action: String,
    canSubmit: Boolean,
    busy: Boolean,
    error: String?,
    onDismiss: () -> Unit,
    submit: () -> Unit,
    content: @Composable ColumnScope.() -> Unit,
) {
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { !busy })
    ModalBottomSheet(onDismissRequest = { if (!busy) onDismiss() }, sheetState = state, containerColor = Palette.ground) {
        Column(Modifier.imePadding()) {
            Box(Modifier.fillMaxWidth().padding(horizontal = 8.dp)) {
                TextButton(onClick = onDismiss, enabled = !busy, modifier = Modifier.align(Alignment.CenterStart)) { Text("Cancel", color = Palette.ink) }
                Text(title, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, color = Palette.ink, modifier = Modifier.align(Alignment.Center))
            }
            Column(
                Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(Palette.gutter),
                verticalArrangement = Arrangement.spacedBy(18.dp),
            ) {
                content()
                ErrorLine(error)
            }
            Box(Modifier.padding(horizontal = Palette.gutter, vertical = 10.dp).navigationBarsPadding()) {
                PrimaryButton(action, submit, enabled = canSubmit, busy = busy)
            }
        }
    }
}

@Composable
private fun SectionField(
    title: String,
    placeholder: String,
    value: String,
    onChange: (String) -> Unit,
    minLines: Int = 3,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Eyebrow(title)
        Field(value, onChange, placeholder, singleLine = false, minLines = minLines, textSize = 15)
    }
}

/** One choice out of a few, side by side. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Segments(
    options: List<String>,
    selected: String,
    onSelect: (String) -> Unit,
) {
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
        options.forEachIndexed { i, option ->
            SegmentedButton(
                selected = selected == option,
                onClick = { onSelect(option) },
                shape = SegmentedButtonDefaults.itemShape(i, options.size),
                colors = SegmentedButtonDefaults.colors(activeContainerColor = Palette.lime, activeContentColor = Palette.ink),
                icon = {},
            ) { Text(option.replaceFirstChar { it.uppercase() }) }
        }
    }
}

/** A due date that can be left out. */
@Composable
private fun DueField(
    due: String?,
    onChange: (String?) -> Unit,
) {
    var picking by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Eyebrow("Due date")
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { picking = true }) {
                Text(due?.let(TrackerFormat::dayLabel) ?: "Choose a day", color = Palette.ink, fontWeight = FontWeight.SemiBold)
            }
            if (due != null) TextButton(onClick = { onChange(null) }) { Text("Clear", color = Palette.text2) }
        }
    }
    if (picking) DueDialog(due, onDismiss = { picking = false }, onPick = onChange)
}

/** Pick a day, or none. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DueDialog(
    due: String?,
    onDismiss: () -> Unit,
    onPick: (String?) -> Unit,
) {
    val start = due?.let { runCatching { LocalDate.parse(it) }.getOrNull() } ?: LocalDate.now()
    // The picker counts days in UTC, whatever the device's time zone.
    val picker = rememberDatePickerState(initialSelectedDateMillis = start.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli())
    DatePickerDialog(
        onDismissRequest = onDismiss,
        confirmButton = {
            TextButton(onClick = {
                onDismiss()
                picker.selectedDateMillis?.let { ms ->
                    onPick(
                        Instant
                            .ofEpochMilli(ms)
                            .atZone(ZoneOffset.UTC)
                            .toLocalDate()
                            .toString(),
                    )
                }
            }) { Text("Save", color = Palette.ink, fontWeight = FontWeight.SemiBold) }
        },
        dismissButton = {
            TextButton(onClick = {
                onDismiss()
                onPick(null)
            }) { Text("No due date", color = Palette.text2) }
        },
    ) { DatePicker(picker) }
}

@Composable
fun NewIssueSheet(
    issues: IssuesModel,
    repoName: String?,
    onDismiss: () -> Unit,
) {
    var draft by remember { mutableStateOf(IssueDraft()) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val haptics = LocalHapticFeedback.current
    SheetScaffold("New issue", "Create issue", draft.isValid, busy, error, onDismiss, submit = {
        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
        busy = true
        error = null
        scope.launch {
            try {
                issues.create(draft)
                onDismiss()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = TrackerFormat.errorText(e)
            }
            busy = false
        }
    }) {
        if (repoName != null) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(Icons.Outlined.Folder, contentDescription = null, tint = Palette.text2, modifier = Modifier.size(16.dp))
                Text(repoName, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = Palette.text2)
            }
        }
        Segments(Tracker.kinds, draft.kind) { draft = draft.copy(kind = it) }
        Field(draft.title, { draft = draft.copy(title = it) }, "Title", singleLine = false, textSize = 20, bold = true)
        SectionDraftFields(
            draft.kind == Tracker.BUG,
            SectionsDraft(draft.title, draft.summary, draft.impact, draft.repro, draft.resolution),
        ) { s -> draft = draft.copy(summary = s.summary, impact = s.impact, repro = s.repro, resolution = s.resolution) }
        LabeledField("Assignee", draft.assignee, { draft = draft.copy(assignee = it) }, "Nobody yet")
        DueField(draft.due) { draft = draft.copy(due = it) }
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Eyebrow("Priority")
            Segments(Tracker.priorities, draft.priority) { draft = draft.copy(priority = it) }
        }
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Eyebrow("Labels")
            Field(draft.labels, { draft = draft.copy(labels = it) }, "design, urgent")
        }
        Text("Only the title is needed. You can add the rest later.", fontSize = 13.sp, color = Palette.text3)
    }
}

/** What an issue can say. A bug also says how to reproduce it and who it affects. */
@Composable
private fun SectionDraftFields(
    isBug: Boolean,
    draft: SectionsDraft,
    onChange: (SectionsDraft) -> Unit,
) {
    val about = if (isBug) "What goes wrong, and what should happen instead" else "What it is about"
    SectionField("Description", about, draft.summary, { onChange(draft.copy(summary = it)) })
    if (isBug || draft.repro.isNotEmpty()) {
        SectionField("Steps to reproduce", "What you did, step by step", draft.repro, { onChange(draft.copy(repro = it)) })
    }
    if (isBug || draft.impact.isNotEmpty()) {
        SectionField("Who it affects", "Everyone signing in on a phone", draft.impact, { onChange(draft.copy(impact = it)) }, minLines = 1)
    }
    SectionField("Done when", "How you will know it is finished", draft.resolution, { onChange(draft.copy(resolution = it)) }, minLines = 1)
}

/** Edit the title and what the issue says. */
@Composable
fun EditSectionsSheet(
    issue: IssueView,
    onDismiss: () -> Unit,
    save: suspend (SectionsDraft) -> String?,
) {
    var draft by remember { mutableStateOf(SectionsDraft(issue)) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    SheetScaffold("Edit issue", "Save", draft.isValid, busy, error, onDismiss, submit = {
        busy = true
        scope.launch {
            val failure = save(draft)
            busy = false
            if (failure == null) onDismiss() else error = failure
        }
    }) {
        LabeledField("Title", draft.title, { draft = draft.copy(title = it) }, "Title")
        SectionDraftFields(issue.kind == Tracker.BUG, draft) { draft = it }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FilterSheet(
    issues: IssuesModel,
    onDismiss: () -> Unit,
) {
    val state by issues.state.collectAsStateWithLifecycle()
    val f = state.filters
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = Palette.ground) {
        Column(Modifier.imePadding().navigationBarsPadding()) {
            Box(Modifier.fillMaxWidth().padding(horizontal = 8.dp)) {
                TextButton(onClick = issues::clearFilters, enabled = f.isActive, modifier = Modifier.align(Alignment.CenterStart)) { Text("Clear", color = Palette.ink) }
                Text("Filters", fontSize = 17.sp, fontWeight = FontWeight.SemiBold, color = Palette.ink, modifier = Modifier.align(Alignment.Center))
                TextButton(onClick = onDismiss, modifier = Modifier.align(Alignment.CenterEnd)) { Text("Done", color = Palette.ink, fontWeight = FontWeight.SemiBold) }
            }
            Column(Modifier.verticalScroll(rememberScrollState()).padding(Palette.gutter), verticalArrangement = Arrangement.spacedBy(18.dp)) {
                ChoiceRow("Status", listOf("" to "All statuses") + Tracker.statuses.map { it to it }, f.status) { issues.setFilters(f.copy(status = it)) }
                ChoiceRow("Type", listOf("" to "All types") + Tracker.kinds.map { it to it }, f.kind) { issues.setFilters(f.copy(kind = it)) }
                ChoiceRow("Priority", listOf("" to "All priorities") + Tracker.priorities.map { it to it.replaceFirstChar { c -> c.uppercase() } }, f.priority) {
                    issues.setFilters(f.copy(priority = it))
                }
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Eyebrow("Assignee")
                    Field(f.assignee, { issues.setFilters(f.copy(assignee = it)) }, "Filter by assignee…")
                    Suggestions(state.knownAssignees, f.assignee) { issues.setFilters(f.copy(assignee = it)) }
                }
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Eyebrow("Label")
                    Field(f.label, { issues.setFilters(f.copy(label = it)) }, "Filter by label…")
                    Suggestions(state.knownLabels, f.label) { issues.setFilters(f.copy(label = it)) }
                }
            }
        }
    }
}

@Composable
private fun ChoiceRow(
    title: String,
    options: List<Pair<String, String>>,
    selected: String,
    onSelect: (String) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Eyebrow(title)
        Suggestions(options.map { it.second }, options.firstOrNull { it.first == selected }?.second.orEmpty()) { label ->
            onSelect(options.first { it.second == label }.first)
        }
    }
}

@Composable
private fun Suggestions(
    values: List<String>,
    selected: String,
    onSelect: (String) -> Unit,
) {
    if (values.isEmpty()) return
    LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        items(values) { value ->
            Text(
                value,
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
                color = Palette.ink,
                modifier =
                    Modifier
                        .clip(CircleShape)
                        .background(if (value == selected) Palette.lime else Palette.sunken)
                        .clickable { onSelect(value) }
                        .padding(horizontal = 12.dp, vertical = 7.dp),
            )
        }
    }
}

/** One text field and a primary action: New workspace, Project link. */
@Composable
fun NameSheet(
    title: String,
    message: String,
    field: String,
    placeholder: String,
    action: String,
    onDismiss: () -> Unit,
    initial: String = "",
    allowsEmpty: Boolean = false,
    url: Boolean = false,
    submit: suspend (String) -> Unit,
) {
    var text by remember { mutableStateOf(initial) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    SheetScaffold(title, action, allowsEmpty || text.isNotBlank(), busy, error, onDismiss, submit = {
        busy = true
        error = null
        scope.launch {
            try {
                submit(text)
                onDismiss()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = TrackerFormat.errorText(e)
            }
            busy = false
        }
    }) {
        Text(message, fontSize = 15.sp, color = Palette.text2)
        LabeledField(field, text, { text = it }, placeholder, if (url) KeyboardType.Uri else KeyboardType.Text)
    }
}

@Composable
fun AddRepoSheet(
    workspace: WorkspaceModel,
    onDismiss: () -> Unit,
    done: () -> Unit,
) {
    var name by remember { mutableStateOf("") }
    var url by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    SheetScaffold("Add a project", "Add project", name.isNotBlank(), busy, error, onDismiss, submit = {
        busy = true
        error = null
        scope.launch {
            try {
                workspace.addRepo(name, url)
                done()
                onDismiss()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = TrackerFormat.errorText(e)
            }
            busy = false
        }
    }) {
        Text("Each project keeps its own issues and board.", fontSize = 15.sp, color = Palette.text2)
        LabeledField("Name", name, { name = it }, "Website")
        LabeledField("Link (optional)", url, { url = it }, "https://", KeyboardType.Uri)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun InviteSheet(
    workspace: WorkspaceModel,
    onShare: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    var link by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var copied by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    val haptics = LocalHapticFeedback.current
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = Palette.ground) {
        Column(Modifier.padding(Palette.gutter).navigationBarsPadding(), verticalArrangement = Arrangement.spacedBy(18.dp)) {
            Box(Modifier.fillMaxWidth()) {
                Text("Invite to workspace", fontSize = 17.sp, fontWeight = FontWeight.SemiBold, color = Palette.ink, modifier = Modifier.align(Alignment.Center))
                TextButton(onClick = onDismiss, modifier = Modifier.align(Alignment.CenterEnd)) { Text("Done", color = Palette.ink) }
            }
            Box(Modifier.size(52.dp).clip(RoundedCornerShape(16.dp)).background(Palette.lime.copy(alpha = 0.4f)), contentAlignment = Alignment.Center) {
                Icon(Icons.Outlined.PersonAdd, contentDescription = null, tint = Palette.ink)
            }
            Text("Generate an invite link and share it with anyone you want to join this workspace.", fontSize = 15.sp, color = Palette.text2)
            val current = link
            if (current != null) {
                Text(current, fontFamily = FontFamily.Monospace, fontSize = 12.sp, color = Palette.text2, maxLines = 4, modifier = Modifier.card(12.dp))
                PrimaryButton("Share invite link", { onShare(current) }, icon = Icons.Outlined.Share)
                SecondaryButton(if (copied) "Copied" else "Copy invite link", {
                    clipboard.setText(AnnotatedString(current))
                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                    copied = true
                }, icon = if (copied) Icons.Filled.Check else Icons.Outlined.ContentCopy)
                Text("Whoever opens the link is asked to join this workspace.", fontSize = 13.sp, color = Palette.text3)
            } else {
                PrimaryButton("Generate invite link", {
                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                    busy = true
                    error = null
                    scope.launch {
                        try {
                            link = workspace.inviteLink()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            error = TrackerFormat.errorText(e)
                        }
                        busy = false
                    }
                }, busy = busy)
            }
            ErrorLine(error)
        }
    }
}

/** An invitation link arrived: say which workspace, and join on confirmation. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun JoinInvitationSheet(
    link: String,
    vm: IssuesAppViewModel,
) {
    val invitation = remember(link) { TrackerInvitation.parse(link) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val haptics = LocalHapticFeedback.current
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { !busy })
    ModalBottomSheet(onDismissRequest = { if (!busy) vm.dismissPendingInvitation() }, sheetState = state, containerColor = Palette.ground) {
        Column(
            Modifier.padding(Palette.gutter).navigationBarsPadding(),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            Box(Modifier.size(60.dp).clip(RoundedCornerShape(18.dp)).background(Palette.lime), contentAlignment = Alignment.Center) {
                Icon(Icons.Outlined.Group, contentDescription = null, tint = Palette.ink, modifier = Modifier.size(28.dp))
            }
            if (invitation != null) {
                Text(
                    "Join ${invitation.workspaceName ?: "this workspace"}?",
                    fontSize = 22.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = Palette.ink,
                    textAlign = TextAlign.Center,
                )
                Text(
                    "You were invited to a workspace on Calimero Issues. Joining lets you see and triage its issues.",
                    fontSize = 15.sp,
                    color = Palette.text2,
                    textAlign = TextAlign.Center,
                )
            } else {
                Text("This invitation cannot be read", fontSize = 20.sp, fontWeight = FontWeight.SemiBold, color = Palette.ink)
                Text("Ask for a new invite link.", fontSize = 15.sp, color = Palette.text2)
            }
            error?.let { Text(it, fontSize = 14.sp, color = Palette.danger, textAlign = TextAlign.Center) }
            if (invitation != null) {
                PrimaryButton(if (busy) "Joining…" else "Join workspace", {
                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                    busy = true
                    error = null
                    scope.launch {
                        try {
                            vm.join(invitation)
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            error = TrackerFormat.errorText(e)
                        }
                        busy = false
                    }
                }, busy = busy)
            }
            SecondaryButton("Not now", { vm.dismissPendingInvitation() }, enabled = !busy)
        }
    }
}
