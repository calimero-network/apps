/**
 * Per-app landing content for every user-facing app.
 *
 * This is the ONLY place app-specific copy lives. `generate.mjs` renders each
 * entry into `apps/<app>/app/src/pages/landing/landing.config.ts` next to a
 * byte-identical copy of the template, and `check.mjs` fails CI if either
 * drifts.
 *
 * `packageId` and `tagline` are NOT written here — they are read from each
 * app's `[package.metadata.calimero]` table at generate time. Everything below
 * is what the TOML does not carry.
 *
 * `displayName` is the one deliberate exception. Five apps spell their name
 * closed-up or off-pattern in the registry (`MeroDesign`, `MeroPass`,
 * `MeroPixArt`, `P2P Sheets`, `MeroSign`) and every app should read the same
 * way, so the spaced spelling is used wherever a PERSON sees the name — this
 * landing page, and the app's own `<title>`, PWA manifest, navbar brand and
 * copy, which were standardised to match.
 *
 * ⚠️ It is a PRESENTATION choice and it stops at the frontend. The Cargo
 * `[package.metadata.calimero]` tables are left EXACTLY as published — the
 * registry still lists `MeroDesign`, `MeroPass`, `MeroPixArt`, `P2P Sheets`
 * and `MeroSign`, and the package ids, slugs and bundles are untouched. Nothing
 * in a published `.mpk`, an installed copy or an invite link moves. Generated
 * client classes (`MeroPassClient`) and log prefixes keep their old spelling
 * too: they are identifiers, not the product name.
 *
 * Omit it and the page uses the metadata name verbatim.
 *
 * `icon` values are named exports of `@calimero-network/mero-icons`. No emoji:
 * an emoji is a fixed-colour bitmap that cannot follow the dark palette.
 *
 * ── NOT GENERATED, and why ────────────────────────────────────────────────
 * `kv-store`      contract/test fixture, no user-facing frontend.
 * `scaffolding-e2e`  e2e harness app, same.
 * `mero-tag`      an iPhone app; its frontend is only the sign-in, approval and
 *                 consent page the cluster serves for it, and the template's
 *                 availability badge (web, desktop) has no phone.
 *
 * `hyperfeed`     has its own hand-owned landing and docs (`src/pages/landing/`)
 *                 in the app's own compact light/dark look. Its contract lives
 *                 in its own `tests/marketing-landing.spec.ts`.
 *
 * `mero-pass`     has its own hand-owned landing (`src/pages/landing/`), built
 *                 in the calimero.network language the Calimero landing,
 *                 Cloud, the App Registry and the desktop app share. Its
 *                 contract lives in its own `tests/marketing-landing.spec.ts`.
 *
 * `mero-ar`       an iPhone app; its frontend is only the sign-in, approval and
 *                 consent page the cluster serves for it, and the template's
 *                 availability badge (web, desktop) has no phone.
 *
 * `mero-blocks` and `merraria` ARE included, but they need one extra piece.
 * Neither is a React app — both boot from `src/main.ts` with no `.tsx` — and
 * their `Landing` (`src/ui/landing.ts`) is an imperative launcher resolving a
 * `LaunchChoice` promise `main.ts` awaits before the game starts. Rather than
 * rewrite that, the marketing page sits IN FRONT of it: a hand-written
 * `mount.tsx` renders this template into a throwaway root and resolves when the
 * CTA is clicked, then hands off to the launcher untouched. It is skipped for
 * an `?invitation=` link and after the first view in a session, so joining a
 * world and coming back to play never pay for it.
 */

import { DOCS } from './docs.config.mjs';

