import { describe, expect, it } from "vitest";
import {
  accountLabelName,
  ActivityTracker,
  CaptionTracker,
  cleanName,
  meetCaptions,
  meetSelfProbe,
  nameFor,
  newReaderState,
  pushChange,
  readSpeakers,
  teamsCaptions,
  teamsSpeaking,
  zoomSpeaking,
} from "./speakers";

const page = (html: string): Document => new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");

describe("cleanName", () => {
  it("keeps names and drops what the call adds", () => {
    expect(cleanName("  Eve Parker (Guest) ")).toBe("Eve Parker");
    expect(cleanName("Sam TaylorSam Taylor")).toBe("Sam Taylor");
    expect(cleanName("Eve Parker Eve Parker")).toBe("Eve Parker");
    expect(cleanName("Anna")).toBe("Anna");
    expect(cleanName("John (Host)")).toBe("John");
    expect(cleanName("Presentation from Eve")).toBe("Eve");
    expect(cleanName("Željka")).toBe("Željka");
  });
  it("refuses labels and icon ligatures", () => {
    for (const s of ["You", "more_vert", "mic_off", "keep", "", "   ", "12:30", "Pin"]) expect(cleanName(s)).toBeNull();
  });
});

describe("nameFor", () => {
  const T = 10_000;
  const timeline = [
    { at: T, names: ["Eve"] },
    { at: T + 3_000, names: [] },
    { at: T + 4_000, names: ["John"] },
    { at: T + 9_000, names: ["Eve", "John"] },
  ];
  it("picks whoever talked for most of the line", () => {
    expect(nameFor(timeline, T + 200, T + 2_800)).toBe("Eve");
    expect(nameFor(timeline, T + 4_200, T + 8_000)).toBe("John");
    // Mostly Eve, a little of John at the start.
    expect(nameFor(timeline, T - 500, T + 2_900)).toBe("Eve");
  });
  it("leaves the recorder out of the call's audio", () => {
    expect(nameFor([{ at: T, names: ["Alex", "Eve"] }], T, T + 2_000, { exclude: "Alex" })).toBe("Eve");
    expect(nameFor([{ at: T, names: ["Alex"] }], T, T + 2_000, { exclude: "Alex" })).toBe("");
  });
  it("names the only other person in a two-person call when the page showed nobody", () => {
    expect(nameFor([], T, T + 2_000, { exclude: "Alex", participants: ["Alex", "Eve"] })).toBe("Eve");
    expect(nameFor([], T, T + 2_000, { exclude: "Alex", participants: ["Alex", "Eve", "John"] })).toBe("");
  });
  it("names a line two talked over: the one who held the indicator most, else who spoke just before", () => {
    const flicker = [
      { at: T, names: ["Eve"] },
      { at: T + 200, names: [] },
      { at: T + 900, names: ["John"] },
      { at: T + 1_100, names: [] },
    ];
    expect(nameFor(flicker, T, T + 6_000)).toBe("Eve");
    const before = [{ at: T, names: ["John"] }, { at: T + 2_000, names: [] }];
    expect(nameFor(before, T + 2_600, T + 8_000)).toBe("John");
  });
  it("needs enough overlap", () => {
    expect(nameFor([{ at: T, names: ["Eve"] }, { at: T + 100, names: [] }], T + 2_000, T + 6_000)).toBe("");
  });
});

describe("pushChange", () => {
  it("adds only changes and stays bounded", () => {
    let t = pushChange([], { at: 1, names: ["A"] });
    t = pushChange(t, { at: 2, names: ["A"] });
    expect(t).toHaveLength(1);
    for (let i = 0; i < 10; i++) t = pushChange(t, { at: 3 + i, names: [String(i)] }, 5);
    expect(t).toHaveLength(5);
    expect(t.at(-1)!.names).toEqual(["9"]);
  });
});

