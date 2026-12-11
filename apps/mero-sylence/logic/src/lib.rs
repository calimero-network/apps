//! Sylence: meeting transcripts and the action items taken from them, on core's
//! component SDK (`calimero-sdk`).
//!
//! An app instance is one workspace of meetings; the organization it lives in
//! decides who reaches it, and everyone who reaches it reads every meeting in
//! it. The browser extension records a call (the meeting tab's audio and the
//! microphone), turns speech into text on the laptop, and sends the text here
//! in batches of segments. Its audio can be kept too, the same way as an
//! uploaded recording's (`audioPart`, then `attachAudio`): files of the app,
//! sealed with the rest of the workspace.
//!
//! # Uploaded recordings
//!
//! A recording uploaded on the page (platform `upload`) is transcribed in the
//! browser like a call; its voices are told apart there and saved as
//! `others` lines named `Speaker 1`, `Speaker 2`, … Or Cloud AI transcribes it:
//! the page cuts the recording into pieces of at most 240 KiB and sends each
//! with `transcribePiece`; the workspace's Private Inference turns it into
//! timed text, and its lines are stored, unnamed, at the piece's place in the
//! recording (`transcribing` says how each piece went). The page names the
//! voices after, with `nameSegments`. The audio itself is sent
//! as the byte bodies of `audioPart` calls (at most 16 MiB each), and the
//! meeting holds a [`BlobRef`] to each part, which keeps them for as long as
//! the meeting names them. `audio` streams the parts back as one recording. `setSpeakerName` gives a
//! label a real name for everyone; `setInsights` keeps what the page worked
//! out about each person (tone, emotions, profile, key points).
//!
//! # Who may write what
//!
//! | what | who |
//! |---|---|
//! | start a meeting | any account that reaches the app |
//! | append, edit segments; rename, end, summarize a meeting | the meeting's recorder |
//! | send a piece of its recording to Cloud AI to transcribe (`transcribePiece`) | the meeting's recorder |
//! | delete a meeting | its recorder or the instance's owner |
//! | attach or remove a meeting's audio | the meeting's recorder |
//! | move a recording from one meeting to another (`moveAudio`) | the recorder of both |
//! | name a speaker, save the people insights | the meeting's recorder or the instance's owner |
//! | add an action item, tick it off, edit it | any account that reaches the app |
//! | remove an action item | its author, the meeting's recorder or the instance's owner |
//! | turn public sharing on or off (`setShareLink`, `clearShareLink`) | the instance's owner |
//! | share lines of a meeting (`shareLines`) | any account that reaches the app |
//! | stop a share | its author, the meeting's recorder or the instance's owner |
//! | read a share (`sharedExcerpt`, `sharedLines`) | a visitor of the workspace's share link |
//!
//! # Shared excerpts
//!
//! A share is a snapshot of lines someone picked from a meeting, stored here,
//! that anyone holding its address can read without an account. The address
//! carries the workspace, the token of the workspace's one share link and the
//! share's random id. The share link is one of core's public links of the
//! instance: its owner makes it with a passkey and records it here
//! (`setShareLink`); core admits the token's holders as anonymous visitors
//! (`Caller::Visitor`), limits how often each may call, and lets them call only
//! `sharedExcerpt` and `sharedLines`, the `#[app::public]` methods. A share answers only
//! through the link recorded here, and an unknown, stopped or expired id
//! answers the same refusal as a wrong one.
//!
//! # Segments
//!
//! A segment is one stretch of speech: its offset into the meeting, who spoke
//! (`you` for the microphone, `others` for the meeting tab), and the text. The
//! extension numbers them from 0 and resends a batch it is not sure arrived, so
//! `appendSegments` keeps the first copy of a number and skips the rest.

use calimero_sdk::files;
use calimero_sdk::prelude::*;
use serde::{Deserialize, Serialize};

// The typed client of the workspace's Private Inference (`uses.inference` in Cargo.toml).
app::uses!();
use uses::billing as bill;
use uses::inference as pi;

mod ai;
mod billing;
mod lens;

/// Rows one storage read returns.
const ROWS: u32 = 1_000;

const MAX_TITLE: usize = 200;
const MAX_URL: usize = 2_000;
const MAX_PLATFORM: usize = 40;
const MAX_MODEL: usize = 100;
const MAX_LANGUAGE: usize = 16;
const MAX_SEGMENT_TEXT: usize = 4_000;
const MAX_SUMMARY: usize = 20_000;
const MAX_ACTION: usize = 500;
const MAX_ASSIGNEE: usize = 100;
/// Segments one `appendSegments` takes.
const MAX_BATCH: usize = 100;
/// Segments one meeting keeps: about eight hours of speech in 3 s stretches.
const MAX_SEGMENTS: u32 = 10_000;
/// Action items one meeting keeps.
const MAX_ACTIONS: u32 = 500;
/// Segments one `transcript` page returns at most.
const MAX_PAGE: u32 = 500;
/// At most this many hits per search.
const MAX_HITS: u32 = 100;
/// Fuel one run may burn (core's `DEFAULT_FUEL`); reading lines stops at half of it.
const RUN_FUEL: u64 = 200_000_000;
const LINES_FUEL: u64 = RUN_FUEL / 2;
/// Bytes one run may write (core's `MAX_RUN_BYTES`).
const MAX_RUN_BYTES: usize = 1024 * 1024;
/// Measured fuel per line read, and per byte of its text: `(line, byte)`.
const SEARCH_FUEL: (u64, u64) = (14_000, 55);
const ANALYZE_FUEL: (u64, u64) = (10_000, 220);
const REVIEW_FUEL: (u64, u64) = (22_000, 120);
/// Measured fuel per meeting a search visits, and per byte of its title.
const SEARCH_MEETING_FUEL: (u64, u64) = (48_000, 55);
/// Text one analysis run reads: its started requests carry it about three times over.
const ANALYZE_RUN_BYTES: usize = MAX_RUN_BYTES / 4;
/// Rows a budgeted read takes from storage at a time.
const READ_ROWS: u32 = 100;
/// Segments one `deleteMeeting` call removes; the client calls again while some remain.
const DELETE_BATCH: u32 = 1_000;
/// The largest recording a meeting may name, all its parts together.
pub const MAX_AUDIO_BYTES: u64 = 49_545_216;
/// The parts a recording may be sent in: a call's byte body is at most 16 MiB.
pub const MAX_AUDIO_PARTS: u32 = 4;
/// The largest part: one call's byte body.
pub const MAX_AUDIO_PART_BYTES: u64 = 16 * 1024 * 1024;
/// Recordings one account may keep across the workspace (each up to [`MAX_AUDIO_BYTES`]).
pub const MAX_RECORDINGS_PER_ACCOUNT: u32 = 100;
/// The longest recording a meeting may name: the page refuses uploads over 3 h.
const MAX_AUDIO_MS: u32 = 5 * 60 * 60 * 1_000;
/// The content types a recording may have: what browsers play in `<audio>`.
const AUDIO_TYPES: [&str; 12] = [
    "audio/mpeg",
    "audio/mp4",
    "audio/x-m4a",
    "audio/aac",
    "audio/wav",
    "audio/x-wav",
    "audio/webm",
    "audio/ogg",
    "audio/flac",
    "audio/opus",
    "video/mp4",
    "video/webm",
];
/// The content types Cloud AI transcribes a piece as (Private Inference's `TranscribeRequest`).
const PIECE_TYPES: [&str; 5] = [
    "audio/webm",
    "audio/ogg",
    "audio/wav",
    "audio/mpeg",
    "audio/mp4",
];
/// The largest piece of audio Cloud AI takes in one request.
pub const MAX_PIECE_BYTES: usize = 240 * 1024;
/// Pieces one recording may be sent in: 3 hours in pieces of 3 s or more.
pub const MAX_PIECES: u32 = 4_000;
/// How often one piece is sent: the first try and two retries of a failed one.
pub const MAX_PIECE_TRIES: u32 = 3;
/// The Cloud AI requests (a piece to transcribe, one person's or the summary's analysis, a
/// review, a ranking) one account may start in 30 days, checked here on the node, whatever
/// its page does.
pub const MAX_CLOUD_AI_REQUESTS: u32 = 6_000;
/// The window [`MAX_CLOUD_AI_REQUESTS`] counts over, ms.
const CLOUD_AI_WINDOW_MS: u64 = 30 * 24 * 60 * 60 * 1_000;
/// Lines one piece may add. Piece `i`'s lines are numbered from `i * LINES_PER_PIECE`,
/// so the transcript stays in time order however the answers land.
pub const LINES_PER_PIECE: u32 = 100;
/// Cloud AI lines longer than this are split, as the page splits its own (`MAX_LINE_MS`).
const MAX_LINE_MS: u32 = 12_000;
/// The method of this app's action that sends a piece to Cloud AI.
const TRANSCRIBE_ACTION: &str = "aiTranscribe";
/// The method of this app's action that asks for notes on one chunk of a long meeting.
const NOTES_ACTION: &str = "aiNotes";
/// Cloud AI failure codes after which every later request fails the same way until someone
/// changes the setup: a client stops sending on the first. Any other code is worth a retry.
const FATAL_AI_CODES: [&str; 18] = [
    "not_linked",
    NO_CREDITS,
    "no_access",
    "over_monthly_limit",
    "request_over_limit",
    "model_not_allowed",
    "model_not_offered",
    "not_unit_admin",
    "out_of_requests",
    "not_set_up",
    "not_approved",
    "awaiting_approval",
    "egress_off",
    "limit_reached",
    "host_not_allowed",
    "not_declared",
    "outbound_off",
    "busy",
];
/// The code of a Cloud AI request refused because the workspace has no calls left
/// ([`billing`]): fatal until someone buys more.
const NO_CREDITS: &str = "no_credits";
/// What Sylence noted about a meeting's Cloud AI call ([`CallMark`]).
const CALL_HELD: &str = "held";
const CALL_CHARGED: &str = "charged";
const CALL_FREE: &str = "free";
const CALL_NONE: &str = "none";
/// The code of a Cloud AI failure that names none (an older Private Inference, a node's own reason).
const AI_FAILED: &str = "failed";
/// Speaker names one meeting keeps.
const MAX_ALIASES: usize = 50;
/// People one insights record describes.
const MAX_PEOPLE: usize = 50;
const MAX_TONE: usize = 40;
const MAX_PROFILE: usize = 1_000;
const MAX_KEY_POINTS: usize = 8;
const MAX_KEY_POINT: usize = 400;
const MAX_EMOTIONS: usize = 8;
const MAX_EMOTION: usize = 40;

/// Lines one share may hold.
pub const MAX_SHARE_LINES: usize = 500;
/// Characters of text one share may hold in all.
pub const MAX_SHARE_CHARS: usize = 250_000;
/// Shares one account may make in a clock hour.
pub const MAX_SHARES_PER_HOUR: u32 = 30;
/// Shares one account may keep at once (stopped and expired ones do not count).
pub const MAX_SHARES_PER_ACCOUNT: u32 = 500;
/// The longest a share may live, in days; 0 is until stopped.
const MAX_SHARE_DAYS: u32 = 365;
/// A public link's key: 32 bytes, hex.
const LINK_KEY_HEX: usize = 64;
const MAX_SHARE_NAME: usize = 80;
/// Lines one `sharedLines` page may hold.
const MAX_SHARE_PAGE: u32 = 200;
const HOUR_MS: u64 = 3_600_000;
const DAY_MS: u64 = 86_400_000;
/// What a visitor is told for every share it may not read.
const GONE: &str = "this link no longer works";

/// The speakers a segment may name.
pub const SPEAKERS: [&str; 2] = ["you", "others"];

// ── Arguments and stored values ──────────────────────────────────────────────

/// A meeting as it is stored.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingRow {
    pub title: String,
    /// `meet`, `zoom`, `teams` or `other`.
    pub platform: String,
    /// The call's address, as the extension saw it; may be empty.
    pub url: String,
    /// The speech model that wrote the transcript, e.g. `whisper-large-v3-turbo`.
    pub model: String,
    /// The spoken language, a BCP 47 tag such as `en`; empty when detected.
    pub language: String,
    pub recorder: String,
    pub started_at: u64,
    /// 0 while recording.
    pub ended_at: u64,
    /// The recording's length in ms, as the extension measured it.
    pub duration_ms: u32,
    pub summary: String,
    pub segments: u32,
    pub words: u32,
    /// The highest segment number appended plus one: where the next starts.
    pub next_seq: u32,
    /// The transcript was redone after the call (`dropSegments` from 0).
    #[serde(default)]
    pub revised: bool,
    /// The recording, when one was uploaded with the meeting.
    #[serde(default)]
    pub audio: Option<Audio>,
    /// Names given to speaker labels ("Speaker 1" → "Eve").
    #[serde(default)]
    pub aliases: Vec<SpeakerName>,
    /// Everyone who spoke, in the order they first did: who an action item
    /// from this meeting can be given to. Rows written before it have none.
    #[serde(default)]
    pub speakers: Vec<Speaker>,
    /// Everyone in the call was told it is recorded (the extension posted the
    /// notice in the call's chat). Rows written before it say no.
    #[serde(default)]
    pub notified: bool,
    /// The transcript's version: one more each time it is appended to, edited or cut,
    /// not when Cloud AI's own transcription adds lines. A meeting's Cloud AI call is held
    /// per version (`billing::meeting_key`): the same transcript runs again free.
    #[serde(default)]
    pub content: u32,
}

/// One line's speaker name, as `nameSegments` sets it.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SegmentName {
    pub seq: u32,
    pub name: String,
}

/// Lines one `nameSegments` call may name.
pub const MAX_NAMED: usize = 500;

/// Someone who spoke in a meeting: `you` or `others`, and the name the call or
/// the upload gave them ("Eve", "Speaker 2"); empty when there was none.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct Speaker {
    pub speaker: String,
    pub name: String,
}

/// A meeting's recording: one of the app's blobs.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct Audio {
    /// The recording's first (often only) part; in JSON its id, 64 lowercase hex digits.
    pub blob: BlobRef,
    /// Its other parts, in order; the recording is `blob` then these.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub more: Vec<BlobRef>,
    /// The content type the browser plays it as, e.g. `audio/mpeg`.
    pub mime: String,
    /// Bytes, as the node recorded the upload.
    pub size: u32,
    /// The recording's length in ms, as the page decoded it.
    pub duration_ms: u32,
}

/// A name for a speaker label.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SpeakerName {
    /// The label the lines carry: their `name`, or `you` / `others` when they have none.
    pub label: String,
    pub name: String,
}

/// One emotion's share of a person's lines, in thousandths.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EmotionShare {
    pub label: String,
    pub share: u32,
}

/// What the page worked out about one person in the meeting.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PersonInsight {
    /// The speaker label, as in [`SpeakerName::label`].
    pub label: String,
    /// One word or two: `enthusiastic`, `neutral`, `concerned`, …
    pub tone: String,
    /// A sentence or two on how they came across.
    pub profile: String,
    /// The strongest emotions, largest first.
    pub emotions: Vec<EmotionShare>,
    /// What they said that mattered.
    pub key_points: Vec<String>,
}

/// The people insights, as the page sends them.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InsightsInput {
    /// The models that produced them, e.g. `go-emotions + qwen2.5-1.5b`.
    pub model: String,
    pub people: Vec<PersonInsight>,
}

/// The people insights as stored and read.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct Insights {
    pub model: String,
    pub people: Vec<PersonInsight>,
    pub updated_by: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub updated_at: u64,
}

/// One stretch of speech, as the extension sends it.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SegmentInput {
    pub seq: u32,
    /// From the start of the recording, in ms.
    pub start_ms: u32,
    pub end_ms: u32,
    /// `you` or `others`.
    pub speaker: String,
    /// Who spoke, as the call page showed it ("Eve"); empty when unknown.
    #[serde(default)]
    pub name: String,
    pub text: String,
}

/// A segment as it is stored.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentRow {
    pub start_ms: u32,
    pub end_ms: u32,
    pub speaker: String,
    /// Rows written before speaker names have none.
    #[serde(default)]
    pub name: String,
    pub text: String,
    /// Set when someone corrected the text after it was transcribed.
    pub edited: bool,
}

/// A meeting's lines by number, in order.
type Lines = Vec<(u32, SegmentRow)>;

/// An action item as it is stored.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionRow {
    pub meeting_id: String,
    pub text: String,
    /// Who should do it, as free text ("Eve", "design team"); may be empty.
    pub assignee: String,
    pub done: bool,
    /// The segment it was taken from, if any.
    pub source_seq: Option<u32>,
    pub created_by: String,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Clone, Debug, Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct MeetingView {
    pub id: String,
    pub title: String,
    pub platform: String,
    pub url: String,
    pub model: String,
    pub language: String,
    pub recorder: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub started_at: u64,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub ended_at: u64,
    pub duration_ms: u32,
    pub summary: String,
    pub segments: u32,
    pub words: u32,
    pub next_seq: u32,
    /// The transcript was redone from the recording after the call.
    pub revised: bool,
    pub live: bool,
    pub open_actions: u32,
    /// The uploaded recording, if any.
    pub audio: Option<Audio>,
    pub speaker_names: Vec<SpeakerName>,
    /// Everyone who spoke, in the order they first did.
    pub speakers: Vec<Speaker>,
    /// The call was told it is recorded, in its own chat.
    pub notified: bool,
}

#[derive(Clone, Debug, Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct SegmentView {
    pub seq: u32,
    pub start_ms: u32,
    pub end_ms: u32,
    pub speaker: String,
    /// Who spoke, from the call page; empty when unknown.
    pub name: String,
    pub text: String,
    pub edited: bool,
}

#[derive(Clone, Debug, Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptPage {
    pub segments: Vec<SegmentView>,
    /// The `fromSeq` of the next page, or `None` at the end.
    pub next: Option<u32>,
}

#[derive(Clone, Debug, Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct ActionView {
    pub id: String,
    pub meeting_id: String,
    pub text: String,
    pub assignee: String,
    pub done: bool,
    pub source_seq: Option<u32>,
    pub created_by: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub created_at: u64,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub updated_at: u64,
}

/// A place where a search matched: a meeting's title (`seq` empty) or one of its lines.
#[derive(Clone, Debug, Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub meeting_id: String,
    pub title: String,
    pub platform: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub started_at: u64,
    /// The matching line, or `None` when the title matched.
    pub seq: Option<u32>,
    pub start_ms: Option<u32>,
    pub speaker: Option<String>,
    /// The line's speaker name, when the call page showed one.
    pub name: Option<String>,
    pub text: Option<String>,
}

#[derive(Clone, Debug, Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub hits: Vec<SearchHit>,
    /// The search stopped at its limit: there may be more.
    pub more: bool,
    /// The search read all one run can before the oldest line: where to search on from.
    pub next: Option<SearchFrom>,
    /// The lines it read.
    pub scanned: u32,
}

/// Where a search goes on from: line `seq` of a meeting (none: its title), then the
/// meetings older than it.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct SearchFrom {
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub started_at: u64,
    pub meeting_id: String,
    pub seq: Option<u32>,
}

#[derive(Clone, Debug, Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct AppendResult {
    /// Segments stored by this call.
    pub added: u32,
    /// Segments skipped because their number was already stored.
    pub skipped: u32,
    pub next_seq: u32,
}

#[derive(Clone, Debug, Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct DeleteResult {
    /// Segments still to remove; call `deleteMeeting` again until 0.
    pub remaining: u32,
}

#[derive(Clone, Debug, Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct DropResult {
    pub removed: u32,
    /// Segments before `beforeSeq` still to remove; call again until 0.
    pub remaining: u32,
}

/// The workspace's share link: one of core's public links of the instance.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareLinkRow {
    /// The link's key (hex), as core answered it.
    pub link: String,
    /// The link's token: members put it in the addresses they share.
    pub token: String,
    /// ms; 0 for none.
    pub expires_at: u64,
    pub created_by: String,
    pub created_at: u64,
}

/// One shared line, a row of its own under `(shareId, index)`.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct SharedLine {
    /// Who spoke: an index into the share's `speakers` (0 first to speak).
    pub voice: u32,
    /// ms from the start of the call; `None` when times were left out.
    pub start_ms: Option<u32>,
    pub text: String,
}

/// A share as it is stored: a snapshot, never read from the meeting again.
/// Its lines are rows of their own (`share_lines`).
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareRow {
    pub meeting_id: String,
    pub created_by: String,
    /// How the sharer is named on the page; may be empty.
    pub shared_by: String,
    pub created_at: u64,
    /// ms; 0 until stopped.
    pub expires_at: u64,
    pub title: String,
    pub platform: String,
    pub started_at: u64,
    /// Who spoke, in the order they first did: names, or "Speaker N" when names were left out.
    pub speakers: Vec<String>,
    pub lines: u32,
}

/// Shares one account made in one clock hour.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareHour {
    pub hour: u64,
    pub count: u32,
}

/// Whether the workspace shares, and the token members put in share addresses.
#[derive(Clone, Debug, Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct ShareLinkStatus {
    pub enabled: bool,
    pub token: Option<String>,
}

/// A share as members list it: never its lines.
#[derive(Clone, Debug, Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct ShareView {
    pub id: String,
    pub meeting_id: String,
    pub created_by: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub created_at: u64,
    /// 0 until stopped.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub expires_at: u64,
    pub lines: u32,
}

/// What a share link's visitor reads first: the snapshot's heading; its
/// lines come in pages (`sharedLines`).
#[derive(Clone, Debug, Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct SharedExcerpt {
    pub title: String,
    pub platform: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub started_at: u64,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub shared_at: u64,
    /// How the sharer is named; may be empty.
    pub shared_by: String,
    /// 0 until stopped.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub expires_at: u64,
    pub speakers: Vec<String>,
    pub lines: u32,
}

// ── Collections ──────────────────────────────────────────────────────────────

/// What a collection is: a plain group of meetings, or interviews read
/// against a brief for a role (its lens).
pub const FOLDER_KINDS: [&str; 2] = ["plain", "interview"];
/// Characters of a collection's name.
pub const MAX_FOLDER_NAME: usize = 80;
/// Collections a workspace keeps.
pub const MAX_FOLDERS: u32 = 200;
/// Meetings one collection holds. A meeting may be in several collections.
pub const MAX_FOLDER_MEETINGS: u32 = 100;
/// The brief: the role's title, the free text, questions and weighted criteria.
pub const MAX_ROLE: usize = 120;
pub const MAX_BRIEF_TEXT: usize = 2_000;
pub const MAX_QUESTIONS: usize = 12;
pub const MAX_QUESTION: usize = 300;
pub const MAX_CRITERIA: usize = 8;
pub const MAX_CRITERION: usize = 120;
/// A criterion weighs 1 to this.
pub const MAX_WEIGHT: u32 = 5;
/// Characters of a review's cache key (the page's hash of the brief and the call).
const MAX_LENS_KEY: usize = 64;

/// A collection as it is stored.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderRow {
    pub name: String,
    /// One of [`FOLDER_KINDS`].
    pub kind: String,
    pub created_by: String,
    pub created_at: u64,
    pub updated_at: u64,
    /// Meetings in it.
    pub meetings: u32,
    /// What the lens reads the calls against; empty until someone writes it.
    #[serde(default)]
    pub brief: Brief,
    #[serde(default)]
    pub brief_by: String,
    #[serde(default)]
    pub brief_at: u64,
}

/// One criterion of a brief and how much it counts (1 to [`MAX_WEIGHT`]).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Criterion {
    pub name: String,
    pub weight: u32,
}

/// The team's brief for a role: what the lens judges each call against.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Brief {
    /// The job title.
    pub role: String,
    /// What the role needs.
    pub needs: String,
    /// What to look for in a person.
    pub look_for: String,
    /// Questions or topics every call should cover.
    pub questions: Vec<String>,
    pub criteria: Vec<Criterion>,
}

#[derive(Clone, Debug, Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct FolderView {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub created_by: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub created_at: u64,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub updated_at: u64,
    pub meetings: u32,
    pub brief: Brief,
    pub brief_by: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub brief_at: u64,
    /// The caller may rename it, change its kind and delete it.
    pub can_manage: bool,
}

/// A meeting's place in a collection, as stored.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderEntry {
    pub added_by: String,
    pub added_at: u64,
    /// The speaker label the team confirmed as the candidate; empty: not confirmed yet.
    #[serde(default)]
    pub candidate: String,
    /// The speaker labels confirmed as interviewers.
    #[serde(default)]
    pub interviewers: Vec<String>,
    #[serde(default)]
    pub roles_by: String,
    #[serde(default)]
    pub roles_at: u64,
}

/// A meeting in a collection.
#[derive(Clone, Debug, Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct FolderMeeting {
    pub meeting: MeetingView,
    pub added_by: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub added_at: u64,
    /// Who's who, as confirmed; an empty candidate is not confirmed yet.
    pub candidate: String,
    pub interviewers: Vec<String>,
    pub roles_by: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub roles_at: u64,
}

/// A score from 0 to 100 and why.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Score {
    pub score: u32,
    pub note: String,
}

/// A line of the call, quoted as evidence.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Quote {
    pub seq: u32,
    pub start_ms: u32,
    pub text: String,
}

/// How well one question asked in the call was answered.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnswerReview {
    pub question: String,
    pub score: u32,
    pub note: String,
    /// How sure the grade is, 0–100: lower when quotes did not hold up (`lens::confidence`).
    pub confidence: u32,
    pub quotes: Vec<Quote>,
}

/// One criterion of the brief, judged on the call.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CriterionScore {
    pub name: String,
    pub score: u32,
    pub note: String,
}

/// One call's review, as the page (or the app's Cloud AI action) sends it.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewInput {
    /// The page's hash of the brief, the candidate and the transcript: a
    /// review whose key still matches needs no new run.
    pub key: String,
    /// The speaker label judged.
    pub candidate: String,
    /// The name it is shown as.
    pub name: String,
    pub model: String,
    pub attitude: Option<Score>,
    pub answers: Vec<AnswerReview>,
    pub criteria: Vec<CriterionScore>,
    pub risk: String,
    pub summary: String,
}

/// One call's review, as stored and read. `knowledge` and `overall` are the
/// contract's, from the scores and the brief's weights (`lens::overall`).
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub meeting_id: String,
    pub key: String,
    pub candidate: String,
    pub name: String,
    pub model: String,
    pub overall: u32,
    pub attitude: Option<Score>,
    pub knowledge: Option<u32>,
    pub answers: Vec<AnswerReview>,
    pub criteria: Vec<CriterionScore>,
    pub risk: String,
    pub summary: String,
    pub updated_by: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub updated_at: u64,
}

/// The comparison, as the page sends it: who fits best and why.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportInput {
    pub key: String,
    pub model: String,
    /// The meeting of the best fit; empty for the top score.
    pub best: String,
    pub reason: String,
    /// The main risk of each candidate, by their call.
    pub risks: Vec<RiskNote>,
}

