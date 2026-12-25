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
 * `displayName` is the exception, for an app whose name on its page differs
 * from the one in its metadata. It is a presentation choice: package ids,
 * slugs, generated client classes (`MeroPassClient`) and log prefixes are
 * identifiers, not the product name, and keep their spelling.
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
    ownConnect: true,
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
    ownConnect: true,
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
    ownConnect: true,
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
            uses: ['Free for everyone', 'Apache-2.0', 'Fork and customise'],
          },
        ],
      },
      openSource: {
        // logic/Cargo.toml's licence. `pnpm dev:local` starts merod local,
        // deploys the contract and serves the app on :5173.
        license: 'Apache-2.0',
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



  'mero-stream': {
    ownConnect: true,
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

  'mero-support': {
    displayName: 'Calimero Support',
    // A component app (Calimero 1.0): sign-in is the app's own passkey modal,
    // handed to the landing page as `onConnect`; there is no mero-react popup.
    ownConnect: true,
    // No Playwright: the console's suite is vitest, and the devserver is driven by hand.
    e2eDir: null,
    // Same light/dark key as the console (src/theme.ts), so the landing
    // choice carries through sign-in.
    themeStorageKey: 'mero-support:theme',
    // Calimero 1.0 is reached from the browser (passkeys); no desktop node hand-off.
    availability: 'web',
    trust: ['No helpdesk vendor reads your tickets', 'Live chat, tickets and help center', 'Per desk, not per seat'],
    explainer: [
      'A customer support desk with what a support team uses every day: an inbox of live chats and tickets with assignment, status, priority and tags, internal notes, saved replies, a knowledge base that suggests answers, first-response targets, business hours and satisfaction ratings. Customers reach it through a chat widget on your website.',
      'Each desk is an app in your organization, held on attested Calimero nodes. Your customers’ conversations are what a helpdesk vendor would otherwise keep a copy of; here nobody outside your team can read them, and the widget only ever shows a visitor their own conversations.',
    ],
    features: [
      { icon: 'MessageCircle', title: 'Live chat and tickets', body: 'A widget for your website that chats in real time, with typing on both sides, files and a help center. Tickets from phone or email land in the same inbox.' },
      { icon: 'Target', title: 'An inbox that routes itself', body: 'New chats go round robin to the agents who are available. Views for open, pending, yours and unassigned, with live counts, presence and collision warnings.' },
      { icon: 'FileText', title: 'Answers that write themselves', body: 'Published articles are suggested to customers while they type, and to agents next to every conversation: use one as a draft or send the link.' },
      { icon: 'Clock', title: 'Targets and hours', body: 'First-response targets per priority, with what is due and what is late flagged in the inbox. Business hours and an away message for the widget.' },
      { icon: 'BarChart', title: 'Reports', body: 'Open and solved, median first reply and resolution, SLA breaches, satisfaction and load per agent, computed by the desk over its own data.' },
      { icon: 'ShieldCheck', title: 'Private by construction', body: 'Conversations stay inside attested nodes for your organization. Identity verification marks signed-in customers, and files reach customers only if you switch it on.' },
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