describe("captions", () => {
  it("the speaker is whoever's caption is growing", () => {
    const tr = new CaptionTracker(1_000);
    expect(tr.update([{ name: "Eve", text: "Hello" }], 0)).toEqual(["Eve"]);
    expect(tr.update([{ name: "Eve", text: "Hello there" }], 300)).toEqual(["Eve"]);
    expect(tr.update([{ name: "Eve", text: "Hello there" }, { name: "John", text: "Hi" }], 600)).toEqual(["Eve", "John"]);
    expect(tr.update([{ name: "Eve", text: "Hello there" }, { name: "John", text: "Hi all" }], 1_500)).toEqual(["John"]);
    expect(tr.update([{ name: "Eve", text: "Hello there" }, { name: "John", text: "Hi all" }], 3_000)).toEqual([]);
  });

  it("reads Meet's captions region", () => {
    const doc = page(`
      <div role="region" aria-label="Captions">
        <div><img alt="" src="a.png"><div class="KcIKyf">Eve Parker</div><div class="bh44bd">So the plan for today</div></div>
        <div><img alt="" src="m.png"><div class="KcIKyf">John</div><div class="bh44bd">Sounds good</div></div>
      </div>`);
    const blocks = meetCaptions(doc);
    expect(blocks.map((b) => b.name)).toEqual(["Eve Parker", "John"]);
    expect(blocks[0]!.text).toContain("So the plan for today");
  });

  it("reads Teams' live captions", () => {
    const doc = page(`
      <div class="ui-chat__item"><span data-tid="author">Eve Parker</span><span data-tid="closed-caption-text">Let's begin.</span></div>
      <div class="ui-chat__item"><span data-tid="author">John (Guest)</span><span data-tid="closed-caption-text">Okay.</span></div>`);
    expect(teamsCaptions(doc)).toEqual([
      { name: "Eve Parker", text: "Let's begin." },
      { name: "John", text: "Okay." },
    ]);
  });
});

describe("tiles", () => {
  it("Zoom: the active speaker's frame", () => {
    const doc = page(`
      <div class="speaker-active-container__video-frame"><div class="video-avatar__avatar-footer"><span class="video-avatar__avatar-name">Eve</span></div></div>
      <div class="speaker-bar-container__video-frame"><span class="video-avatar__avatar-name">John</span></div>`);
    expect(zoomSpeaking(doc)).toEqual(["Eve"]);
  });

  it("Teams: the lit voice-level outline", () => {
    const doc = page(`
      <div data-cid="calling-participant-stream" aria-label="Eve Parker, video on">
        <div data-tid="voice-level-stream-outline" class="fui-x vdi-frame-occlusion"></div>
      </div>
      <div data-cid="calling-participant-stream" aria-label="John, muted">
        <div data-tid="voice-level-stream-outline" class="fui-x"></div>
      </div>`);
    expect(teamsSpeaking(doc)).toEqual(["Eve Parker"]);
  });

  it("Meet: the tile whose audio bars animate", () => {
    const doc = page(`
      <div data-participant-id="p1"><div class="zWGUib">Eve</div><div class="bars"><i>more_vert</i></div></div>
      <div data-participant-id="p2"><div class="zWGUib">John</div><div class="bars"></div></div>
      <div data-participant-id="p3"><div class="zWGUib">Alex</div><span>(You)</span></div>`);
    const state = newReaderState();
    const bars = doc.querySelector('[data-participant-id="p2"] .bars')!;
    for (let i = 0; i < 6; i++) state.activity.record(bars, 1_000 + i * 80);
    state.activity.record(doc.querySelector('[data-participant-id="p1"] .bars')!, 1_100);
    const s = readSpeakers(doc, "meet", state, 1_500);
    expect(s.speaking).toEqual(["John"]);
    expect(s.participants).toEqual(["Eve", "John", "Alex"]);
    expect(s.self).toBe("Alex");
    expect(s.via).toBe("meet-tiles");
    // Quiet again: nobody.
    expect(readSpeakers(doc, "meet", state, 5_000).speaking).toEqual([]);
  });

  it("activity ignores video frames", () => {
    const a = new ActivityTracker(500, 2);
    const doc = page(`<div data-participant-id="p"><video></video></div>`);
    for (let i = 0; i < 5; i++) a.record(doc.querySelector("video")!, i);
    expect(a.busiest(10)).toEqual([]);
  });
});