/// One candidate's main risk, as the comparison wrote it.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RiskNote {
    pub meeting_id: String,
    pub text: String,
}

/// The comparison as stored and read: the calls ranked by their reviews.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub key: String,
    pub model: String,
    /// Meeting ids, best overall score first.
    pub order: Vec<String>,
    pub best: String,
    pub reason: String,
    pub risks: Vec<RiskNote>,
    pub updated_by: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub updated_at: u64,
}

/// A line the model was shown: its number and where it starts.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct LineRef {
    pub seq: u32,
    pub start_ms: u32,
}

/// One call for the model (`aiReview`).
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct ReviewJob {
    pub folder_id: String,
    pub meeting_id: String,
    pub key: String,
    pub candidate: String,
    pub name: String,
    pub model: String,
    pub title: String,
    pub brief: Brief,
    /// The page's attitude score (emotion model and talk stats), saved as is.
    pub attitude: Option<Score>,
    pub text: String,
    pub lines: Vec<LineRef>,
    /// The key its Cloud AI call is held under ([`billing`]).
    #[serde(default)]
    pub call: String,
}

/// The comparison for the model (`aiRank`): the candidates in score order.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct RankJob {
    pub folder_id: String,
    pub key: String,
    pub model: String,
    pub brief: Brief,
    pub ids: Vec<String>,
    pub names: Vec<String>,
    pub overall: Vec<u32>,
    pub text: String,
    /// The key its Cloud AI call is held under ([`billing`]).
    #[serde(default)]
    pub call: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveReview<'a> {
    request_id: &'a str,
    review: ReviewInput,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveReport<'a> {
    request_id: &'a str,
    report: ReportInput,
}

// ── State ────────────────────────────────────────────────────────────────────

/// One person's lines for the model (`aiPerson`): the meeting, the speaker key
/// the insight is saved under, the name the model is told, and the lines.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct PersonJob {
    pub meeting_id: String,
    pub key: String,
    pub name: String,
    pub model: String,
    pub text: String,
    /// The chunked request this one finishes, its `text` the notes on each chunk; else empty.
    #[serde(default)]
    pub chunked: String,
    /// The key its Cloud AI call is held under ([`billing`]).
    #[serde(default)]
    pub call: String,
}

/// The whole meeting for the model (`aiSummary`).
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct SummaryJob {
    pub meeting_id: String,
    pub model: String,
    pub text: String,
    /// The chunked request this one finishes, its `text` the notes on each chunk; else empty.
    #[serde(default)]
    pub chunked: String,
    /// Action items the answer replaces: each still untouched when it lands is removed.
    #[serde(default)]
    pub replace: Vec<String>,
    /// The key its Cloud AI call is held under ([`billing`]).
    #[serde(default)]
    pub call: String,
}

/// One chunk of a meeting too long for one request, for the model to take notes on (`aiNotes`).
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct NotesJob {
    /// The chunked request the notes are for.
    pub chunked: String,
    /// The chunk's place, from 0, among `chunks`.
    pub chunk: u32,
    pub chunks: u32,
    pub meeting_id: String,
    pub model: String,
    /// The participant whose lines these are; empty for the whole meeting.
    pub about: String,
    /// The most bytes the notes may take.
    pub max: u32,
    pub text: String,
    /// The key its Cloud AI call is held under ([`billing`]).
    #[serde(default)]
    pub call: String,
}

/// A request too long to send whole, read in chunks: the request sent once every chunk's
/// notes are in (its job's `text` what the notes follow), and the notes so far ("" not yet).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Chunked {
    pub request: AiRequest,
    pub notes: Vec<String>,
    /// The actions it started: one per chunk, then the request over the notes.
    pub actions: Vec<String>,
    /// The chunks after the first, started once the first one's notes land: a request
    /// Cloud AI fails sends one chunk, not all of them.
    #[serde(default)]
    pub waiting: Vec<NotesJob>,
}

/// A long meeting's analysis read in parts: its chunked requests are `<analysis>/` (the
/// summary) and `<analysis>/<speaker key>`.
struct AnalyzePart {
    meeting_id: String,
    model: String,
    /// The key the analysis's Cloud AI call is held under.
    call: String,
    analysis: String,
    /// The first part's summary request carries it; later parts leave it empty.
    replace: Vec<String>,
}

/// `aiAnalyzeRest`'s arguments.
#[derive(Serialize)]
struct RestArg<'a> {
    analysis: &'a str,
}

/// `analyzePart`'s arguments: the analysis, and the key of the action reading it.
#[derive(Serialize)]
struct PartArg<'a> {
    analysis: &'a str,
    action: &'a str,
}

/// An action's arguments by parameter name: `aiPerson(job)`, `aiSummary(job)`.
#[derive(Serialize)]
struct JobArg<'a, T> {
    job: &'a T,
}

/// What an answer to `aiPerson` saves through `saveAiPerson`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SavePerson<'a> {
    request_id: &'a str,
    person: PersonInsight,
}

/// `chunkActions`' arguments.
#[derive(Serialize)]
struct ChunkedArg<'a> {
    chunked: &'a str,
}

/// What an answer to `aiNotes` keeps through `saveAiNotes`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveNotes<'a> {
    request_id: &'a str,
    notes: String,
}

/// What an answer to `aiSummary` saves through `saveAiSummary`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveSummary<'a> {
    request_id: &'a str,
    summary: String,
    actions: Vec<AiActionInput>,
}

/// An action item a model found, as `saveAiSummary` takes it.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiActionInput {
    pub text: String,
    pub assignee: String,
}

/// The name a speaker label was given (`setSpeakerName`), if any.
fn alias_of(aliases: &[SpeakerName], label: &str) -> Option<String> {
    aliases
        .iter()
        .find(|a| a.label == label)
        .map(|a| a.name.clone())
}

/// The method of this app Private Inference tells when an answer lands.
const AI_CALLBACK: &str = "aiAnswered";

/// A Cloud AI request on its way, by Private Inference's request id: what the
/// answer is for, so `aiAnswered` can save it.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct AiRequest {
    /// The action that sent it, which says what the answer is: `aiPerson`,
    /// `aiSummary`, `aiNotes`, `aiReview`, `aiRank` or `aiTranscribe`.
    pub method: String,
    /// The meeting it reads; empty for a collection's comparison.
    pub meeting_id: String,
    /// The collection, for a review or a comparison; else empty.
    pub folder_id: String,
    pub model: String,
    /// The account that asked: it is told when the answer fails.
    pub by: String,
    /// The action's job, as JSON (`PersonJob`, `SummaryJob`, `NotesJob`, `ReviewJob`,
    /// `RankJob`, `PieceJob`).
    pub job: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub sent_at: u64,
    /// The key its Cloud AI call is held under ([`billing`]); empty when none.
    #[serde(default)]
    pub call: String,
}

/// What an action records with `trackAi` once Private Inference took its request.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Track<'a> {
    request_id: &'a str,
    method: &'a str,
    meeting_id: &'a str,
    folder_id: &'a str,
    model: &'a str,
    job: String,
    chunked: &'a str,
    call: &'a str,
}

/// `claimAi`'s arguments.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Claim<'a> {
    action: &'a str,
    method: &'a str,
    meeting_id: &'a str,
    folder_id: &'a str,
}

/// `aiRead`'s and `mayReadAi`'s arguments.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RequestArg<'a> {
    request_id: &'a str,
}

/// `failAi`'s arguments.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FailArgs<'a> {
    request_id: &'a str,
    reason: &'a str,
    code: &'a str,
}

/// One piece of a meeting's recording for Cloud AI to transcribe (`aiTranscribe`):
/// where its lines go, and how to read its audio.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct PieceJob {
    pub meeting_id: String,
    /// The piece's number in the recording: its lines are numbered from `index * 100`.
    pub index: u32,
    /// Where the piece starts in the recording, in ms.
    pub start_ms: u32,
    /// One of [`PIECE_TYPES`].
    pub mime: String,
    /// A 2- or 3-letter code; empty to detect it.
    pub language: String,
    /// Who the lines are said by, `you` or `others`; none for `others`.
    #[serde(default)]
    pub speaker: Option<String>,
    /// The key its Cloud AI call is held under ([`billing`]).
    #[serde(default)]
    pub call: String,
}

/// `aiTranscribe`'s arguments: the job, and the piece's bytes as base64url.
#[derive(Serialize)]
struct PieceArgs<'a> {
    job: &'a PieceJob,
    #[serde(with = "calimero_sdk::json::bytes_b64url")]
    audio: &'a [u8],
}

/// A piece sent to Cloud AI, as it is stored.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PieceRow {
    pub start_ms: u32,
    /// `sent`, `done` or `failed`.
    pub status: String,
    /// Why it failed; empty otherwise.
    pub reason: String,
    /// Its Cloud AI code, once failed; empty otherwise.
    #[serde(default)]
    pub code: String,
    /// The lines it added, once done.
    pub lines: u32,
    /// The `aiTranscribe` action that sent it.
    pub action_id: String,
    /// Who sent it.
    pub by: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub updated_at: u64,
    /// How many times it was sent.
    #[serde(default)]
    pub tries: u32,
}

/// A whole Cloud AI request the app started, until its action claims it (`claimAi`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartedAi {
    pub method: String,
    pub meeting_id: String,
    pub folder_id: String,
    pub by: String,
}

/// What Sylence noted about a Cloud AI call, by its key: `held` (the Billing member holds
/// it), `charged` (spent: the same work runs again free) or `free` (billing is off), with
/// when.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallMark {
    pub state: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub at: u64,
}

/// `billedCall`'s and `dropHeldCall`'s arguments.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CallArg<'a> {
    key: &'a str,
}

/// The workspace's billing, as the Billing page shows it (`billingStatus`).
#[derive(Clone, Debug, Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct BillingStatus {
    /// Whether the workspace has a Billing member: `false` for one created before Sylence
    /// used Billing, until it is updated. Nothing is charged without one.
    pub linked: bool,
    /// What the workspace has: its balances (Cloud AI calls under `calls`), plans and
    /// whether billing is set up (`configured`); none without a member.
    pub account: Option<bill::Account>,
    /// Whether the caller may buy here: the workspace's owner and its organization's
    /// members, not guests.
    pub can_buy: bool,
    /// Whether the caller may manage billing (the customer portal): the workspace's owner
    /// and its organization's admins.
    pub can_manage: bool,
    /// Whether the caller owns the workspace.
    pub owner: bool,
}

/// The Cloud AI requests an account started in the current window ([`MAX_CLOUD_AI_REQUESTS`]).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudAiSpent {
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub window: u64,
    pub requests: u32,
}

/// How one piece sent to Cloud AI went (`transcribing`).
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct PieceView {
    pub index: u32,
    pub start_ms: u32,
    /// `sent` (on its way), `done` or `failed`.
    pub status: String,
    pub reason: String,
    /// Why it failed, as `CloudAi`'s `code`, and whether that stops every later piece.
    pub code: String,
    pub fatal: bool,
    pub lines: u32,
    /// The action that sent it, as `transcribePiece` answered it.
    pub action_id: String,
}

/// `transcribing`'s arguments, as an action asks it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PiecesFrom<'a> {
    meeting_id: &'a str,
    from_index: u32,
}

/// A line of a Cloud AI transcript, placed in the recording, as `saveAiTranscript` takes it.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloudLine {
    pub start_ms: u32,
    pub end_ms: u32,
    pub text: String,
}

/// What a transcript from `aiTranscribe` saves through `saveAiTranscript`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveTranscript<'a> {
    request_id: &'a str,
    lines: Vec<CloudLine>,
}

/// The piece's transcript, from Private Inference's answer.
fn transcript_of(c: pi::Completion) -> app::Result<pi::Transcript> {
    match c.status.as_str() {
        "done" => c
            .transcript
            .ok_or_else(|| cloud_ai("bad_answer", "Cloud AI sent no transcript")),
        _ => Err(failed_completion(c)),
    }
}

/// A request Private Inference settled as failed, with its code (none from an older release).
fn failed_completion(c: pi::Completion) -> AppError {
    let message = c
        .error
        .unwrap_or_else(|| format!("the request is {}", c.status));
    cloud_ai(c.code.as_deref().unwrap_or(AI_FAILED), message)
}

/// The lines of a piece's transcript, placed in the recording: at most
/// [`LINES_PER_PIECE`], the rest joined to the last.
fn piece_lines(job: &PieceJob, transcript: &pi::Transcript) -> Vec<CloudLine> {
    let stretches: Vec<ai::Timed> = transcript
        .segments
        .iter()
        .map(|s| ai::Timed {
            start: s.start,
            end: s.end,
            text: s.text.clone(),
        })
        .collect();
    let mut lines: Vec<CloudLine> = ai::cloud_lines(job.start_ms, &stretches, MAX_LINE_MS)
        .into_iter()
        .map(|l| CloudLine {
            start_ms: l.start_ms,
            end_ms: l.end_ms,
            text: l.text,
        })
        .collect();
    let keep = LINES_PER_PIECE as usize;
    if lines.len() > keep {
        let rest: Vec<CloudLine> = lines.split_off(keep);
        if let Some(last) = lines.last_mut() {
            for l in rest {
                last.text.push(' ');
                last.text.push_str(&l.text);
                last.end_ms = last.end_ms.max(l.end_ms);
            }
        }
    }
    for l in &mut lines {
        l.text = ai::cut(&l.text, MAX_SEGMENT_TEXT);
    }
    lines
}

/// Saves a piece's transcript through the method only the app's own actions reach;
/// why not, in words.
fn save_transcript(
    ctx: &mut ActionCtx,
    request_id: &str,
    request: &AiRequest,
    transcript: &pi::Transcript,
) -> app::Result<()> {
    let saved = job_of::<PieceJob>(request).and_then(|job| {
        ctx.call::<(), _>(
            "saveAiTranscript",
            &SaveTranscript {
                request_id,
                lines: piece_lines(&job, transcript),
            },
        )
    });
    saved.map_err(|e| cloud_ai("bad_answer", message_of(&e)))
}

/// A refusal from Private Inference, with its code, so the page can say what to do.
fn cloud_refusal(e: pi::Error) -> AppError {
    let (code, message) = match e {
        pi::Error::NoAccess => (
            "no_access",
            "this workspace's Cloud AI does not let Sylence ask it".to_owned(),
        ),
        pi::Error::ModelNotAllowed { model } => (
            "model_not_allowed",
            format!("this workspace's Cloud AI does not allow {model}"),
        ),
        pi::Error::ModelNotOffered { model } => (
            "model_not_offered",
            format!("Cloud AI does not offer {model}"),
        ),
        pi::Error::OverMonthlyLimit { .. } => (
            "over_monthly_limit",
            "this workspace used its Cloud AI allowance for the month".to_owned(),
        ),
        pi::Error::RequestOverLimit { .. } => (
            "request_over_limit",
            "the request is larger than this workspace's Cloud AI allowance".to_owned(),
        ),
        pi::Error::TooLarge { what, max } => (
            "request_too_large",
            format!("Cloud AI takes at most {max} for {what}"),
        ),
        pi::Error::NotUnitAdmin => (
            "not_unit_admin",
            "this workspace's Cloud AI was attached to it, not created with it, so Sylence \
             cannot choose its models"
                .to_owned(),
        ),
        pi::Error::BadMessage { reason } => ("bad_message", reason),
        other => ("refused", format!("Cloud AI refused the request: {other}")),
    };
    cloud_ai(code, message)
}

/// The workspace's Private Inference, created with it (`uses.inference`).
fn endpoint() -> app::Result<pi::Client> {
    pi::Client::linked().ok_or_else(|| {
        cloud_ai(
            "not_linked",
            "this workspace has no Cloud AI endpoint yet; update Sylence to create one",
        )
    })
}

/// Whether the caller is the workspace's Private Inference.
fn from_endpoint() -> app::Result<()> {
    let ours = env::linked(pi::NAME);
    match env::caller() {
        Caller::App(app) if ours.as_deref() == Some(app.as_str()) => Ok(()),
        _ => Err(forbidden("only this workspace's Cloud AI answers here")),
    }
}

/// Whether the caller is an account, or else the workspace's Private Inference.
fn account_or_endpoint() -> app::Result<()> {
    match env::caller() {
        Caller::App(_) => from_endpoint(),
        _ => Ok(()),
    }
}

/// The models the workspace's Private Inference allows: [`ai::CLOUD_MODELS`].
fn cloud_models() -> Vec<String> {
    ai::CLOUD_MODELS.iter().map(|m| (*m).to_owned()).collect()
}

/// Hands one request to the workspace's Private Inference, naming
/// [`AI_CALLBACK`]; its request id. An endpoint that does not allow the model
/// yet (one made before Sylence chose its models) is given
/// [`ai::CLOUD_MODELS`] once, as its admin, and asked again.
async fn send_request(body: Vec<u8>) -> app::Result<String> {
    let client = endpoint()?;
    let mut request: pi::ChatRequest = serde_json::from_slice(&body)
        .map_err(|e| invalid(format!("the request does not read: {e}")))?;
    request.callback = Some(AI_CALLBACK.to_owned());
    match client.complete(&request).await {
        Err(pi::Error::ModelNotAllowed { .. }) => {
            client
                .set_models_from_unit(&cloud_models())
                .await
                .map_err(cloud_refusal)?;
            client.complete(&request).await.map_err(cloud_refusal)
        }
        answered => answered.map_err(cloud_refusal),
    }
}

/// One Cloud AI request from action `method`: sent to Private Inference, and
/// recorded with its job (`trackAi`) for the answer `aiAnswered` brings.
/// `call` is the key its Cloud AI call is held under.
fn ask_cloud<J: Serialize>(
    ctx: &mut ActionCtx,
    method: &str,
    (meeting_id, folder_id, model, call): (&str, &str, &str, &str),
    chunked: &str,
    body: Vec<u8>,
    job: &J,
) -> app::Result<()> {
    let request_id = match app::block_on(send_request(body)) {
        Ok(id) => id,
        Err(e) => {
            release_if_fatal(ctx, call, &e);
            return Err(e);
        }
    };
    let job = to_json(job)?;
    ctx.call::<(), _>(
        "trackAi",
        &Track {
            request_id: &request_id,
            method,
            meeting_id,
            folder_id,
            model,
            job,
            chunked,
            call,
        },
    )
}

/// Whether `e` stops every later Cloud AI request the same way.
fn is_fatal(e: &AppError) -> bool {
    FATAL_AI_CODES.contains(&ai_code(e).as_str())
}

/// After a fatal failure of a request whose Cloud AI call is held under `call`, gives the
/// call back when nothing for it was saved yet (Sylence's note still says `held`): the work
/// costs nothing. Best effort: a hold not given back is given back by the Billing member
/// after `billing::HOLD_SECS`. A failure worth a retry keeps the call held for the retry.
fn release_if_fatal(ctx: &mut ActionCtx, call: &str, e: &AppError) {
    if call.is_empty() || !is_fatal(e) {
        return;
    }
    let held = ctx
        .call::<bool, _>("dropHeldCall", &CallArg { key: call })
        .unwrap_or(false);
    if held {
        app::block_on(billing::release(call));
    }
}

/// `sent`, or, for a request read in chunks, its refusal told as `AiFailed` (`failAi`): one
/// chunk's or the final request's refusal ends the whole request.
fn or_fail_chunked(ctx: &mut ActionCtx, chunked: &str, sent: app::Result<()>) -> app::Result<()> {
    match sent {
        Err(e) if !chunked.is_empty() => ctx.call::<(), _>(
            "failAi",
            &FailArgs {
                request_id: chunked,
                reason: &message_of(&e),
                code: &ai_code(&e),
            },
        ),
        other => other,
    }
}

/// Whether this action acts for chunked request `chunked`: false once the request has
/// ended (another chunk failed); refused when the request did not start it for chunk
/// `chunk` (`None`: the request over the notes), as when a client starts it itself.
fn acts_for(ctx: &mut ActionCtx, chunked: &str, chunk: Option<u32>) -> app::Result<bool> {
    let actions: Vec<String> = ctx.view("chunkActions", &ChunkedArg { chunked })?;
    if actions.is_empty() {
        return Ok(false);
    }
    let started = match chunk {
        Some(i) => actions.get(i as usize),
        None => actions.last(),
    };
    if started != Some(&ctx.key()) {
        return Err(forbidden("only analyzeWithAi reads a meeting in chunks"));
    }
    Ok(true)
}

/// Refuses a whole Cloud AI request a client started itself: only the methods that
/// check who may ask and charge the request start one (`claimAi`).
fn claim(ctx: &mut ActionCtx, method: &str, meeting_id: &str, folder_id: &str) -> app::Result<()> {
    let action = ctx.key();
    ctx.call(
        "claimAi",
        &Claim {
            action: &action,
            method,
            meeting_id,
            folder_id,
        },
    )
}

/// An error's message, as `AiFailed` tells it.
fn message_of(e: &AppError) -> String {
    match e.fields.get("message") {
        Some(serde_json::Value::String(m)) => m.clone(),
        _ => e.to_string(),
    }
}

/// A job as `trackAi` stores it.
fn to_json<J: Serialize>(job: &J) -> app::Result<String> {
    serde_json::to_string(job).map_err(|e| invalid(e.to_string()))
}

/// A job as `trackAi` stored it.
fn job_of<T: serde::de::DeserializeOwned>(request: &AiRequest) -> app::Result<T> {
    serde_json::from_str(&request.job).map_err(|e| invalid(format!("the job does not read: {e}")))
}

/// What the model answered: its message's text; an answer its budget cut off does not read.
fn answer_text(c: pi::Completion) -> app::Result<String> {
    match c.status.as_str() {
        "done" => match c.answer {
            Some(a) if a.finish_reason == "length" => Err(cloud_ai(
                "cut_off",
                format!(
                    "the model ran out of tokens: its answer was cut off at {} tokens",
                    a.usage.completion_tokens
                ),
            )),
            Some(pi::Answer {
                message:
                    pi::Message::Assistant {
                        content: Some(text),
                        ..
                    },
                ..
            }) if !text.trim().is_empty() => Ok(text),
            _ => Err(cloud_ai("bad_answer", "the model answered no text")),
        },
        _ => Err(failed_completion(c)),
    }
}

/// Saves `text`, the model's answer to `request_id`, as what the request was
/// for, through the method only the app's own actions reach; why not, in words.
fn save_answer(
    ctx: &mut ActionCtx,
    request_id: &str,
    request: &AiRequest,
    text: &str,
) -> app::Result<()> {
    save_parsed(ctx, request_id, request, text).map_err(|e| cloud_ai("bad_answer", message_of(&e)))
}

fn save_parsed(
    ctx: &mut ActionCtx,
    request_id: &str,
    request: &AiRequest,
    content: &str,
) -> app::Result<()> {
    match request.method.as_str() {
        "aiPerson" => {
            let job: PersonJob = job_of(request)?;
            let answer =
                ai::parse_person(content, MAX_EMOTIONS, MAX_KEY_POINTS).map_err(refused)?;
            let person = PersonInsight {
                label: job.key.clone(),
                tone: ai::cut(&answer.tone, MAX_TONE),
                profile: ai::cut(&answer.profile, MAX_PROFILE),
                emotions: answer
                    .emotions
                    .into_iter()
                    .map(|e| EmotionShare {
                        label: e.label,
                        share: e.share,
                    })
                    .collect(),
                key_points: answer
                    .key_points
                    .iter()
                    .map(|k| ai::cut(k, MAX_KEY_POINT))
                    .collect(),
            };
            ctx.call::<(), _>("saveAiPerson", &SavePerson { request_id, person })
        }
        NOTES_ACTION => {
            let job: NotesJob = job_of(request)?;
            let notes = ai::parse_notes(content, job.max as usize).map_err(refused)?;
            ctx.call::<(), _>("saveAiNotes", &SaveNotes { request_id, notes })
        }
        "aiSummary" => {
            let job: SummaryJob = job_of(request)?;
            let answer = ai::parse_summary(content, &job.text).map_err(refused)?;
            ctx.call::<(), _>(
                "saveAiSummary",
                &SaveSummary {
                    request_id,
                    summary: ai::cut(&answer.summary, MAX_SUMMARY),
                    actions: answer
                        .actions
                        .into_iter()
                        .map(|a| AiActionInput {
                            text: ai::cut(&a.text, MAX_ACTION),
                            assignee: ai::cut(&a.assignee, MAX_ASSIGNEE),
                        })
                        .collect(),
                },
            )
        }
        "aiReview" => {
            let job: ReviewJob = job_of(request)?;
            let said: std::collections::BTreeMap<u32, String> =
                lens::candidate_lines(&job.text).into_iter().collect();
            let lines: Vec<(u32, u32, String)> = job
                .lines
                .iter()
                .filter_map(|l| Some((l.seq, l.start_ms, said.get(&l.seq)?.clone())))
                .collect();
            let parsed = lens::parse_review(content, &job.brief, &lines).map_err(refused)?;
            ctx.call::<(), _>(
                "saveAiReview",
                &SaveReview {
                    request_id,
                    review: ReviewInput {
                        key: job.key.clone(),
                        candidate: job.candidate.clone(),
                        name: job.name.clone(),
                        model: job.model.clone(),
                        attitude: job.attitude.clone(),
                        answers: parsed.answers,
                        criteria: parsed.criteria,
                        risk: parsed.risk,
                        summary: parsed.summary,
                    },
                },
            )
        }
        "aiRank" => {
            let job: RankJob = job_of(request)?;
            let list: Vec<lens::Ranked> = job
                .ids
                .iter()
                .zip(&job.names)
                .zip(&job.overall)
                .map(|((id, name), overall)| lens::Ranked {
                    meeting_id: id.clone(),
                    name: name.clone(),
                    title: String::new(),
                    overall: *overall,
                    attitude: None,
                    knowledge: None,
                    criteria: Vec::new(),
                    risk: String::new(),
                    summary: String::new(),
                    evidence: Vec::new(),
                })
                .collect();
            let answer = lens::parse_rank(content, &list).map_err(refused)?;
            let best = answer
                .best
                .and_then(|i| list.get(i))
                .map(|r| r.meeting_id.clone())
                .unwrap_or_default();
            let risks = list
                .iter()
                .zip(answer.risks)
                .filter(|(_, text)| !text.is_empty())
                .map(|(r, text)| RiskNote {
                    meeting_id: r.meeting_id.clone(),
                    text,
                })
                .collect();
            ctx.call::<(), _>(
                "saveAiReport",
                &SaveReport {
                    request_id,
                    report: ReportInput {
                        key: job.key.clone(),
                        model: job.model.clone(),
                        best,
                        reason: answer.reason,
                        risks,
                    },
                },
            )
        }
        other => Err(invalid(format!("no answer is saved for {other}"))),
    }
}