/** @type {Record<string, import('./types.js').AppLanding>} */
export const APPS = {

  'mero-chess': {
    // A component app (calimero-sdk, merod local, CalimeroClient): no
    // Playwright, so no generated landing spec. docs/COMPONENT-APPS.md.
    e2eDir: null,
    availability: 'web',
    overview: {
      headline: 'Chess with the referee in the contract. No game server.',
      comparison: {
        heading: 'Online chess, without the site in the middle',
        sub: 'The board you expect from a chess app. The difference is who holds the game, and who referees it.',
        themLabel: 'A typical online chess site',
        rows: [
          { label: 'Where the game lives', them: 'In the site’s database', us: 'In a Calimero app on attested nodes, ordered by one log' },
          { label: 'Who enforces the rules', them: 'The site’s server', us: 'The contract, on every move' },
          { label: 'Starting a game', them: 'An account, then matchmaking', us: 'A passkey and one invite link. No email, no password' },
          { label: 'Your game history', them: 'Kept as long as the site keeps it', us: 'Every game at the table, in the app’s own history' },
          { label: 'Who can change a move', them: 'Whoever runs the database', us: 'Nobody: a move, once played, is in the log' },
        ],
      },
      closing: {
        title: 'Set up a board',
        body: 'Sign in with a passkey, open a table and send your opponent the link.',
      },
    },
    trust: ['No game server', 'Rules run in the contract', 'No passwords'],
    explainer: [
      'Two-player chess where the board is not hosted by a game server. A table is a Calimero app instance holding two seats and a list of moves, and the cluster’s log orders every move played at it.',
      'The rules live in the contract rather than in either client: legal moves, check, mate, castling, en passant, promotion, and every one of the draws. Your client asks the contract what it may play and gets a list back, which is why the board never offers a move the contract would refuse — and why a modified client cannot cheat.',
    ],
    features: [
      { icon: 'CloudX', title: 'No game server', body: 'A table is an app instance. The cluster’s log holds the move list and nobody hosts a game.' },
      { icon: 'LockCheck', title: 'The contract is the referee', body: 'Every rule is enforced inside the contract. A client that asks for an illegal move, or a move out of turn, is simply told no.' },
      { icon: 'Target', title: 'One log, one game', body: 'Every move is a transaction the log orders, so two people moving at once cannot both take the same turn.' },
      { icon: 'ArrowUpRight', title: 'Results the rules decide', body: 'Checkmate, stalemate and the repetition rules are worked out by the contract from the moves, so the result cannot disagree with the game.' },
      { icon: 'ExternalLink', title: 'Invite by link', body: 'One link joins the table’s organization and opens the table. Whoever opens it can play or watch.' },
    ],
    faq: [
      {
        q: 'Can my opponent cheat with a modified client?',
        a: 'No. Nothing about the game is decided in the browser: every move is validated by the contract, and a move it refuses never becomes part of the game.',
      },
      {
        q: 'What happens if we both move at the same time?',
        a: 'Only one of you can be the side to move. The log orders the two calls, the first one plays, and the second is refused because it is no longer that player’s turn.',
      },
      {
        q: 'Is there a clock?',
        a: 'No. Games here are correspondence-paced: the table keeps the move list and the players’ presence, and there is no time control to run out of while your laptop is shut.',
      },
      {
        q: 'Can other people watch?',
        a: 'Yes. Anyone in the table’s organization can open it; the two seats are taken but the board and the moves are visible to everyone, which is what a game of complete information should be.',
      },
    ],
  },
  'mero-models': {
    // A component app (calimero-sdk, merod local, CalimeroClient): no
    // Playwright, so no generated landing spec. docs/COMPONENT-APPS.md.
    e2eDir: null,
    availability: 'web',
    // Passes its own passkey sign-in to the landing page as `onConnect`.
    ownConnect: true,
    overview: {
      headline: 'A 3D modeller where the scene belongs to your studio.',
      comparison: {
        heading: 'Collaborative 3D, without a vendor in the middle',
        sub: 'Primitives, meshes, materials and lights in a viewport you already know how to drive. The difference is who holds the model.',
        themLabel: 'A typical cloud 3D tool',
        rows: [
          { label: 'Where the model lives', them: 'In the vendor\u2019s cloud', us: 'In your studio\u2019s own app instance, which only its members reach' },
          { label: 'Editing together', them: 'Through the vendor\u2019s servers', us: 'Every change ordered by one log, and seen by everyone at once' },
          { label: 'Who may change it', them: 'Whatever the vendor\u2019s backend allows', us: 'Editors the scene\u2019s admin names, enforced by the contract' },
          { label: 'Getting your work out', them: 'An export button, while the service lasts', us: 'glTF, OBJ and STL out of the box, and every version kept' },
          { label: 'Signing in', them: 'An email and a password', us: 'A passkey: nothing to remember, nothing to leak' },
        ],
      },
      closing: {
        title: 'Start a scene',
        body: 'Sign in with a passkey, start a scene, then send the people you build with an invitation to your studio.',
      },
    },
    trust: ['Only your studio reaches your models', 'Editing enforced by the contract', 'FBX \u00b7 glTF \u00b7 OBJ \u00b7 STL out, with LODs and collision'],
    explainer: [
      'A Blender-style modeller in the browser: add primitives, move, rotate and scale them with a gizmo, model in quads with loop cuts, bevels, insets, extrusions and a modifier stack, unwrap UVs, bake and paint PBR textures with smart materials, export game-ready FBX or glTF with LODs and collision, give things materials and lights, and export the result as glTF, OBJ or STL. A scene is a Calimero app instance in your studio\u2019s organization.',
      'Everyone in the scene sees every change as it lands, and sees each other: what the others have selected and where they are looking from streams over presence, which is never stored. Who may change the model is decided by the scene\u2019s admin and enforced by the contract.',
    ],
    features: [
      { icon: 'Cube3D', title: 'A real modeller', body: 'Primitives, meshes, hierarchy, a transform gizmo with snapping, edit mode with extrude and merge, undo and redo, and the shortcuts you already know.' },
      { icon: 'CloudX', title: 'Your studio holds the model', body: 'A scene is an app instance in your organization. Only its members reach it, and every edit is ordered by one log.' },
      { icon: 'Target', title: 'Live together', body: 'See who is in the scene, what they have selected and where their camera is, and jump to their view with one click.' },
      { icon: 'LockCheck', title: 'Editors, enforced', body: 'Anyone invited can watch; only editors the admin names can change the scene, and the contract refuses anyone else\u2019s write.' },
      { icon: 'Upload', title: 'Production assets, versioned', body: 'Meshes and PBR textures live in the scene\u2019s own blobs. Every save is a version you can restore, and an asset can be checked out so nobody else changes it while you work. glTF, OBJ and STL in and out.' },
    ],
    faq: [
      {
        q: 'What happens when two people move the same object?',
        a: 'Each object is one record, and one log orders every write: the object ends as the later write, whole. You never end up with a cube that took its position from one person and its colour from the other.',
      },
      {
        q: 'How big can a model be?',
        a: 'A single mesh can be up to 4 million vertices and 8 million triangles, and a texture up to 16,384 pixels a side, as long as each one encodes to at most 47.25 MiB: a blob travels inside one sealed request. Meshes are compressed, so that is a few million vertices; split anything larger into several objects. A scene holds up to 2,000 objects.',
      },
      {
        q: 'Can someone I invite change my scene?',
        a: 'Not unless you let them. An invitation lets someone open the scene and watch; the scene\u2019s admin ticks Can edit for the people who may change it, and the contract enforces that, not just the app.',
      },
      {
        q: 'Does moving the camera send anything?',
        a: 'Only presence: where you are looking from and what you have selected. It is never stored and never a call. Moving an object is a call, sent once when you let go.',
      },
    ],
  },
  'mero-kombat': {
    // A component app (calimero-sdk, merod local, CalimeroClient): no
    // Playwright, so no generated landing spec. docs/COMPONENT-APPS.md.
    e2eDir: null,
    availability: 'web',
    playableOffline: true,
    overview: {
      headline: 'A fighting game where every punch is a transaction.',
      comparison: {
        heading: 'Online fighting games, without the game server in the middle',
        sub: 'Two fighters, three rounds, health bars that drain. The difference is who holds the fight, and who keeps the score.',
        themLabel: 'A typical online fighting game',
        rows: [
          { label: 'Where the match lives', them: 'On the publisher\u2019s game server', us: 'In a Calimero app on attested nodes, ordered by one log' },
          { label: 'Who keeps the score', them: 'The server', us: 'The contract, applying every blow as it lands' },
          { label: 'Starting a match', them: 'An account, then matchmaking', us: 'A passkey and one invite link. No email, no password' },
          { label: 'What a punch is', them: 'A packet the server may or may not keep', us: 'A transaction, executed and stored' },
          { label: 'Reading the record', them: 'Whatever the server shows you', us: 'Every round and every blow, in the app\u2019s own history' },
        ],
      },
      closing: {
        title: 'Step into the arena',
        body: 'Sign in with a passkey, open an arena and send your opponent the link. Or warm up against the CPU first.',
      },
    },
    trust: ['No game server', 'Every blow is a transaction', 'No passwords'],
    explainer: [
      'A one-on-one arcade fighter in the old style: two corners, best of three rounds, uppercuts, sweeps and a special move each. An arena is a Calimero app instance, and the cluster\u2019s log orders everything that happens in it \u2014 there is no game server anywhere.',
      'Movement streams fifteen times a second over ephemeral presence, which never touches storage. Every action you finish \u2014 a punch, a kick, a jump, a block \u2014 is one contract transaction, and the health bars are what the contract counts from those transactions. The arena shows the count as you fight.',
    ],
    features: [
      { icon: 'Zap', title: 'Every blow is a transaction', body: 'A fight is hundreds of contract calls a minute, with the throughput and confirm time on screen.' },
      { icon: 'CloudX', title: 'No game server', body: 'An arena is an app instance. Movement travels over presence; the fight is the log.' },
      { icon: 'Target', title: 'Health the contract keeps', body: 'The contract applies every blow, ends rounds and declares the winner, so the score cannot disagree with the fight.' },
      { icon: 'LockCheck', title: 'Blows are your own', body: 'Every action is written as the account that called it, so a player can only ever land blows for themselves.' },
      { icon: 'ExternalLink', title: 'Invite by link', body: 'One link joins the arena\u2019s organization and opens the arena. Whoever opens it can take the open corner or watch.' },
    ],
    faq: [
      {
        q: 'Is every punch really a transaction?',
        a: 'Yes. Each finished action \u2014 a punch, a kick, an uppercut, a jump, a block \u2014 is one call to the contract, which the cluster orders in the arena\u2019s log and executes. Walking is not: position streams over ephemeral presence, which is built for exactly that.',
      },
      {
        q: 'Who decides whether a blow connected?',
        a: 'The fighter who threw it \u2014 only their screen knows where their fist was. The contract bounds what a claim can be worth (fixed damage per move, chip damage when blocked) and records every action as the account that sent it, so you can only ever land blows for yourself.',
      },
      {
        q: 'What if we both land the finishing blow at once?',
        a: 'One of them is first. The log orders every blow, so the first finishing blow takes the round and the other is refused, for a round that is already over.',
      },
      {
        q: 'Can I play without signing in?',
        a: 'Practice mode runs entirely in your browser against a CPU opponent. Nothing in practice is a transaction \u2014 that needs an arena and an opponent.',
      },
    ],
  },
  battleships: {
    // A component app (calimero-sdk, merod local, CalimeroClient): no
    // Playwright, so no generated landing spec. docs/COMPONENT-APPS.md.
    e2eDir: null,
    availability: 'web',
    trust: ['Boards never leave your device', 'Commit-reveal placement', 'No passwords'],
    explainer: [
      'Turn-based Battleships for two players, where the interesting part is not the game — it is the trust model. Your fleet lives on your own device and nowhere else: not with your opponent, not on the cluster, not in the app.',
      'Placement is commit-reveal: you commit to a board up front and reveal it at the end, so neither side can quietly move a ship after seeing where the shots are going. A lobby is one app instance that pairs players, runs every match and keeps the record.',
    ],
    features: [
      { icon: 'EyeOff', title: 'A board your opponent cannot read', body: 'Ships live in your browser’s storage. The contract holds only a hash of them, so there is no copy anywhere to inspect.' },
      { icon: 'LockCheck', title: 'Commit-reveal placement', body: 'You commit to a fleet before play and reveal it after. Every answer you gave is replayed against it, so a lie costs the game.' },
      { icon: 'Target', title: 'Matchmaking without a game server', body: 'The lobby pairs players and runs each match in the same contract, one log ordering every shot.' },
      { icon: 'ArrowUpRight', title: 'Results recorded with the game', body: 'The call that decides a match records its winner, history and stats in the lobby at once.' },
      { icon: 'ExternalLink', title: 'Invite by link', body: 'One link joins the lobby’s organization. Sign in with a passkey: no password, no email.' },
    ],
  },


  'mero-blocks': {
    // Keeps its own sign-in — a sidebar, or the game launcher — so the
    // landing gets an onConnect callback and never mounts the shared popup.
    ownConnect: true,
    // A component app (calimero-sdk, merod local, CalimeroClient): no
    // Playwright, so no generated landing spec. docs/COMPONENT-APPS.md.
    e2eDir: null,
    availability: 'web+desktop',
    playableOffline: true,
    trust: ['No game server', 'Deterministic world', 'Plays offline'],
    explainer: [
      'A Minecraft-style voxel sandbox you can build in with other people, hosted by nobody. The world is not a server you connect to — it is a Calimero context holding a seed plus the diff of every block anyone has edited.',
      'Because the terrain generator is deterministic, the same seed and the same diff produce the same world on every peer, so all that has to replicate is the edits. And if you just want to dig around on your own, it runs with no node at all.',
    ],
    features: [
      { icon: 'CloudX', title: 'No game server', body: 'The world is a seed plus a block-edit diff, in a context you own. Nothing to host, nothing to pay for.' },
      { icon: 'WifiOff', title: 'Plays fully offline', body: 'No node required. The world persists to localStorage and is yours alone until you want company.' },
      { icon: 'Cube3DStacked', title: 'Deterministic terrain', body: 'The same seed builds the same world on every peer, so only the edits need to travel.' },
      { icon: 'Wifi', title: 'See other players', body: 'Presence replicates alongside the edits, so you watch people build in real time.' },
      { icon: 'Monitor', title: 'Runs in a browser', body: 'A Three.js renderer over a pure-TypeScript engine. Nothing to install to start playing.' },
    ],
  },

  merraria: {
    // Keeps its own sign-in — a sidebar, or the game launcher — so the
    // landing gets an onConnect callback and never mounts the shared popup.
    ownConnect: true,
    // A component app: no Playwright, its e2e is `pnpm merod-local e2e merraria`.
    e2eDir: null,
    availability: 'web+desktop',
    playableOffline: true,
    trust: ['No game server', 'Deterministic world', 'Plays offline'],
    explainer: [
      'A Terraria-style mining and building sandbox, seen from the side, shared with other players and hosted by nobody. Like Mero Blocks, the world is a Calimero context: a seed, the diff of every tile anyone has changed, and player presence.',
      'The terrain generator is deterministic, so the seed plus the edits reproduce the same world everywhere and only the edits have to travel. It also runs with no node at all if you want to dig alone.',
    ],
    features: [
      { icon: 'CloudX', title: 'No game server', body: 'The world is a seed plus a tile-edit diff, in a context you own. Nothing to host.' },
      { icon: 'WifiOff', title: 'Plays fully offline', body: 'No node needed. The world persists locally and is yours until you invite anyone.' },
      { icon: 'Cube3DStacked', title: 'Deterministic terrain', body: 'The same seed builds the same world on every peer, so only your changes replicate.' },
      { icon: 'Wifi', title: 'See other players', body: 'Presence rides alongside the tile edits, so you watch people mine in real time.' },
      { icon: 'Monitor', title: 'Runs in a browser', body: 'A Canvas2D renderer over a pure-TypeScript engine. Nothing to install.' },
    ],
  },

  'mero-calendar': {
    // A component app (Calimero 1.0): sign-in is the app's own passkey modal,
    // handed to the landing page as `onConnect`; there is no mero-react popup.
    ownConnect: true,
    e2eDir: 'e2e',
    // This app ships its own light/dark switch; the landing toggle writes the
    // same key so the choice carries through sign-in instead of resetting.
    themeStorageKey: 'mc-theme',
    // Calimero 1.0 is reached from the browser (passkeys); no desktop node hand-off.
    availability: 'web',
    trust: ['Teams you invite', 'Private events stay yours', 'Light and dark'],
    explainer: [
      'A shared calendar for a team that does not want its schedule sitting in someone else’s cloud. A team is a Calimero organization, so the people in it are exactly the people you invited, and its calendars run on attested Calimero nodes.',
      'Shared events are owner-gated: only the person who created an event can change or delete it, and only its owner and the people invited to it can read it. Private events are yours alone: no other member can read them through the app. Booking links let someone with no account book a meeting with you.',
    ],
    features: [
      { icon: 'Grid', title: 'Teams you invite', body: 'A team is an organization; its members are the people you invited, and each team can hold several calendars.' },
      { icon: 'Shield', title: 'Owner-gated shared events', body: 'Only an event’s owner can edit or delete it. Only its owner and invitees can read it.' },
      { icon: 'EyeOff', title: 'Private events', body: 'Events with nobody else in them are yours alone: no other member reads them.' },
      { icon: 'Moon', title: 'Light and dark themes', body: 'With an accessible palette, because a calendar is something people stare at all day.' },
      { icon: 'HeartCheck', title: 'Readable identities', body: 'Display names instead of account ids, so a shared calendar reads like one.' },
    ],
  },

  'mero-chat': {
    e2eDir: 'e2e',
    // A component app (calimero-sdk, merod local, CalimeroClient); it
    // passes its own passkey sign-in to the landing page as `onConnect`.
    ownConnect: true,
    // Its icons live under /icons/; there is no /favicon.svg or /icon-512.png.
    markSrc: '/icons/icon-192x192.png',
    iconSrc: '/icons/icon-512x512.png',
    availability: 'web',
    // Hyperfeed's violet, the middle of the icon's gradient.
    tint: '#8b5cf6',
    trust: ['Channels, threads and DMs', 'No passwords', 'Only members can read it'],
    explainer: [
      'Team chat in the shape you already know — a workspace with public and private channels, threads, reactions and direct messages. The difference is who can read it: every channel is a Calimero app instance that only the members it names can reach, on attested nodes.',
      'Nobody in the middle can read or mine your conversations. Your account is a passkey, a workspace is an organization you own, and an invitation is a link only you can mint.',
    ],
    features: [
      { icon: 'MessageBubble', title: 'Channels and threads', body: 'Public and private channels, with threaded replies so a side conversation never buries the main one.' },
      { icon: 'Lock', title: 'Private by construction', body: 'A private channel reaches only the people added to it. Everyone else is refused before the app runs, and is not even told it exists.' },
      { icon: 'Heart', title: 'Reactions, edits and mentions', body: 'React with any emoji, edit or delete your own messages, and @mention a teammate to get their attention.' },
      { icon: 'CloudUpload', title: 'Files and images', body: 'Attach files and images to any message. They are stored as blobs of the channel itself, readable only by its members.' },
      { icon: 'Zap', title: 'Live', body: 'See who is typing and watch messages arrive as they are sent, every change ordered by the channel’s own log.' },
      { icon: 'ShieldCheck', title: 'Real moderation', body: 'Admin, moderator, member and banned roles, enforced by the channel’s own code on every call — not just hidden in the interface.' },
    ],
    overview: {
      headline: 'Team chat only its members can read.',
      // Recorded from the real app by `pnpm landing:media` in apps/mero-chat/app,
      // against an invented node (e2e/media) — the pages, composer and thread
      // panel are production code. The chapter times match CHAPTERS in
      // e2e/media/record.mjs.
      showcase: {
        heading: 'A launch, planned in one channel',
        sub: 'Recorded from the real app — the composer, the thread panel and the reactions are the ones you get.',
        video: {
          src: '/landing/demo.webm',
          poster: '/landing/demo-poster.jpg',
          chapters: [
            { at: 0, title: 'Open a channel', body: 'The team’s launch channel, with mentions, reactions and a busy thread.' },
            { at: 3, title: 'Send a message', body: 'Type and press Enter. It is written to the channel and reaches everyone in it.' },
            { at: 8, title: 'Reply in a thread', body: 'Open the thread and answer there, so the channel stays readable.' },
            { at: 14, title: 'React', body: 'A thumbs-up says it faster. Reactions arrive live like everything else.' },
            { at: 18, title: 'Direct messages', body: 'Switch to a DM and see Theo typing, live.' },
          ],
        },
      },
      comparison: {
        heading: 'Team chat, without the landlord',
        sub: 'Everything you expect from a team chat. The difference is who holds the conversation.',
        themLabel: 'A typical cloud team chat',
        rows: [
          { label: 'Where messages live', them: 'On the vendor’s servers', us: 'In the channel’s app instance, sealed on attested nodes' },
          { label: 'Who can read them', them: 'The vendor, and whoever it grants access', us: 'Only the members of that channel' },
          { label: 'Adding a teammate', them: 'Another seat on the monthly bill', us: 'An invite. The app is open source and free' },
          { label: 'Message history', them: 'Limited or paywalled on cheaper plans', us: 'All of it, paged as you scroll' },
          { label: 'Signing in', them: 'A password, and a reset link when it leaks', us: 'A passkey on your device' },
        ],
      },
      collaboration: {
        heading: 'How a channel works',
        sub: 'Each channel is its own app instance with its own log. Messages, threads and reactions are applied in one order, so every member sees the same channel.',
        points: [
          { title: 'Every channel is its own instance', body: 'Channels and DMs are separate, so a busy channel never slows a quiet one, and a private channel reaches only its members.' },
          { title: 'Threads are kept apart', body: 'Replies live beside the message they answer, so a long thread never crowds the channel.' },
          { title: 'Typing stays out of history', body: '“Is typing” travels as presence, so it shows live and never ends up in the record.' },
          { title: 'Drafts are yours alone', body: 'An unsent message is kept for you only: no call of anyone else’s reads it.' },
        ],
        roles: [
          { name: 'Admin', can: 'Grants and revokes roles, deletes any message and edits the channel info.' },
          { name: 'Moderator', can: 'Deletes any message and bans disruptive members.' },
          { name: 'Member', can: 'Reads and writes, and edits or deletes their own messages.' },
          { name: 'Banned', can: 'Can no longer post in the channel.' },
        ],
        rolesNote: 'Roles are checked by the channel’s code on every call, not only hidden in the interface — a delete from someone without the right is refused.',
      },
      audiences: {
        heading: 'Made for conversations that are nobody else’s business',
        items: [
          { label: 'Startups & product teams', title: 'Plan the roadmap without handing it to a vendor', body: 'Launch plans, hiring and customer feedback stay with the people in the channel.', uses: ['Private channels', 'Threads', 'File sharing'] },
          { label: 'Communities & DAOs', title: 'A place to talk that the community owns', body: 'No platform that can change the rules, read the members or shut the server down.', uses: ['Invite links', 'Moderator roles', 'Open source'] },
          { label: 'Regulated & public sector', title: 'Real-time chat on infrastructure you control', body: 'For finance, health and government teams whose conversations cannot sit on a third party’s cloud.', uses: ['Attested nodes', 'Roles enforced on every call', 'Passkey sign-in'] },
          { label: 'Friends & families', title: 'Group chat without an advertiser in the room', body: 'Share photos and plans in a space where nobody is mining the conversation.', uses: ['Direct messages', 'Images', 'Reactions'] },
        ],
      },
      openSource: {
        license: 'MIT or Apache-2.0',
        commands: [
          '# fork calimero-network/apps on GitHub, then',
          'git clone https://github.com/<you>/apps',
          'cd apps && pnpm install',
          'pnpm dev:local mero-chat   # merod local + the app on :5173',
        ],
      },
      alwaysOn: true,
      closing: {
        title: 'Start your first workspace',
        body: 'Sign in with a passkey, create a workspace, then invite the people you talk to.',
      },
    },
  },

  'mero-design': {
    displayName: 'Mero Design',
    // A component app (calimero-sdk, merod local, CalimeroClient): no
    // Playwright, so no generated landing spec. docs/COMPONENT-APPS.md.
    e2eDir: null,
    availability: 'web',
    // Passes its own passkey sign-in to the landing page as `onConnect`.
    ownConnect: true,
    trust: ['Live collaboration', 'Infinite canvas', 'No passwords'],
    explainer: [
      'A collaborative design tool in the shape of Figma — an infinite canvas with shapes, text and images that several people can work on at once. The difference is who can read the file: a Calimero app instance shared only with the members of your team.',
      'There is no vendor holding your designs, which means no seat-based access model, and nothing to migrate off if you change your mind.',
    ],
    features: [
      { icon: 'Grid', title: 'Infinite canvas', body: 'Pan and zoom, with multi-select and grouping. Frames and groups ride the same element model.' },
      { icon: 'Cube', title: 'A full shape set', body: 'Rectangles, circles, lines, arrows and freehand paths, with fill, stroke and corner controls.' },
      { icon: 'CloudUpload', title: 'Images and SVGs', body: 'Dropped straight onto the canvas and stored as blobs of the board, not on a CDN.' },
      { icon: 'FileText', title: 'Text with font controls', body: 'Real text elements with family, size and weight, not shapes that happen to look like words.' },
      { icon: 'Download', title: 'Export to PNG or SVG', body: 'Your work leaves in a format anything can open. No lock-in on the way out.' },
      { icon: 'Refresh', title: 'Live collaboration', body: 'See teammates’ cursors, notes and edits the moment they make them, every change ordered by one log.' },
    ],
    overview: {
      // Same line calimero.network uses for design, so the two pages agree.
      headline: 'Your canvas. Your pixels. Your team.',
      // Recorded from the real app (v1) by a Playwright harness the component
      // port removed; the clips stay as they are.
      showcase: {
        heading: 'From a note to a new design, together',
        sub: 'Recorded from the real editor on the bundled Web design starter — nothing staged, nothing mocked up.',
        video: {
          src: '/landing/demo.webm',
          poster: '/landing/demo-poster.jpg',
          chapters: [
            { at: 0, title: 'Open a board', body: 'The board belongs to your team, and Ada is already in it.' },
            { at: 3, title: 'Leave a note', body: 'Drop a sticky note where the feedback belongs.' },
            { at: 9, title: 'Point at it', body: 'Draw an arrow — it docks to the button it is about.' },
            { at: 14, title: 'Ada changes it, live', body: 'Her cursor comes over and the button turns green on your screen. No refresh.' },
            { at: 19, title: 'Present it', body: 'Hit Present. Ada’s change is already in the slide.' },
          ],
        },
      },
      comparison: {
        heading: 'The design tool, without the landlord',
        sub: 'Everything you expect from a collaborative canvas. The difference is who holds the file.',
        themLabel: 'A typical cloud design tool',
        rows: [
          { label: 'Where the file lives', them: 'On the vendor’s servers', us: 'In your team’s app instance on Calimero' },
          { label: 'Who can read it', them: 'The vendor, and whoever it grants access', us: 'Only members of the board’s team' },
          { label: 'Adding a collaborator', them: 'Another seat on the monthly bill', us: 'An invite. The app is open source and free' },
          { label: 'If the vendor goes away', them: 'Your files may go with it', us: 'The app is open source: run it on your own cluster' },
        ],
      },
      collaboration: {
        heading: 'Live collaboration, every change in order',
        sub: 'Everyone on a board sees each other’s cursors and edits as they happen, and two people can change it at the same moment without either losing work.',
        points: [
          { title: 'Every element is its own record', body: 'Two people editing different shapes never queue behind each other.' },
          { title: 'One log orders every write', body: 'Edits land in the order they were made; the last write to one shape wins, and nothing else is touched.' },
          { title: 'Presence stays out of the artwork', body: 'Cursors are their own records, so they can never rewrite a shape.' },
        ],
        roles: [
          { name: 'Owner', can: 'Names the board, grants and revokes roles, and can hand ownership on.' },
          { name: 'Editor', can: 'Draws, moves and edits elements, and comments.' },
          { name: 'Viewer', can: 'Follows the board live without changing it.' },
        ],
        rolesNote: 'Permissions are checked by the board itself, not only hidden in the interface — a rename from a non-owner is refused, wherever it came from.',
      },
      audiences: {
        heading: 'Made for teams whose designs are nobody else’s business',
        items: [
          {
            label: 'Product teams',
            title: 'Design the roadmap without handing it to a vendor',
            body: 'Unreleased screens and flows stay with your team until the day you ship them.',
            uses: ['UI screens', 'Design systems', 'HTML handoff'],
          },
          {
            label: 'Agencies & freelancers',
            title: 'Client work that stays between you and the client',
            body: 'Invite the client straight into the board: no extra seat to pay for, and nothing on a third party’s cloud.',
            uses: ['Client reviews', 'Sticky-note feedback', 'Presenting from the board'],
          },
          {
            label: 'Regulated & public sector',
            title: 'Live collaboration on infrastructure you already control',
            body: 'For finance, health and government work that cannot leave your own servers, without giving up working together in real time.',
            uses: ['Self-hosted clusters', 'Owner, editor and viewer roles', 'Passkey sign-in'],
          },
          {
            label: 'Open-source communities',
            title: 'A design space the community owns',
            body: 'No seats and no vendor terms that can change under you. If the tool is missing something, fork it and add it.',
            uses: ['Free for everyone', 'MIT licensed', 'Fork and customise'],
          },
        ],
      },
      openSource: {
        license: 'MIT',
        // `pnpm dev:local` is the whole stack: merod local, the contract, the app.
        commands: [
          '# fork calimero-network/apps on GitHub, then',
          'git clone https://github.com/<you>/apps',
          'cd apps',
          'pnpm install',
          'pnpm dev:local mero-design   # merod local + the app on :5173',
        ],
      },
      alwaysOn: true,
      closing: {
        title: 'Start your first board',
        body: 'Sign in with a passkey, create a team, then invite the people you design with.',
      },
    },
  },

  'mero-docs': {
    markSrc: '/icons/icon.svg',
    // A component app (calimero-sdk, merod local, CalimeroClient): no
    // Playwright, so no generated landing spec. docs/COMPONENT-APPS.md.
    e2eDir: null,
    availability: 'web',
    // Passes its own passkey sign-in to the landing page as `onConnect`.
    ownConnect: true,
    trust: ['Folders have their own members', 'Rich-text editing', 'No passwords'],
    explainer: [
      'A document workspace: folders, rich-text documents, and the tags you need to find them again six months later. Each folder keeps its own documents, separate from the rest of the workspace.',
      'That structure is the point. A folder\u2019s documents are an app instance only that folder\u2019s members reach, so sharing one project does not hand over the whole workspace.',
    ],
    features: [
      { icon: 'Folder', title: 'Folders have their own members', body: 'Each folder\u2019s documents live separately, so access is per folder rather than all-or-nothing.' },
      { icon: 'FileText', title: 'Rich-text documents', body: 'A real editor with formatting, headings and lists, shared as you type.' },
      { icon: 'Table', title: 'Tags and archive', body: 'Organise by tag and retire what is finished without deleting anything.' },
      { icon: 'Shield', title: 'You control the workspace', body: 'You decide who is a member. Membership is how access works.' },
      { icon: 'Eye', title: 'Per-folder visibility', body: 'Decide what is shared and what stays yours, folder by folder.' },
    ],
  },

  'mero-updates': {
    // A component app (Calimero 1.0): sign-in is the app's own passkey dialog,
    // handed to the landing page as `onConnect`; there is no mero-react popup.
    ownConnect: true,
    e2eDir: 'tests',
    // Same light/dark key as the app shell (src/theme.ts), so the landing
    // choice carries through sign-in.
    themeStorageKey: 'mero-updates:theme',
    // Calimero 1.0 is reached from the browser (passkeys); no desktop node hand-off.
    availability: 'web',
    trust: ['Investors are the membership', 'Drafts stay yours until you publish', 'No send list to leak'],
    explainer: [
      'Investor updates the way Visible, Cabal and Paperstreet do them — categories, KPIs, asks — but the update is not emailed from a SaaS database. It lives in an app the company and its investors share, on attested Calimero nodes.',
      'And it is two-way by design: investors react, reply, offer help on an ask in one click and ask the team questions of their own. The team sees who read what, accepts offers, and thanks contributors in the next update.',
    ],
    features: [
      { icon: 'FileText', title: 'Updates with structure', body: 'Templates, categories, TL;DR, KPI tiles with the change since last time, and asks — never retype last month’s numbers.' },
      { icon: 'MessageCircle', title: 'Two-way by default', body: 'Reactions, threaded replies, investor questions, and “I can help” on every ask.' },
      { icon: 'LineChart', title: 'KPIs and engagement', body: 'Every metric as a trend, and a per-investor read list for the follow-ups that matter.' },
      { icon: 'Shield', title: 'Your investors, not a vendor’s', body: 'The audience is the membership of your company’s organization. There is no platform holding your cap table’s inbox.' },
    ],
  },
  'mero-forum': {
    // A component app (calimero-sdk, merod local, CalimeroClient): no
    // Playwright, so no generated landing spec. docs/COMPONENT-APPS.md.
    e2eDir: null,
    availability: 'web',
    // Passes its own passkey sign-in to the landing page as `onConnect`.
    ownConnect: true,
    trust: ['Invite-only threads', 'No feed ranking', 'No passwords'],
    explainer: [
      'A discussion forum for a group that wants threads without a platform. Posts, comments and votes live in a Calimero app instance shared by the members of its space, and nobody else can read them.',
      'There is no operator to rank your feed, sell against it, or change the rules \u2014 the members of the space are the whole audience. It is the shape a mailing list would have if it were designed now.',
    ],
    features: [
      { icon: 'MessageCircle', title: 'Threads and comments', body: 'Post, reply, vote and follow a conversation, every change ordered by one log.' },
      { icon: 'Shield', title: 'Members are the space', body: 'Invite-only by construction. There is no public firehose and no lurking stranger.' },
      { icon: 'CloudX', title: 'No platform in the middle', body: 'Nothing ranks your feed, nothing advertises against it, and your account is a passkey.' },
      { icon: 'Refresh', title: 'Real-time', body: 'New posts and replies appear as they are written, without a refresh button.' },
    ],
  },


  'mero-crm': {
    displayName: 'Mero CRM',
    // A component app (Calimero 1.0): sign-in is the app's own passkey modal,
    // handed to the landing page as `onConnect`; there is no mero-react popup.
    ownConnect: true,
    e2eDir: 'e2e',
    // Same light/dark key as the app shell (src/theme.ts), so the landing
    // choice carries through sign-in.
    themeStorageKey: 'mero-crm:theme',
    // Calimero 1.0 is reached from the browser (passkeys); no desktop node hand-off.
    availability: 'web',
    trust: ['Private to your team', 'Built-in deal assistant', 'No per-seat vendor'],
    explainer: [
      'A sales CRM with only the parts that close deals: a visual pipeline, deals with a value and a next step, the people behind them, and a to-do list that puts overdue follow-ups first. Everything a tool like Pipedrive is used for day to day, without the forty menus around it.',
      'The pipeline lives in a workspace your team owns, held on attested Calimero nodes. Your customer list is the most sensitive thing a sales team owns, and here there is no vendor reading a copy of it.',
    ],
    features: [
      { icon: 'Target', title: 'Visual pipeline', body: 'Drag deals between stages, or onto Won and Lost. Every column shows its count, value and weighted forecast.' },
      { icon: 'Zap', title: 'Deal assistant', body: 'A health score for every deal, the next best step in one click, a follow-up email draft, and a ready prompt for your AI.' },
      { icon: 'Clock', title: 'Never miss a follow-up', body: 'Calls, meetings, tasks and deadlines, grouped by overdue, today and upcoming. Idle deals are flagged as rotting.' },
      { icon: 'Refresh', title: 'Automations', body: 'When a deal enters a stage, the follow-up is scheduled for its owner automatically.' },
      { icon: 'BarChart', title: 'Insights', body: 'Open and weighted pipeline, win rate, sales cycle, forecast by close month, and why deals are lost.' },
      { icon: 'Shield', title: 'Your customers stay yours', body: 'The pipeline is held on attested nodes for your workspace alone. There is no vendor database to mine or to price you out of.' },
    ],
  },

  'mero-forms': {
    displayName: 'Mero Forms',
    // A component app (Calimero 1.0): sign-in is the app's own passkey modal,
    // handed to the landing page as `onConnect`; there is no mero-react popup.
    ownConnect: true,
    e2eDir: 'e2e',
    // Same light/dark key as the app shell (src/ui.tsx), so the landing
    // choice carries through sign-in.
    themeStorageKey: 'mero-forms:theme',
    // Calimero 1.0 is reached from the browser (passkeys); no desktop node hand-off.
    availability: 'web',
    overview: {
      headline: 'Forms whose answers stay with your team.',
      comparison: {
        heading: 'A form builder, without the form vendor',
        sub: 'The builder, the questions and the response table you expect. The difference is who holds the answers.',
        themLabel: 'A typical online form service',
        rows: [
          { label: 'Where responses live', them: 'In the vendor’s database', us: 'In your workspace on attested Calimero nodes, read only by your team' },
          { label: 'Who can read them', them: 'Your team, and the vendor', us: 'Your team. A website key can add a response and read nothing' },
          { label: 'Checking answers', them: 'In the form page, if at all', us: 'In the contract, against every question, whoever sends it' },
          { label: 'Your website’s form', them: 'An embed or a third-party script', us: 'Your own backend, answering with a key issued from the app' },
          { label: 'Following up', them: 'An integration, or a copy and paste', us: 'Send to Mero CRM as a contact and a deal, in one click' },
        ],
      },
      closing: {
        title: 'Build your first form',
        body: 'Sign in with a passkey, start a workspace, then start from a template.',
      },
    },
    trust: ['No form vendor', 'Answers checked by the contract', 'Hands off to Mero CRM'],
    explainer: [
      'A form builder for a team: short answer, paragraph, email, phone, number, website, date, multiple choice and checkboxes, each required or not, with help text. Responses come in from your website or are entered by hand, and read back as a summary, a table and one response at a time, with a CSV export.',
      'A workspace of forms is a Calimero app in your organization, and only its team reads the responses. A website answers through a key that is bound to one form and can do nothing else, and any response worth following up goes on to Mero CRM as a contact and a deal.',
    ],
    features: [
      { icon: 'FileCheck', title: 'Nine kinds of question', body: 'Short answer to checkboxes, required or optional, with help text, reordered and duplicated in a builder that reads like the form it makes.' },
      { icon: 'LockCheck', title: 'Every answer checked', body: 'The contract checks each answer against its question: an email is an email, a choice is one of the options. A tampered website fails loudly instead of storing junk.' },
      { icon: 'ExternalLink', title: 'A link, or your website', body: 'Share a public link anyone can answer without signing in, or give your site’s backend a form key. Either can add responses to its one form and nothing else.' },
      { icon: 'BarChart', title: 'Responses at a glance', body: 'A summary of every choice question, a searchable table, the full response in a panel, and a CSV with one column per question.' },
      { icon: 'ArrowUpRight', title: 'Straight into Mero CRM', body: 'Map which question is the name, email and company once. Each response becomes a contact and a deal with every answer in a note.' },
      { icon: 'Shield', title: 'Kept exactly as sent', body: 'A response stores every question as it was when it was answered, so editing the form never rewrites what people told you.' },
    ],
    faq: [
      {
        q: 'Can my website read the responses?',
        a: 'No. A form key is an API key bound to one form: it can add a response to that form and read its questions, nothing else. Only the team can read responses.',
      },
      {
        q: 'What happens to old responses when I change a question?',
        a: 'Nothing. Each response keeps every question’s label and kind as they were when it was answered, and a question you removed still shows on the responses that answered it.',
      },
      {
        q: 'Do I need Mero CRM?',
        a: 'No. Forms works on its own, with a summary, a table and a CSV export. Linking a form to a Mero CRM pipeline only adds the one-click hand-off.',
      },
      {
        q: 'Can I take a response by hand?',
        a: 'Yes. Preview is the form as a respondent sees it, and submitting it there stores a response like any other, with where it came from.',
      },
    ],
  },

  'mero-issue-tracker': {
    // A component app (Calimero 1.0): sign-in is the app's own passkey modal,
    // handed to the landing page as `onConnect`; there is no mero-react popup.
    ownConnect: true,
    e2eDir: 'e2e',
    // Same light/dark key as the app shell (src/theme.ts), so the landing
    // choice carries through sign-in instead of resetting.
    themeStorageKey: 'mero-issue-tracker:theme',
    // Calimero 1.0 is reached from the browser (passkeys); no desktop node hand-off.
    availability: 'web',
    trust: ['Structured issues', 'Copy fix prompt', 'Private to your team'],
    explainer: [
      'A real-time issue board for a small engineering team. Issues are structured around what actually makes a bug actionable — a summary, who it affects, how to reproduce it, and what "fixed" has to satisfy — rather than a free-text box and a pile of labels.',
      'Any issue copies out as a prompt for an AI coding agent, with its full context, so the agent can hand you back a fix. The board is private to your workspace, held on attested Calimero nodes, not a tenant in someone else’s SaaS.',
    ],
    features: [
      { icon: 'FileCheck', title: 'Structured issues', body: 'Summary, impact, reproduction steps and resolution criteria — the four things that make a bug fixable.' },
      { icon: 'Refresh', title: 'Real-time board', body: 'Triage together. Status moves and comments reach every member’s screen as they happen.' },
      { icon: 'Zap', title: 'Copy fix prompt', body: 'Render any issue as a prompt for a coding agent, with its context attached, in one click.' },
      { icon: 'Shield', title: 'Private to your team', body: 'A workspace you own, on attested nodes, not a product that reserves the right to read it.' },
    ],
  },


  'mero-board': {
    displayName: 'Mero Board',
    // A component app (Calimero 1.0): sign-in is the app's own passkey modal,
    // handed to the landing page as `onConnect`; there is no mero-react popup.
    ownConnect: true,
    e2eDir: 'e2e',
    // Same light/dark key as the app shell (src/theme.ts), so the landing
    // choice carries through sign-in instead of resetting.
    themeStorageKey: 'mero-board:theme',
    // Calimero 1.0 is reached from the browser (passkeys); no desktop node hand-off.
    availability: 'web',
    overview: {
      headline: 'Kanban boards your team holds. No vendor in the middle.',
      comparison: {
        heading: 'A kanban board, without the landlord',
        sub: 'Folders, boards, lists and cards you drag between them. The difference is where the board lives, and who can read it.',
        themLabel: 'A typical hosted kanban tool',
        rows: [
          { label: 'Where the board lives', them: 'In the vendor’s database', us: 'In an app your workspace owns, on attested Calimero nodes' },
          { label: 'Who can read it', them: 'The vendor, and whoever it grants access', us: 'Only the members of the folder' },
          { label: 'Adding a teammate', them: 'Another seat on the monthly bill', us: 'An invite. The app is open source and free' },
          { label: 'Letting an agent help', them: 'A paid integration, if there is one', us: 'An MCP server with your own API key' },
        ],
      },
      closing: {
        title: 'Set up a board',
        body: 'Sign in with a passkey, create a workspace and a folder, then invite your team.',
      },
    },
    trust: ['Boards you drag together', 'MCP server included', 'Private to your team'],
    explainer: [
      'A kanban board for any team. A workspace holds folders, a folder holds boards, a board holds the lists you define, and a list holds cards you drag between them. Each folder is an app your workspace owns on attested Calimero nodes, so the board is a thing the team has, not a tenant in somebody else’s database.',
      'It also ships an MCP server, so an AI agent can file a card, move it along and tick its checklist for you, with an API key acting for your account.',
    ],
    features: [
      { icon: 'Refresh', title: 'Real-time board', body: 'Drag a card and it moves on every member’s screen as it happens. Moves are ordered, so the later one holds.' },
      { icon: 'Package', title: 'Lists you define', body: 'Todo, doing, done, or whatever your team works in. Add, rename and reorder columns as the work changes.' },
      { icon: 'FileCheck', title: 'Checklists and due dates', body: 'A card carries a description, an assignee, a due date, labels, a checklist and a comment thread.' },
      { icon: 'Zap', title: 'MCP server', body: 'Hand the board to an AI agent over Model Context Protocol, so it can file and move cards for you.' },
      { icon: 'Shield', title: 'Private to your team', body: 'A workspace you own, on attested nodes, not a product that reserves the right to read it.' },
    ],
  },


  'mero-pixart': {
    displayName: 'Mero PixArt',
    // A component app (Calimero 1.0): sign-in is the app's own passkey modal,
    // handed to the landing page as `onConnect`; there is no mero-react popup.
    ownConnect: true,
    e2eDir: 'e2e',
    // Calimero 1.0 is reached from the browser (passkeys); no desktop node hand-off.
    availability: 'web',
    trust: ['Non-destructive edits', 'Real layer folders', 'Only your team reaches it'],
    explainer: [
      'A collaborative raster image editor with the depth of a desktop tool — layer folders, masks, blend modes, curves and a corner-pin warp — that several people can work in at the same time.',
      'Adjustments are non-destructive and applied live, so you can reconsider an exposure change a week later. The project, including every uploaded image, lives on attested Calimero nodes that only your team reaches, rather than in a cloud editor’s bucket.',
    ],
    features: [
      { icon: 'Cube3DLayers', title: 'Layers and folders', body: 'Raster, text and fill layers inside real collapsible folders, not a flat list pretending to nest.' },
      { icon: 'Zap', title: 'Non-destructive adjustments', body: 'Brightness, contrast, saturation, hue, exposure, blur and invert, applied live and always reversible.' },
      { icon: 'LineChart', title: 'Curves', body: 'A per-channel RGB spline editor applied through a lookup table, the way a real editor does it.' },
      { icon: 'Eye', title: 'Blend modes and masks', body: 'All sixteen blend modes, per-layer opacity, and paintable masks to hide or reveal.' },
      { icon: 'Cube3D', title: 'Free transform', body: 'Move, scale, rotate, shear, mirror, and a corner-pin warp for perspective.' },
      { icon: 'Circle', title: 'Paint tools', body: 'Brush, eraser, bucket fill and eyedropper, each re-rendering the layer to a new blob.' },
    ],
    overview: {
      headline: 'Your images. Your layers. Your nodes.',
      // Recorded from the real editor (v1) against a mocked node. The chapter
      // times match the recording.
      showcase: {
        heading: 'A launch poster, edited in layers',
        sub: 'Recorded from the real editor on the bundled Aurora Edition project: 23 layers in six folders, all drawn by the app’s own compositor.',
        video: {
          src: '/landing/demo.webm',
          poster: '/landing/demo-poster.jpg',
          chapters: [
            { at: 0, title: 'Open a project', body: 'A finished poster on your node, in folders, with Ada from your team already in it.' },
            { at: 3.5, title: 'Adjust, non-destructively', body: 'Swing the backdrop’s hue and saturation. They are stored as settings, so the pixels underneath never change.' },
            { at: 8.5, title: 'Change a blend mode', body: 'Set the brightest ribbon to Multiply and it sinks into the night sky, then back to Screen.' },
            { at: 12, title: 'Hide a whole folder', body: 'One eye hides the product card and everything in it. Nothing is deleted.' },
            { at: 15.5, title: 'Paint on a new layer', body: 'Add a raster layer and draw a stroke. It lands on that layer alone.' },
          ],
        },
      },
      comparison: {
        heading: 'An image editor, without the landlord',
        sub: 'Layers, masks, blend modes and curves, the way a desktop editor does them. The difference is where the file lives.',
        themLabel: 'A typical cloud image editor',
        rows: [
          { label: 'Where the file lives', them: 'On the vendor’s servers', us: 'On attested Calimero nodes, sealed' },
          { label: 'Your uploaded images', them: 'In the vendor’s storage bucket', us: 'Blobs of the document, on the same nodes' },
          { label: 'Who can open it', them: 'The vendor, and whoever it grants access', us: 'Only the people in your team' },
          { label: 'Adding a collaborator', them: 'Another seat on the monthly bill', us: 'An invite. The app is open source and free' },
          { label: 'Getting your work out', them: 'Often a proprietary format', us: 'Export PNG, JPEG or SVG whenever you want' },
        ],
      },
      collaboration: {
        heading: 'Several people, one image, at the same time',
        sub: 'Everyone in a project sees each other’s cursors and changes, and two people can work on it at once without either losing work, because of how a document is stored.',
        points: [
          { title: 'Every layer is its own record', body: 'Two people working on different layers never queue behind each other.' },
          { title: 'Pixels, mask, transform and adjustments are separate', body: 'One person paints on a layer while another moves it or tunes its curves, and both changes land.' },
          { title: 'Adjustments are settings, not pixels', body: 'They are applied when the image is drawn, so undoing a change never needs the original back from anyone.' },
          { title: 'Presence stays out of the file', body: 'Cursors travel separately from the document, so they can never touch the artwork.' },
        ],
        roles: [
          { name: 'Owner', can: 'Names the document, sets its size and background, grants and revokes the editor role, and can hand ownership on.' },
          { name: 'Editor', can: 'Adds, paints, transforms, adjusts and deletes layers.' },
          { name: 'Viewer', can: 'Watches the image change without being able to change it.' },
        ],
        rolesNote: 'The contract checks these, not just the interface: a layer change from a viewer, or a rename from a non-owner, is refused. The team’s owner and admins can always edit.',
      },
      audiences: {
        heading: 'Made for images that are nobody else’s business',
        items: [
          {
            label: 'Design & marketing teams',
            title: 'Campaign artwork that stays off a vendor’s cloud until launch day',
            body: 'Posters, ads and social assets built in layers and folders by the whole team, reachable by nobody else.',
            uses: ['Layer folders', 'Blend modes', 'PNG and JPEG export'],
          },
          {
            label: 'Photographers & retouchers',
            title: 'Non-destructive edits you can revisit a week later',
            body: 'Curves, exposure and masks are stored as settings, so a client’s change of mind is a slider, not a redo.',
            uses: ['Curves', 'Paintable masks', 'Adjustments'],
          },
          {
            label: 'Agencies & freelancers',
            title: 'Client work shared with the client, and nobody else',
            body: 'Invite the client as a viewer to watch the image take shape, or as an editor to work on it with you.',
            uses: ['Owner, editor and viewer roles', 'Live cursors', 'Invite links'],
          },
          {
            label: 'Open-source communities',
            title: 'An image editor the community owns',
            body: 'No seats and no terms that can change under you. If a tool is missing, fork it and add it.',
            uses: ['Free for everyone', 'MIT or Apache-2.0', 'Fork and customise'],
          },
        ],
      },
      openSource: {
        // logic/Cargo.toml's licence. `pnpm dev:local` starts merod local,
        // deploys the contract and serves the app on :5173.
        license: 'MIT or Apache-2.0',
        commands: [
          '# fork calimero-network/apps on GitHub, then',
          'git clone https://github.com/<you>/apps',
          'cd apps && pnpm install',
          'pnpm dev:local mero-pixart   # merod local + app on :5173',
        ],
      },
      alwaysOn: true,
      closing: {
        title: 'Start your first image',
        body: 'Sign in with a passkey, create a team, then invite the people you make things with.',
      },
    },
  },

  'mero-sheets': {
    displayName: 'Mero Sheets',
    // A component app (calimero-sdk, merod local, CalimeroClient): no
    // Playwright, so no generated landing spec. docs/COMPONENT-APPS.md.
    e2eDir: null,
    // Passes its own passkey sign-in to the landing page as `onConnect`.
    ownConnect: true,
    // This app ships its own light/dark switch; the landing toggle writes the
    // same key so the choice carries through sign-in instead of resetting.
    // The app's own key: it reads the old `app:theme` only while this is unset.
    themeStorageKey: 'mero-sheets:theme',
    availability: 'web',
    trust: ['Live collaboration', 'Formulas recompute for everyone', 'No passwords'],
    explainer: [
      'A collaborative spreadsheet where you can see everyone’s cursor and nobody can see your data except the people you invited. The workbook is a Calimero app instance only the members of your workspace can open.',
      'Formulas are stored raw and re-evaluated for every peer whenever a cell they reference changes, so nobody is looking at a stale total — which is the failure that makes shared spreadsheets untrustworthy in the first place.',
    ],
    features: [
      { icon: 'Lock', title: 'Truly private sheets', body: 'Only the people in your workspace can open it, and your account is a passkey.' },
      { icon: 'Zap', title: 'Live collaboration', body: 'Every collaborator’s cursor in their own colour, and their edits on your screen as they make them.' },
      { icon: 'BarChart', title: 'Formulas that always compute', body: '94 functions, from SUMIFS and XLOOKUP to TEXT and EOMONTH, re-evaluated per peer whenever a referenced cell changes.' },
      { icon: 'Table', title: 'Multiple sheet tabs', body: 'Split a workbook the way you would expect, with tabs that sync like everything else.' },
      { icon: 'FileText', title: 'Formula autocomplete', body: 'With a built-in function reference, so you do not have to remember the argument order.' },
      { icon: 'Download', title: 'Download your data', body: 'Export whenever you want. Nothing here is designed to keep your numbers hostage.' },
    ],
    overview: {
      headline: 'The spreadsheet your team actually owns.',
      // Recorded from the v1 app on a real node (the Playwright capture that
      // made it went with the move to Calimero 1.0).
      showcase: {
        heading: 'A budget, filled in together',
        sub: 'Recorded from the real app, running on a real node — the totals are the app’s own formula engine at work.',
        video: {
          src: '/landing/demo.webm',
          poster: '/landing/demo-poster.jpg',
          chapters: [
            { at: 0, title: 'Open a workbook', body: 'A Q3 budget in your workspace, with Ada from your team already in it.' },
            { at: 3, title: 'Type a number', body: 'Fill in a cell and every total that reads it recomputes.' },
            { at: 8, title: 'Write a formula', body: 'Start typing =AV and autocomplete offers AVERAGE, with its arguments.' },
            { at: 14.5, title: 'Ada edits, live', body: 'Her cursor walks up to Wages, her number lands, and the totals update on your screen.' },
          ],
        },
      },
      comparison: {
        heading: 'A spreadsheet, without the landlord',
        sub: 'Everything you expect from a shared spreadsheet. The difference is who holds the numbers.',
        themLabel: 'A typical cloud spreadsheet',
        rows: [
          { label: 'Where the sheet lives', them: 'On the vendor’s servers', us: 'In an app instance only your workspace can open' },
          { label: 'Who can read it', them: 'The vendor, and whoever it grants access', us: 'Only members of the workbook’s namespace' },
          { label: 'Adding a collaborator', them: 'Another seat on the monthly bill', us: 'An invite. The app is open source and free' },
          { label: 'Formulas', them: 'Computed on their servers', us: 'Stored raw and recomputed on every peer, so nobody sees a stale total' },
          { label: 'If the vendor goes away', them: 'Your data may go with it', us: 'You can download every workbook, any time, as CSV or XLSX' },
        ],
      },
      collaboration: {
        heading: 'Live collaboration, cell by cell',
        sub: 'Everyone in a workbook sees each other’s cursors and edits as they happen, and two people can work in it at the same moment without either losing work — because of how a sheet is stored.',
        points: [
          { title: 'Every cell is its own record', body: 'Two people typing in different cells never queue behind each other.' },
          { title: 'Value, formula and format are separate', body: 'Formatting a cell never fights with someone typing in it.' },
          { title: 'Formulas recompute on every peer', body: 'Change a number and every total that reads it updates on everyone’s screen, from the raw formula.' },
          { title: 'Cursors in colour', body: 'See who is where, in their own colour. Presence is kept out of the data.' },
        ],
      },
      audiences: {
        heading: 'Made for numbers that are nobody else’s business',
        items: [
          {
            label: 'Finance & operations',
            title: 'Budgets and forecasts only your team can open',
            body: 'Plan the quarter together, live, without the figures sitting on a third party’s servers.',
            uses: ['Budgets', 'Forecasts', 'CSV export'],
          },
          {
            label: 'Founders & small teams',
            title: 'Metrics and cap tables, shared only with who you choose',
            body: 'Invite a co-founder, an accountant or an investor into one workbook, and nobody else.',
            uses: ['KPI trackers', 'Cap tables', 'Multiple sheet tabs'],
          },
          {
            label: 'Research & classrooms',
            title: 'Collect data together, in the same sheet, at the same time',
            body: 'Everyone types into their own rows while the totals update for the whole group.',
            uses: ['Shared data entry', 'Live cursors', 'SUM, AVERAGE, COUNT'],
          },
          {
            label: 'Regulated & public sector',
            title: 'Live collaboration on infrastructure you already control',
            body: 'For finance, health and government data that cannot leave your own servers, without giving up working together in real time.',
            uses: ['Invite-only workspaces', 'Passkey accounts', 'No ad-funded cloud'],
          },
        ],
      },
      openSource: {
        // The licence logic/Cargo.toml declares. A component app: the
        // contract builds with core's meroctl (scripts/component-build.sh), and `pnpm dev:local`
        // runs merod local, the contract and the app on :5173.
        license: 'MIT or Apache-2.0',
        commands: [
          '# fork calimero-network/apps on GitHub, then',
          'git clone https://github.com/<you>/apps',
          'cd apps && pnpm install',
          'cargo test --manifest-path apps/mero-sheets/logic/Cargo.toml',
          'pnpm dev:local mero-sheets   # app on :5173',
        ],
      },
      alwaysOn: true,
      closing: {
        title: 'Start your first workbook',
        body: 'Sign in with a passkey, create a workbook, then invite the people you work with.',
      },
    },
  },

  'mero-sign': {
    // A component app (calimero-sdk, merod local, CalimeroClient): no
    // Playwright, so no generated landing spec. docs/COMPONENT-APPS.md.
    // Passes its own passkey sign-in to the landing page as `onConnect`.
    ownConnect: true,
    displayName: 'Mero Sign',
    e2eDir: null,
    // Same light/dark key as the app shell (src/theme.ts), so the landing
    // choice carries through sign-in.
    themeStorageKey: 'mero-sign:theme',
    availability: 'web',
    trust: ['No signing service', 'Roles per signatory', 'No passwords'],
    explainer: [
      'Upload a PDF, collect signatures from the people you invite, and keep every signed version — with no e-signature company in the middle holding your contracts and charging per envelope.',
      'An agreement is a Calimero app instance in your workspace, and you administer it. Signatories sign in the roles you assigned them, and your own signature library is a private instance only you can open.',
    ],
    features: [
      { icon: 'FileCheck', title: 'Agreements you administer', body: 'Create one and you are its admin. Membership and roles are yours to set.' },
      { icon: 'ShieldCheck', title: 'Role-based signing', body: 'Each signatory signs in the role you assigned, so the document knows who still owes a signature.' },
      { icon: 'LockBox', title: 'A private signature library', body: 'Your signatures live in an instance only you can open, not in a vendor’s account.' },
      { icon: 'ExternalLink', title: 'Invitations to a workspace', body: 'One link, approved with your passkey, covers the workspace and every agreement in it.' },
      { icon: 'GlobeCheck', title: 'Every version kept', body: 'Each signature records the version it signed and the one it produced, and the document’s hash is checked when it opens.' },
    ],
  },

  'mero-stream': {
    // A component app (calimero-sdk, merod local, CalimeroClient): no
    // Playwright, so no generated landing spec. docs/COMPONENT-APPS.md.
    e2eDir: null,
    availability: 'web',
    experimental: true,
    trust: ['Measured, not promised', 'Deterministic codec', 'Web only'],
    explainer: [
      'An honest experiment rather than a finished product: how far can the Calimero network carry live video? Mero Stream exists to find the ceiling and report it, and the number it produces is the point.',
      'There are three paths. One runs a deliberately simple integer-only codec inside the app component itself; one stores browser-encoded H.264 in the app\u2019s log; the call carries it over the node\u2019s ephemeral presence channel and stores nothing. Comparing them is what makes the limit legible.',
    ],
    features: [
      { icon: 'ArrowsUpDown', title: 'Three transports', body: 'A deterministic codec inside the app component, or browser WebCodecs H.264 through the app\u2019s log or its presence channel.' },
      { icon: 'BarChart', title: 'Measured, not promised', body: 'Built to find the real capacity ceiling and report it, rather than to claim one.' },
      { icon: 'CheckSquare', title: 'Deterministic by construction', body: 'Integer-only, with no float, no SIMD and no threads, so every peer decodes identically.' },
      { icon: 'Trash', title: 'Keys are never reused', body: 'Fragment and chunk sequences are monotone, so a pruned frame cannot be confused with a gap.' },
    ],
    faq: [
      {
        q: 'Is this production-ready?',
        a: 'No, and it does not claim to be. Mero Stream is a capacity probe: it exists to measure how much live media a Calimero app can carry. Treat its numbers as findings, not guarantees.',
      },
      {
        q: 'Why web only?',
        a: 'It needs a browser with WebCodecs and a camera, and signs in with a passkey on the cluster that serves it. The native iOS and Android apps follow in their own release.',
      },
    ],
  },

};

/**
 * The `/docs` and `/preview` copy is long enough to be its own file, but it is
 * still one entry per app: merged in here so `generate.mjs` reads a single
 * table and a missing entry is a loud failure rather than a page that renders
 * with no documentation on it.
 */
for (const [app, entry] of Object.entries(APPS)) {
  const extra = DOCS[app];
  if (!extra) throw new Error(`landing: no docs.config.mjs entry for ${app}`);
  Object.assign(entry, extra);
}