describe("meetAccountName", () => {
  it("reads the recorder's name from Meet's Google account button, in any language", async () => {
    const { meetAccountName } = await import("./speakers");
    const doc = new DOMParser().parseFromString(
      `<a href="https://accounts.google.com/SignOutOptions?hl=en" aria-label="Google Account: Eve Parker  (eve@example.com)"></a>`,
      "text/html",
    );
    expect(meetAccountName(doc)).toBe("Eve Parker");
    const hr = new DOMParser().parseFromString(
      `<a href="https://accounts.google.com/SignOutOptions?hl=hr" aria-label="Google račun: Sam Lee (sam@example.com)"></a>`,
      "text/html",
    );
    expect(meetAccountName(hr)).toBe("Sam Lee");
    expect(meetAccountName(new DOMParser().parseFromString("<p>no account</p>", "text/html"))).toBeNull();
  });
});

describe("Meet: who the recorder is", () => {
  it("the account name never leaves a participant out of the call's lines", () => {
    const doc = page(`
      <a href="https://accounts.google.com/SignOutOptions" aria-label="Google Account: Eve Parker (eve@example.com)"></a>
      <div data-participant-id="p1"><div class="zWGUib">Eve Parker</div></div>
      <div data-participant-id="p2"><div class="zWGUib">You</div></div>`);
    const s = readSpeakers(doc, "meet", newReaderState(), 1_000);
    expect(s.self).toBeNull();
    expect(s.account).toBe("Eve Parker");
    expect(s.participants).toEqual(["Eve Parker"]);
  });

  it("a self mark on every tile names no one as the recorder", () => {
    const doc = page(`
      <div data-participant-id="p1"><div data-self-name="You">Eve</div></div>
      <div data-participant-id="p2"><div data-self-name="You">John</div></div>`);
    const s = readSpeakers(doc, "meet", newReaderState(), 1_000);
    expect(s.participants).toEqual(["Eve", "John"]);
    expect(s.self).toBeNull();
    // With nobody left out, a two-person call names the other person.
    expect(nameFor([], 0, 2_000, { exclude: [s.self], participants: ["Eve"] })).toBe("Eve");
  });

  /** Fran's call: his own tile labelled "You", its name element and the People panel saying "Fran Domovic". */
  const FRAN_IN_MEET = `
    <div data-participant-id="spaces/s/devices/1">
      <div class="zWGUib">You</div>
      <div class="dwSJ2e" data-self-name="You">Fran Domovic</div>
    </div>
    <div data-participant-id="spaces/s/devices/2"><div class="zWGUib">John</div></div>
    <div role="list" aria-label="Participants">
      <div role="listitem" data-participant-id="spaces/s/devices/1" aria-label="Fran Domovic"><span class="zWGUib">Fran Domovic</span><span>(You)</span></div>
      <div role="listitem" data-participant-id="spaces/s/devices/2" aria-label="John"><span class="zWGUib">John</span></div>
    </div>`;

  it("names the recorder as the call shows them, never the literal \"You\", with the People panel open", () => {
    const s = readSpeakers(page(FRAN_IN_MEET), "meet", newReaderState(), 1_000);
    expect(s.self).toBe("Fran Domovic");
    expect(s.participants).toEqual(["Fran Domovic", "John"]);
  });

  it("the recorder's tile in the grid and in the self view: one person, one name", () => {
    const doc = page(`
      <div data-participant-id="me"><div class="zWGUib">You</div><div data-self-name="You">Fran Domovic</div></div>
      <div data-participant-id="j"><div class="zWGUib">John</div></div>
      <div class="self-view"><div data-participant-id="me"><div data-self-name="You">Fran Domovic</div></div></div>`);
    expect(readSpeakers(doc, "meet", newReaderState(), 1_000).self).toBe("Fran Domovic");
  });

  it("a tile that only says \"You\": the People panel's entry marked (You) names the recorder", () => {
    const doc = page(`
      <div data-participant-id="me"><div class="zWGUib">You</div></div>
      <div data-participant-id="j"><div class="zWGUib">John</div></div>
      <div role="list"><div role="listitem" aria-label="Fran Domovic"><span>Fran Domovic</span><span>(You)</span></div></div>`);
    const s = readSpeakers(doc, "meet", newReaderState(), 1_000);
    expect(s.self).toBe("Fran Domovic");
    expect(s.participants).not.toContain("You");
  });

  it("nothing on the page names the recorder: no name, never \"You\"", () => {
    const doc = page(`<div data-participant-id="me"><div class="zWGUib">You</div></div><div data-participant-id="j"><div class="zWGUib">John</div></div>`);
    expect(readSpeakers(doc, "meet", newReaderState(), 1_000).self).toBeNull();
  });
});