#[app::state(version = 1)]
pub struct Sylence {
    /// Meetings by id.
    meetings: UnorderedMap<String, MeetingRow>,
    /// `(startedAt, meetingId)`: meetings in time order.
    by_time: Set<(u64, String)>,
    /// Segments by `(meetingId, seq)`.
    segments: UnorderedMap<(String, u32), SegmentRow>,
    /// Action items by id.
    actions: UnorderedMap<String, ActionRow>,
    /// `(meetingId, createdAt, actionId)`: a meeting's action items in order.
    meeting_actions: Set<(String, u64, String)>,
    /// `(meetingId, actionId)` of the items not yet done.
    open_actions: Set<(String, String)>,
    /// Meetings being deleted: hidden, their segments removed in batches.
    deleting: Set<String>,
    /// People insights by meeting id.
    insights: UnorderedMap<String, Insights>,
    /// `(recorder, meetingId)` of every meeting that keeps a recording.
    recorded: Set<(String, String)>,
    /// The meeting each recording blob belongs to: one blob, one meeting.
    audio_owner: UnorderedMap<String, String>,
    /// Parts sent with `audioPart` and not attached yet, by `meetingId/index`.
    audio_parts: UnorderedMap<String, BlobRef>,
    /// The workspace's share link, under the key `link`; absent while sharing is off.
    share_link: UnorderedMap<String, ShareLinkRow>,
    /// Shares by id.
    shares: UnorderedMap<String, ShareRow>,
    /// A share's lines by `(shareId, index)`.
    share_lines: UnorderedMap<(String, u32), SharedLine>,
    /// Shares stopped, expired or deleted whose lines are still to remove.
    share_purge: Set<String>,
    /// `(meetingId, shareId)`: a meeting's shares.
    meeting_shares: Set<(String, String)>,
    /// `(account, shareId)`: the shares each account keeps.
    account_shares: Set<(String, String)>,
    /// Shares each account made this clock hour.
    share_hours: UnorderedMap<String, ShareHour>,
    /// Collections by id.
    folders: UnorderedMap<String, FolderRow>,
    /// `(folderId, meetingId)`: the meetings in each collection.
    folder_items: UnorderedMap<(String, String), FolderEntry>,
    /// `(meetingId, folderId)`: the collections each meeting is in.
    meeting_folders: Set<(String, String)>,
    /// A call's review in a collection, by `(folderId, meetingId)`.
    reviews: UnorderedMap<(String, String), Review>,
    /// A collection's latest comparison, by its id.
    reports: UnorderedMap<String, Report>,
    /// Cloud AI requests on their way, by Private Inference's request id.
    ai_requests: UnorderedMap<String, AiRequest>,
    /// Answers that landed before their request was recorded (`trackAi`).
    ai_landed: Set<String>,
    /// Pieces of recordings sent to Cloud AI to transcribe, by `(meetingId, index)`.
    pieces: UnorderedMap<(String, u32), PieceRow>,
    /// The piece each `aiTranscribe` action sends, by action id, until it is done or failed.
    piece_actions: UnorderedMap<String, (String, u32)>,
    /// Long meetings' analyses read in parts, by id: the `aiAnalyzeRest` action reading
    /// them and the line the next part starts at, until the last part is read.
    analysis_runs: UnorderedMap<String, (String, u32)>,
    /// The Cloud AI requests each account started in the current 30-day window.
    cloud_ai_spent: UnorderedMap<String, CloudAiSpent>,
    /// Requests read in chunks, by id, until the request over every chunk's notes is sent.
    chunked: UnorderedMap<String, Chunked>,
    /// Whole Cloud AI requests the app started, by action key.
    ai_actions: UnorderedMap<String, StartedAi>,
    /// What Sylence noted about each Cloud AI call, by hold key (`billing::meeting_key`,
    /// `review_key`, `rank_key`): so the work's later requests do not ask the Billing
    /// member again ([`billing`]).
    billing_marks: UnorderedMap<String, CallMark>,
}

#[app::error]
pub enum Error {
    /// An argument is out of shape.
    Invalid { message: String },
    /// No such meeting, segment or action item.
    NotFound { message: String },
    /// The caller may not do this.
    Forbidden { message: String },
    /// The state refuses it now: a meeting full, a recording ended.
    Refused { message: String },
    /// Cloud AI refused or failed a request: `code` a stable word, `fatal` whether every
    /// later request fails the same way until someone changes the setup.
    CloudAi {
        code: String,
        fatal: bool,
        message: String,
    },
    /// The workspace's Billing member refused (`code`: `NoCredits`, `NotEntitled`,
    /// `NotConfigured`, `Stripe`, `NoCustomer`, `UnknownPrice`, `NotThisInstance`, `TooMany`,
    /// `Invalid`, `NotAdmin`, `NotLinked`, `NotApproved`, `AwaitingApproval`, `EgressOff` or
    /// `Failed`); `message` starts with the code.
    Billing { code: String, message: String },
    /// `transcribePiece` of a piece already `sent`, `done`, or `failed` its every try (`status`),
    /// by action `actionId`: `transcribing` tells how that action went.
    PieceTaken {
        status: String,
        action_id: String,
        message: String,
    },
    /// The recording sent is meeting `meeting_id`'s already; `moveAudio` moves it.
    InAnotherMeeting { message: String, meeting_id: String },
}

/// Emitted after the write that caused it. Carries ids, never meeting text
/// (`AiFailed` says why a request failed).
#[app::event]
pub enum Event {
    /// A meeting was started, renamed, ended, summarized or deleted.
    MeetingChanged { id: String },
    /// Segments `from..to` were stored or edited.
    TranscriptChanged {
        meeting_id: String,
        from: u32,
        to: u32,
    },
    /// An action item was added, changed or removed.
    ActionChanged { id: String, meeting_id: String },
    /// A meeting's people insights were saved or cleared.
    InsightsChanged { meeting_id: String },
    /// A share of the meeting was made or stopped.
    SharesChanged { meeting_id: String },
    /// Public sharing was turned on or off.
    ShareLinkChanged { enabled: bool },
    /// A collection was made, changed, deleted, or its meetings changed.
    FolderChanged { id: String },
    /// A call's review in a collection was saved or removed; an empty
    /// `meetingId` is the collection's comparison.
    LensChanged {
        folder_id: String,
        meeting_id: String,
    },
    /// A Cloud AI request failed after Private Inference took it: told to
    /// whoever asked. `method` is the action that sent it (`aiPerson`,
    /// `aiSummary`, `aiReview`, `aiRank`, `aiTranscribe`), as `ActionFailed` names it.
    AiFailed {
        method: String,
        reason: String,
        /// A stable word for why (`CloudAi`'s `code`), and whether it stops every later request.
        code: String,
        fatal: bool,
        meeting_id: String,
        folder_id: String,
    },
    /// Cloud AI's transcript of piece `index` of the meeting's recording was
    /// stored: `lines` lines (0 for a piece with no speech). Told to whoever sent it.
    PieceDone {
        meeting_id: String,
        index: u32,
        lines: u32,
    },
}

fn invalid(message: impl Into<String>) -> AppError {
    Error::Invalid {
        message: message.into(),
    }
    .into()
}

fn not_found(message: impl Into<String>) -> AppError {
    Error::NotFound {
        message: message.into(),
    }
    .into()
}

fn forbidden(message: impl Into<String>) -> AppError {
    Error::Forbidden {
        message: message.into(),
    }
    .into()
}

fn refused(message: impl Into<String>) -> AppError {
    Error::Refused {
        message: message.into(),
    }
    .into()
}

fn cloud_ai(code: &str, message: impl Into<String>) -> AppError {
    Error::CloudAi {
        code: code.to_owned(),
        fatal: FATAL_AI_CODES.contains(&code),
        message: message.into(),
    }
    .into()
}

/// The Cloud AI code of an error this app raised (`CloudAi`), else [`AI_FAILED`].
fn ai_code(e: &AppError) -> String {
    match (e.code.as_str(), e.fields.get("code")) {
        ("CloudAi", Some(serde_json::Value::String(code))) => code.clone(),
        _ => AI_FAILED.to_owned(),
    }
}

/// The Cloud AI code in an action's failure reason as the node writes an app error
/// (`{"code":"CloudAi","fields":{"code":...}}`); [`AI_FAILED`] for any other reason.
fn ai_code_of_reason(reason: &str) -> String {
    match serde_json::from_str::<serde_json::Value>(reason) {
        Ok(v) if v["code"] == "CloudAi" => {
            v["fields"]["code"].as_str().unwrap_or(AI_FAILED).to_owned()
        }
        _ => AI_FAILED.to_owned(),
    }
}

/// Whether `account` recorded the meeting or owns the instance.
fn may_edit(row: &MeetingRow, account: &str) -> bool {
    row.recorder == account || env::app_owner() == account
}

/// Whether `account` may buy and manage the workspace's billing: its owner and its
/// organization's members, not guests (as the Billing member itself admits people).
fn may_buy(account: &str) -> bool {
    account == env::app_owner() || env::org_role(account).is_some_and(|r| r >= env::OrgRole::Member)
}

/// The hold key of a review of meeting `meeting_id` for collection `folder_id` against
/// `brief` ([`billing::review_key`]).
fn review_call(meeting_id: &str, folder_id: &str, brief: &Brief) -> app::Result<String> {
    let brief = to_json(brief)?;
    Ok(billing::review_key(
        meeting_id,
        folder_id,
        billing::stable_hash(brief.as_bytes()),
    ))
}

/// Whether `account` may manage the workspace's billing (the customer portal): its owner
/// and its organization's admins, as the Billing member itself admits people to it.
fn may_manage(account: &str) -> bool {
    account == env::app_owner() || env::org_role(account).is_some_and(|r| r >= env::OrgRole::Admin)
}

/// The workspace's Billing member, for a caller who may buy.
fn buyer_member() -> app::Result<bill::Client> {
    if !may_buy(&me()?) {
        return Err(forbidden(
            "only the workspace's owner and its organization's members buy for it",
        ));
    }
    linked_member()
}

/// The workspace's Billing member, for a caller who may manage billing.
fn manager_member() -> app::Result<bill::Client> {
    if !may_manage(&me()?) {
        return Err(forbidden(
            "only the workspace's owner and its organization's admins manage its billing",
        ));
    }
    linked_member()
}

/// The workspace's Billing member, or `NotLinked`.
fn linked_member() -> app::Result<bill::Client> {
    billing::member().ok_or_else(|| {
        Error::Billing {
            code: "NotLinked".to_owned(),
            message: "NotLinked: this workspace has no billing yet; update Sylence to add it"
                .to_owned(),
        }
        .into()
    })
}

/// The calling account. API keys act for their account; nobody else writes.
fn me() -> app::Result<String> {
    match env::caller() {
        Caller::Account(account) | Caller::ApiKey { account, .. } => Ok(account),
        Caller::Public | Caller::System | Caller::App(_) | Caller::Visitor { .. } => {
            Err(AppError::login_required())
        }
    }
}

/// `value` trimmed, at most `max` characters, not empty when `required`.
fn clean(field: &str, value: &str, max: usize, required: bool) -> app::Result<String> {
    let value = value.trim();
    if required && value.is_empty() {
        return Err(invalid(format!("{field} is required")));
    }
    if value.chars().count() > max {
        return Err(invalid(format!("{field} is longer than {max} characters")));
    }
    Ok(value.to_owned())
}

/// The share link a visitor came through, or `Forbidden` for any other caller.
fn visitor_link() -> app::Result<String> {
    match env::caller() {
        Caller::Visitor { link, .. } => Ok(link.trim().to_lowercase()),
        _ => Err(forbidden("open this excerpt through its shared link")),
    }
}

/// The key the share link is kept under.
const SHARE_LINK: &str = "link";