describe("Zoom and Teams: who the recorder is", () => {
  it("Zoom: the participants list's entry marked (Me)", () => {
    const doc = page(`
      <div class="participants-item__item-layout"><span class="participants-item__display-name">Fran Domovic</span><span class="participants-item__name-label">(Host, me)</span></div>
      <div class="participants-item__item-layout"><span class="participants-item__display-name">John</span></div>`);
    expect(readSpeakers(doc, "zoom", newReaderState(), 1_000).self).toBe("Fran Domovic");
  });

  it("Teams: the roster's entry marked (You)", () => {
    const doc = page(`
      <div role="treeitem"><span data-tid="participant-name">Fran Domovic</span><span>(You)</span></div>
      <div role="treeitem"><span data-tid="participant-name">John</span></div>`);
    expect(readSpeakers(doc, "teams", newReaderState(), 1_000).self).toBe("Fran Domovic");
  });

  it("no marked entry: no name", () => {
    const doc = page(`<div class="participants-item__item-layout"><span class="participants-item__display-name">John</span></div>`);
    expect(readSpeakers(doc, "zoom", newReaderState(), 1_000).self).toBeNull();
  });
});


/**
 * The recorder's own name on today's Meet. What the live page exposes, from
 * open-source readers that inspect it:
 * - `data-self-name` is gone on current builds, or holds the localized word
 *   "You" on every tile, never the name (tomelliot/all-ears,
 *   browser/lib/identity/meet.ts, live 2026; `[data-self-name="You"]` in
 *   steveseguin/social_stream, sources/meets.js; on every tile's label in
 *   PaperCutSoftware/talk-o-meter);
 * - the name is a text-only `span.notranslate` in the tile; icon ligatures
 *   are `notranslate` too (all-ears);
 * - only the recorder's tile has Reframe (`frame_person`) and Backgrounds and
 *   effects (`visual_effects`), icon names that read the same in every
 *   language (all-ears, SELF_TILE_ICON_NAMES);
 * - Google's account button ("Google Account: Name (email)", a link to
 *   accounts.google.com/SignOutOptions, the words before the colon in the
 *   page's language) is on the "Ready to join?" screen, not in the call.
 */