fn is_token(token: &str) -> bool {
    (16..=128).contains(&token.len())
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn share_view(id: String, row: &ShareRow) -> ShareView {
    ShareView {
        id,
        meeting_id: row.meeting_id.clone(),
        created_by: row.created_by.clone(),
        created_at: row.created_at,
        expires_at: row.expires_at,
        lines: row.lines,
    }
}

fn expired(expires_at: u64, now: u64) -> bool {
    expires_at != 0 && expires_at <= now
}

/// A speaker key as the page makes it (`speakerKey`): the name the call page
/// showed, cleaned, else `you` or `others`.
fn speaker_key(speaker: &str, name: &str) -> String {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    // Early extension builds saved Meet's name twice ("Eve ParkerEve Parker"):
    // the shortest prefix of 2+ characters the rest repeats (after spaces).
    let chars: Vec<char> = name.chars().collect();
    let name = (2..=chars.len() / 2)
        .find_map(|k| {
            let rest: Vec<char> = chars[k..]
                .iter()
                .copied()
                .skip_while(|c| c.is_whitespace())
                .collect();
            (rest == chars[..k]).then(|| chars[..k].iter().collect::<String>())
        })
        .unwrap_or(name);
    if !name.is_empty() {
        name
    } else if speaker == "you" {
        "you".to_owned()
    } else {
        "others".to_owned()
    }
}

/// A meeting's people (their lines by speaker key) and turns (`Name: text`) in `segments`.
fn people_and_turns(row: &MeetingRow, segments: &[(u32, SegmentRow)]) -> (ai::People, Vec<String>) {
    let mut people = ai::People::default();
    let mut turns = Vec::with_capacity(segments.len());
    for (_, seg) in segments {
        let key = ai::speaker_key(&seg.speaker, &seg.name);
        let shown = alias_of(&row.aliases, &key).unwrap_or_else(|| key.clone());
        people.push(&key, &seg.text);
        let text = seg.text.trim();
        if !text.is_empty() {
            turns.push(format!("{shown}: {text}"));
        }
    }
    (people, turns)
}

/// Who a person request says it describes: their name, or what `you` and `others` are.
fn person_name(row: &MeetingRow, key: &str) -> String {
    match alias_of(&row.aliases, key) {
        Some(alias) => alias,
        None if key == "you" => "the person who recorded the meeting".to_owned(),
        None if key == "others" => "the other participants, together".to_owned(),
        None => key.to_owned(),
    }
}

/// The fuel reading `text` costs at `(per line, per byte)`.
fn line_fuel(text: &str, (line, byte): (u64, u64)) -> u64 {
    line + byte * text.len() as u64
}

fn random_id() -> String {
    hex::encode(env::random_bytes(8))
}

fn word_count(text: &str) -> u32 {
    text.split_whitespace().count() as u32
}

fn clean_platform(platform: &str) -> app::Result<String> {
    let platform = clean("platform", platform, MAX_PLATFORM, false)?.to_lowercase();
    Ok(match platform.as_str() {
        "meet" | "zoom" | "teams" | "upload" => platform,
        _ => "other".to_owned(),
    })
}

fn clean_url(url: &str) -> app::Result<String> {
    let url = clean("url", url, MAX_URL, false)?;
    if !url.is_empty() && !url.starts_with("https://") {
        return Err(invalid("url must start with https://"));
    }
    Ok(url)
}

fn segment_view(seq: u32, row: SegmentRow) -> SegmentView {
    SegmentView {
        seq,
        start_ms: row.start_ms,
        end_ms: row.end_ms,
        speaker: row.speaker,
        name: row.name,
        text: row.text,
        edited: row.edited,
    }
}

fn folder_kind(kind: &str) -> app::Result<String> {
    let kind = kind.trim().to_lowercase();
    if FOLDER_KINDS.contains(&kind.as_str()) {
        Ok(kind)
    } else {
        Err(invalid("kind must be \"plain\" or \"interview\""))
    }
}

fn folder_view(id: String, row: FolderRow) -> FolderView {
    FolderView {
        id,
        name: row.name,
        kind: row.kind,
        created_by: row.created_by,
        created_at: row.created_at,
        updated_at: row.updated_at,
        meetings: row.meetings,
        brief: row.brief,
        brief_by: row.brief_by,
        brief_at: row.brief_at,
        can_manage: false,
    }
}

/// A brief within its limits: fields trimmed, empty questions and criteria dropped.
fn clean_brief(brief: Brief) -> app::Result<Brief> {
    if brief.questions.len() > MAX_QUESTIONS {
        return Err(invalid(format!("at most {MAX_QUESTIONS} questions")));
    }
    if brief.criteria.len() > MAX_CRITERIA {
        return Err(invalid(format!("at most {MAX_CRITERIA} criteria")));
    }
    let mut questions = Vec::with_capacity(brief.questions.len());
    for q in brief.questions {
        let q = clean("question", &q, MAX_QUESTION, false)?;
        if !q.is_empty() {
            questions.push(q);
        }
    }
    let mut criteria: Vec<Criterion> = Vec::with_capacity(brief.criteria.len());
    for c in brief.criteria {
        let name = clean("criterion", &c.name, MAX_CRITERION, false)?;
        if name.is_empty() {
            continue;
        }
        if !(1..=MAX_WEIGHT).contains(&c.weight) {
            return Err(invalid(format!("a criterion weighs 1 to {MAX_WEIGHT}")));
        }
        if criteria
            .iter()
            .any(|x| x.name.to_lowercase() == name.to_lowercase())
        {
            return Err(invalid(format!("criterion \"{name}\" is there twice")));
        }
        criteria.push(Criterion {
            name,
            weight: c.weight,
        });
    }
    Ok(Brief {
        role: clean("role", &brief.role, MAX_ROLE, false)?,
        needs: clean("needs", &brief.needs, MAX_BRIEF_TEXT, false)?,
        look_for: clean("lookFor", &brief.look_for, MAX_BRIEF_TEXT, false)?,
        questions,
        criteria,
    })
}

/// A Cloud AI model Sylence may ask ([`ai::CLOUD_MODELS`]).
fn cloud_model(model: &str) -> app::Result<String> {
    let model = model.trim();
    if !ai::cloud_model(model) {
        return Err(invalid(format!(
            "model must be one of {}",
            ai::CLOUD_MODELS.join(", ")
        )));
    }
    Ok(model.to_owned())
}

fn check_score(score: u32) -> app::Result<u32> {
    if score > 100 {
        return Err(invalid("a score is from 0 to 100"));
    }
    Ok(score)
}

/// A review within its limits.
fn clean_review(r: ReviewInput) -> app::Result<ReviewInput> {
    if r.answers.len() > lens::MAX_ANSWERS {
        return Err(invalid(format!("at most {} answers", lens::MAX_ANSWERS)));
    }
    if r.criteria.len() > MAX_CRITERIA {
        return Err(invalid(format!("at most {MAX_CRITERIA} criteria")));
    }
    let attitude = match r.attitude {
        Some(a) => Some(Score {
            score: check_score(a.score)?,
            note: clean("note", &a.note, lens::MAX_NOTE, false)?,
        }),
        None => None,
    };
    let mut answers = Vec::with_capacity(r.answers.len());
    for a in r.answers {
        if a.quotes.len() > lens::MAX_QUOTES {
            return Err(invalid(format!(
                "at most {} quotes an answer",
                lens::MAX_QUOTES
            )));
        }
        let mut quotes = Vec::with_capacity(a.quotes.len());
        for q in a.quotes {
            quotes.push(Quote {
                seq: q.seq,
                start_ms: q.start_ms,
                text: clean("quote", &q.text, lens::MAX_QUOTE, true)?,
            });
        }
        answers.push(AnswerReview {
            question: clean("question", &a.question, lens::MAX_NOTE, true)?,
            score: check_score(a.score)?,
            confidence: check_score(a.confidence)?,
            note: clean("note", &a.note, lens::MAX_NOTE, false)?,
            quotes,
        });
    }
    let mut criteria = Vec::with_capacity(r.criteria.len());
    for c in r.criteria {
        criteria.push(CriterionScore {
            name: clean("criterion", &c.name, MAX_CRITERION, true)?,
            score: check_score(c.score)?,
            note: clean("note", &c.note, lens::MAX_NOTE, false)?,
        });
    }
    Ok(ReviewInput {
        key: clean("key", &r.key, MAX_LENS_KEY, true)?,
        candidate: clean("candidate", &r.candidate, MAX_ASSIGNEE, true)?,
        name: clean("name", &r.name, MAX_ASSIGNEE, false)?,
        model: clean("model", &r.model, MAX_MODEL, false)?,
        attitude,
        answers,
        criteria,
        risk: clean("risk", &r.risk, lens::MAX_NOTE, false)?,
        summary: clean("summary", &r.summary, lens::MAX_NOTE, false)?,
    })
}

fn action_view(id: String, row: ActionRow) -> ActionView {
    ActionView {
        id,
        meeting_id: row.meeting_id,
        text: row.text,
        assignee: row.assignee,
        done: row.done,
        source_seq: row.source_seq,
        created_by: row.created_by,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}

#[app::logic]
impl Sylence {
    #[app::init]
    pub fn init() -> app::Result<Self> {
        // The workspace's Private Inference, created with it, allows the models
        // Sylence asks for. Best effort: a request it refuses for the model sets
        // them again (`send_request`).
        if let Some(client) = pi::Client::linked() {
            let _ = client.send().set_models_from_unit(&cloud_models());
        }
        Ok(Self::load())
    }

    // ── Meetings ─────────────────────────────────────────────────────────────

    /// Starts recording a meeting and returns its id. The caller is its recorder.
    pub fn start_meeting(
        &mut self,
        title: String,
        platform: String,
        url: String,
        model: String,
        language: String,
    ) -> app::Result<String> {
        let recorder = me()?;
        let title = clean("title", &title, MAX_TITLE, true)?;
        let platform = clean_platform(&platform)?;
        let url = clean_url(&url)?;
        let model = clean("model", &model, MAX_MODEL, false)?;
        let language = clean("language", &language, MAX_LANGUAGE, false)?;
        let id = random_id();
        if self.meetings.contains(&id)? {
            return Err(refused("meeting id collision; start it again"));
        }
        let now = env::time_now();
        let row = MeetingRow {
            title,
            platform,
            url,
            model,
            language,
            recorder,
            started_at: now,
            ended_at: 0,
            duration_ms: 0,
            summary: String::new(),
            segments: 0,
            words: 0,
            next_seq: 0,
            revised: false,
            audio: None,
            aliases: Vec::new(),
            speakers: Vec::new(),
            notified: false,
            content: 0,
        };
        let _ = self.meetings.insert(&id, &row)?;
        let _ = self.by_time.insert(&(now, id.clone()))?;
        env::emit(Event::MeetingChanged { id: id.clone() }, Audience::All)?;
        Ok(id)
    }

    /// Stores a batch of segments. Numbers already stored are skipped, so a
    /// batch can be resent safely. The recorder only.
    ///
    /// # Arguments
    /// * `meetingId` - the meeting `startMeeting` returned.
    /// * `segments` - each `{ seq, startMs, endMs, speaker, name?, text }`;
    ///   `speaker` is `"you"` (the microphone) or `"others"` (the meeting tab), nothing else.
    pub fn append_segments(
        &mut self,
        meeting_id: String,
        segments: Vec<SegmentInput>,
    ) -> app::Result<AppendResult> {
        let mut row = self.recorders(&meeting_id)?;
        if segments.len() > MAX_BATCH {
            return Err(invalid(format!(
                "send at most {MAX_BATCH} segments at a time"
            )));
        }
        let mut added = 0u32;
        let mut skipped = 0u32;
        let (mut low, mut high) = (u32::MAX, 0u32);
        for s in segments {
            if !SPEAKERS.contains(&s.speaker.as_str()) {
                return Err(invalid("speaker must be \"you\" or \"others\""));
            }
            if s.seq == u32::MAX {
                return Err(invalid("segment number out of range"));
            }
            if s.end_ms < s.start_ms {
                return Err(invalid("a segment cannot end before it starts"));
            }
            let body = clean("segment text", &s.text, MAX_SEGMENT_TEXT, false)?;
            let name = clean("speaker name", &s.name, MAX_ASSIGNEE, false)?;
            let key = (meeting_id.clone(), s.seq);
            if body.is_empty() || self.segments.contains(&key)? {
                skipped += 1;
                continue;
            }
            if row.segments >= MAX_SEGMENTS {
                return Err(refused(format!(
                    "a meeting keeps at most {MAX_SEGMENTS} segments; start a new one"
                )));
            }
            row.words += word_count(&body);
            row.segments += 1;
            row.next_seq = row.next_seq.max(s.seq + 1);
            row.duration_ms = row.duration_ms.max(s.end_ms);
            low = low.min(s.seq);
            high = high.max(s.seq);
            let who = Speaker {
                speaker: s.speaker.clone(),
                name: name.clone(),
            };
            if row.speakers.len() < MAX_ALIASES && !row.speakers.contains(&who) {
                row.speakers.push(who);
            }
            let _ = self.segments.insert(
                &key,
                &SegmentRow {
                    start_ms: s.start_ms,
                    end_ms: s.end_ms,
                    speaker: s.speaker,
                    name,
                    text: body,
                    edited: false,
                },
            )?;
            added += 1;
        }
        let next_seq = row.next_seq;
        if added > 0 {
            row.content = row.content.wrapping_add(1);
            let _ = self.meetings.insert(&meeting_id, &row)?;
            env::emit(
                Event::TranscriptChanged {
                    meeting_id,
                    from: low,
                    to: high + 1,
                },
                Audience::All,
            )?;
        }
        Ok(AppendResult {
            added,
            skipped,
            next_seq,
        })
    }

    /// Corrects one segment's text. The recorder only.
    pub fn edit_segment(
        &mut self,
        meeting_id: String,
        seq: u32,
        text: String,
    ) -> app::Result<SegmentView> {
        let mut row = self.recorders(&meeting_id)?;
        let body = clean("segment text", &text, MAX_SEGMENT_TEXT, true)?;
        let key = (meeting_id.clone(), seq);
        let Some(mut segment) = self.segments.get(&key)? else {
            return Err(not_found("no such segment"));
        };
        row.words = row
            .words
            .saturating_sub(word_count(&segment.text))
            .saturating_add(word_count(&body));
        segment.text = body;
        segment.edited = true;
        row.content = row.content.wrapping_add(1);
        let _ = self.segments.insert(&key, &segment)?;
        let _ = self.meetings.insert(&meeting_id, &row)?;
        env::emit(
            Event::TranscriptChanged {
                meeting_id,
                from: seq,
                to: seq + 1,
            },
            Audience::All,
        )?;
        Ok(segment_view(seq, segment))
    }

    /// Removes the segments numbered `fromSeq` up to (not including)
    /// `beforeSeq`, at most 1,000 a call. The extension appends a transcript
    /// redone after the call from `nextSeq` on, then drops the live one
    /// (`fromSeq` 0), which marks the meeting `revised`; if the upload fails
    /// halfway it drops what it sent instead. The recorder only.
    pub fn drop_segments(
        &mut self,
        meeting_id: String,
        from_seq: u32,
        before_seq: u32,
    ) -> app::Result<DropResult> {
        let mut row = self.recorders(&meeting_id)?;
        let range = || {
            FindOpts::default()
                .limit(DELETE_BATCH)
                .from(vec![KeyPart::Int(i128::from(from_seq))])
        };
        let page = self
            .segments
            .prefix(&[KeyPart::Str(meeting_id.clone())], range())?;
        let mut removed = 0u32;
        let (mut low, mut high) = (u32::MAX, 0u32);
        for ((_, seq), segment) in page.items {
            if seq >= before_seq {
                break;
            }
            let _ = self.segments.remove(&(meeting_id.clone(), seq))?;
            row.segments = row.segments.saturating_sub(1);
            row.words = row.words.saturating_sub(word_count(&segment.text));
            low = low.min(seq);
            high = high.max(seq);
            removed += 1;
        }
        let remaining = self
            .segments
            .prefix(&[KeyPart::Str(meeting_id.clone())], range())?
            .items
            .into_iter()
            .take_while(|((_, seq), _)| *seq < before_seq)
            .count() as u32;
        if removed > 0 {
            row.content = row.content.wrapping_add(1);
        }
        if from_seq == 0 && removed > 0 {
            row.revised = true;
            // Insights describe the transcript that was replaced.
            if self.insights.remove(&meeting_id)?.is_some() {
                env::emit(
                    Event::InsightsChanged {
                        meeting_id: meeting_id.clone(),
                    },
                    Audience::All,
                )?;
            }
        }
        let _ = self.meetings.insert(&meeting_id, &row)?;
        if removed > 0 {
            env::emit(
                Event::TranscriptChanged {
                    meeting_id,
                    from: low,
                    to: high + 1,
                },
                Audience::All,
            )?;
        }
        Ok(DropResult { removed, remaining })
    }

    /// Ends the recording. `durationMs` is the length the extension measured.
    /// Ending an ended meeting changes nothing. The recorder only.
    pub fn end_meeting(
        &mut self,
        meeting_id: String,
        duration_ms: u32,
    ) -> app::Result<MeetingView> {
        let mut row = self.recorders(&meeting_id)?;
        if row.ended_at == 0 {
            row.ended_at = env::time_now();
            row.duration_ms = row.duration_ms.max(duration_ms);
            let _ = self.meetings.insert(&meeting_id, &row)?;
            env::emit(
                Event::MeetingChanged {
                    id: meeting_id.clone(),
                },
                Audience::All,
            )?;
        }
        self.view_of(meeting_id, row)
    }

    /// Notes that everyone in the call was told it is recorded: the extension
    /// posted the notice in the call's chat. The recorder only.
    pub fn mark_notified(&mut self, meeting_id: String) -> app::Result<MeetingView> {
        let mut row = self.recorders(&meeting_id)?;
        if !row.notified {
            row.notified = true;
            let _ = self.meetings.insert(&meeting_id, &row)?;
            env::emit(
                Event::MeetingChanged {
                    id: meeting_id.clone(),
                },
                Audience::All,
            )?;
        }
        self.view_of(meeting_id, row)
    }

    /// Renames a meeting. The recorder only.
    pub fn rename_meeting(
        &mut self,
        meeting_id: String,
        title: String,
    ) -> app::Result<MeetingView> {
        let mut row = self.recorders(&meeting_id)?;
        row.title = clean("title", &title, MAX_TITLE, true)?;
        let _ = self.meetings.insert(&meeting_id, &row)?;
        env::emit(
            Event::MeetingChanged {
                id: meeting_id.clone(),
            },
            Audience::All,
        )?;
        self.view_of(meeting_id, row)
    }

    /// Replaces a meeting's summary (free text, may be empty). The recorder only.
    pub fn set_summary(&mut self, meeting_id: String, summary: String) -> app::Result<MeetingView> {
        let mut row = self.recorders(&meeting_id)?;
        row.summary = clean("summary", &summary, MAX_SUMMARY, false)?;
        let _ = self.meetings.insert(&meeting_id, &row)?;
        env::emit(
            Event::MeetingChanged {
                id: meeting_id.clone(),
            },
            Audience::All,
        )?;
        self.view_of(meeting_id, row)
    }

    /// Deletes a meeting, its action items and up to 1,000 of its segments,
    /// and returns how many segments remain. The meeting is gone from every
    /// list at once; call again until `remaining` is 0. Its recorder or the
    /// instance's owner.
    pub fn delete_meeting(&mut self, meeting_id: String) -> app::Result<DeleteResult> {
        let caller = me()?;
        if let Some(row) = self.meetings.get(&meeting_id)? {
            if !may_edit(&row, &caller) {
                return Err(forbidden(
                    "only the meeting's recorder or the workspace's owner may delete it",
                ));
            }
            let _ = self.meetings.remove(&meeting_id)?;
            let _ = self.by_time.remove(&(row.started_at, meeting_id.clone()))?;
            let actions = self.meeting_actions.prefix(
                &[KeyPart::Str(meeting_id.clone())],
                FindOpts::default().limit(ROWS),
            )?;
            for key in actions.items {
                let _ = self.actions.remove(&key.2)?;
                let _ = self
                    .open_actions
                    .remove(&(meeting_id.clone(), key.2.clone()))?;
                let _ = self.meeting_actions.remove(&key)?;
            }
            let _ = self.insights.remove(&meeting_id)?;
            self.remove_meeting_shares(&meeting_id)?;
            self.unfile_everywhere(&meeting_id)?;
            let _ = self
                .recorded
                .remove(&(row.recorder.clone(), meeting_id.clone()))?;
            if let Some(audio) = &row.audio {
                let _ = self.audio_owner.remove(&audio.blob.id())?;
            }
            self.drop_audio_parts(&meeting_id)?;
            let _ = self.deleting.insert(&meeting_id)?;
            env::emit(
                Event::MeetingChanged {
                    id: meeting_id.clone(),
                },
                Audience::All,
            )?;
        } else if !self.deleting.contains(&meeting_id)? {
            return Err(not_found("no such meeting"));
        }
        let page = self.segments.prefix(
            &[KeyPart::Str(meeting_id.clone())],
            FindOpts::default().limit(DELETE_BATCH),
        )?;
        let mut removed = page.items.len() as u32;
        for (key, _) in page.items {
            let _ = self.segments.remove(&key)?;
        }
        // What Cloud AI was sent to transcribe goes in the same batches.
        if removed < DELETE_BATCH {
            let pieces = self.pieces.prefix(
                &[KeyPart::Str(meeting_id.clone())],
                FindOpts::default().limit(DELETE_BATCH - removed),
            )?;
            for (key, piece) in pieces.items {
                let _ = self.piece_actions.remove(&piece.action_id)?;
                let _ = self.pieces.remove(&key)?;
                removed += 1;
            }
        }
        let left = self
            .segments
            .prefix(
                &[KeyPart::Str(meeting_id.clone())],
                FindOpts::default().limit(ROWS),
            )?
            .items
            .len() as u32
            + self
                .pieces
                .prefix(
                    &[KeyPart::Str(meeting_id.clone())],
                    FindOpts::default().limit(ROWS),
                )?
                .items
                .len() as u32;
        // The lines of its shares (and any other removed share's) go in the same batches.
        let lines_left = self.purge_share_lines(DELETE_BATCH.saturating_sub(removed))?;
        if left == 0 && lines_left == 0 {
            let _ = self.deleting.remove(&meeting_id)?;
        }
        Ok(DeleteResult {
            remaining: left + lines_left,
        })
    }

    // ── Audio, speaker names and insights ────────────────────────────────────

    /// Keeps one part of the meeting's recording: this call's byte body (at most
    /// 16 MiB), part `index` of at most [`MAX_AUDIO_PARTS`]. Sending an index again
    /// replaces it. `attachAudio` then makes the parts the meeting's recording.
    /// The recorder only.
    #[app::accepts_body]
    pub fn audio_part(&mut self, meeting_id: String, index: u32) -> app::Result<u32> {
        let _ = self.recorders(&meeting_id)?;
        if index >= MAX_AUDIO_PARTS {
            return Err(invalid(format!(
                "a recording is sent in at most {MAX_AUDIO_PARTS} parts"
            )));
        }
        let Some(part) = files::body() else {
            return Err(invalid("send the part as the call's byte body"));
        };
        let size = files::info(&part).map(|i| i.size).unwrap_or(0);
        if size == 0 || size > MAX_AUDIO_PART_BYTES {
            return Err(invalid(format!(
                "a part is 1 to {MAX_AUDIO_PART_BYTES} bytes"
            )));
        }
        let _ = self
            .audio_parts
            .insert(&format!("{meeting_id}/{index}"), &part)?;
        Ok(index)
    }

    /// Gives the meeting its recording: the `parts` parts sent with `audioPart`
    /// (indexes `0..parts`), played as `mime`. Replaces any earlier recording
    /// (whose files the node then collects). The recorder only. A recording
    /// another meeting holds is refused with `InAnotherMeeting`.
    pub fn attach_audio(
        &mut self,
        meeting_id: String,
        parts: u32,
        mime: String,
        duration_ms: u32,
    ) -> app::Result<MeetingView> {
        self.attach(meeting_id, parts, mime, duration_ms, false)
    }

    /// `attachAudio` for a recording another meeting holds: that meeting loses
    /// it. The recorder of both meetings only.
    pub fn move_audio(
        &mut self,
        meeting_id: String,
        parts: u32,
        mime: String,
        duration_ms: u32,
    ) -> app::Result<MeetingView> {
        self.attach(meeting_id, parts, mime, duration_ms, true)
    }

    fn attach(
        &mut self,
        meeting_id: String,
        parts: u32,
        mime: String,
        duration_ms: u32,
        take: bool,
    ) -> app::Result<MeetingView> {
        // Any meeting: an uploaded recording, or a call recorded by the extension.
        let mut row = self.recorders(&meeting_id)?;
        let mime = mime.trim().to_lowercase();
        if !AUDIO_TYPES.contains(&mime.as_str()) {
            return Err(invalid(format!(
                "mime must be one of {}",
                AUDIO_TYPES.join(", ")
            )));
        }
        if duration_ms == 0 || duration_ms > MAX_AUDIO_MS {
            return Err(invalid("durationMs must be between 1 ms and 5 hours"));
        }
        if parts == 0 || parts > MAX_AUDIO_PARTS {
            return Err(invalid(format!(
                "parts must be between 1 and {MAX_AUDIO_PARTS}"
            )));
        }
        let mut files_in_order = Vec::with_capacity(parts as usize);
        let mut size: u64 = 0;
        for index in 0..parts {
            let Some(part) = self.audio_parts.get(&format!("{meeting_id}/{index}"))? else {
                return Err(not_found(format!(
                    "part {index} of the recording was not sent; send it with audioPart first"
                )));
            };
            let Some(info) = files::info(&part) else {
                return Err(not_found(format!("the app no longer holds part {index}")));
            };
            // The type each part was sent as must be the one played.
            let stored = info
                .content_type
                .split(';')
                .next()
                .unwrap_or("")
                .trim()
                .to_lowercase();
            // A part sent untyped (no type, or `application/octet-stream`, which clients send
            // by default) is taken as `mime`; the page plays it as the type saved here.
            let untyped = stored.is_empty() || stored == "application/octet-stream";
            if !untyped && stored != mime {
                return Err(invalid(format!(
                    "part {index} was sent as {stored:?}, not {mime:?}"
                )));
            }
            size = size.saturating_add(info.size);
            files_in_order.push(part);
        }
        if size > MAX_AUDIO_BYTES {
            return Err(invalid(format!(
                "a recording is at most {MAX_AUDIO_BYTES} bytes"
            )));
        }
        // A recording belongs to one meeting: removing it there must remove it.
        let blob_id = files_in_order[0].id();
        if let Some(owner) = self.audio_owner.get(&blob_id)? {
            if owner != meeting_id {
                if !take {
                    return Err(Error::InAnotherMeeting {
                        message: "that recording belongs to another meeting".to_owned(),
                        meeting_id: owner,
                    }
                    .into());
                }
                self.take_audio_from(&owner)?;
            }
        }
        let key = (row.recorder.clone(), meeting_id.clone());
        if !self.recorded.contains(&key)? {
            if self.recordings_of(&row.recorder)? >= MAX_RECORDINGS_PER_ACCOUNT {
                return Err(refused(format!(
                    "an account keeps at most {MAX_RECORDINGS_PER_ACCOUNT} recordings; remove one first"
                )));
            }
            let _ = self.recorded.insert(&key)?;
        }
        if let Some(old) = &row.audio {
            let _ = self.audio_owner.remove(&old.blob.id())?;
        }
        let _ = self.audio_owner.insert(&blob_id, &meeting_id)?;
        self.drop_audio_parts(&meeting_id)?;
        let mut rest = files_in_order;
        let blob = rest.remove(0);
        row.audio = Some(Audio {
            blob,
            more: rest,
            mime,
            size: size as u32,
            duration_ms,
        });
        row.duration_ms = row.duration_ms.max(duration_ms);
        let _ = self.meetings.insert(&meeting_id, &row)?;
        env::emit(
            Event::MeetingChanged {
                id: meeting_id.clone(),
            },
            Audience::All,
        )?;
        self.view_of(meeting_id, row)
    }

    /// The meeting's recording as one stream of bytes (its parts in order). On a
    /// session opened on Sylence's own page the node serves it only while the
    /// workspace's bytes egress is on.
    #[app::view]
    #[app::answers_stream]
    pub fn audio(&self, meeting_id: String) -> app::Result<()> {
        let _ = me()?;
        let row = self.meeting(&meeting_id)?;
        let Some(audio) = row.audio else {
            return Err(not_found("this meeting has no recording"));
        };
        let parts: Vec<files::StreamPart> = std::iter::once(audio.blob)
            .chain(audio.more)
            .map(|file| files::StreamPart { file, range: None })
            .collect();
        app::stream(&parts)
    }

    /// Removes the meeting's recording; the transcript stays. The recorder only.
    pub fn remove_audio(&mut self, meeting_id: String) -> app::Result<MeetingView> {
        let mut row = self.recorders(&meeting_id)?;
        self.drop_audio_parts(&meeting_id)?;
        if let Some(old) = row.audio.take() {
            let _ = self.audio_owner.remove(&old.blob.id())?;
            let _ = self
                .recorded
                .remove(&(row.recorder.clone(), meeting_id.clone()))?;
            let _ = self.meetings.insert(&meeting_id, &row)?;
            env::emit(
                Event::MeetingChanged {
                    id: meeting_id.clone(),
                },
                Audience::All,
            )?;
        }
        self.view_of(meeting_id, row)
    }

    /// Names speaker `label` ("Speaker 1") as `name` ("Eve") in this meeting;
    /// an empty name removes it. The recorder or the instance's owner.
    pub fn set_speaker_name(
        &mut self,
        meeting_id: String,
        label: String,
        name: String,
    ) -> app::Result<MeetingView> {
        let mut row = self.editors(&meeting_id)?;
        let label = clean("label", &label, MAX_ASSIGNEE, true)?;
        let name = clean("name", &name, MAX_ASSIGNEE, false)?;
        row.aliases.retain(|a| a.label != label);
        if !name.is_empty() && name != label {
            if row.aliases.len() >= MAX_ALIASES {
                return Err(refused(format!(
                    "a meeting keeps at most {MAX_ALIASES} speaker names"
                )));
            }
            row.aliases.push(SpeakerName { label, name });
        }
        let _ = self.meetings.insert(&meeting_id, &row)?;
        env::emit(
            Event::MeetingChanged {
                id: meeting_id.clone(),
            },
            Audience::All,
        )?;
        self.view_of(meeting_id, row)
    }

    /// Names the speakers of lines already saved, as the page works them out
    /// from the recording ("Voice 1", "Voice 2" for a call whose page showed no
    /// names). At most 500 lines a call; a line that is not there, or already
    /// has that name, is skipped. Answers how many lines changed. The recorder
    /// or the instance's owner.
    pub fn name_segments(
        &mut self,
        meeting_id: String,
        names: Vec<SegmentName>,
    ) -> app::Result<u32> {
        let mut row = self.editors(&meeting_id)?;
        if names.len() > MAX_NAMED {
            return Err(invalid(format!("name at most {MAX_NAMED} lines at a time")));
        }
        let (mut low, mut high, mut changed) = (u32::MAX, 0u32, 0u32);
        for n in names {
            let name = clean("speaker name", &n.name, MAX_ASSIGNEE, false)?;
            let key = (meeting_id.clone(), n.seq);
            let Some(mut segment) = self.segments.get(&key)? else {
                continue;
            };
            if segment.name == name {
                continue;
            }
            segment.name = name.clone();
            let who = Speaker {
                speaker: segment.speaker.clone(),
                name,
            };
            let _ = self.segments.insert(&key, &segment)?;
            if row.speakers.len() < MAX_ALIASES && !row.speakers.contains(&who) {
                row.speakers.push(who);
            }
            changed += 1;
            low = low.min(n.seq);
            high = high.max(n.seq);
        }
        if changed > 0 {
            let _ = self.meetings.insert(&meeting_id, &row)?;
            env::emit(
                Event::TranscriptChanged {
                    meeting_id: meeting_id.clone(),
                    from: low,
                    to: high + 1,
                },
                Audience::All,
            )?;
            env::emit(Event::MeetingChanged { id: meeting_id }, Audience::All)?;
        }
        Ok(changed)
    }

    /// Saves what the page worked out about each person, replacing what was
    /// there. No people clears them. The recorder or the instance's owner.
    pub fn set_insights(
        &mut self,
        meeting_id: String,
        insights: InsightsInput,
    ) -> app::Result<Option<Insights>> {
        let caller = me()?;
        let _ = self.editors(&meeting_id)?;
        let model = clean("model", &insights.model, MAX_MODEL, false)?;
        if insights.people.len() > MAX_PEOPLE {
            return Err(invalid(format!("at most {MAX_PEOPLE} people")));
        }
        let mut people = Vec::with_capacity(insights.people.len());
        for p in insights.people {
            if p.key_points.len() > MAX_KEY_POINTS {
                return Err(invalid(format!(
                    "at most {MAX_KEY_POINTS} key points a person"
                )));
            }
            if p.emotions.len() > MAX_EMOTIONS {
                return Err(invalid(format!("at most {MAX_EMOTIONS} emotions a person")));
            }
            let mut emotions = Vec::with_capacity(p.emotions.len());
            for e in p.emotions {
                if e.share > 1_000 {
                    return Err(invalid(
                        "an emotion's share is in thousandths, at most 1000",
                    ));
                }
                emotions.push(EmotionShare {
                    label: clean("emotion", &e.label, MAX_EMOTION, true)?,
                    share: e.share,
                });
            }
            let mut key_points = Vec::with_capacity(p.key_points.len());
            for k in p.key_points {
                let k = clean("key point", &k, MAX_KEY_POINT, false)?;
                if !k.is_empty() {
                    key_points.push(k);
                }
            }
            people.push(PersonInsight {
                label: clean("label", &p.label, MAX_ASSIGNEE, true)?,
                tone: clean("tone", &p.tone, MAX_TONE, false)?,
                profile: clean("profile", &p.profile, MAX_PROFILE, false)?,
                emotions,
                key_points,
            });
        }
        let saved = if people.is_empty() {
            let _ = self.insights.remove(&meeting_id)?;
            None
        } else {
            let row = Insights {
                model,
                people,
                updated_by: caller,
                updated_at: env::time_now(),
            };
            let _ = self.insights.insert(&meeting_id, &row)?;
            Some(row)
        };
        env::emit(Event::InsightsChanged { meeting_id }, Audience::All)?;
        Ok(saved)
    }

    /// Asks the model `model` on Cloud AI about the meeting: one request per
    /// person for their tone, emotions, profile and key points, and one for the
    /// summary and action items. Each is an action that hands the request to the
    /// workspace's Private Inference; each answer is saved when it lands
    /// (`InsightsChanged`, `MeetingChanged`, `ActionChanged`). A request too long to
    /// send whole is read in chunks first (`aiNotes`), then sent over their notes.
    /// Answers how many requests it queued, chunks not counted. A request Private
    /// Inference refuses reaches its starter as `ActionFailed`, one that fails later,
    /// or a chunk of it that fails, as `AiFailed`. `model` is one of the Cloud AI
    /// models. A meeting too long for one run is read in parts (`aiAnalyzeRest`), each
    /// in chunks, and the answer counts the requests of the first part only. `replace`
    /// names the meeting's action items the new answer replaces: each one nobody edited
    /// or ticked by then is removed when the answer lands, so a failed request leaves
    /// them. The meeting's Cloud AI call is held first, for this version of its transcript
    /// ([`billing`]): a workspace out of calls is refused `CloudAi` `no_credits`, and the
    /// same transcript charged before is free. The recorder or the instance's owner.
    pub async fn analyze_with_ai(
        &mut self,
        meeting_id: String,
        model: String,
        replace: Option<Vec<String>>,
    ) -> app::Result<u32> {
        let row = self.editors(&meeting_id)?;
        let model = cloud_model(&model)?;
        let replace = replace.unwrap_or_default();
        if replace.len() > MAX_ACTIONS as usize {
            return Err(invalid(format!(
                "replace names at most {MAX_ACTIONS} items"
            )));
        }
        for id in &replace {
            if self.action(id)?.meeting_id != meeting_id {
                return Err(invalid("replace names an action item of another meeting"));
            }
        }
        let (segments, next) = self.lines_within(
            &meeting_id,
            0..u32::MAX,
            (LINES_FUEL, ANALYZE_FUEL),
            ANALYZE_RUN_BYTES,
        )?;
        let (people, turns) = people_and_turns(&row, &segments);
        if turns.is_empty() {
            return Err(refused("the meeting has no transcript to analyze"));
        }
        // The meeting's one Cloud AI call for this transcript, held before anything is sent
        // ([`billing`]).
        let call = billing::meeting_key(&meeting_id, row.content);
        self.hold_call(&call).await?;
        if let Some(seq) = next {
            let part = AnalyzePart {
                meeting_id,
                model,
                call,
                analysis: random_id(),
                replace,
            };
            let read = segments.len();
            let requests = self.analyze_part_of(&row, &part, read, (people, turns), true, false)?;
            let analysis = &part.analysis;
            let action = env::start_action("aiAnalyzeRest", &RestArg { analysis })?;
            let _ = self.analysis_runs.insert(analysis, &(action, seq))?;
            return Ok(requests);
        }
        // One request per person (at most `MAX_PEOPLE`) and one for the summary, chunks free.
        let requests = u32::try_from(people.order.len().min(MAX_PEOPLE)).unwrap_or(u32::MAX) + 1;
        let by = me()?;
        self.spend_cloud_ai(&by, requests)?;
        let request = |method: &str, job: String| AiRequest {
            method: method.to_owned(),
            meeting_id: meeting_id.clone(),
            folder_id: String::new(),
            model: model.clone(),
            by: by.clone(),
            job,
            sent_at: env::time_now(),
            call: call.clone(),
        };
        for key in people.order.iter().take(MAX_PEOPLE) {
            let lines = &people.lines[key];
            let name = person_name(&row, key);
            let instructions = ai::person_instructions(&name);
            let whole = ai::lines_fit(&instructions, &ai::person_text(&name, ""), lines);
            let mut job = PersonJob {
                meeting_id: meeting_id.clone(),
                key: key.clone(),
                name,
                model: model.clone(),
                text: if whole {
                    lines.join("\n")
                } else {
                    String::new()
                },
                chunked: String::new(),
                call: call.clone(),
            };
            if whole {
                self.start_ai("aiPerson", &job, &meeting_id, "")?;
                continue;
            }
            let head = ai::person_head(&job.name);
            let chunks = ai::chunks(lines, &job.name, &instructions, &head, 1);
            job.text = head;
            job.chunked = random_id();
            let about = job.name.clone();
            self.ask_in_chunks(
                request("aiPerson", to_json(&job)?),
                &job.chunked,
                chunks,
                &about,
            )?;
        }
        let instructions = ai::summary_instructions();
        let speakers = ai::speakers_of(turns.iter().map(String::as_str));
        let whole = ai::lines_fit(&instructions, &ai::summary_around(&speakers), &turns);
        let mut job = SummaryJob {
            meeting_id: meeting_id.clone(),
            model: model.clone(),
            text: if whole {
                turns.join("\n")
            } else {
                String::new()
            },
            chunked: String::new(),
            replace,
            call: call.clone(),
        };
        if whole {
            self.start_ai("aiSummary", &job, &meeting_id, "")?;
        } else {
            let head = ai::summary_head(&speakers);
            let chunks = ai::chunks(&turns, "", &instructions, &head, 1);
            job.text = head;
            job.chunked = random_id();
            self.ask_in_chunks(
                request("aiSummary", to_json(&job)?),
                &job.chunked,
                chunks,
                "",
            )?;
        }
        Ok(requests)
    }

    /// Reads the rest of a meeting too long for one run, one part a call (`analyzePart`),
    /// until every request over its notes is sent.
    #[app::action]
    pub fn ai_analyze_rest(ctx: &mut ActionCtx, analysis: String) -> app::Result<()> {
        let action = ctx.key();
        let part = PartArg {
            analysis: &analysis,
            action: &action,
        };
        while ctx.call::<bool, _>("analyzePart", &part)? {}
        Ok(())
    }

    /// The next part of long meeting analysis `analysis`: notes on its chunks, and on the
    /// last part the requests over every part's notes. Answers whether a part is left. Only
    /// the `aiAnalyzeRest` action `analyzeWithAi` started (`action`) reaches it.
    #[app::allow(action)]
    pub fn analyze_part(&mut self, analysis: String, action: String) -> app::Result<bool> {
        let seq = match self.analysis_runs.get(&analysis)? {
            Some((started, seq)) if started == action => seq,
            _ => {
                return Err(forbidden(
                    "only the run analyzeWithAi started reads the rest of a meeting",
                ))
            }
        };
        let summary = self
            .chunked
            .get(&format!("{analysis}/"))?
            .ok_or_else(|| not_found("no such analysis"))?;
        let part = AnalyzePart {
            meeting_id: summary.request.meeting_id,
            model: summary.request.model,
            call: summary.request.call,
            analysis,
            replace: Vec::new(),
        };
        let row = self.editors(&part.meeting_id)?;
        let (segments, next) = self.lines_within(
            &part.meeting_id,
            seq..u32::MAX,
            (LINES_FUEL, ANALYZE_FUEL),
            ANALYZE_RUN_BYTES,
        )?;
        let lines = people_and_turns(&row, &segments);
        self.analyze_part_of(&row, &part, segments.len(), lines, false, next.is_none())?;
        if let Some(seq) = next {
            let _ = self.analysis_runs.insert(&part.analysis, &(action, seq))?;
        } else {
            let _ = self.analysis_runs.remove(&part.analysis)?;
        }
        Ok(next.is_some())
    }

    /// One person's request to the model, handed to Cloud AI; its answer goes
    /// to `saveAiPerson` when it lands (`aiAnswered`). Over a chunked request's notes,
    /// `saveAiNotes` starts it as the workspace's Private Inference, or as whoever asked.
    #[app::action]
    #[app::allow(app = "*")]
    pub fn ai_person(ctx: &mut ActionCtx, job: PersonJob) -> app::Result<()> {
        account_or_endpoint()?;
        if job.chunked.is_empty() {
            claim(ctx, "aiPerson", &job.meeting_id, "")?;
        } else if !acts_for(ctx, &job.chunked, None)? {
            return Ok(());
        }
        let text = if job.chunked.is_empty() {
            ai::person_text(&job.name, &job.text)
        } else {
            job.text.clone()
        };
        let body = ai::request_body_with(
            &job.model,
            &ai::person_instructions(&job.name),
            &text,
            ai::PERSON_TOKENS,
        );
        let sent = ask_cloud(
            ctx,
            "aiPerson",
            (&job.meeting_id, "", &job.model, &job.call),
            &job.chunked,
            body,
            &job,
        );
        or_fail_chunked(ctx, &job.chunked, sent)
    }

    /// The meeting's request to the model, handed to Cloud AI; its answer goes
    /// to `saveAiSummary` when it lands (`aiAnswered`). Over a chunked request's notes,
    /// `saveAiNotes` starts it as the workspace's Private Inference, or as whoever asked.
    #[app::action]
    #[app::allow(app = "*")]
    pub fn ai_summary(ctx: &mut ActionCtx, job: SummaryJob) -> app::Result<()> {
        account_or_endpoint()?;
        if job.chunked.is_empty() {
            claim(ctx, "aiSummary", &job.meeting_id, "")?;
        } else if !acts_for(ctx, &job.chunked, None)? {
            return Ok(());
        }
        let text = if job.chunked.is_empty() {
            ai::summary_text(&job.text)
        } else {
            job.text.clone()
        };
        let body = ai::request_body_with(
            &job.model,
            &ai::summary_instructions(),
            &text,
            ai::SUMMARY_TOKENS,
        );
        let sent = ask_cloud(
            ctx,
            "aiSummary",
            (&job.meeting_id, "", &job.model, &job.call),
            &job.chunked,
            body,
            &job,
        );
        or_fail_chunked(ctx, &job.chunked, sent)
    }

    /// One chunk of a long meeting's request to the model, for notes, handed to
    /// Cloud AI; its answer goes to `saveAiNotes` when it lands (`aiAnswered`). The first
    /// chunk runs as whoever asked; `saveAiNotes` starts the rest as the workspace's
    /// Private Inference.
    #[app::action]
    #[app::allow(app = "*")]
    pub fn ai_notes(ctx: &mut ActionCtx, job: NotesJob) -> app::Result<()> {
        account_or_endpoint()?;
        if !acts_for(ctx, &job.chunked, Some(job.chunk))? {
            return Ok(());
        }
        let body = ai::request_body_with(
            &job.model,
            &ai::notes_instructions(&job.about),
            &ai::notes_text(job.chunk + 1, job.chunks, job.max as usize, &job.text),
            ai::NOTES_TOKENS,
        );
        let by_endpoint = if job.chunk == 0 { "" } else { &job.chunked };
        let sent = ask_cloud(
            ctx,
            NOTES_ACTION,
            (&job.meeting_id, "", &job.model, &job.call),
            by_endpoint,
            body,
            &job,
        );
        or_fail_chunked(ctx, &job.chunked, sent)
    }

    /// Keeps the notes the model took on one chunk of a long meeting; once every
    /// chunk's are in, starts the request over all of them. Only the app's own
    /// actions reach it, with the answer to `requestId`.
    #[app::allow(action)]
    #[app::allow(app = "*")]
    pub fn save_ai_notes(&mut self, request_id: String, notes: String) -> app::Result<()> {
        let request = self.take_ai(&request_id, NOTES_ACTION)?;
        let job: NotesJob = job_of(&request)?;
        // Gone when another chunk failed: these notes are dropped with it.
        let Some(mut chunked) = self.chunked.get(&job.chunked)? else {
            return Ok(());
        };
        if chunked.notes.is_empty() {
            return Ok(());
        }
        *chunked
            .notes
            .get_mut(job.chunk as usize)
            .ok_or_else(|| invalid("no such chunk"))? = notes;
        for rest in std::mem::take(&mut chunked.waiting) {
            chunked
                .actions
                .push(env::start_action(NOTES_ACTION, &JobArg { job: &rest })?);
        }
        if chunked.notes.iter().any(String::is_empty) {
            let _ = self.chunked.insert(&job.chunked, &chunked)?;
            return Ok(());
        }
        self.send_over_notes(&job.chunked, chunked)
    }

    /// Takes the whole Cloud AI request the app started as action `action`, for `method` on
    /// this meeting and collection by the caller. Only the app's own actions reach it.
    #[app::allow(action)]
    pub fn claim_ai(
        &mut self,
        action: String,
        method: String,
        meeting_id: String,
        folder_id: String,
    ) -> app::Result<()> {
        let asked = StartedAi {
            method,
            meeting_id,
            folder_id,
            by: me()?,
        };
        if self.ai_actions.get(&action)?.as_ref() != Some(&asked) {
            return Err(forbidden(
                "only analyzeWithAi, reviewWithAi and rankWithAi start a Cloud AI request",
            ));
        }
        let _ = self.ai_actions.remove(&action)?;
        Ok(())
    }

    /// The actions chunked request `chunked` started: one per chunk, then the
    /// request over their notes. Only the app's own actions read it.
    #[app::view]
    #[app::allow(action)]
    #[app::allow(app = "*")]
    pub fn chunk_actions(&self, chunked: String) -> app::Result<Vec<String>> {
        Ok(self
            .chunked
            .get(&chunked)?
            .map(|c| c.actions)
            .unwrap_or_default())
    }

    /// Cloud AI request `requestId`: what its answer is for. Refuses all but the workspace's
    /// Private Inference and the account that asked. Only the app's own actions read it.
    #[app::view]
    #[app::allow(action)]
    #[app::allow(app = "*")]
    pub fn may_read_ai(&self, request_id: String) -> app::Result<AiRequest> {
        self.reads_ai(&request_id)?;
        self.ai_requests
            .get(&request_id)?
            .ok_or_else(|| not_found("no such Cloud AI request"))
    }

    /// Records a request Private Inference took, with the job its answer is
    /// for, as the account that asked. Only the app's own actions reach it.
    /// `chunked` names the chunked request a request over notes finishes: it is
    /// sent by the action `saveAiNotes` started, as Private Inference or whoever asked.
    /// `call` is the key its Cloud AI call is held under.
    #[app::allow(action)]
    #[app::allow(app = "*")]
    #[allow(clippy::too_many_arguments)]
    pub fn track_ai(
        &mut self,
        request_id: String,
        method: String,
        meeting_id: String,
        folder_id: String,
        model: String,
        job: String,
        chunked: String,
        call: Option<String>,
    ) -> app::Result<()> {
        let by = if chunked.is_empty() {
            me()?
        } else {
            let by = self
                .chunked
                .get(&chunked)?
                .ok_or_else(|| not_found("no such Cloud AI request"))?
                .request
                .by;
            if from_endpoint().is_err() && me()? != by {
                return Err(forbidden(
                    "only who asked, or this workspace's Cloud AI, records it",
                ));
            }
            // A later chunk keeps the request; the request over the notes ends it.
            if method != NOTES_ACTION {
                let _ = self.chunked.remove(&chunked)?;
            }
            by
        };
        let request = AiRequest {
            method,
            meeting_id,
            folder_id,
            model,
            by,
            job,
            sent_at: env::time_now(),
            call: call.unwrap_or_default(),
        };
        // An answer that landed before this ran is read now.
        if self.ai_landed.remove(&request_id)? {
            let _ = env::start_action(
                "aiRead",
                &RequestArg {
                    request_id: &request_id,
                },
            )?;
        }
        let _ = self.ai_requests.insert(&request_id, &request)?;
        Ok(())
    }

    /// Private Inference's callback: the answer to `requestId` landed (or the
    /// request failed). Starts `aiRead`, which reads and saves it. Only the
    /// workspace's own Private Inference reaches it.
    #[app::allow(app = "*")]
    pub fn ai_answered(&mut self, request_id: String) -> app::Result<()> {
        from_endpoint()?;
        if self.ai_requests.contains(&request_id)? {
            let _ = env::start_action(
                "aiRead",
                &RequestArg {
                    request_id: &request_id,
                },
            )?;
        } else {
            // Its action has not recorded it yet: `trackAi` reads it.
            let _ = self.ai_landed.insert(&request_id)?;
        }
        Ok(())
    }

    /// Reads an answer from Private Inference and saves it as what its request
    /// was for; a failed request or an answer that does not read is reported to
    /// whoever asked (`AiFailed`). Private Inference forgets it after. Started by
    /// `aiAnswered` as the workspace's Private Inference, or by `trackAi` as whoever
    /// asked when the answer landed first; anyone else is refused (`mayReadAi`).
    #[app::action]
    #[app::allow(app = "*")]
    pub fn ai_read(ctx: &mut ActionCtx, request_id: String) -> app::Result<()> {
        let request: AiRequest = ctx.view(
            "mayReadAi",
            &RequestArg {
                request_id: &request_id,
            },
        )?;
        let client = endpoint()?;
        // The request's Cloud AI call, as Sylence noted it before this answer is saved: the
        // first answer saved spends a call still held ([`billing`]).
        let call = if request.call.is_empty() {
            CALL_NONE.to_owned()
        } else {
            ctx.view::<String, _>("billedCall", &CallArg { key: &request.call })
                .unwrap_or_else(|_| CALL_NONE.to_owned())
        };
        let outcome = match app::block_on(client.result(&request_id)) {
            Ok(c) if c.status == "pending" => return Ok(()),
            Ok(c) if request.method == TRANSCRIBE_ACTION => {
                transcript_of(c).and_then(|t| save_transcript(ctx, &request_id, &request, &t))
            }
            Ok(c) => answer_text(c).and_then(|text| save_answer(ctx, &request_id, &request, &text)),
            Err(e) => Err(cloud_ai(
                "bad_answer",
                format!("Cloud AI has no answer for this request: {e}"),
            )),
        };
        match outcome {
            Ok(()) if !request.call.is_empty() && (call == CALL_HELD || call == CALL_NONE) => {
                app::block_on(billing::charge(&request.call));
            }
            Ok(()) => {}
            Err(e) => {
                ctx.call::<(), _>(
                    "failAi",
                    &FailArgs {
                        request_id: &request_id,
                        reason: &message_of(&e),
                        code: &ai_code(&e),
                    },
                )?;
                release_if_fatal(ctx, &request.call, &e);
            }
        }
        // Best effort: an answer not forgotten is deleted a day after it landed.
        let _ = app::block_on(client.forget(&request_id));
        Ok(())
    }

    /// Drops a request whose answer failed and tells whoever asked
    /// (`AiFailed`); a chunk's failure, or `requestId` naming a chunked request, drops
    /// the whole chunked request and its notes. Only the app's own actions reach it.
    #[app::allow(action)]
    #[app::allow(app = "*")]
    pub fn fail_ai(
        &mut self,
        request_id: String,
        reason: String,
        code: Option<String>,
    ) -> app::Result<()> {
        if self.asker(&request_id)?.is_none() {
            return Ok(());
        }
        self.reads_ai(&request_id)?;
        let code = code.unwrap_or_else(|| AI_FAILED.to_owned());
        let request = match self.ai_requests.remove(&request_id)? {
            Some(r) if r.method == NOTES_ACTION => {
                let job: NotesJob = job_of(&r)?;
                self.end_chunked(&job.chunked)?
            }
            Some(r) => Some(r),
            None => self.end_chunked(&request_id)?,
        };
        // A chunked request is told failed once, by its first chunk that fails.
        let Some(request) = request else {
            return Ok(());
        };
        if request.method == TRANSCRIBE_ACTION {
            if let Ok(job) = job_of::<PieceJob>(&request) {
                self.fail_piece(&job.meeting_id, job.index, &code, &reason)?;
            }
        }
        env::emit(
            Event::AiFailed {
                method: request.method,
                reason: ai::cut(&reason, 1_000),
                fatal: FATAL_AI_CODES.contains(&code.as_str()),
                code,
                meeting_id: request.meeting_id,
                folder_id: request.folder_id,
            },
            Audience::Accounts(vec![request.by]),
        )?;
        Ok(())
    }

    /// Saves one person the model described, replacing that person in the
    /// meeting's insights. Only the app's own actions reach it, with the answer
    /// to `requestId`.
    #[app::allow(action)]
    #[app::allow(app = "*")]
    pub fn save_ai_person(&mut self, request_id: String, person: PersonInsight) -> app::Result<()> {
        let request = self.take_ai(&request_id, "aiPerson")?;
        let meeting_id = request.meeting_id;
        let _ = self.meeting(&meeting_id)?;
        let model = clean("model", &request.model, MAX_MODEL, true)?;
        let person = PersonInsight {
            label: clean("label", &person.label, MAX_ASSIGNEE, true)?,
            tone: clean("tone", &person.tone, MAX_TONE, false)?,
            profile: clean("profile", &person.profile, MAX_PROFILE, false)?,
            emotions: person
                .emotions
                .into_iter()
                .take(MAX_EMOTIONS)
                .map(|e| EmotionShare {
                    label: ai::cut(&e.label, MAX_EMOTION),
                    share: e.share.min(1_000),
                })
                .collect(),
            key_points: person
                .key_points
                .into_iter()
                .take(MAX_KEY_POINTS)
                .map(|k| ai::cut(&k, MAX_KEY_POINT))
                .filter(|k| !k.is_empty())
                .collect(),
        };
        let mut people = self
            .insights
            .get(&meeting_id)?
            .map(|i| i.people)
            .unwrap_or_default();
        people.retain(|p| p.label != person.label);
        if people.len() >= MAX_PEOPLE {
            return Err(invalid(format!("at most {MAX_PEOPLE} people")));
        }
        people.push(person);
        let row = Insights {
            model,
            people,
            updated_by: request.by,
            updated_at: env::time_now(),
        };
        let _ = self.insights.insert(&meeting_id, &row)?;
        env::emit(Event::InsightsChanged { meeting_id }, Audience::All)?;
        Ok(())
    }

    /// Saves the summary the model wrote, removes the untouched items it replaces,
    /// and adds the action items it found that the meeting does not have yet.
    /// Only the app's own actions reach it, with the answer to `requestId`.
    #[app::allow(action)]
    #[app::allow(app = "*")]
    pub fn save_ai_summary(
        &mut self,
        request_id: String,
        summary: String,
        actions: Vec<AiActionInput>,
    ) -> app::Result<()> {
        let request = self.take_ai(&request_id, "aiSummary")?;
        let job: SummaryJob = job_of(&request)?;
        let meeting_id = request.meeting_id;
        let mut row = self.meeting(&meeting_id)?;
        let summary = clean("summary", &summary, MAX_SUMMARY, false)?;
        if !summary.is_empty() {
            row.summary = summary;
            let _ = self.meetings.insert(&meeting_id, &row)?;
            env::emit(
                Event::MeetingChanged {
                    id: meeting_id.clone(),
                },
                Audience::All,
            )?;
        }
        // Rechecked here: aiSummary can be started directly, not only via analyzeWithAi.
        let replace = if may_edit(&row, &request.by) {
            job.replace
        } else {
            Vec::new()
        };
        for id in replace.into_iter().take(MAX_ACTIONS as usize) {
            if let Some(a) = self.actions.get(&id)? {
                if a.meeting_id == meeting_id && !a.done && a.updated_at == a.created_at {
                    self.drop_action(id, a)?;
                }
            }
        }
        let have: std::collections::BTreeSet<String> = self
            .meeting_action_views(&meeting_id)?
            .into_iter()
            .map(|a| a.text.trim().to_lowercase())
            .collect();
        for a in actions.into_iter().take(ai::MAX_AI_ACTIONS) {
            if have.contains(&a.text.trim().to_lowercase()) {
                continue;
            }
            let _ = self.insert_action(
                meeting_id.clone(),
                &a.text,
                &a.assignee,
                None,
                request.by.clone(),
            )?;
        }
        Ok(())
    }

    // ── Cloud AI transcription ───────────────────────────────────────────────

    /// Sends piece `index` of the meeting's recording to Cloud AI to transcribe:
    /// `audio` (1 B to 240 KiB, base64url) as `mime` (`audio/ogg`, `audio/webm`,
    /// `audio/wav`, `audio/mpeg` or `audio/mp4`), starting `startMs` into the
    /// recording; `language` is a 2- or 3-letter code, or empty to detect it. An
    /// action hands it to the workspace's Private Inference; when the transcript
    /// lands its lines are stored at their place in the recording, numbered from
    /// `index * 100`, as `speaker` (`you` or `others`; none for `others`) with no
    /// name (`TranscriptChanged`, then `PieceDone`). Sending an index again sends it again. Answers the action's
    /// id: a refusal reaches the caller as `ActionFailed`, a failure after as
    /// `AiFailed`, and `transcribing` shows either. Every piece names the meeting's one
    /// Cloud AI call for its transcript's version ([`billing`]), which Cloud AI's own lines
    /// do not change: out of calls, refused `CloudAi` `no_credits`. The recorder only.
    #[allow(clippy::too_many_arguments)]
    pub async fn transcribe_piece(
        &mut self,
        meeting_id: String,
        index: u32,
        start_ms: u32,
        mime: String,
        audio: Vec<u8>,
        language: String,
        speaker: Option<String>,
    ) -> app::Result<String> {
        let row = self.recorders(&meeting_id)?;
        let speaker = match speaker.as_deref().map(str::trim) {
            None | Some("") | Some("others") => None,
            Some("you") => Some("you".to_owned()),
            Some(_) => return Err(invalid("speaker must be `you` or `others`")),
        };
        let by = me()?;
        if index >= MAX_PIECES {
            return Err(invalid(format!(
                "a recording is sent in at most {MAX_PIECES} pieces"
            )));
        }
        if start_ms > MAX_AUDIO_MS {
            return Err(invalid("startMs must be within 5 hours"));
        }
        let mime = mime.trim().to_lowercase();
        let mime = mime.split(';').next().unwrap_or("").trim().to_owned();
        if !PIECE_TYPES.contains(&mime.as_str()) {
            return Err(invalid(format!(
                "mime must be one of {}",
                PIECE_TYPES.join(", ")
            )));
        }
        if audio.is_empty() || audio.len() > MAX_PIECE_BYTES {
            return Err(invalid(format!("a piece is 1 to {MAX_PIECE_BYTES} bytes")));
        }
        let language = language.trim().to_owned();
        if !language.is_empty()
            && !((2..=3).contains(&language.len())
                && language.bytes().all(|b| b.is_ascii_lowercase()))
        {
            return Err(invalid(
                "language must be 2 or 3 lowercase letters, or empty to detect it",
            ));
        }
        // A piece goes again only after it failed, and at most `MAX_PIECE_TRIES` times: each
        // send is a request Cloud AI answers, so neither a piece in flight nor a done one is
        // sent again.
        let tries = match self.pieces.get(&(meeting_id.clone(), index))? {
            None => 0,
            Some(old) if old.status == "failed" && old.tries < MAX_PIECE_TRIES => old.tries,
            Some(old) => {
                let message = match old.status.as_str() {
                    "done" => "this piece is transcribed already".to_owned(),
                    "failed" => format!("this piece was sent {MAX_PIECE_TRIES} times already"),
                    _ => "this piece is being transcribed".to_owned(),
                };
                return Err(Error::PieceTaken {
                    status: old.status,
                    action_id: old.action_id,
                    message,
                }
                .into());
            }
        };
        // Every piece of a recording names the meeting's one Cloud AI call ([`billing`]).
        let call = billing::meeting_key(&meeting_id, row.content);
        self.hold_call(&call).await?;
        self.spend_cloud_ai(&by, 1)?;
        let job = PieceJob {
            meeting_id: meeting_id.clone(),
            index,
            start_ms,
            mime,
            language,
            speaker,
            call,
        };
        let action_id = env::start_action(
            TRANSCRIBE_ACTION,
            &PieceArgs {
                job: &job,
                audio: &audio,
            },
        )?;
        let key = (meeting_id, index);
        if let Some(old) = self.pieces.get(&key)? {
            let _ = self.piece_actions.remove(&old.action_id)?;
        }
        let _ = self.pieces.insert(
            &key,
            &PieceRow {
                start_ms,
                status: "sent".to_owned(),
                reason: String::new(),
                code: String::new(),
                lines: 0,
                action_id: action_id.clone(),
                by,
                updated_at: env::time_now(),
                tries: tries + 1,
            },
        )?;
        let _ = self.piece_actions.insert(&action_id, &key)?;
        Ok(action_id)
    }

    /// One piece's request to Cloud AI's speech model; its transcript goes to
    /// `saveAiTranscript` when it lands (`aiAnswered`).
    #[app::action]
    pub fn ai_transcribe(ctx: &mut ActionCtx, job: PieceJob, audio: Vec<u8>) -> app::Result<()> {
        // Only the action `transcribePiece` started for the piece sends it: a client
        // that starts this action itself names a piece the recorder did not send.
        let sent: Vec<PieceView> = ctx.view(
            "transcribing",
            &PiecesFrom {
                meeting_id: &job.meeting_id,
                from_index: job.index,
            },
        )?;
        let key = ctx.key();
        if !sent
            .first()
            .is_some_and(|p| p.index == job.index && p.action_id == key)
        {
            return Err(forbidden("only transcribePiece sends a piece to Cloud AI"));
        }
        let request = pi::TranscribeRequest {
            audio: pi::Bytes(audio),
            mime: job.mime.clone(),
            language: (!job.language.is_empty()).then(|| job.language.clone()),
            callback: Some(AI_CALLBACK.to_owned()),
        };
        let sent = endpoint()
            .and_then(|client| app::block_on(client.transcribe(&request)).map_err(cloud_refusal));
        let request_id = match sent {
            Ok(id) => id,
            Err(e) => {
                release_if_fatal(ctx, &job.call, &e);
                return Err(e);
            }
        };
        let tracked = to_json(&job)?;
        ctx.call::<(), _>(
            "trackAi",
            &Track {
                request_id: &request_id,
                method: TRANSCRIBE_ACTION,
                meeting_id: &job.meeting_id,
                folder_id: "",
                model: "speech",
                job: tracked,
                chunked: "",
                call: &job.call,
            },
        )
    }

    /// Stores the lines of a piece's transcript at their place in the recording,
    /// numbered from the piece's `index * 100`; a number already stored is
    /// skipped, so a piece that lands twice adds its lines once. Only the app's
    /// own actions reach it, with the answer to `requestId`.
    #[app::allow(action)]
    #[app::allow(app = "*")]
    pub fn save_ai_transcript(
        &mut self,
        request_id: String,
        lines: Vec<CloudLine>,
    ) -> app::Result<()> {
        let request = self.take_ai(&request_id, TRANSCRIBE_ACTION)?;
        let job: PieceJob = job_of(&request)?;
        let meeting_id = job.meeting_id.clone();
        let mut row = self.meeting(&meeting_id)?;
        if lines.len() > LINES_PER_PIECE as usize {
            return Err(invalid(format!(
                "a piece adds at most {LINES_PER_PIECE} lines"
            )));
        }
        let first = job.index * LINES_PER_PIECE;
        let speaker = match job.speaker.as_deref() {
            Some("you") => "you",
            _ => "others",
        };
        let (mut added, mut low, mut high) = (0u32, u32::MAX, 0u32);
        for (j, line) in (0u32..).zip(lines) {
            let text = clean("segment text", &line.text, MAX_SEGMENT_TEXT, false)?;
            let seq = first + j;
            let key = (meeting_id.clone(), seq);
            if text.is_empty() || self.segments.contains(&key)? {
                continue;
            }
            if row.segments >= MAX_SEGMENTS {
                return Err(refused(format!(
                    "a meeting keeps at most {MAX_SEGMENTS} segments"
                )));
            }
            row.words += word_count(&text);
            row.segments += 1;
            row.next_seq = row.next_seq.max(seq + 1);
            row.duration_ms = row.duration_ms.max(line.end_ms);
            let who = Speaker {
                speaker: speaker.to_owned(),
                name: String::new(),
            };
            if row.speakers.len() < MAX_ALIASES && !row.speakers.contains(&who) {
                row.speakers.push(who);
            }
            let _ = self.segments.insert(
                &key,
                &SegmentRow {
                    start_ms: line.start_ms,
                    end_ms: line.end_ms.max(line.start_ms),
                    speaker: speaker.to_owned(),
                    name: String::new(),
                    text,
                    edited: false,
                },
            )?;
            added += 1;
            low = low.min(seq);
            high = high.max(seq);
        }
        if added > 0 {
            let _ = self.meetings.insert(&meeting_id, &row)?;
            env::emit(
                Event::TranscriptChanged {
                    meeting_id: meeting_id.clone(),
                    from: low,
                    to: high + 1,
                },
                Audience::All,
            )?;
        }
        let key = (meeting_id.clone(), job.index);
        if let Some(mut piece) = self.pieces.get(&key)? {
            let _ = self.piece_actions.remove(&piece.action_id)?;
            piece.status = "done".to_owned();
            piece.reason = String::new();
            piece.lines = added;
            piece.updated_at = env::time_now();
            let _ = self.pieces.insert(&key, &piece)?;
        }
        env::emit(
            Event::PieceDone {
                meeting_id,
                index: job.index,
                lines: added,
            },
            Audience::Accounts(vec![request.by]),
        )?;
        Ok(())
    }

    /// The node's report that an action this app started for the caller failed
    /// for good, run as its starter: a piece Cloud AI refused (`aiTranscribe`) is
    /// marked failed with why, for `transcribing`, and a whole Cloud AI request
    /// never claimed is dropped. Other actions reach their starter as
    /// `ActionFailed` only. Any app may be told too: an action an answer starts
    /// (`aiRead`) runs as the workspace's Private Inference.
    #[app::allow(app = "*")]
    pub fn on_action_failed(
        &mut self,
        action_id: String,
        method: String,
        reason: String,
    ) -> app::Result<()> {
        let _ = method;
        if let Some(started) = self.ai_actions.get(&action_id)? {
            if started.by != me()? {
                return Err(forbidden(
                    "only who asked hears how a Cloud AI request went",
                ));
            }
            let _ = self.ai_actions.remove(&action_id)?;
            return Ok(());
        }
        let Some((meeting_id, index)) = self.piece_actions.get(&action_id)? else {
            return Ok(());
        };
        let caller = me()?;
        let piece = self.pieces.get(&(meeting_id.clone(), index))?;
        if piece.is_some_and(|p| p.by != caller) {
            return Err(forbidden("only who sent a piece hears how it went"));
        }
        self.fail_piece(&meeting_id, index, &ai_code_of_reason(&reason), &reason)
    }

    /// How the pieces of the meeting's recording sent to Cloud AI went, from
    /// piece `fromIndex` on, in order, at most 500: `sent` (on its way), `done`
    /// with the lines it added, or `failed` with why. Anyone who reaches the app.
    #[app::view]
    pub fn transcribing(&self, meeting_id: String, from_index: u32) -> app::Result<Vec<PieceView>> {
        let _ = me()?;
        let _ = self.meeting(&meeting_id)?;
        let page = self.pieces.prefix(
            &[KeyPart::Str(meeting_id)],
            FindOpts::default()
                .limit(MAX_PAGE)
                .from(vec![KeyPart::Int(i128::from(from_index))]),
        )?;
        Ok(page
            .items
            .into_iter()
            .map(|((_, index), p)| PieceView {
                index,
                start_ms: p.start_ms,
                status: p.status,
                reason: p.reason,
                fatal: FATAL_AI_CODES.contains(&p.code.as_str()),
                code: p.code,
                lines: p.lines,
                action_id: p.action_id,
            })
            .collect())
    }

    // ── Shared excerpts ──────────────────────────────────────────────────────

    /// Turns public sharing on: `link` is the key (hex) of a public link of
    /// this instance the caller made at core, `token` its token and
    /// `expiresAt` its expiry (ms, 0 for none). Replaces an earlier one, whose
    /// shares then answer no longer. The instance's owner only.
    pub fn set_share_link(
        &mut self,
        link: String,
        token: String,
        expires_at: u64,
    ) -> app::Result<ShareLinkStatus> {
        let caller = self.only_owner()?;
        let link = link.trim().to_lowercase();
        if link.len() != LINK_KEY_HEX || hex::decode(&link).is_err() {
            return Err(invalid("a link is the link's key, 32 bytes of hex"));
        }
        let token = token.trim().to_owned();
        if !is_token(&token) {
            return Err(invalid("that is not a public link's token"));
        }
        let now = env::time_now();
        if expired(expires_at, now) {
            return Err(invalid("the link's expiry is in the past"));
        }
        let row = ShareLinkRow {
            link,
            token: token.clone(),
            expires_at,
            created_by: caller,
            created_at: now,
        };
        let _ = self.share_link.insert(&SHARE_LINK.to_owned(), &row)?;
        env::emit(Event::ShareLinkChanged { enabled: true }, Audience::All)?;
        Ok(ShareLinkStatus {
            enabled: true,
            token: Some(token),
        })
    }

    /// Turns public sharing off and returns the link's key (to revoke at
    /// core), or `None` when it was off. Every share stops answering; they
    /// answer again if the same link is set back. The instance's owner only.
    pub fn clear_share_link(&mut self) -> app::Result<Option<String>> {
        let _ = self.only_owner()?;
        let gone = self.share_link.remove(&SHARE_LINK.to_owned())?;
        if gone.is_some() {
            env::emit(Event::ShareLinkChanged { enabled: false }, Audience::All)?;
        }
        Ok(gone.map(|row| row.link))
    }

    /// Whether the workspace shares, and the token its share addresses carry.
    #[app::view]
    pub fn share_link_status(&self) -> app::Result<ShareLinkStatus> {
        let _ = me()?;
        Ok(match self.live_share_link()? {
            Some(row) => ShareLinkStatus {
                enabled: true,
                token: Some(row.token),
            },
            None => ShareLinkStatus {
                enabled: false,
                token: None,
            },
        })
    }

    /// Stores a snapshot of lines `seqs` of a meeting for anyone with the
    /// workspace's share link and returns its id (16 random bytes, hex).
    /// `includeNames` keeps who spoke (else "Speaker 1", …), `includeTimes`
    /// each line's minute; `youName` is how the recorder's own lines read when
    /// no name was given to them, `sharedBy` how the page names the sharer
    /// (may be empty). `expiresInDays` 1–365, 0 until stopped. Any account
    /// that reaches the app; at most 500 lines, 30 shares an hour
    /// and 500 kept at once per account.
    #[allow(clippy::too_many_arguments)]
    pub fn share_lines(
        &mut self,
        meeting_id: String,
        seqs: Vec<u32>,
        include_names: bool,
        include_times: bool,
        you_name: String,
        shared_by: String,
        expires_in_days: u32,
    ) -> app::Result<String> {
        let caller = me()?;
        if self.live_share_link()?.is_none() {
            return Err(refused(
                "public sharing is off in this workspace; its owner can turn it on",
            ));
        }
        let meeting = self.meeting(&meeting_id)?;
        let mut seqs = seqs;
        seqs.sort_unstable();
        seqs.dedup();
        if seqs.is_empty() {
            return Err(invalid("pick at least one line to share"));
        }
        if seqs.len() > MAX_SHARE_LINES {
            return Err(invalid(format!(
                "a share holds at most {MAX_SHARE_LINES} lines"
            )));
        }
        if expires_in_days > MAX_SHARE_DAYS {
            return Err(invalid(format!(
                "a share lives at most {MAX_SHARE_DAYS} days"
            )));
        }
        let you_name = clean("youName", &you_name, MAX_SHARE_NAME, false)?;
        let shared_by = clean("sharedBy", &shared_by, MAX_SHARE_NAME, false)?;
        let now = env::time_now();
        let hour = now / HOUR_MS;
        let mut spent = self.share_hours.get(&caller)?.unwrap_or_default();
        if spent.hour != hour {
            spent = ShareHour { hour, count: 0 };
        }
        if spent.count >= MAX_SHARES_PER_HOUR {
            return Err(refused(format!(
                "you have shared {MAX_SHARES_PER_HOUR} times this hour; try again later"
            )));
        }
        if self.prune_shares_of(&caller, now)? >= MAX_SHARES_PER_ACCOUNT {
            return Err(refused(format!(
                "you keep {MAX_SHARES_PER_ACCOUNT} shares; stop some before sharing more"
            )));
        }

        let mut rows = Vec::with_capacity(seqs.len());
        for seq in &seqs {
            let row = self
                .segments
                .get(&(meeting_id.clone(), *seq))?
                .ok_or_else(|| not_found(format!("no line {seq} in this meeting")))?;
            rows.push(row);
        }
        // In call order, as the page shows them.
        let mut order: Vec<usize> = (0..rows.len()).collect();
        order.sort_by_key(|&i| (rows[i].start_ms, seqs[i]));

        let mut keys: Vec<String> = Vec::new();
        let mut speakers: Vec<String> = Vec::new();
        let mut lines = Vec::with_capacity(rows.len());
        let mut chars = 0usize;
        for i in order {
            let row = &rows[i];
            let key = speaker_key(&row.speaker, &row.name);
            let voice = match keys.iter().position(|k| *k == key) {
                Some(v) => v,
                None => {
                    let name = if include_names {
                        let alias = meeting
                            .aliases
                            .iter()
                            .find(|a| a.label == key)
                            .map(|a| a.name.clone());
                        let name = match (alias, key.as_str()) {
                            (Some(a), _) if !a.trim().is_empty() => a,
                            (_, "you") if !you_name.is_empty() => you_name.clone(),
                            (_, "you") => "Recorder".to_owned(),
                            (_, "others") => "Others".to_owned(),
                            _ => key.clone(),
                        };
                        name.chars().take(MAX_SHARE_NAME).collect()
                    } else {
                        format!("Speaker {}", keys.len() + 1)
                    };
                    keys.push(key);
                    speakers.push(name);
                    keys.len() - 1
                }
            };
            chars += row.text.chars().count();
            lines.push(SharedLine {
                voice: voice as u32,
                start_ms: include_times.then_some(row.start_ms),
                text: row.text.clone(),
            });
        }
        if chars > MAX_SHARE_CHARS {
            return Err(invalid(format!(
                "a share holds at most {MAX_SHARE_CHARS} characters of text; pick fewer lines"
            )));
        }

        let id = hex::encode(env::random_bytes(16));
        let row = ShareRow {
            meeting_id: meeting_id.clone(),
            created_by: caller.clone(),
            shared_by,
            created_at: now,
            expires_at: if expires_in_days == 0 {
                0
            } else {
                now + u64::from(expires_in_days) * DAY_MS
            },
            title: meeting.title,
            platform: meeting.platform,
            started_at: meeting.started_at,
            speakers,
            lines: lines.len() as u32,
        };
        let _ = self.shares.insert(&id, &row)?;
        for (index, line) in lines.iter().enumerate() {
            let _ = self.share_lines.insert(&(id.clone(), index as u32), line)?;
        }
        let _ = self
            .meeting_shares
            .insert(&(meeting_id.clone(), id.clone()))?;
        let _ = self.account_shares.insert(&(caller.clone(), id.clone()))?;
        spent.count += 1;
        let _ = self.share_hours.insert(&caller, &spent)?;
        let _ = self.purge_share_lines(DELETE_BATCH)?;
        env::emit(Event::SharesChanged { meeting_id }, Audience::All)?;
        Ok(id)
    }

    /// Stops a share: its address answers no longer. Its author, the
    /// meeting's recorder or the instance's owner.
    pub fn stop_sharing(&mut self, share_id: String) -> app::Result<()> {
        let caller = me()?;
        let share_id = share_id.trim().to_lowercase();
        let row = self
            .shares
            .get(&share_id)?
            .ok_or_else(|| not_found("no such share"))?;
        let recorder = self
            .meetings
            .get(&row.meeting_id)?
            .map(|m| m.recorder)
            .unwrap_or_default();
        if row.created_by != caller && recorder != caller && env::app_owner() != caller {
            return Err(forbidden(
                "only whoever shared it, the meeting's recorder or the workspace's owner may stop it",
            ));
        }
        self.remove_share(&share_id, &row)?;
        let _ = self.purge_share_lines(DELETE_BATCH)?;
        env::emit(
            Event::SharesChanged {
                meeting_id: row.meeting_id,
            },
            Audience::All,
        )?;
        Ok(())
    }

    /// A meeting's shares that still answer, newest first.
    #[app::view]
    pub fn list_shares(&self, meeting_id: String) -> app::Result<Vec<ShareView>> {
        let _ = me()?;
        let _ = self.meeting(&meeting_id)?;
        let now = env::time_now();
        let page = self
            .meeting_shares
            .prefix(&[KeyPart::Str(meeting_id)], FindOpts::default().limit(ROWS))?;
        let mut out = Vec::with_capacity(page.items.len());
        for (_, id) in page.items {
            if let Some(row) = self.shares.get(&id)? {
                if !expired(row.expires_at, now) {
                    out.push(share_view(id, &row));
                }
            }
        }
        out.sort_by(|a, b| b.created_at.cmp(&a.created_at).then(b.id.cmp(&a.id)));
        Ok(out)
    }

    /// Share `shareId`'s heading: title, platform, date, sharer, speakers
    /// and how many lines it holds. Public: the workspace share link's
    /// visitors only; any share it may not read (unknown, stopped, expired,
    /// or through another link) gets the same refusal. A view's clock is the
    /// workspace's newest change, so a share past its expiry stops answering
    /// at the workspace's next write; stopping one, or turning sharing off,
    /// stops it at once.
    #[app::view]
    #[app::public]
    pub fn shared_excerpt(&self, share_id: String) -> app::Result<SharedExcerpt> {
        let (_, row) = self.readable_share(&share_id)?;
        Ok(SharedExcerpt {
            title: row.title,
            platform: row.platform,
            started_at: row.started_at,
            shared_at: row.created_at,
            shared_by: row.shared_by,
            expires_at: row.expires_at,
            speakers: row.speakers,
            lines: row.lines,
        })
    }

    /// Lines `offset..offset + limit` of share `shareId` (limit 1–200), in
    /// call order. Public, with the same checks as `sharedExcerpt`.
    #[app::view]
    #[app::public]
    pub fn shared_lines(
        &self,
        share_id: String,
        offset: u32,
        limit: u32,
    ) -> app::Result<Vec<SharedLine>> {
        let (id, row) = self.readable_share(&share_id)?;
        let limit = limit.clamp(1, MAX_SHARE_PAGE);
        if offset >= row.lines {
            return Ok(Vec::new());
        }
        let page = self.share_lines.prefix(
            &[KeyPart::Str(id)],
            FindOpts::default()
                .limit(limit)
                .from(vec![KeyPart::Int(i128::from(offset))]),
        )?;
        Ok(page.items.into_iter().map(|(_, line)| line).collect())
    }

    /// How many more recordings the caller may keep (see [`MAX_RECORDINGS_PER_ACCOUNT`]).
    #[app::view]
    pub fn recordings_left(&self) -> app::Result<u32> {
        let caller = me()?;
        Ok(MAX_RECORDINGS_PER_ACCOUNT.saturating_sub(self.recordings_of(&caller)?))
    }

    /// A meeting's people insights, if any were saved.
    #[app::view]
    pub fn insights(&self, meeting_id: String) -> app::Result<Option<Insights>> {
        let _ = me()?;
        let _ = self.meeting(&meeting_id)?;
        Ok(self.insights.get(&meeting_id)?)
    }

    /// One meeting.
    #[app::view]
    pub fn get_meeting(&self, meeting_id: String) -> app::Result<MeetingView> {
        let _ = me()?;
        let row = self.meeting(&meeting_id)?;
        self.view_of(meeting_id, row)
    }

    /// Every meeting, newest first.
    #[app::view]
    pub fn list_meetings(&self) -> app::Result<Vec<MeetingView>> {
        let _ = me()?;
        let page = self
            .by_time
            .page(FindOpts::default().limit(ROWS).reverse())?;
        let mut out = Vec::with_capacity(page.items.len());
        for (_, id) in page.items {
            if let Some(row) = self.meetings.get(&id)? {
                out.push(self.view_of(id, row)?);
            }
        }
        Ok(out)
    }

    /// Segments from number `fromSeq` on, in order, at most `limit` (1–500).
    #[app::view]
    pub fn transcript(
        &self,
        meeting_id: String,
        from_seq: u32,
        limit: u32,
    ) -> app::Result<TranscriptPage> {
        let _ = me()?;
        let _ = self.meeting(&meeting_id)?;
        let limit = limit.clamp(1, MAX_PAGE);
        let page = self.segments.prefix(
            &[KeyPart::Str(meeting_id)],
            FindOpts::default()
                .limit(limit + 1)
                .from(vec![KeyPart::Int(i128::from(from_seq))]),
        )?;
        let mut segments: Vec<SegmentView> = page
            .items
            .into_iter()
            .map(|((_, seq), row)| segment_view(seq, row))
            .collect();
        let next = if segments.len() > limit as usize {
            segments.pop().map(|s| s.seq)
        } else {
            None
        };
        Ok(TranscriptPage { segments, next })
    }

    /// Meetings whose title, and lines whose text, contain every word of
    /// `query` (any case), newest meeting first and lines in order; at most
    /// `limit` hits (1–100). A search reads as many lines as one run can: when it
    /// stops short, `next` is where to search on from (`from`).
    #[app::view]
    pub fn search(
        &self,
        query: String,
        limit: u32,
        from: Option<SearchFrom>,
    ) -> app::Result<SearchResult> {
        let _ = me()?;
        let words: Vec<String> = query
            .to_lowercase()
            .split_whitespace()
            .map(str::to_owned)
            .collect();
        let mut found = SearchResult {
            hits: Vec::new(),
            more: false,
            next: None,
            scanned: 0,
        };
        if words.is_empty() {
            return Ok(found);
        }
        let limit = limit.clamp(1, MAX_HITS) as usize;
        let matches = |text: &str| {
            let text = text.to_lowercase();
            words.iter().all(|w| text.contains(w.as_str()))
        };
        let (mut fuel, mut titles) = (0u64, 0u32);
        let mut opts = FindOpts::default().limit(ROWS).reverse();
        // Where a search stopped: that meeting's lines from there on, then older meetings.
        let mut resume = None;
        if let Some(f) = from {
            opts = opts.to(vec![
                KeyPart::Int(i128::from(f.started_at)),
                KeyPart::Str(f.meeting_id.clone()),
            ]);
            resume = Some((f.started_at, f.meeting_id, f.seq));
        }
        loop {
            let meetings = self.by_time.page(opts)?;
            let older = meetings.items.into_iter().map(|(at, id)| (at, id, None));
            for (started_at, id, seq) in resume.take().into_iter().chain(older) {
                let Some(row) = self.meetings.get(&id)? else {
                    continue;
                };
                fuel += line_fuel(&row.title, SEARCH_MEETING_FUEL);
                if seq.is_none() {
                    if fuel > LINES_FUEL && found.scanned + titles > 0 {
                        found.next = Some(SearchFrom {
                            started_at,
                            meeting_id: id,
                            seq: None,
                        });
                        return Ok(found);
                    }
                    titles += 1;
                }
                let hit = |seq: Option<u32>, line: Option<&SegmentRow>| SearchHit {
                    meeting_id: id.clone(),
                    title: row.title.clone(),
                    platform: row.platform.clone(),
                    started_at,
                    seq,
                    start_ms: line.map(|l| l.start_ms),
                    speaker: line.map(|l| l.speaker.clone()),
                    name: line.map(|l| l.name.clone()),
                    text: line.map(|l| l.text.clone()),
                };
                if seq.is_none() && matches(&row.title) {
                    found.hits.push(hit(None, None));
                    if found.hits.len() >= limit {
                        found.more = true;
                        return Ok(found);
                    }
                }
                let mut from = seq.unwrap_or(0);
                loop {
                    let page = self.segments.prefix(
                        &[KeyPart::Str(id.clone())],
                        FindOpts::default()
                            .limit(READ_ROWS)
                            .from(vec![KeyPart::Int(i128::from(from))]),
                    )?;
                    let count = page.items.len();
                    for ((_, seq), line) in page.items {
                        fuel += line_fuel(&line.text, SEARCH_FUEL);
                        if fuel > LINES_FUEL && found.scanned + titles > 0 {
                            found.next = Some(SearchFrom {
                                started_at,
                                meeting_id: id.clone(),
                                seq: Some(seq),
                            });
                            return Ok(found);
                        }
                        found.scanned += 1;
                        from = seq.saturating_add(1);
                        if matches(&line.text) {
                            found.hits.push(hit(Some(seq), Some(&line)));
                            if found.hits.len() >= limit {
                                found.more = true;
                                return Ok(found);
                            }
                        }
                    }
                    if count < READ_ROWS as usize || from == u32::MAX {
                        break;
                    }
                }
            }
            match meetings.next {
                Some(next) => opts = FindOpts::default().limit(ROWS).reverse().cursor(next),
                None => return Ok(found),
            }
        }
    }

    /// The calling account.
    #[app::view]
    pub fn my_account(&self) -> app::Result<String> {
        me()
    }

    // ── Action items ─────────────────────────────────────────────────────────

    /// Adds an action item to a meeting and returns its id. Anyone who reaches the app.
    pub fn add_action(
        &mut self,
        meeting_id: String,
        text: String,
        assignee: String,
        source_seq: Option<u32>,
    ) -> app::Result<String> {
        let author = me()?;
        self.insert_action(meeting_id, &text, &assignee, source_seq, author)
    }

    /// Ticks an action item off, or back on. Anyone who reaches the app.
    pub fn set_action_done(&mut self, action_id: String, done: bool) -> app::Result<ActionView> {
        let _ = me()?;
        let mut row = self.action(&action_id)?;
        if row.done != done {
            row.done = done;
            row.updated_at = env::time_now();
            let key = (row.meeting_id.clone(), action_id.clone());
            if done {
                let _ = self.open_actions.remove(&key)?;
            } else {
                let _ = self.open_actions.insert(&key)?;
            }
            self.save_action(&action_id, &row)?;
        }
        Ok(action_view(action_id, row))
    }

    /// Rewrites an action item and who it is for. Anyone who reaches the app.
    pub fn edit_action(
        &mut self,
        action_id: String,
        text: String,
        assignee: String,
    ) -> app::Result<ActionView> {
        let _ = me()?;
        let mut row = self.action(&action_id)?;
        row.text = clean("action item", &text, MAX_ACTION, true)?;
        row.assignee = clean("assignee", &assignee, MAX_ASSIGNEE, false)?;
        row.updated_at = env::time_now();
        self.save_action(&action_id, &row)?;
        Ok(action_view(action_id, row))
    }

    /// Removes an action item. Its author, the meeting's recorder or the
    /// instance's owner.
    pub fn remove_action(&mut self, action_id: String) -> app::Result<()> {
        let caller = me()?;
        let row = self.action(&action_id)?;
        let recorder = self
            .meetings
            .get(&row.meeting_id)?
            .map(|m| m.recorder)
            .unwrap_or_default();
        if row.created_by != caller && recorder != caller && env::app_owner() != caller {
            return Err(forbidden(
                "only its author, the meeting's recorder or the workspace's owner may remove it",
            ));
        }
        self.drop_action(action_id, row)
    }

    /// A meeting's action items, oldest first.
    #[app::view]
    pub fn list_actions(&self, meeting_id: String) -> app::Result<Vec<ActionView>> {
        let _ = me()?;
        let _ = self.meeting(&meeting_id)?;
        self.meeting_action_views(&meeting_id)
    }

    /// Every action item not yet done, across meetings, newest meeting first.
    #[app::view]
    pub fn open_actions(&self) -> app::Result<Vec<ActionView>> {
        let _ = me()?;
        let page = self.open_actions.page(FindOpts::default().limit(ROWS))?;
        let mut out = Vec::with_capacity(page.items.len());
        for (_, id) in page.items {
            if let Some(row) = self.actions.get(&id)? {
                out.push(action_view(id, row));
            }
        }
        out.sort_by_key(|a| std::cmp::Reverse(a.created_at));
        Ok(out)
    }

    // ── Collections ──────────────────────────────────────────────────────────

    /// Makes a collection named `name` of kind `kind` (`plain` or
    /// `interview`). Anyone who reaches the app; the caller may manage it.
    pub fn create_folder(&mut self, name: String, kind: String) -> app::Result<FolderView> {
        let caller = me()?;
        let name = clean("name", &name, MAX_FOLDER_NAME, true)?;
        let kind = folder_kind(&kind)?;
        if self.folders.len()? >= u64::from(MAX_FOLDERS) {
            return Err(refused(format!(
                "a workspace keeps at most {MAX_FOLDERS} collections"
            )));
        }
        let id = random_id();
        if self.folders.contains(&id)? {
            return Err(refused("collection id collision; make it again"));
        }
        let now = env::time_now();
        let row = FolderRow {
            name,
            kind,
            created_by: caller,
            created_at: now,
            updated_at: now,
            meetings: 0,
            brief: Brief::default(),
            brief_by: String::new(),
            brief_at: 0,
        };
        let _ = self.folders.insert(&id, &row)?;
        env::emit(Event::FolderChanged { id: id.clone() }, Audience::All)?;
        Ok(folder_view(id, row))
    }

    /// Renames a collection. Its maker, the workspace's owner or an org admin.
    pub fn rename_folder(&mut self, folder_id: String, name: String) -> app::Result<FolderView> {
        let mut row = self.managed_folder(&folder_id)?;
        row.name = clean("name", &name, MAX_FOLDER_NAME, true)?;
        self.save_folder(&folder_id, &mut row)?;
        Ok(folder_view(folder_id, row))
    }

    /// Makes a collection `plain` or `interview`. Its brief and reviews stay,
    /// for when it is switched back. Its maker, the workspace's owner or an org admin.
    pub fn set_folder_kind(&mut self, folder_id: String, kind: String) -> app::Result<FolderView> {
        let mut row = self.managed_folder(&folder_id)?;
        row.kind = folder_kind(&kind)?;
        self.save_folder(&folder_id, &mut row)?;
        Ok(folder_view(folder_id, row))
    }

    /// Deletes a collection, its brief and its reviews. Its meetings stay.
    /// Its maker, the workspace's owner or an org admin.
    pub fn delete_folder(&mut self, folder_id: String) -> app::Result<()> {
        let _ = self.managed_folder(&folder_id)?;
        let page = self.folder_items.prefix(
            &[KeyPart::Str(folder_id.clone())],
            FindOpts::default().limit(MAX_FOLDER_MEETINGS * 2),
        )?;
        for ((_, meeting_id), _) in page.items {
            let _ = self
                .folder_items
                .remove(&(folder_id.clone(), meeting_id.clone()))?;
            let _ = self
                .meeting_folders
                .remove(&(meeting_id.clone(), folder_id.clone()))?;
            let _ = self.reviews.remove(&(folder_id.clone(), meeting_id))?;
        }
        let _ = self.reports.remove(&folder_id)?;
        let _ = self.folders.remove(&folder_id)?;
        env::emit(Event::FolderChanged { id: folder_id }, Audience::All)?;
        Ok(())
    }

    /// Puts a meeting in a collection; putting it in again changes nothing.
    /// Anyone who reaches the app.
    pub fn add_to_folder(
        &mut self,
        folder_id: String,
        meeting_id: String,
    ) -> app::Result<FolderView> {
        let caller = me()?;
        let mut row = self.folder(&folder_id)?;
        let _ = self.meeting(&meeting_id)?;
        let key = (folder_id.clone(), meeting_id.clone());
        if !self.folder_items.contains(&key)? {
            if row.meetings >= MAX_FOLDER_MEETINGS {
                return Err(refused(format!(
                    "a collection holds at most {MAX_FOLDER_MEETINGS} meetings"
                )));
            }
            let _ = self.folder_items.insert(
                &key,
                &FolderEntry {
                    added_by: caller,
                    added_at: env::time_now(),
                    candidate: String::new(),
                    interviewers: Vec::new(),
                    roles_by: String::new(),
                    roles_at: 0,
                },
            )?;
            let _ = self
                .meeting_folders
                .insert(&(meeting_id, folder_id.clone()))?;
            row.meetings += 1;
            self.save_folder(&folder_id, &mut row)?;
        }
        Ok(self.folder_view_for(folder_id, row))
    }

    /// Takes a meeting out of a collection, with its review there. The
    /// meeting stays. Anyone who reaches the app.
    pub fn remove_from_folder(
        &mut self,
        folder_id: String,
        meeting_id: String,
    ) -> app::Result<FolderView> {
        let _ = me()?;
        let mut row = self.folder(&folder_id)?;
        if self.unfile(&folder_id, &meeting_id)? {
            row.meetings = row.meetings.saturating_sub(1);
            self.save_folder(&folder_id, &mut row)?;
        }
        Ok(self.folder_view_for(folder_id, row))
    }

    /// Replaces a collection's brief: the role, what it needs, what to look
    /// for, questions and weighted criteria. Anyone who reaches the app.
    pub fn set_brief(&mut self, folder_id: String, brief: Brief) -> app::Result<FolderView> {
        let caller = me()?;
        let mut row = self.folder(&folder_id)?;
        row.brief = clean_brief(brief)?;
        row.brief_by = caller;
        row.brief_at = env::time_now();
        self.save_folder(&folder_id, &mut row)?;
        Ok(self.folder_view_for(folder_id, row))
    }

    /// Confirms who's who in a call of the collection: the speaker label of
    /// the candidate and those of the interviewers (every other speaker is
    /// read as an interviewer too). An empty candidate clears it, back to the
    /// page's guess. Anyone who reaches the app.
    pub fn set_roles(
        &mut self,
        folder_id: String,
        meeting_id: String,
        candidate: String,
        interviewers: Vec<String>,
    ) -> app::Result<()> {
        let caller = me()?;
        let _ = self.folder(&folder_id)?;
        let key = (folder_id.clone(), meeting_id.clone());
        let mut entry = self
            .folder_items
            .get(&key)?
            .ok_or_else(|| not_found("that meeting is not in this collection"))?;
        if interviewers.len() > MAX_ALIASES {
            return Err(invalid(format!("at most {MAX_ALIASES} interviewers")));
        }
        let candidate = clean("candidate", &candidate, MAX_ASSIGNEE, false)?;
        let mut people: Vec<String> = Vec::with_capacity(interviewers.len());
        for i in interviewers {
            let i = clean("interviewer", &i, MAX_ASSIGNEE, true)?;
            if i == candidate {
                return Err(invalid("the candidate cannot also be an interviewer"));
            }
            if !people.contains(&i) {
                people.push(i);
            }
        }
        if candidate.is_empty() && !people.is_empty() {
            return Err(invalid("name the candidate too"));
        }
        entry.candidate = candidate;
        entry.interviewers = people;
        entry.roles_by = caller;
        entry.roles_at = env::time_now();
        let _ = self.folder_items.insert(&key, &entry)?;
        env::emit(Event::FolderChanged { id: folder_id }, Audience::All)?;
        Ok(())
    }

    /// Every collection, by name.
    #[app::view]
    pub fn list_folders(&self) -> app::Result<Vec<FolderView>> {
        let caller = me()?;
        let page = self.folders.page(FindOpts::default().limit(MAX_FOLDERS))?;
        let mut out: Vec<FolderView> = page
            .items
            .into_iter()
            .map(|(id, row)| {
                let can = self.manages(&row, &caller);
                FolderView {
                    can_manage: can,
                    ..folder_view(id, row)
                }
            })
            .collect();
        out.sort_by(|a, b| {
            a.name
                .to_lowercase()
                .cmp(&b.name.to_lowercase())
                .then(a.id.cmp(&b.id))
        });
        Ok(out)
    }

    /// One collection.
    #[app::view]
    pub fn get_folder(&self, folder_id: String) -> app::Result<FolderView> {
        let _ = me()?;
        let row = self.folder(&folder_id)?;
        Ok(self.folder_view_for(folder_id, row))
    }

    /// A collection's meetings, newest first.
    #[app::view]
    pub fn folder_meetings(&self, folder_id: String) -> app::Result<Vec<FolderMeeting>> {
        let _ = me()?;
        let _ = self.folder(&folder_id)?;
        let page = self.folder_items.prefix(
            &[KeyPart::Str(folder_id)],
            FindOpts::default().limit(MAX_FOLDER_MEETINGS * 2),
        )?;
        let mut out = Vec::with_capacity(page.items.len());
        for ((_, meeting_id), entry) in page.items {
            if let Some(row) = self.meetings.get(&meeting_id)? {
                out.push(FolderMeeting {
                    meeting: self.view_of(meeting_id, row)?,
                    added_by: entry.added_by,
                    added_at: entry.added_at,
                    candidate: entry.candidate,
                    interviewers: entry.interviewers,
                    roles_by: entry.roles_by,
                    roles_at: entry.roles_at,
                });
            }
        }
        out.sort_by(|a, b| {
            b.meeting
                .started_at
                .cmp(&a.meeting.started_at)
                .then(a.meeting.id.cmp(&b.meeting.id))
        });
        Ok(out)
    }

    /// The ids of the collections a meeting is in.
    #[app::view]
    pub fn meeting_folders(&self, meeting_id: String) -> app::Result<Vec<String>> {
        let _ = me()?;
        Ok(self
            .meeting_folders
            .prefix(
                &[KeyPart::Str(meeting_id)],
                FindOpts::default().limit(MAX_FOLDERS),
            )?
            .items
            .into_iter()
            .map(|(_, folder)| folder)
            .collect())
    }

    // ── The lens: interviews read against the brief ──────────────────────────

    /// Saves one call's review, replacing the one before. The contract works
    /// out `knowledge` and `overall` (`lens::overall`). An `interview`
    /// collection's meeting only. Anyone who reaches the app.
    pub fn save_review(
        &mut self,
        folder_id: String,
        meeting_id: String,
        review: ReviewInput,
    ) -> app::Result<Review> {
        self.store_review(folder_id, meeting_id, review, me()?)
    }

    /// The reviews of a collection's calls, best overall score first.
    #[app::view]
    pub fn lens_reviews(&self, folder_id: String) -> app::Result<Vec<Review>> {
        let _ = me()?;
        let _ = self.folder(&folder_id)?;
        let mut out: Vec<Review> = self
            .reviews
            .prefix(
                &[KeyPart::Str(folder_id)],
                FindOpts::default().limit(MAX_FOLDER_MEETINGS * 2),
            )?
            .items
            .into_iter()
            .map(|(_, r)| r)
            .collect();
        out.sort_by(|a, b| {
            b.overall
                .cmp(&a.overall)
                .then(a.meeting_id.cmp(&b.meeting_id))
        });
        Ok(out)
    }

    /// Saves the comparison: the calls ranked by their reviews, and the best
    /// fit (`best`, a reviewed meeting, or empty for the top score) with why.
    /// Anyone who reaches the app.
    pub fn save_report(&mut self, folder_id: String, report: ReportInput) -> app::Result<Report> {
        self.store_report(folder_id, report, me()?)
    }

    /// The latest comparison, if anyone ran one.
    #[app::view]
    pub fn lens_report(&self, folder_id: String) -> app::Result<Option<Report>> {
        let _ = me()?;
        let _ = self.folder(&folder_id)?;
        Ok(self.reports.get(&folder_id)?)
    }

    /// Asks the model `model` on Cloud AI to review one call of the
    /// collection: speaker `candidate`, shown as `name`, the questions they
    /// answered and the criteria graded against the brief. `attitude` is the
    /// page's own score (emotion model and talk stats), saved as is. The
    /// answer is saved as the call's review (`LensChanged`); a refused request
    /// reaches its starter as `ActionFailed`, one that fails later as
    /// `AiFailed`. `key` is the page's cache key for the review. One Cloud AI call is held
    /// first per meeting, collection and brief ([`billing`]): reviewing again with the same
    /// brief is free, after the brief changed it costs again. Anyone who reaches the app.
    #[allow(clippy::too_many_arguments)]
    pub async fn review_with_ai(
        &mut self,
        folder_id: String,
        meeting_id: String,
        candidate: String,
        name: String,
        attitude: Option<Score>,
        model: String,
        key: String,
    ) -> app::Result<()> {
        let _ = me()?;
        let row = self.lens_folder(&folder_id)?;
        if !self
            .folder_items
            .contains(&(folder_id.clone(), meeting_id.clone()))?
        {
            return Err(not_found("that meeting is not in this collection"));
        }
        let meeting = self.meeting(&meeting_id)?;
        let model = cloud_model(&model)?;
        let key = clean("key", &key, MAX_LENS_KEY, true)?;
        let candidate = clean("candidate", &candidate, MAX_ASSIGNEE, true)?;
        let name = clean("name", &name, MAX_ASSIGNEE, false)?;
        let segments = self.spread_lines(&meeting_id, meeting.next_seq)?;
        // Every line labelled with its role, never the raw speaker label.
        let mut lines = Vec::new();
        for (seq, seg) in &segments {
            let seq = *seq;
            let speaker = ai::speaker_key(&seg.speaker, &seg.name);
            let role = if speaker == candidate {
                lens::Role::Candidate
            } else {
                lens::Role::Interviewer
            };
            let shown = if role == lens::Role::Candidate && !name.is_empty() {
                name.clone()
            } else {
                alias_of(&meeting.aliases, &speaker).unwrap_or_else(|| match speaker.as_str() {
                    "you" => "recorder".to_owned(),
                    "others" => "others".to_owned(),
                    _ => speaker.clone(),
                })
            };
            if !seg.text.trim().is_empty() {
                lines.push(lens::line(seq, seg.start_ms, role, &shown, &seg.text));
            }
        }
        let text = ai::fit_lines(&lines, lens::MAX_LENS_TEXT);
        // The candidate's lines the model is shown: the only ones a quote may come from.
        let refs: Vec<LineRef> = lens::candidate_lines(&text)
            .into_iter()
            .filter_map(|(seq, _)| {
                let at = segments.binary_search_by_key(&seq, |(s, _)| *s).ok()?;
                Some(LineRef {
                    seq,
                    start_ms: segments[at].1.start_ms,
                })
            })
            .collect();
        if refs.is_empty() {
            return Err(refused("the candidate says nothing in this call"));
        }
        let call = review_call(&meeting_id, &folder_id, &row.brief)?;
        let job = ReviewJob {
            folder_id,
            meeting_id,
            key,
            name: if name.is_empty() {
                candidate.clone()
            } else {
                name
            },
            candidate,
            model,
            title: meeting.title,
            brief: row.brief,
            attitude,
            text,
            lines: refs,
            call,
        };
        // A review's one Cloud AI call, held before anything is sent ([`billing`]).
        self.hold_call(&job.call).await?;
        self.spend_cloud_ai(&me()?, 1)?;
        let (meeting_id, folder_id) = (job.meeting_id.clone(), job.folder_id.clone());
        self.start_ai("aiReview", &job, &meeting_id, &folder_id)
    }

    /// One call's request to the model, handed to Cloud AI; its answer goes to
    /// `saveAiReview` when it lands (`aiAnswered`).
    #[app::action]
    pub fn ai_review(ctx: &mut ActionCtx, job: ReviewJob) -> app::Result<()> {
        claim(ctx, "aiReview", &job.meeting_id, &job.folder_id)?;
        let body = ai::request_body_with(
            &job.model,
            &lens::review_instructions(&job.brief, &job.name),
            &lens::review_text(&job.title, &job.text),
            lens::REVIEW_TOKENS,
        );
        ask_cloud(
            ctx,
            "aiReview",
            (&job.meeting_id, &job.folder_id, &job.model, &job.call),
            "",
            body,
            &job,
        )
    }

    /// Saves a review the model wrote. Only the app's own actions reach it,
    /// with the answer to `requestId`.
    #[app::allow(action)]
    #[app::allow(app = "*")]
    pub fn save_ai_review(&mut self, request_id: String, review: ReviewInput) -> app::Result<()> {
        let request = self.take_ai(&request_id, "aiReview")?;
        self.store_review(request.folder_id, request.meeting_id, review, request.by)
            .map(|_| ())
    }

    /// Asks the model `model` on Cloud AI which reviewed candidate fits the
    /// brief best, and why; the order is the reviews' scores. Saved as the
    /// collection's comparison (`LensChanged` with no meeting). Every run holds a Cloud AI
    /// call of its own before anything is sent ([`billing`]): out of calls, refused
    /// `CloudAi` `no_credits`. Anyone who reaches the app.
    pub async fn rank_with_ai(
        &mut self,
        folder_id: String,
        model: String,
        key: String,
    ) -> app::Result<()> {
        let _ = me()?;
        let row = self.lens_folder(&folder_id)?;
        let model = cloud_model(&model)?;
        let key = clean("key", &key, MAX_LENS_KEY, true)?;
        let list = self.ranked(&folder_id, &row.brief)?;
        if list.is_empty() {
            return Err(refused("no call in this collection has been read yet"));
        }
        let job = RankJob {
            folder_id,
            key,
            model,
            text: lens::rank_text(&list),
            brief: row.brief,
            ids: list.iter().map(|r| r.meeting_id.clone()).collect(),
            names: list.iter().map(|r| r.name.clone()).collect(),
            overall: list.iter().map(|r| r.overall).collect(),
            call: billing::rank_key(&random_id()),
        };
        self.hold_call(&job.call).await?;
        self.spend_cloud_ai(&me()?, 1)?;
        let folder_id = job.folder_id.clone();
        self.start_ai("aiRank", &job, "", &folder_id)
    }

    /// The comparison's request to the model, handed to Cloud AI; its answer
    /// goes to `saveAiReport` when it lands (`aiAnswered`).
    #[app::action]
    pub fn ai_rank(ctx: &mut ActionCtx, job: RankJob) -> app::Result<()> {
        claim(ctx, "aiRank", "", &job.folder_id)?;
        let body = ai::request_body_with(
            &job.model,
            &lens::rank_instructions(&job.brief),
            &job.text,
            lens::RANK_TOKENS,
        );
        ask_cloud(
            ctx,
            "aiRank",
            ("", &job.folder_id, &job.model, &job.call),
            "",
            body,
            &job,
        )
    }

    /// Saves a comparison the model wrote. Only the app's own actions reach
    /// it, with the answer to `requestId`.
    #[app::allow(action)]
    #[app::allow(app = "*")]
    pub fn save_ai_report(&mut self, request_id: String, report: ReportInput) -> app::Result<()> {
        let request = self.take_ai(&request_id, "aiRank")?;
        self.store_report(request.folder_id, report, request.by)
            .map(|_| ())
    }
    // ── Billing ──────────────────────────────────────────────────────────────
    //
    // The page's billing calls, passed on to the workspace's Billing member as Sylence:
    // a session opened on Sylence's frontend reaches Sylence's own instances only, so the
    // page cannot call the member itself ([`billing`]).

    /// What Sylence noted about the Cloud AI call of the meeting's current transcript:
    /// `held`, `charged` (running Cloud AI on the same transcript again is free), `free`
    /// (billing is off) or `none` (the next run uses a call). Anyone who reaches the app.
    #[app::view]
    pub fn cloud_ai_call(&self, meeting_id: String) -> app::Result<String> {
        let _ = me()?;
        let row = self.meeting(&meeting_id)?;
        self.call_state(&billing::meeting_key(&meeting_id, row.content))
    }

    /// What Sylence noted about the Cloud AI call of a review of the meeting for the
    /// collection against its current brief: `held`, `charged` (reviewing again with the same
    /// brief is free), `free` (billing is off) or `none` (the next review uses a call).
    /// Anyone who reaches the app.
    #[app::view]
    pub fn cloud_ai_review_call(
        &self,
        folder_id: String,
        meeting_id: String,
    ) -> app::Result<String> {
        let _ = me()?;
        let row = self.folder(&folder_id)?;
        self.call_state(&review_call(&meeting_id, &folder_id, &row.brief)?)
    }

    /// What Sylence noted about the Cloud AI call held under `key`: `held`, `charged`,
    /// `free` or `none`. Only the app's own actions read it, as whoever asked or the
    /// workspace's Private Inference (its answers' `aiRead`).
    #[app::view]
    #[app::allow(action)]
    #[app::allow(app = "*")]
    pub fn billed_call(&self, key: String) -> app::Result<String> {
        account_or_endpoint()?;
        self.call_state(&key)
    }

    /// Forgets that the Cloud AI call under `key` is held, after a fatal failure; whether it
    /// was, so the action gives it back to the Billing member. Only the app's own actions
    /// reach it.
    #[app::allow(action)]
    #[app::allow(app = "*")]
    pub fn drop_held_call(&mut self, key: String) -> app::Result<bool> {
        account_or_endpoint()?;
        if self.call_state(&key)? != CALL_HELD {
            return Ok(false);
        }
        let _ = self.billing_marks.remove(&key)?;
        Ok(true)
    }

    /// The workspace's billing: its Cloud AI calls and plans, whether billing is set up,
    /// and what the caller may do. Anyone who reaches the app.
    #[app::view]
    pub async fn billing_status(&self) -> app::Result<BillingStatus> {
        let caller = me()?;
        let owner = caller == env::app_owner();
        let can_buy = may_buy(&caller);
        let can_manage = may_manage(&caller);
        let account = match billing::member() {
            Some(member) => Some(member.account().await.map_err(billing::refusal)?),
            None => None,
        };
        Ok(BillingStatus {
            linked: account.is_some(),
            account,
            can_buy,
            can_manage,
            owner,
        })
    }

    /// What the developer sells: one-time packs first, then plans, each by price. Empty
    /// while billing is not set up. Anyone who reaches the app.
    #[app::view]
    pub async fn billing_catalog(&self) -> app::Result<Vec<bill::CatalogProduct>> {
        let _ = me()?;
        match billing::member() {
            Some(member) => member.catalog().await.map_err(billing::refusal),
            None => Ok(Vec::new()),
        }
    }

    /// Starts a checkout of `priceId`; open `url`. The buyer comes back to `returnUrl` with
    /// `billing_session=<sessionId>` added, for `billingConfirm`. The workspace's owner and
    /// its organization's members.
    pub async fn billing_checkout(
        &mut self,
        price_id: String,
        return_url: String,
    ) -> app::Result<bill::CheckoutResult> {
        let member = buyer_member()?;
        member
            .checkout(&price_id, &return_url)
            .await
            .map_err(billing::refusal)
    }

    /// Credits paid checkout `sessionId` to the workspace, once; what it has after. The
    /// workspace's owner and its organization's members.
    pub async fn billing_confirm(
        &mut self,
        session_id: String,
    ) -> app::Result<bill::ConfirmResult> {
        let member = buyer_member()?;
        member.confirm(&session_id).await.map_err(billing::refusal)
    }

    /// The payment service's customer portal for the workspace (invoices, payment method,
    /// cancelling a plan); open `url`. Refused `NoCustomer` before the first purchase. The
    /// workspace's owner and its organization's admins; anyone else is refused `Forbidden`.
    pub async fn billing_portal(&mut self, return_url: String) -> app::Result<bill::PortalResult> {
        let member = manager_member()?;
        member.portal(&return_url).await.map_err(billing::refusal)
    }

    /// Asks the payment service about one thing that may have changed (a checkout not
    /// confirmed, a plan's next period). The workspace's owner and its organization's members.
    pub async fn billing_refresh(&mut self) -> app::Result<bill::RefreshResult> {
        let member = buyer_member()?;
        member.refresh().await.map_err(billing::refusal)
    }

    /// Reads what the developer sells again. The workspace's owner and its organization's members.
    pub async fn billing_refresh_catalog(&mut self) -> app::Result<Vec<bill::CatalogProduct>> {
        let member = buyer_member()?;
        member.refresh_catalog().await.map_err(billing::refusal)
    }
}

impl Sylence {
    fn folder(&self, id: &str) -> app::Result<FolderRow> {
        self.folders
            .get(&id.to_owned())?
            .ok_or_else(|| not_found("no such collection"))
    }

    /// Whether `caller` may rename, re-kind or delete the collection: its
    /// maker, the workspace's owner, or an admin or the owner of its org.
    fn manages(&self, row: &FolderRow, caller: &str) -> bool {
        row.created_by == caller
            || env::app_owner() == caller
            || matches!(
                env::org_role(caller),
                Some(env::OrgRole::Admin | env::OrgRole::Owner)
            )
    }

    /// The collection, if the caller manages it.
    fn managed_folder(&self, id: &str) -> app::Result<FolderRow> {
        let caller = me()?;
        let row = self.folder(id)?;
        if !self.manages(&row, &caller) {
            return Err(forbidden(
                "only whoever made the collection, the workspace's owner or an admin may change or delete it",
            ));
        }
        Ok(row)
    }

    /// The collection, if it is of kind `interview`.
    fn lens_folder(&self, id: &str) -> app::Result<FolderRow> {
        let row = self.folder(id)?;
        if row.kind != "interview" {
            return Err(refused("this collection is not read with a brief"));
        }
        Ok(row)
    }

    fn save_folder(&mut self, id: &str, row: &mut FolderRow) -> app::Result<()> {
        row.updated_at = env::time_now();
        let _ = self.folders.insert(&id.to_owned(), row)?;
        env::emit(Event::FolderChanged { id: id.to_owned() }, Audience::All)?;
        Ok(())
    }

    fn folder_view_for(&self, id: String, row: FolderRow) -> FolderView {
        let can = me().is_ok_and(|caller| self.manages(&row, &caller));
        FolderView {
            can_manage: can,
            ..folder_view(id, row)
        }
    }

    /// Takes a meeting out of a collection (its entry, index and review);
    /// whether it was in it.
    fn unfile(&mut self, folder_id: &str, meeting_id: &str) -> app::Result<bool> {
        let key = (folder_id.to_owned(), meeting_id.to_owned());
        let was = self.folder_items.remove(&key)?.is_some();
        let _ = self
            .meeting_folders
            .remove(&(meeting_id.to_owned(), folder_id.to_owned()))?;
        if self.reviews.remove(&key)?.is_some() {
            env::emit(
                Event::LensChanged {
                    folder_id: folder_id.to_owned(),
                    meeting_id: meeting_id.to_owned(),
                },
                Audience::All,
            )?;
        }
        Ok(was)
    }

    /// Takes a deleted meeting out of every collection.
    fn unfile_everywhere(&mut self, meeting_id: &str) -> app::Result<()> {
        let page = self.meeting_folders.prefix(
            &[KeyPart::Str(meeting_id.to_owned())],
            FindOpts::default().limit(MAX_FOLDERS),
        )?;
        for (_, folder_id) in page.items {
            if self.unfile(&folder_id, meeting_id)? {
                if let Some(mut row) = self.folders.get(&folder_id)? {
                    row.meetings = row.meetings.saturating_sub(1);
                    self.save_folder(&folder_id, &mut row)?;
                }
            }
        }
        Ok(())
    }

    fn store_review(
        &mut self,
        folder_id: String,
        meeting_id: String,
        review: ReviewInput,
        caller: String,
    ) -> app::Result<Review> {
        let row = self.lens_folder(&folder_id)?;
        let key = (folder_id.clone(), meeting_id.clone());
        if !self.folder_items.contains(&key)? {
            return Err(not_found("that meeting is not in this collection"));
        }
        let review = clean_review(review)?;
        let attitude = review.attitude.as_ref().map(|a| a.score);
        let knowledge = lens::knowledge(&review.answers);
        let overall = lens::overall(
            attitude,
            knowledge,
            lens::criteria_score(&review.criteria, &row.brief),
        );
        let saved = Review {
            meeting_id: meeting_id.clone(),
            key: review.key,
            candidate: review.candidate,
            name: review.name,
            model: review.model,
            overall,
            attitude: review.attitude,
            knowledge,
            answers: review.answers,
            criteria: review.criteria,
            risk: review.risk,
            summary: review.summary,
            updated_by: caller,
            updated_at: env::time_now(),
        };
        let _ = self.reviews.insert(&key, &saved)?;
        env::emit(
            Event::LensChanged {
                folder_id,
                meeting_id,
            },
            Audience::All,
        )?;
        Ok(saved)
    }

    /// The collection's reviewed calls, ranked (`lens::rank`).
    fn ranked(&self, folder_id: &str, brief: &Brief) -> app::Result<Vec<lens::Ranked>> {
        let page = self.reviews.prefix(
            &[KeyPart::Str(folder_id.to_owned())],
            FindOpts::default().limit(MAX_FOLDER_MEETINGS * 2),
        )?;
        let mut list = Vec::with_capacity(page.items.len());
        for (_, r) in page.items {
            let title = self
                .meetings
                .get(&r.meeting_id)?
                .map(|m| m.title)
                .unwrap_or_default();
            list.push(lens::Ranked {
                meeting_id: r.meeting_id,
                name: r.name,
                title,
                overall: r.overall,
                attitude: r.attitude.map(|a| a.score),
                knowledge: r.knowledge,
                criteria: r
                    .criteria
                    .iter()
                    .filter(|c| brief.criteria.iter().any(|b| b.name == c.name))
                    .map(|c| (c.name.clone(), c.score))
                    .collect(),
                evidence: r
                    .answers
                    .iter()
                    .flat_map(|a| {
                        a.quotes
                            .iter()
                            .take(1)
                            .map(move |q| format!("{}: \"{}\"", a.question, q.text))
                    })
                    .take(4)
                    .collect(),
                risk: r.risk,
                summary: r.summary,
            });
        }
        lens::rank(&mut list);
        Ok(list)
    }

    fn store_report(
        &mut self,
        folder_id: String,
        report: ReportInput,
        caller: String,
    ) -> app::Result<Report> {
        let row = self.lens_folder(&folder_id)?;
        let key = clean("key", &report.key, MAX_LENS_KEY, false)?;
        let model = clean("model", &report.model, MAX_MODEL, false)?;
        let reason = clean("reason", &report.reason, lens::MAX_REASON, false)?;
        let list = self.ranked(&folder_id, &row.brief)?;
        if list.is_empty() {
            return Err(refused("no call in this collection has been read yet"));
        }
        let best = report.best.trim();
        let best = if best.is_empty() {
            list[0].meeting_id.clone()
        } else if list.iter().any(|r| r.meeting_id == best) {
            best.to_owned()
        } else {
            return Err(invalid("the best fit must be one of the calls read"));
        };
        let reason = if reason.is_empty() {
            lens::fallback_reason(&list)
        } else {
            reason
        };
        if report.risks.len() > list.len() {
            return Err(invalid("at most one risk a call"));
        }
        let mut risks = Vec::with_capacity(report.risks.len());
        for r in report.risks {
            if !list.iter().any(|x| x.meeting_id == r.meeting_id) {
                return Err(invalid("a risk must be of one of the calls read"));
            }
            let text = clean("risk", &r.text, lens::MAX_NOTE, false)?;
            if !text.is_empty()
                && !risks
                    .iter()
                    .any(|x: &RiskNote| x.meeting_id == r.meeting_id)
            {
                risks.push(RiskNote {
                    meeting_id: r.meeting_id,
                    text,
                });
            }
        }
        let saved = Report {
            key,
            model,
            order: list.into_iter().map(|r| r.meeting_id).collect(),
            best,
            reason,
            risks,
            updated_by: caller,
            updated_at: env::time_now(),
        };
        let _ = self.reports.insert(&folder_id, &saved)?;
        env::emit(
            Event::LensChanged {
                folder_id,
                meeting_id: String::new(),
            },
            Audience::All,
        )?;
        Ok(saved)
    }
    /// The meeting's action items, in order.
    fn meeting_action_views(&self, meeting_id: &str) -> app::Result<Vec<ActionView>> {
        let page = self.meeting_actions.prefix(
            &[KeyPart::Str(meeting_id.to_owned())],
            FindOpts::default().limit(ROWS),
        )?;
        let mut out = Vec::with_capacity(page.items.len());
        for (_, _, id) in page.items {
            if let Some(row) = self.actions.get(&id)? {
                out.push(action_view(id, row));
            }
        }
        Ok(out)
    }

    /// Adds an action item to a meeting as `author`; its id.
    fn insert_action(
        &mut self,
        meeting_id: String,
        text: &str,
        assignee: &str,
        source_seq: Option<u32>,
        author: String,
    ) -> app::Result<String> {
        let _ = self.meeting(&meeting_id)?;
        let body = clean("action item", text, MAX_ACTION, true)?;
        let assignee = clean("assignee", assignee, MAX_ASSIGNEE, false)?;
        if let Some(seq) = source_seq {
            if !self.segments.contains(&(meeting_id.clone(), seq))? {
                return Err(not_found("no such segment"));
            }
        }
        let count = self
            .meeting_actions
            .prefix(
                &[KeyPart::Str(meeting_id.clone())],
                FindOpts::default().limit(ROWS),
            )?
            .items
            .len() as u32;
        if count >= MAX_ACTIONS {
            return Err(refused(format!(
                "a meeting keeps at most {MAX_ACTIONS} action items"
            )));
        }
        let id = random_id();
        if self.actions.contains(&id)? {
            return Err(refused("action id collision; add it again"));
        }
        let now = env::time_now();
        let row = ActionRow {
            meeting_id: meeting_id.clone(),
            text: body,
            assignee,
            done: false,
            source_seq,
            created_by: author,
            created_at: now,
            updated_at: now,
        };
        let _ = self.actions.insert(&id, &row)?;
        let _ = self
            .meeting_actions
            .insert(&(meeting_id.clone(), now, id.clone()))?;
        let _ = self
            .open_actions
            .insert(&(meeting_id.clone(), id.clone()))?;
        env::emit(
            Event::ActionChanged {
                id: id.clone(),
                meeting_id,
            },
            Audience::All,
        )?;
        Ok(id)
    }

    /// The Cloud AI request `request_id` of action `method`, taken out: what
    /// its answer is for. The workspace's Private Inference, or whoever asked.
    fn take_ai(&mut self, request_id: &str, method: &str) -> app::Result<AiRequest> {
        self.reads_ai(request_id)?;
        let request = self
            .ai_requests
            .get(&request_id.to_owned())?
            .filter(|r| r.method == method)
            .ok_or_else(|| not_found("no such Cloud AI request"))?;
        let _ = self.ai_requests.remove(&request_id.to_owned())?;
        // Its answer is saved: the action that read it spends the call (`aiRead`), and the
        // same work runs again free.
        if !request.call.is_empty() && billing::member().is_some() {
            // Only a call Sylence holds: one given back meanwhile is charged by `aiRead`
            // anew, and the member says so to the next hold.
            if self.call_state(&request.call)? == CALL_HELD {
                self.mark(&request.call, CALL_CHARGED)?;
            }
        }
        Ok(request)
    }

    /// What Sylence noted about the Cloud AI call under `key`, while the note holds:
    /// `held`, `charged`, `free` or `none`.
    fn call_state(&self, key: &str) -> app::Result<String> {
        let Some(mark) = self.billing_marks.get(&key.to_owned())? else {
            return Ok(CALL_NONE.to_owned());
        };
        let age = env::time_now().saturating_sub(mark.at);
        let fresh = match mark.state.as_str() {
            CALL_CHARGED => age < billing::CHARGED_FOR_MS,
            CALL_HELD | CALL_FREE => age < billing::HELD_FOR_MS,
            _ => false,
        };
        Ok(if fresh {
            mark.state
        } else {
            CALL_NONE.to_owned()
        })
    }

    fn mark(&mut self, key: &str, state: &str) -> app::Result<()> {
        let _ = self.billing_marks.insert(
            &key.to_owned(),
            &CallMark {
                state: state.to_owned(),
                at: env::time_now(),
            },
        )?;
        Ok(())
    }

    /// Holds the Cloud AI call under `key` before a request for its work is sent
    /// ([`billing`]): one call per key, whatever its requests. A key whose call is held or
    /// charged already, as Sylence noted it, asks the Billing member nothing. Out of calls,
    /// refused `CloudAi` `no_credits`.
    async fn hold_call(&mut self, key: &str) -> app::Result<()> {
        if self.call_state(key)? != CALL_NONE {
            return Ok(());
        }
        let held = match billing::try_hold(billing::CALLS, key, 1).await {
            Ok(held) => held,
            Err(bill::Error::NoCredits { .. }) => return Err(billing::no_calls()),
            Err(e) => return Err(billing::refusal(e)),
        };
        match held {
            billing::Held::Taken => self.mark(key, CALL_HELD),
            billing::Held::Charged => self.mark(key, CALL_CHARGED),
            billing::Held::Free => self.mark(key, CALL_FREE),
            // Held by an earlier request Sylence has no fresh note of: the first answer
            // saved spends it all the same (`aiRead` spends a call it has no note of).
            billing::Held::Already => Ok(()),
        }
    }

    /// The account that asked for Cloud AI request `request_id`, or chunked request `request_id`.
    fn asker(&self, request_id: &str) -> app::Result<Option<String>> {
        let id = request_id.to_owned();
        Ok(match self.ai_requests.get(&id)? {
            Some(r) => Some(r.by),
            None => self.chunked.get(&id)?.map(|c| c.request.by),
        })
    }

    /// Refuses all but the workspace's Private Inference and the account that asked
    /// for `request_id`: its own action reads an answer that landed before `trackAi`.
    fn reads_ai(&self, request_id: &str) -> app::Result<()> {
        if from_endpoint().is_ok() {
            return Ok(());
        }
        match self.asker(request_id)? {
            Some(by) if by == me()? => Ok(()),
            _ => Err(forbidden(
                "only who asked, or this workspace's Cloud AI, reads a Cloud AI answer",
            )),
        }
    }

    /// Marks piece `index` of the meeting's recording failed, with why.
    fn fail_piece(
        &mut self,
        meeting_id: &str,
        index: u32,
        code: &str,
        reason: &str,
    ) -> app::Result<()> {
        let key = (meeting_id.to_owned(), index);
        let Some(mut piece) = self.pieces.get(&key)? else {
            return Ok(());
        };
        let _ = self.piece_actions.remove(&piece.action_id)?;
        piece.status = "failed".to_owned();
        piece.code = code.to_owned();
        piece.reason = ai::cut(reason, 1_000);
        piece.updated_at = env::time_now();
        let _ = self.pieces.insert(&key, &piece)?;
        Ok(())
    }

    /// Starts action `method` on `job`, a whole Cloud AI request the caller may make
    /// and was charged for, kept for the action to claim (`claimAi`).
    fn start_ai<J: Serialize>(
        &mut self,
        method: &str,
        job: &J,
        meeting_id: &str,
        folder_id: &str,
    ) -> app::Result<()> {
        let action = env::start_action(method, &JobArg { job })?;
        let started = StartedAi {
            method: method.to_owned(),
            meeting_id: meeting_id.to_owned(),
            folder_id: folder_id.to_owned(),
            by: me()?,
        };
        let _ = self.ai_actions.insert(&action, &started)?;
        Ok(())
    }

    /// Asks for notes on each of `chunks` (`aiNotes`, on `about`'s lines) of a request too
    /// long to send whole: `request`, chunked as `id`, is sent over them once they are all in.
    fn ask_in_chunks(
        &mut self,
        request: AiRequest,
        id: &str,
        (chunks, max): (Vec<String>, usize),
        about: &str,
    ) -> app::Result<()> {
        let count = u32::try_from(chunks.len()).unwrap_or(u32::MAX);
        let notes = vec![String::new(); chunks.len()];
        let mut waiting: Vec<NotesJob> = (0..)
            .zip(chunks)
            .map(|(chunk, text)| NotesJob {
                chunked: id.to_owned(),
                chunk,
                chunks: count,
                meeting_id: request.meeting_id.clone(),
                model: request.model.clone(),
                about: about.to_owned(),
                max: u32::try_from(max).unwrap_or(u32::MAX),
                text,
                call: request.call.clone(),
            })
            .collect();
        let first = waiting.remove(0);
        let actions = vec![env::start_action(NOTES_ACTION, &JobArg { job: &first })?];
        let chunked = Chunked {
            request,
            notes,
            actions,
            waiting,
        };
        let _ = self.chunked.insert(&id.to_owned(), &chunked)?;
        Ok(())
    }

    /// The meeting's lines numbered in `seqs`, in order, as many as `fuel` pays for at `cost`
    /// a line and `max_bytes` of text allow (at least one); and the number of the first left.
    fn lines_within(
        &self,
        id: &str,
        seqs: std::ops::Range<u32>,
        (fuel, cost): (u64, (u64, u64)),
        max_bytes: usize,
    ) -> app::Result<(Lines, Option<u32>)> {
        let (mut out, mut spent, mut bytes) = (Vec::new(), 0u64, 0usize);
        let mut from = seqs.start;
        loop {
            let page = self.segments.prefix(
                &[KeyPart::Str(id.to_owned())],
                FindOpts::default()
                    .limit(READ_ROWS)
                    .from(vec![KeyPart::Int(i128::from(from))])
                    .to(vec![KeyPart::Int(i128::from(seqs.end))]),
            )?;
            let full = page.items.len() == READ_ROWS as usize;
            for ((_, seq), line) in page.items {
                spent += line_fuel(&line.text, cost);
                bytes += line.text.len();
                if !out.is_empty() && (spent > fuel || bytes > max_bytes) {
                    return Ok((out, Some(seq)));
                }
                from = seq.saturating_add(1);
                out.push((seq, line));
            }
            if !full || from >= seqs.end {
                return Ok((out, None));
            }
        }
    }

    /// Starts notes on `read` lines of a long meeting under analysis `part.analysis`: one
    /// chunked request for the summary and one per person (`first` opens them, spending
    /// one Cloud AI request each); `last` sends each once its notes are in. Answers the
    /// requests it opened.
    fn analyze_part_of(
        &mut self,
        row: &MeetingRow,
        part: &AnalyzePart,
        read: usize,
        (people, turns): (ai::People, Vec<String>),
        first: bool,
        last: bool,
    ) -> app::Result<u32> {
        let by = me()?;
        let summary = format!("{}/", part.analysis);
        let request = |method: &str, job: String| AiRequest {
            method: method.to_owned(),
            meeting_id: part.meeting_id.clone(),
            folder_id: String::new(),
            model: part.model.clone(),
            by: by.clone(),
            job,
            sent_at: env::time_now(),
            call: part.call.clone(),
        };
        let mut opened = 0u32;
        if first {
            let mut speakers = ai::speakers_of(turns.iter().map(String::as_str));
            for s in &row.speakers {
                let key = ai::speaker_key(&s.speaker, &s.name);
                let shown = alias_of(&row.aliases, &key).unwrap_or(key);
                if !speakers.contains(&shown) {
                    speakers.push(shown);
                }
            }
            let job = SummaryJob {
                meeting_id: part.meeting_id.clone(),
                model: part.model.clone(),
                text: ai::summary_head(&speakers),
                chunked: summary.clone(),
                replace: part.replace.clone(),
                call: part.call.clone(),
            };
            self.open_chunked(&summary, request("aiSummary", to_json(&job)?))?;
            opened += 1;
        }
        let known: Vec<String> = self
            .chunked
            .starts_with(
                &[KeyPart::Str(summary.clone())],
                FindOpts::default().limit(ROWS),
            )?
            .items
            .into_iter()
            .map(|(id, _)| id)
            .collect();
        match self.chunked.get(&summary)? {
            Some(c) if c.request.by == by && c.request.meeting_id == part.meeting_id => {}
            _ => return Err(not_found("no such analysis")),
        }
        // The parts the meeting is likely read in, so each chunk's notes leave room for the rest.
        let parts = (row.segments as usize).div_ceil(read.max(1)).max(1);
        self.add_notes(&summary, &turns, "", &ai::summary_instructions(), parts)?;
        let mut people_known = known.len() - 1;
        for key in &people.order {
            let id = format!("{summary}{key}");
            let name = person_name(row, key);
            if !known.contains(&id) {
                if people_known >= MAX_PEOPLE {
                    continue;
                }
                let job = PersonJob {
                    meeting_id: part.meeting_id.clone(),
                    key: key.clone(),
                    name: name.clone(),
                    model: part.model.clone(),
                    text: ai::person_head(&name),
                    chunked: id.clone(),
                    call: part.call.clone(),
                };
                self.open_chunked(&id, request("aiPerson", to_json(&job)?))?;
                people_known += 1;
                opened += 1;
            }
            let instructions = ai::person_instructions(&name);
            self.add_notes(&id, &people.lines[key], &name, &instructions, parts)?;
        }
        if last {
            self.send_analysis(&summary)?;
        }
        self.spend_cloud_ai(&by, opened)?;
        Ok(opened)
    }

    /// A chunked request an analysis adds parts to: its last note stays empty, so the
    /// request is not sent, until the analysis has read the whole meeting.
    fn open_chunked(&mut self, id: &str, request: AiRequest) -> app::Result<()> {
        let open = Chunked {
            request,
            notes: vec![String::new()],
            actions: Vec::new(),
            waiting: Vec::new(),
        };
        let _ = self.chunked.insert(&id.to_owned(), &open)?;
        Ok(())
    }

    /// Asks for notes on `lines` in chunks, for chunked request `id` still open, its notes
    /// sized for about `parts` times as many chunks.
    fn add_notes(
        &mut self,
        id: &str,
        lines: &[String],
        about: &str,
        instructions: &str,
        parts: usize,
    ) -> app::Result<()> {
        let Some(mut c) = self.chunked.get(&id.to_owned())? else {
            return Ok(());
        };
        if c.notes.is_empty() || lines.is_empty() {
            return Ok(());
        }
        let whole: serde_json::Value = job_of(&c.request)?;
        let head = whole["text"].as_str().unwrap_or_default();
        let (chunks, max) = ai::chunks(lines, about, instructions, head, parts);
        let had = c.notes.len() - 1;
        let total = (had + chunks.len()).max(parts * chunks.len());
        for text in chunks {
            let chunk = c.notes.len() - 1;
            let job = NotesJob {
                chunked: id.to_owned(),
                chunk: u32::try_from(chunk).unwrap_or(u32::MAX),
                chunks: u32::try_from(total).unwrap_or(u32::MAX),
                meeting_id: c.request.meeting_id.clone(),
                model: c.request.model.clone(),
                about: about.to_owned(),
                max: u32::try_from(max).unwrap_or(u32::MAX),
                text,
                call: c.request.call.clone(),
            };
            c.actions
                .push(env::start_action(NOTES_ACTION, &JobArg { job: &job })?);
            c.notes.insert(chunk, String::new());
        }
        let _ = self.chunked.insert(&id.to_owned(), &c)?;
        Ok(())
    }

    /// Closes analysis `prefix`'s chunked requests: each is sent once its notes are in.
    fn send_analysis(&mut self, prefix: &str) -> app::Result<()> {
        let open = self.chunked.starts_with(
            &[KeyPart::Str(prefix.to_owned())],
            FindOpts::default().limit(ROWS),
        )?;
        for (id, mut c) in open.items {
            // Ended by a failed chunk, or never given one.
            if c.notes.pop().is_none() || c.notes.is_empty() {
                let _ = self.chunked.remove(&id)?;
            } else if c.notes.iter().any(String::is_empty) {
                let _ = self.chunked.insert(&id, &c)?;
            } else {
                self.send_over_notes(&id, c)?;
            }
        }
        Ok(())
    }

    /// Starts chunked request `id`'s request over its notes, each cut to fit.
    fn send_over_notes(&mut self, id: &str, mut chunked: Chunked) -> app::Result<()> {
        let mut whole: serde_json::Value = job_of(&chunked.request)?;
        let head = whole["text"].as_str().unwrap_or_default().to_owned();
        let instructions = match chunked.request.method.as_str() {
            "aiPerson" => ai::person_instructions(whole["name"].as_str().unwrap_or_default()),
            _ => ai::summary_instructions(),
        };
        whole["text"] = ai::notes_fitting(&instructions, &head, &chunked.notes).into();
        // The request keeps who asked until `trackAi` records it; the notes go now.
        chunked.notes.clear();
        let last = env::start_action(&chunked.request.method, &JobArg { job: &whole })?;
        chunked.actions.push(last);
        let _ = self.chunked.insert(&id.to_owned(), &chunked)?;
        Ok(())
    }

    /// Ends chunked request `id` after a failure; its request, unless it had ended already.
    /// One an analysis is still adding parts to stays, empty, so they skip it.
    fn end_chunked(&mut self, id: &str) -> app::Result<Option<AiRequest>> {
        let Some(mut c) = self.chunked.get(&id.to_owned())? else {
            return Ok(None);
        };
        if c.notes.is_empty() && c.actions.is_empty() {
            return Ok(None);
        }
        // An open analysis has a note no chunk was started or held back for.
        if c.notes.len() > c.actions.len() + c.waiting.len() {
            c.notes.clear();
            c.actions.clear();
            let _ = self.chunked.insert(&id.to_owned(), &c)?;
            return Ok(Some(c.request));
        }
        let _ = self.chunked.remove(&id.to_owned())?;
        Ok(Some(c.request))
    }

    /// The meeting's lines numbered below `end`, read in [`ai::STRETCHES`] stretches of
    /// numbers: all of them when the fuel allows, else as many from each stretch as it pays for.
    fn spread_lines(&self, id: &str, end: u32) -> app::Result<Lines> {
        let stretches = ai::STRETCHES as u32;
        let mut out = Vec::new();
        let mut left = LINES_FUEL;
        for i in 0..stretches {
            let from = (u64::from(end) * u64::from(i) / u64::from(stretches)) as u32;
            let to = (u64::from(end) * u64::from(i + 1) / u64::from(stretches)) as u32;
            let share = left / u64::from(stretches - i);
            let (lines, _) = self.lines_within(id, from..to, (share, REVIEW_FUEL), usize::MAX)?;
            left -= lines
                .iter()
                .map(|(_, l)| line_fuel(&l.text, REVIEW_FUEL))
                .sum::<u64>()
                .min(left);
            out.extend(lines);
        }
        Ok(out)
    }

    fn meeting(&self, id: &str) -> app::Result<MeetingRow> {
        self.meetings
            .get(&id.to_owned())?
            .ok_or_else(|| not_found("no such meeting"))
    }

    /// The meeting, if the caller recorded it.
    /// Counts `requests` Cloud AI requests against `account`'s window, or refuses them all when
    /// they would pass [`MAX_CLOUD_AI_REQUESTS`].
    fn spend_cloud_ai(&mut self, account: &str, requests: u32) -> app::Result<()> {
        let window = env::time_now() / CLOUD_AI_WINDOW_MS;
        let mut spent = self
            .cloud_ai_spent
            .get(&account.to_owned())?
            .unwrap_or_default();
        if spent.window != window {
            spent = CloudAiSpent {
                window,
                requests: 0,
            };
        }
        let after = spent.requests.saturating_add(requests);
        if after > MAX_CLOUD_AI_REQUESTS {
            return Err(cloud_ai(
                "out_of_requests",
                format!(
                    "you have used this month's {MAX_CLOUD_AI_REQUESTS} Cloud AI requests; the local models still work"
                ),
            ));
        }
        spent.requests = after;
        let _ = self.cloud_ai_spent.insert(&account.to_owned(), &spent)?;
        Ok(())
    }

    fn recorders(&self, id: &str) -> app::Result<MeetingRow> {
        let caller = me()?;
        let row = self.meeting(id)?;
        if row.recorder != caller {
            return Err(forbidden("only the meeting's recorder may change it"));
        }
        Ok(row)
    }

    /// Clears the recording of the caller's meeting `id`, freeing its place, for another meeting to take.
    fn take_audio_from(&mut self, id: &str) -> app::Result<()> {
        let mut row = self.recorders(id)?;
        row.audio = None;
        let _ = self
            .recorded
            .remove(&(row.recorder.clone(), id.to_owned()))?;
        let _ = self.meetings.insert(&id.to_owned(), &row)?;
        env::emit(Event::MeetingChanged { id: id.to_owned() }, Audience::All)?;
        Ok(())
    }

    /// Recordings `account` keeps, counted up to the cap plus one.
    /// Forgets the parts sent for `meeting_id` and not attached (the node collects their files).
    fn drop_audio_parts(&mut self, meeting_id: &str) -> app::Result<()> {
        for index in 0..MAX_AUDIO_PARTS {
            let _ = self.audio_parts.remove(&format!("{meeting_id}/{index}"))?;
        }
        Ok(())
    }

    fn recordings_of(&self, account: &str) -> app::Result<u32> {
        Ok(self
            .recorded
            .prefix(
                &[KeyPart::Str(account.to_owned())],
                FindOpts::default().limit(MAX_RECORDINGS_PER_ACCOUNT + 1),
            )?
            .items
            .len() as u32)
    }

    /// The caller, if it owns the instance.
    fn only_owner(&self) -> app::Result<String> {
        let caller = me()?;
        if env::app_owner() != caller {
            return Err(forbidden(
                "only the workspace's owner may turn public sharing on or off",
            ));
        }
        Ok(caller)
    }

    /// The share link, unless it is unset or past its expiry.
    fn live_share_link(&self) -> app::Result<Option<ShareLinkRow>> {
        Ok(self
            .share_link
            .get(&SHARE_LINK.to_owned())?
            .filter(|row| !expired(row.expires_at, env::time_now())))
    }

    /// The share a visitor may read, or the one refusal for every other.
    fn readable_share(&self, share_id: &str) -> app::Result<(String, ShareRow)> {
        let link = visitor_link()?;
        let current = self.live_share_link()?.ok_or_else(|| refused(GONE))?;
        if current.link != link {
            return Err(refused(GONE));
        }
        let share_id = share_id.trim().to_lowercase();
        if share_id.len() != 32 || !share_id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(refused(GONE));
        }
        let row = self.shares.get(&share_id)?.ok_or_else(|| refused(GONE))?;
        if expired(row.expires_at, env::time_now()) {
            return Err(refused(GONE));
        }
        Ok((share_id, row))
    }

    /// Removes up to `budget` lines of removed shares; returns how many remain
    /// (counted up to 1,000).
    fn purge_share_lines(&mut self, budget: u32) -> app::Result<u32> {
        let mut budget = budget;
        let ids = self.share_purge.page(FindOpts::default().limit(ROWS))?;
        for id in ids.items {
            if budget == 0 {
                break;
            }
            let page = self.share_lines.prefix(
                &[KeyPart::Str(id.clone())],
                FindOpts::default().limit(budget),
            )?;
            let n = page.items.len() as u32;
            for (key, _) in page.items {
                let _ = self.share_lines.remove(&key)?;
            }
            budget -= n;
            if budget > 0 {
                let _ = self.share_purge.remove(&id)?;
            }
        }
        let mut left = 0u32;
        for id in self
            .share_purge
            .page(FindOpts::default().limit(ROWS))?
            .items
        {
            left += self
                .share_lines
                .prefix(&[KeyPart::Str(id)], FindOpts::default().limit(ROWS))?
                .items
                .len() as u32;
            if left >= ROWS {
                break;
            }
        }
        Ok(left)
    }

    fn remove_share(&mut self, id: &str, row: &ShareRow) -> app::Result<()> {
        let _ = self.share_purge.insert(&id.to_owned())?;
        let _ = self.shares.remove(&id.to_owned())?;
        let _ = self
            .meeting_shares
            .remove(&(row.meeting_id.clone(), id.to_owned()))?;
        let _ = self
            .account_shares
            .remove(&(row.created_by.clone(), id.to_owned()))?;
        Ok(())
    }

    /// Removes `account`'s expired shares and returns how many it keeps.
    fn prune_shares_of(&mut self, account: &str, now: u64) -> app::Result<u32> {
        let page = self.account_shares.prefix(
            &[KeyPart::Str(account.to_owned())],
            FindOpts::default().limit(MAX_SHARES_PER_ACCOUNT * 2),
        )?;
        let mut kept = 0;
        for (_, id) in page.items {
            match self.shares.get(&id)? {
                Some(row) if expired(row.expires_at, now) => self.remove_share(&id, &row)?,
                Some(_) => kept += 1,
                None => {
                    let _ = self.account_shares.remove(&(account.to_owned(), id))?;
                }
            }
        }
        Ok(kept)
    }

    /// Removes every share of a meeting (at most 1,000; a meeting has fewer).
    fn remove_meeting_shares(&mut self, meeting_id: &str) -> app::Result<()> {
        let page = self.meeting_shares.prefix(
            &[KeyPart::Str(meeting_id.to_owned())],
            FindOpts::default().limit(ROWS),
        )?;
        for (_, id) in page.items {
            match self.shares.get(&id)? {
                Some(row) => self.remove_share(&id, &row)?,
                None => {
                    let _ = self.meeting_shares.remove(&(meeting_id.to_owned(), id))?;
                }
            }
        }
        Ok(())
    }

    /// The meeting, if the caller recorded it or owns the instance.
    fn editors(&self, id: &str) -> app::Result<MeetingRow> {
        let caller = me()?;
        let row = self.meeting(id)?;
        if !may_edit(&row, &caller) {
            return Err(forbidden(
                "only the meeting's recorder or the workspace's owner may change this",
            ));
        }
        Ok(row)
    }

    fn action(&self, id: &str) -> app::Result<ActionRow> {
        self.actions
            .get(&id.to_owned())?
            .ok_or_else(|| not_found("no such action item"))
    }

    fn drop_action(&mut self, action_id: String, row: ActionRow) -> app::Result<()> {
        let _ = self.actions.remove(&action_id)?;
        let _ = self.meeting_actions.remove(&(
            row.meeting_id.clone(),
            row.created_at,
            action_id.clone(),
        ))?;
        let _ = self
            .open_actions
            .remove(&(row.meeting_id.clone(), action_id.clone()))?;
        env::emit(
            Event::ActionChanged {
                id: action_id,
                meeting_id: row.meeting_id,
            },
            Audience::All,
        )?;
        Ok(())
    }

    fn save_action(&mut self, id: &str, row: &ActionRow) -> app::Result<()> {
        let _ = self.actions.insert(&id.to_owned(), row)?;
        env::emit(
            Event::ActionChanged {
                id: id.to_owned(),
                meeting_id: row.meeting_id.clone(),
            },
            Audience::All,
        )?;
        Ok(())
    }

    fn view_of(&self, id: String, row: MeetingRow) -> app::Result<MeetingView> {
        let open = self
            .open_actions
            .prefix(&[KeyPart::Str(id.clone())], FindOpts::default().limit(ROWS))?
            .items
            .len() as u32;
        Ok(MeetingView {
            id,
            live: row.ended_at == 0,
            title: row.title,
            platform: row.platform,
            url: row.url,
            model: row.model,
            language: row.language,
            recorder: row.recorder,
            started_at: row.started_at,
            ended_at: row.ended_at,
            duration_ms: row.duration_ms,
            summary: row.summary,
            segments: row.segments,
            words: row.words,
            next_seq: row.next_seq,
            revised: row.revised,
            open_actions: open,
            audio: row.audio,
            speaker_names: row.aliases,
            speakers: row.speakers,
            notified: row.notified,
        })
    }
}