describe("Meet: the recorder's name on the live page", () => {
  const icon = (name: string) => `<i class="google-material-icons notranslate" aria-hidden="true">${name}</i>`;
  /** A call as Meet renders it today; `me` is the recorder's name, `label` what Meet calls them in the page's language. */
  const liveCall = (me: string, other: string, more = "") => `
    <div class="oZRSLe" data-participant-id="spaces/AbC/devices/101" data-requested-participant-id="spaces/AbC/devices/101">
      <div class="LBDzPb"><img src="avatar.png" alt=""></div>
      <div class="dwSJ2e"><span class="notranslate">${me}</span></div>
      <span class="notranslate">${icon("mic_off")}</span>
      <button aria-label="Reframe">${icon("frame_person")}</button>
      <button aria-label="Backgrounds and effects">${icon("visual_effects")}</button>
      <button aria-label="More options">${icon("more_vert")}</button>${more}
    </div>
    <div class="oZRSLe" data-participant-id="spaces/AbC/devices/102" data-requested-participant-id="spaces/AbC/devices/102">
      <div class="dwSJ2e"><span class="notranslate">${other}</span></div>
      <span class="notranslate">${icon("mic_off")}</span>
      <button aria-label="More options">${icon("more_vert")}</button>
    </div>`;

  it("in the call, no data-self-name: the tile with the self-only controls names the recorder", () => {
    const s = readSpeakers(page(liveCall("Alex Kim", "John")), "meet", newReaderState(), 1_000);
    expect(s.self).toBe("Alex Kim");
    expect(s.selfVia).toBe("self-tile-controls");
    expect(s.participants).toEqual(["Alex Kim", "John"]);
  });

  it("any name: one word, another script, diacritics, an emoji", () => {
    for (const me of ["Sam", "山田太郎", "Алексей Иванов", "Zoë Ångström-Łukasz", "Eve 🌿", "محمد"]) {
      expect(readSpeakers(page(liveCall(me, "John")), "meet", newReaderState(), 1_000).self).toBe(me);
    }
  });

  it("German Meet: the tile and People panel say Du, the name still comes from the self-only controls", () => {
    const doc = page(`${liveCall("Jürgen Groß", "Eve", '<div class="zWGUib">Du</div>')}
      <div role="list" aria-label="Teilnehmer">
        <div role="listitem" data-participant-id="spaces/AbC/devices/101" aria-label="Jürgen Groß"><span>Jürgen Groß</span><span>(Du)</span></div>
        <div role="listitem" data-participant-id="spaces/AbC/devices/102" aria-label="Eve"><span>Eve</span></div>
      </div>`);
    const s = readSpeakers(doc, "meet", newReaderState(), 1_000);
    expect(s.self).toBe("Jürgen Groß");
    expect(s.participants).toEqual(["Jürgen Groß", "Eve"]);
  });

  it("Spanish Meet: data-self-name=\"Tú\" on every tile is no name and no mark", () => {
    const doc = page(`
      <div data-participant-id="a"><div data-self-name="Tú"><span class="notranslate">Sam</span></div><button>${icon("frame_person")}</button></div>
      <div data-participant-id="b"><div data-self-name="Tú"><span class="notranslate">Eve</span></div></div>`);
    const s = readSpeakers(doc, "meet", newReaderState(), 1_000);
    expect(s.self).toBe("Sam");
    expect(s.participants).toEqual(["Sam", "Eve"]);
  });

  it('data-self-name="You" on every tile is no name and no mark; the self-only controls are', () => {
    const doc = page(`
      <div data-participant-id="a"><div data-self-name="You"><div role="tooltip">Alex</div><span class="notranslate">Alex</span></div>
        <button>${icon("frame_person")}</button></div>
      <div data-participant-id="b"><div data-self-name="You"><span class="notranslate">John</span></div></div>`);
    const s = readSpeakers(doc, "meet", newReaderState(), 1_000);
    expect(s.self).toBe("Alex");
    expect(s.participants).toEqual(["Alex", "John"]);
  });

  it("the same person's tile nested in another with the same id: its controls still count", () => {
    const doc = page(`
      <div data-participant-id="spaces/AbC/devices/101">
        <div data-participant-id="spaces/AbC/devices/101"><div class="dwSJ2e"><span class="notranslate">Alex</span></div></div>
        <button aria-label="Reframe">${icon("frame_person")}</button>
      </div>
      <div data-participant-id="spaces/AbC/devices/102"><span class="notranslate">John</span></div>`);
    expect(readSpeakers(doc, "meet", newReaderState(), 1_000).self).toBe("Alex");
  });

  it("Ready to join? then the call: the Google account seen before the call still names the recorder", () => {
    const state = newReaderState();
    const preJoin = page(`
      <header><a class="gb_A" role="button" href="https://accounts.google.com/SignOutOptions?hl=de&amp;continue=https://meet.google.com/abc-defg-hij"
        aria-label="Google-Konto: Alex Kim
(alex@example.com)"><img src="avatar.png" alt=""></a></header>
      <main><h1>Bereit zum Beitreten?</h1><button>Jetzt teilnehmen</button></main>`);
    expect(readSpeakers(preJoin, "meet", state, 1_000).account).toBe("Alex Kim");
    // In the call the bar is gone and nothing marks the recorder's tile.
    const inCall = page(`
      <div data-participant-id="spaces/AbC/devices/101"><span class="notranslate">John</span></div>
      <div data-participant-id="spaces/AbC/devices/102"><span class="notranslate">Eve</span></div>`);
    const s = readSpeakers(inCall, "meet", state, 2_000);
    expect(s.self).toBeNull();
    expect(s.account).toBe("Alex Kim");
    expect(s.participants).toEqual(["John", "Eve"]);
  });

  it("reads Google's account button label in any language, and nothing else", () => {
    expect(accountLabelName("Google Account: Eve Parker\n(eve@example.com)")).toBe("Eve Parker");
    expect(accountLabelName("Google račun: Šime Ćorić (sime@example.com)")).toBe("Šime Ćorić");
    expect(accountLabelName("Google アカウント: 山田太郎 (yamada@example.com)")).toBe("山田太郎");
    expect(accountLabelName("Cuenta de Google: Sam\n(sam@example.com)")).toBe("Sam");
    expect(accountLabelName("Google Account: Eve Parker")).toBe("Eve Parker");
    expect(accountLabelName("More options for John")).toBeNull();
    expect(accountLabelName("Google Account: You (you@example.com)")).toBeNull();
  });

  it("never a self word for a name, in any language", () => {
    for (const w of ["You", "Ty", "Vi", "Du", "Tú", "Вы", "(You)"]) expect(cleanName(w)).toBeNull();
    expect(cleanName("Sam (Du)")).toBe("Sam");
    expect(cleanName("Sen")).toBe("Sen");
  });

  it("sources naming different people name no one", () => {
    const doc = page(`${liveCall("Alex", "John")}
      <div role="list"><div role="listitem" aria-label="John"><span>John</span><span>(You)</span></div></div>`);
    const s = readSpeakers(doc, "meet", newReaderState(), 1_000);
    expect(s.self).toBeNull();
    expect(s.selfVia).toBe("disagree");
  });

  it("the diagnostic dump: markers and names, never what is said or an address", () => {
    const doc = page(`
      <a href="https://accounts.google.com/SignOutOptions" aria-label="Google Account: Eve Parker (eve@example.com)"></a>
      <div data-participant-id="spaces/AbC/devices/101" data-self-name="You"><span class="notranslate">John</span>${icon("more_vert")}</div>
      <div role="region" aria-label="Captions"><div><div class="KcIKyf">John</div><div>the secret launch date is Friday</div></div></div>`);
    const probe = meetSelfProbe(doc);
    expect(probe).toContain("tiles=1");
    expect(probe).toContain('self-name="You"');
    expect(probe).toContain("more_vert");
    expect(probe).toContain("John");
    expect(probe).toContain("Google Account: Eve Parker (<email>)");
    expect(probe).not.toContain("secret");
    expect(probe).not.toContain("eve@example.com");
  });
});
