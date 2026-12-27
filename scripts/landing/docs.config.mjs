/**
 * The `/docs` page for each app, and the captions for `/preview`.
 *
 * Split out of `apps.config.mjs` only for length — `apps.config.mjs` merges this
 * in, so there is still one entry per app and one generator reading it.
 *
 * ── How this was written, because it matters for keeping it true ──────────
 * Every `concepts` row and every storage claim below was read off the app's own
 * `#[app::state]` struct and its `#[app::logic]` methods, not off a README and
 * not from memory. Where a doc says "stored in a map keyed by …", that map is
 * in the contract. That is the part most likely to rot, so when a contract
 * changes, this is the file that changes with it.
 *
 * The three things a per-app doc can say that the platform docs cannot:
 *   1. what Calimero's nouns MEAN here — a namespace is a vault, a board, a
 *      world, a match. This is the single hardest thing for a newcomer.
 *   2. what this app actually writes down, and what it deliberately does not.
 *   3. what to do when the screen disagrees with the other person's screen.
 */

/** Shared by every app: the answer is the same and it should read the same. */
const OFFLINE = {
  id: 'offline',
  heading: 'Offline, and what happens when you reconnect',
  paragraphs: [
    'Your node holds the whole state, so the app keeps working with no network — every change is written locally and queued.',
    'When your node reaches a peer again, the two exchange changes and merge them. Merging is CRDT-based, not last-write-wins-by-clock, so two people editing different things at the same time both keep their work. Where two people genuinely changed the same single value, the later write wins on that one value and nothing else is lost.',
  ],
};

export const DOCS = {
  'mero-chess': {
    docs: [
      {
        id: 'concepts',
        heading: 'The words, and what they mean here',
        paragraphs: [
          'A game of chess is a Calimero app instance. There is no game server keeping the board: the cluster’s log orders every move, and the rules — legal moves, check, mate, the draws — are inside the contract that runs each one, so the contract is the referee.',
        ],
        concepts: [
          { term: 'Organization', def: 'A club. You create one with your first table, invite the people you play with, and every table inside it is open to them without another invitation.' },
          { term: 'Table', def: 'One app instance. It holds the seats, the move list and the record of every game played at it — one board, as many games as you like.' },
          { term: 'Seat', def: 'White or black. The first person to take a chair holds it; once they have played from it, it is theirs for good. The colours swap on every rematch, the way they do across a real board.' },
          { term: 'The move list', def: 'Every move of every game, in order. The position is replayed from it, which is how the contract knows about repetitions.' },
        ],
      },
      {
        id: 'start',
        heading: 'Getting started',
        steps: [
          { title: 'Sign in', body: 'Sign in with a passkey, or create an account with a new one. There is no password and no email.' },
          { title: 'Open a table', body: 'New table creates an organization and a table in it. Joining someone else’s means opening their invite link.' },
          { title: 'Take a seat', body: 'Claim white or black and give yourself a name. The game begins when both chairs are taken.' },
          { title: 'Play', body: 'Click a piece and then a square. The squares offered are the legal moves the contract handed your client, so the board never shows a move the contract would refuse.' },
        ],
      },
      {
        id: 'sharing',
        heading: 'Playing with someone else',
        paragraphs: [
          'Invitations are links, approved with your passkey when you make one. Whoever opens it signs in (or creates an account), joins, and lands at the table, where they can take the free seat or watch.',
          'The invitation admits someone to the organization the table lives in, so one link is enough for every table in that organization — a club rather than a single game.',
        ],
      },
      {
        id: 'storage',
        heading: 'What is stored, and where',
        bullets: [
          'The move list, keyed by game and ply. Each entry holds the move in UCI, its notation, who played it and when.',
          'The two seats, each recording who holds it and since when.',
          'Each game as it stands: how many moves, the result and how it ended, and the draw offers standing in the current position.',
          'Nothing is private here. Chess is a game of complete information, so everything in the state is meant to be seen by both players.',
        ],
      },
      {
        id: 'trouble',
        heading: 'When something looks wrong',
        concepts: [
          { term: 'Your move is refused', def: 'The contract refuses a move that is not legal, is out of turn, or arrives in a finished game — and it says which. If the board offered the square, your client is reading a position the table has already moved past; it re-reads after every call.' },
          { term: 'The other player looks offline', def: 'Presence expires after thirty seconds without a call from them. It means "not heard from", not "gone": the table waits for their move.' },
          { term: 'You both moved at once', def: 'Only the side to move can play, and the log orders the two calls: the first one plays and the second is refused.' },
          { term: 'The invite link does nothing', def: 'An invitation is redeemed once, after you sign in. Ask for a fresh one rather than reusing an old link.' },
        ],
      },
    ],
    previewSteps: [
      { title: 'A board that is an app', body: 'Two seats and a move list, ordered by one log on attested nodes. Nothing to host.' },
      { title: 'The contract knows the rules', body: 'Your client asks for the legal moves rather than working them out, so the squares it offers are the squares the contract will accept.' },
      { title: 'A move is a transaction', body: 'Every move is a call the log orders. Two players cannot both take the same turn.' },
      { title: 'The rules decide the result', body: 'Nobody types in "checkmate": the contract sees it on the board the moment the mating move is played.' },
    ],
  },
  'mero-models': {
    docs: [
      {
        id: 'concepts',
        heading: 'The words, and what they mean here',
        paragraphs: [
          'A 3D scene is a Calimero app instance in your studio’s organization. Only the studio’s members reach it, every change goes through the contract, and one log orders them all.',
        ],
        concepts: [
          { term: 'Studio', def: 'An organization. You create one with your first scene, invite the people you build with, and every scene inside it is open to them without another invitation.' },
          { term: 'Scene', def: 'An app instance. It holds the objects, their meshes and textures, the world settings and who may edit.' },
          { term: 'Object', def: 'One thing in the outliner: a primitive, a mesh, a light or an empty, with a transform, a material and a parent.' },
          { term: 'Mesh', def: 'The polygon cage of an edited or imported shape — quads and n-gons, UVs, hard edges and its modifiers — stored as a versioned blob apart from the object, so moving it never rewrites them.' },
          { term: 'Editor', def: 'Someone the scene’s admin has allowed to change it. Everyone else in the studio can open the scene and watch.' },
        ],
      },
      {
        id: 'start',
        heading: 'Getting started',
        steps: [
          { title: 'Sign in', body: 'Sign in with a passkey, or create an account with a new one. There is no password and no email.' },
          { title: 'Start a scene', body: 'Name it and press New scene. That creates a studio you own and a scene inside it, with you as its admin.' },
          { title: 'Build', body: 'Shift+A adds a primitive. Drag the gizmo to move it; G, R and S switch between move, rotate and scale, Tab models the mesh — 1, 2 and 3 pick vertices, edges or faces; E, I, Ctrl+B and Ctrl+R extrude, inset, bevel and loop-cut — and Ctrl+Z undoes. Mark seams and press U to unwrap, then Bake & texture paints a smart material onto it. Add → Examples loads finished assets built the same way.' },
          { title: 'Invite', body: 'Share mints a link, approved with your passkey. Whoever opens it can watch at once; tick Can edit beside their name to let them build too.' },
        ],
      },
      {
        id: 'sharing',
        heading: 'Building with someone else',
        paragraphs: [
          'Invitations are links. Opening one and signing in with a passkey is the whole of joining: the invitation makes you a member of the studio.',
          'The others in the scene appear as coloured avatars. Their selections are outlined in their colour, their camera is a small marker in the viewport, and clicking an avatar takes you to their view.',
        ],
      },
      {
        id: 'storage',
        heading: 'What is stored, and where',
        bullets: [
          'One record per object: its name, kind, parent, position, rotation, scale, visibility, material and light settings. Two people changing the same object end with the later write, whole.',
          'Meshes and textures as the scene’s own blobs — up to 4 million vertices a mesh, 16,384 pixels a side a texture, and at most 47.25 MiB each once encoded. State holds only a reference to each: the blob id, its size and what is in it.',
          'Every version of every mesh and texture, in order, with who saved it and an optional note. Restoring writes the old blob again as a new version, so nothing is ever copied.',
          'Check-outs: who holds which asset, and until when. While one is live, the contract refuses anyone else’s change to that asset.',
          'The scene’s name, background and ambient light, and each member’s display name.',
          'Who may edit, as a role the admin grants, checked by the contract on every write.',
          'Not stored: cameras and selections. They stream over presence and vanish when you leave.',
        ],
      },
      {
        id: 'trouble',
        heading: 'When something looks wrong',
        concepts: [
          { term: 'Your edit is refused', def: 'You are a viewer. The admin can tick Can edit beside your name in Share.' },
          { term: 'An object jumped back', def: 'Someone else moved it at the same moment, and theirs was the later write. Move it again.' },
          { term: 'An object is read-only', def: 'Someone else has it checked out — the outliner shows a lock and Properties says who. It frees itself when they check it in or the check-out lapses; an admin can release it.' },
          { term: 'A mesh is refused as too large', def: 'One mesh or texture is at most 47.25 MiB once encoded. Decimate it, split it into several objects, or use a smaller image.' },
          { term: 'The invite link does nothing', def: 'An invitation is redeemed once, after you sign in. Ask for a fresh one rather than reusing an old link.' },
        ],
      },
    ],
    previewSteps: [
      { title: 'A scene in your studio', body: 'Objects, meshes and materials in one app instance only your studio’s members reach.' },
      { title: 'Edit like a modeller', body: 'Primitives, a gizmo, edit mode with extrude, and the shortcuts you already know.' },
      { title: 'Together, live', body: 'Every change reaches everyone as it is made, and you can see where the others are looking.' },
      { title: 'Out in standard formats', body: 'glTF, OBJ and STL, whenever you want them.' },
    ],
  },
  'mero-kombat': {
    docs: [
      {
        id: 'concepts',
        heading: 'The words, and what they mean here',
        paragraphs: [
          'An arena is a Calimero app instance. There is no game server: the cluster\u2019s log orders every blow thrown, and the contract applies each one to the score as it lands, so every screen reads the same verdict.',
        ],
        concepts: [
          { term: 'Organization', def: 'A dojo. You create one with your first arena, invite the people you fight, and every arena inside it is open to them without another invitation.' },
          { term: 'Arena', def: 'One app instance. It holds the two corners and every action either fighter has taken, across as many matches as you like.' },
          { term: 'Corner', def: 'Left or right. The first person to take a corner holds it; once they have fought from it, it is theirs for good.' },
          { term: 'Action', def: 'One finished move \u2014 a punch, kick, uppercut, sweep, flying kick, special, jump or block \u2014 and one contract transaction.' },
          { term: 'Presence', def: 'Where your fighter stands, fifteen times a second, over the node\u2019s ephemeral channel. Never stored, never a transaction.' },
        ],
      },
      {
        id: 'start',
        heading: 'Getting started',
        steps: [
          { title: 'Sign in', body: 'Sign in with a passkey, or create an account with a new one. There is no password and no email.' },
          { title: 'Open an arena', body: 'New arena creates an organization and an arena in it. Joining someone else\u2019s means opening their invite link.' },
          { title: 'Pick a fighter and a corner', body: 'Choose Kinetic, Cryo, Inferno or Jinzo and take an open corner. The fight starts when both corners are taken and both fighters are in the arena.' },
          { title: 'Fight', body: 'A and D move, W jumps, S crouches. J punches, K kicks, L blocks and I throws your special. Crouch with J for an uppercut, crouch with K for a sweep, and K in the air for a flying kick.' },
        ],
      },
      {
        id: 'sharing',
        heading: 'Fighting someone else',
        paragraphs: [
          'Invitations are links, approved with your passkey when you make one. Whoever opens it signs in (or creates an account), joins, and lands in the arena, where they can take the open corner or watch.',
          'The invitation admits someone to the organization the arena lives in, so one link is enough for every arena in that organization.',
        ],
      },
      {
        id: 'storage',
        heading: 'What is stored, and where',
        bullets: [
          'Every action: what it was, who threw it, in which match and round, whether it connected, whether it was blocked, and who was in the other corner.',
          'The two corners, each recording who holds it and since when.',
          'Each match as it stands: the round, the damage each fighter has taken in it, the rounds decided and the winner.',
          'Each player\u2019s name, fighter and last sign of life. Movement never: that is presence.',
        ],
      },
      OFFLINE,
      {
        id: 'trouble',
        heading: 'When something looks wrong',
        concepts: [
          { term: 'A transaction is refused', def: 'A blow written for a round that has already ended, or after the match is over, is refused by the contract. It shows in the chain panel and changes nothing.' },
          { term: 'The other fighter looks away', def: 'Their presence stream stopped for a few seconds. The fight waits for them; their blows count when they reconnect.' },
          { term: 'The health bars jump back', def: 'A blow your screen saw over presence never reached the contract. The bars settle on what the contract counts.' },
          { term: 'The invite link does nothing', def: 'An invitation is redeemed once, after you sign in. Ask for a fresh one rather than reusing an old link.' },
        ],
      },
    ],
    previewSteps: [
      { title: 'An arena that is an app', body: 'Two corners and every blow thrown, ordered by one log on attested nodes. Nothing to host.' },
      { title: 'Movement over presence', body: 'Where each fighter stands streams fifteen times a second over ephemeral presence \u2014 fast, and never stored.' },
      { title: 'Blows are transactions', body: 'Every finished punch, kick, jump and block is a contract call, executed and stored.' },
      { title: 'The contract keeps the score', body: 'Nobody writes down "K.O.": the contract applies each blow and ends the round when a fighter has taken a hundred.' },
    ],
  },
  battleships: {
    docs: [
      {
        id: 'concepts',
        heading: 'The words, and what they mean here',
        paragraphs: [
          'Battleships is one Calimero app: a lobby that pairs players, runs every match and keeps the record. The cluster’s log orders every shot, and the contract that runs each one is the referee.',
        ],
        concepts: [
          { term: 'Organization', def: 'Who is in the lobby. You create one with the lobby, invite the people you want to play against, and every match you play together is recorded in it.' },
          { term: 'Lobby', def: 'One app instance. It holds the players, every match — the shots fired, whose turn it is, the result — and everyone’s record.' },
          { term: 'Board on the device', def: 'Where your fleet lives: in this browser’s storage, keyed by you and the match. The contract records only its hash, so nobody — your opponent, the cluster, the app — has a copy to inspect at any point in the game.' },
          { term: 'Commit-reveal', def: 'You commit to a board layout before the first shot and reveal it at the end. The commitment is what stops either side quietly moving a ship after seeing where the shots land.' },
        ],
      },
      {
        id: 'start',
        heading: 'Getting started',
        steps: [
          { title: 'Sign in', body: 'Sign in with a passkey, or create an account with a new one. There is no password and no email.' },
          { title: 'Create or join a lobby', body: 'A new lobby creates an organization and the lobby in it. Joining someone else’s means opening their invite link.' },
          { title: 'Place your fleet', body: 'Drag ships onto your grid. The board is saved on this device and only its commitment is sent before play begins.' },
          { title: 'Take turns', body: 'Fire at a square; your opponent’s app answers hit or miss from the board on their device. When one fleet is gone, both boards are revealed and audited, and the lobby records who won.' },
        ],
      },
      {
        id: 'sharing',
        heading: 'Playing with someone else',
        paragraphs: [
          'Invitations are links into the lobby’s organization, approved with your passkey. There is no email address: opening the link and signing in is the whole of joining.',
          'Everyone in the organization can challenge everyone else who has opened the lobby, without a second invitation for each game.',
        ],
      },
      {
        id: 'storage',
        heading: 'What is stored, and where',
        bullets: [
          'The lobby stores the players, the matches, a per-player win/loss record and a history of finished matches, in one app instance.',
          'Each match stores the two commitments, the shots and their answers, and at the end the two revealed boards.',
          'Your fleet placement lives in this browser’s storage and nowhere else until the match ends. The contract holds its hash, then the reveal. Clearing site data mid-match loses the board — and with it the ability to answer shots or reveal.',
        ],
      },
      {
        id: 'trouble',
        heading: 'When something looks wrong',
        concepts: [
          { term: 'The opponent’s shots are not arriving', def: 'Check the Live indicator on the match. A closed event stream reopens on its own, and the match is re-read every few seconds either way.' },
          { term: 'The invite link does nothing', def: 'An invitation is used once and expires. Ask for a fresh one rather than reusing an old link.' },
          { term: 'You cannot see the other player’s board', def: 'That is the design, not a fault. It is revealed at the end of the match.' },
          { term: 'Your board is not on this device', def: 'You placed the fleet in another browser, or this one cleared its storage. Shots can only be answered, and the board only revealed, from where it was placed.' },
        ],
      },
    ],
    previewSteps: [
      { title: 'Two grids, one private', body: 'Your fleet on the left, their water on the right. Yours is drawn from this device’s storage; nobody else holds it.' },
      { title: 'A shot is taken', body: 'Firing is a call the lobby’s log orders, so there is exactly one shot per turn.' },
      { title: 'Hit or miss comes back', body: 'Their app answers from the board on their device. The answer is on record, and the reveal at the end is replayed against it.' },
      { title: 'The lobby records it', body: 'When a fleet is gone and the boards pass the audit, the same call records the winner in the lobby.' },
    ],
  },

  'mero-blocks': {
    docs: [
      {
        id: 'concepts',
        heading: 'The words, and what they mean here',
        paragraphs: [
          'A voxel world is not stored as a world. It is stored as a seed plus the list of blocks somebody changed — which is why an entire shared world fits in a context and needs no game server.',
        ],
        concepts: [
          { term: 'Namespace', def: 'A world you own. Invite people into it and they build in the same world.' },
          { term: 'Seed', def: 'A single number. Terrain is generated from it deterministically, so every player computes an identical world without anyone sending terrain over the network.' },
          { term: 'Override', def: 'One changed block, keyed by its coordinates. Placing or breaking a block writes an override; the map of overrides is the only terrain data that ever syncs.' },
          { term: 'Presence', def: 'Where other players are right now. Kept in a players map refreshed by a heartbeat, and deliberately not part of the world itself.' },
        ],
      },
      {
        id: 'start',
        heading: 'Getting started',
        steps: [
          { title: 'Play offline first, if you like', body: 'The game runs with no node at all, persisting to your browser. Nothing is shared, and nothing needs setting up.' },
          { title: 'Sign in', body: 'Press Sign in to move from a local world to a shared one. The same button creates your passkey account the first time.' },
          { title: 'Create a world', body: 'Pick a name. You get a seed, and the world is yours — you are its owner.' },
          { title: 'Invite people', body: 'Share the link. Their client generates the same terrain from the seed and then applies your overrides.' },
        ],
      },
      {
        id: 'sharing',
        heading: 'Building together',
        paragraphs: [
          'Edits are batched: a burst of placements goes to the contract as one call rather than one call per block, which is what keeps a building session from flooding the network.',
          'Because overrides are keyed by coordinate, two players changing different blocks never conflict. Two players changing the same block converge on one of the two, and both then see the same thing.',
        ],
      },
      {
        id: 'storage',
        heading: 'What is stored, and where',
        bullets: [
          'The world name, the seed, and the creation time.',
          'A map of block overrides, keyed "x,y,z". Breaking a block is recorded as an override too, never as a deletion, so a break cannot be lost to a concurrent edit.',
          'A players map with each player’s position, refreshed by heartbeat and cleaned up when they leave.',
        ],
      },
      OFFLINE,
      {
        id: 'trouble',
        heading: 'When something looks wrong',
        concepts: [
          { term: 'Your terrain differs from theirs', def: 'Terrain comes from the seed, so a mismatch means you are in different worlds — check you both opened the same invite link.' },
          { term: 'A block came back after you broke it', def: 'A break is an override like any other. If someone placed a block there concurrently, one of the two wins; break it again.' },
          { term: 'Other players are not moving', def: 'Presence is heartbeat-driven and separate from the world. Losing presence does not lose your build.' },
        ],
      },
    ],
    previewSteps: [
      { title: 'Terrain from a seed', body: 'No terrain is transmitted. Both machines generate the same world from the same number.' },
      { title: 'A block is placed', body: 'The change is stored as one override keyed by coordinate, batched with any others in the same burst.' },
      { title: 'A peer appears', body: 'Presence arrives separately from the world, so someone joining never rewrites what you built.' },
      { title: 'Both worlds agree', body: 'Seed plus overrides is the whole world. There is no server holding the authoritative copy.' },
    ],
  },




  'mero-updates': {
    docs: [
      {
        id: 'concepts',
        heading: 'The words, and what they mean here',
        concepts: [
          { term: 'Company', def: 'An organization the founder owns. Investors join it from an invitation link.' },
          { term: 'Audience', def: 'An instance of the app inside the company — “All investors”, “Angels” — holding its updates, replies and asks. Every company member can open every audience, so a confidential group is its own company.' },
          { term: 'Team', def: 'The audience’s creator and the company’s admins are admins; admins make co-founders teammates. Every write is checked against the team in the contract, so a reader cannot grant themselves publishing rights.' },
          { term: 'Update', def: 'A structured post: category, TL;DR, sections, KPIs and asks. Only the team publishes them.' },
          { term: 'Ask', def: 'A specific request inside an update — an intro, a hire, a customer. Investors answer with one click; accepted offers become contributions the next update thanks.' },
          { term: 'Question', def: 'A thread any member can open. Answers are visible to the whole audience, so a question is asked once.' },
          { term: 'Draft', def: 'Kept for its author only: no other account can list, read or change it, and it reaches investors only when published.' },
        ],
      },
      {
        id: 'start',
        heading: 'Getting started',
        steps: [
          { title: 'Sign in', body: 'Press Sign in and use a passkey, or create an account with a new one.' },
          { title: 'Create your company', body: 'Then an audience inside it, such as “All investors”.' },
          { title: 'Set it up', body: 'Name the company, pick a cadence and add categories — one click adds a starter set.' },
          { title: 'Publish and invite', body: 'Write from a template, publish, and share the invitation link with your investors.' },
        ],
      },
      {
        id: 'sharing',
        heading: 'Who can see it',
        paragraphs: [
          'Members of the company, and nobody else: there is no web view, no forwarded email and no vendor database. Everything except drafts is readable by every member of the audience.',
          'Some views are team-only — the list of who offered help, the read report — and the contract answers them to the team only. For something confidential, make a separate company with only the people who should see it.',
        ],
      },
      {
        id: 'storage',
        heading: 'What is stored, and where',
        bullets: [
          'Updates and questions keyed by id; an edit never touches a question’s or an ask’s triage status.',
          'Asks and offers of help, keyed so one person makes one offer per ask.',
          'Replies, reactions (one per person per emoji) and read receipts (first and latest open).',
          'Profiles, categories, settings, and each author’s own drafts — all in one app on attested Calimero nodes, which apply every change in one ordered log.',
        ],
      },
      {
        id: 'trouble',
        heading: 'When something looks wrong',
        concepts: [
          { term: 'You cannot publish', def: 'Only the team can. An admin makes you a teammate from the People tab.' },
          { term: 'A read count looks low', def: 'A read is recorded when the member opens the update in the app.' },
          { term: 'An invitation does not open', def: 'Sign in first; the link is redeemed once, after you confirm the join.' },
        ],
      },
    ],
    previewSteps: [
      { title: 'An update lands', body: 'Published by the team, on every investor’s screen — nothing was emailed.' },
      { title: 'KPIs with context', body: 'Each tile shows the change since the last report, computed rather than typed.' },
      { title: 'An investor offers help', body: 'One click on an ask; the founder accepts it and it becomes a contribution.' },
      { title: 'The conversation goes both ways', body: 'Replies, reactions and questions from investors, visible to the team as they happen.' },
    ],
  },

  'mero-forum': {
    docs: [
      {
        id: 'concepts',
        heading: 'The words, and what they mean here',
        concepts: [
          { term: 'Space', def: 'An organization. Invite-only: its members are the audience, and there is no wider public.' },
          { term: 'Forum', def: 'An app instance in the space: its posts, comments and votes. Every member of the space can open every forum in it.' },
          { term: 'Post', def: 'A thread, stored as a row keyed by a random id, with its author and its score.' },
          { term: 'Comment', def: 'A reply. Every comment is a row carrying its post id, so one post\u2019s thread is one index read.' },
          { term: 'Vote', def: 'One entry per voter per post, keyed by both. That keying is what makes a vote idempotent: voting twice cannot count twice.' },
        ],
      },
      {
        id: 'start',
        heading: 'Getting started',
        steps: [
          { title: 'Sign in', body: 'Sign in with a passkey, or create an account with a new one. There is no password and no email.' },
          { title: 'Create a space', body: 'An organization you own. Nothing in it is public.' },
          { title: 'Create a forum and post something', body: 'Write a post; every member of the space sees it as soon as it is written.' },
          { title: 'Invite people', body: 'Share the link, approved with your passkey. Membership is the whole access model.' },
        ],
      },
      {
        id: 'sharing',
        heading: 'Who can see it',
        paragraphs: [
          'Only members of the space. There is no ranking algorithm, no advertising and no anonymous readership: a caller who is not in the space is refused before the forum runs.',
          'Authorship is enforced in the contract: only a post\u2019s or comment\u2019s author may edit or delete it, and only a moderator may remove someone else\u2019s, whatever the interface offers.',
        ],
      },
      {
        id: 'storage',
        heading: 'What is stored, and where',
        bullets: [
          'Posts, keyed by id, with the author, the body and the score.',
          'Comments, each carrying the id of the post it belongs to.',
          'Votes, keyed by post (or comment) and voter together, so a repeat vote replaces rather than accumulates.',
          'Each member\u2019s display name, written only by that member, and the list of moderators.',
        ],
      },
      {
        id: 'trouble',
        heading: 'When something looks wrong',
        concepts: [
          { term: 'You cannot edit a post or comment', def: 'Only its author can. This is checked in the contract, not the UI.' },
          { term: 'A vote count looks low', def: 'One vote per member per post is the design \u2014 the count is voters, not clicks.' },
          { term: 'The invite link does nothing', def: 'An invitation is redeemed once, after you sign in. Ask for a fresh one rather than reusing an old link.' },
        ],
      },
    ],
    previewSteps: [
      { title: 'A thread list', body: 'Posts in a forum only the members of its space can read.' },
      { title: 'A post arrives', body: 'A member\u2019s new thread appears as soon as it is written \u2014 the feed follows the forum\u2019s events.' },
      { title: 'A reply lands', body: 'Comments are rows carrying their post id, read a page at a time, oldest first.' },
      { title: 'No ranking', body: 'Order is time, or votes. There is no operator to tune it.' },
    ],
  },






  'mero-pixart': {
    docs: [
      {
        id: 'concepts',
        heading: 'The words, and what they mean here',
        paragraphs: [
          'A genuinely deep raster editor — layers, masks, blend modes, curves — that several people can work in at once. The reason that is possible is that a document is a set of layer records, not one image file.',
        ],
        concepts: [
          { term: 'Team', def: 'A Calimero organization you own and invite collaborators into.' },
          { term: 'Project', def: 'One document, an app instance in the team: its canvas size, its layers, its members and their cursors.' },
          { term: 'Layer', def: 'A record in a map keyed by layer id — raster, text or fill. Content, mask, transform and adjustments are separate fields, so painting on a layer does not conflict with moving it.' },
          { term: 'Adjustment', def: 'Non-destructive. Brightness, contrast, saturation, hue, exposure, blur and invert are stored as parameters and applied at render time, so the pixels underneath are never rewritten.' },
          { term: 'Owner / editor', def: 'The document name and size are owner-gated: a rename from a non-owner is refused by the contract, not merely hidden.' },
        ],
      },
      {
        id: 'start',
        heading: 'Getting started',
        steps: [
          { title: 'Sign in', body: 'Press Sign in and use a passkey, or create an account with a new one.' },
          { title: 'Create a document', body: 'Choose a canvas size. You are the owner.' },
          { title: 'Work in layers', body: 'Add raster, text and fill layers, group them in folders, and reorder freely.' },
          { title: 'Invite editors', body: 'Grant the editor role. Everyone else can watch the document change without being able to change it.' },
        ],
      },
      {
        id: 'sharing',
        heading: 'Working together',
        paragraphs: [
          'Because each layer is its own record with separate fields, two people working on different layers never contend, and two people doing different things to one layer, one painting and one transforming, usually do not either.',
          'Cursors are kept apart from the layers, so watching someone move never touches the artwork.',
        ],
      },
      {
        id: 'storage',
        heading: 'What is stored, and where',
        bullets: [
          'Canvas size and background.',
          'Layers, keyed by id, with content, mask, transform, adjustments and text as separate fields.',
          'Members and their usernames, plus roles.',
          'Cursors, one per person.',
          'Pixels and masks as PNG blobs of the document; the layers name them by id.',
        ],
      },
      OFFLINE,
      {
        id: 'trouble',
        heading: 'When something looks wrong',
        concepts: [
          { term: 'A layer jumped back', def: 'Two people moved the same layer. The transform is one field and the later move wins; the pixels are untouched.' },
          { term: 'An adjustment looks different on their screen', def: 'Adjustments render from parameters, so a difference means their screen has not re-read the layer yet. It catches up with the next change.' },
          { term: 'You cannot edit', def: 'You hold the viewer role. Ask the owner for editor.' },
        ],
      },
    ],
    previewSteps: [
      // The hero is interactive (animation.tsx), so these are things to try, in order.
      { title: 'Paint on the canvas', body: 'Pick a colour and drag, or use the arrow keys and Space. The stroke lands on the layer you have selected.' },
      { title: 'Ada draws at the same time', body: 'Your teammate paints on her own layer. Neither of you waits for the other, because every layer is a separate record.' },
      { title: 'Hide a layer', body: 'Each eye hides one layer and leaves the others exactly as they were.' },
      { title: 'Tune the hue', body: 'The slider is an adjustment on the selected layer: stored as a setting, so Reset brings the original pixels straight back.' },
    ],
  },



  'mero-stream': {
    docs: [
      {
        id: 'concepts',
        heading: 'The words, and what they mean here',
        paragraphs: [
          'Mero Stream is a capacity probe, not a finished product, and this page would rather say so than oversell it. It exists to find out how far live media can be pushed through a Calimero app, and to report the answer honestly.',
        ],
        concepts: [
          { term: 'Stream', def: 'An organization you own and invite people into. Everyone in it reaches every room.' },
          { term: 'Room', def: 'One app instance in the stream: one call, with its members, its frames and its chunks.' },
          { term: 'Frame', def: 'A picture encoded by a deterministic, integer-only codec running inside the app component. No floating point, no SIMD, no threads — so every reader decodes a byte-identical result.' },
          { term: 'Chunk', def: 'The other path: H.264 encoded by the browser’s WebCodecs and stored as fragments. Faster, but the browser is doing the encoding rather than the contract.' },
          { term: 'Presence', def: 'The node\u2019s ephemeral channel: what the call carries its video on. Never stored, never in the app\u2019s log, gone 7 seconds after the last update.' },
        ],
      },
      {
        id: 'start',
        heading: 'Getting started',
        steps: [
          { title: 'Use a browser', body: 'This app is web only: it needs WebCodecs and a camera.' },
          { title: 'Sign in', body: 'Sign in with a passkey, or create an account with a new one. There is no password and no email.' },
          { title: 'Create a stream', body: 'An organization you own, then a room in it. Invite people with a link, approved with your passkey.' },
          { title: 'Watch the numbers', body: 'Throughput and delivery are reported as you go. That measurement is the actual output of this app.' },
        ],
      },
      {
        id: 'sharing',
        heading: 'What it is honest about',
        paragraphs: [
          'Measured, not promised. Presence-based delivery carries roughly 96% of frames with one author and materially less with two — the bandwidth arithmetic suggested a higher number and the measurement did not agree.',
          'The deterministic codec is deliberately primitive. It exists so that every peer computes an identical frame, which makes the capacity question answerable at all.',
        ],
      },
      {
        id: 'storage',
        heading: 'What is stored, and where',
        bullets: [
          'Each room\u2019s members and the names they joined with. The stream\u2019s owner is the room\u2019s admin.',
          'Frames from the deterministic codec, with a sequence number and a checksum.',
          'Media chunks from the WebCodecs path, with cursors marking keyframes.',
          'Pruning counters, so old frames can be dropped without breaking the monotone sequence. Never the call\u2019s video: that rides presence.',
        ],
      },
      OFFLINE,
      {
        id: 'trouble',
        heading: 'When something looks wrong',
        concepts: [
          { term: 'Frames are dropping', def: 'Expected, and the point. The app reports what got through rather than pretending everything did.' },
          { term: 'The camera does not start', def: 'WebCodecs H.264 needs a browser build that ships the codec. A stock Chromium without it will not encode.' },
          { term: 'Nobody sees my video', def: 'Each presence update is at most 4 KiB, so a keyframe is a dozen of them; a slow link drops frames until the next keyframe. The data panel shows what got through.' },
        ],
      },
    ],
    previewSteps: [
      { title: 'Two people', body: 'An encoder and a decoder, with a real Calimero app between them rather than a media server.' },
      { title: 'Frames flow', body: 'Either deterministic frames computed inside the app component, or browser-encoded H.264 chunks.' },
      { title: 'Throughput is measured', body: 'The bar is the actual figure, not an illustration. Measuring it is what this app is for.' },
      { title: 'The ceiling is reported', body: 'Where delivery falls off, the app says so. An honest experiment beats a confident demo.' },
    ],
  },

  merraria: {
    docs: [
      {
        id: 'concepts',
        heading: 'The words, and what they mean here',
        paragraphs: [
          'Same model as Mero Blocks, in two dimensions: a world is a seed plus the tiles somebody changed, which is why it needs no game server and fits in a context.',
        ],
        concepts: [
          { term: 'Namespace', def: 'A world you own. Invite people and they dig in the same one.' },
          { term: 'Seed', def: 'One number. Terrain is generated from it deterministically on every machine, so no terrain is ever sent over the network.' },
          { term: 'Tile override', def: 'One changed tile, keyed by coordinate. Mining or placing writes an override; the override map is the only terrain data that syncs.' },
          { term: 'Presence', def: 'Other players’ positions, refreshed by heartbeat and kept apart from the world itself.' },
          { term: 'Offline mode', def: 'The game runs with no node at all, persisted to your browser. Nothing shared, nothing to set up.' },
        ],
      },
      {
        id: 'start',
        heading: 'Getting started',
        steps: [
          { title: 'Play offline', body: 'Start digging immediately with no node and no account. Progress is saved locally.' },
          { title: 'Sign in', body: 'Press Sign in, or create a passkey account, when you want to share a world.' },
          { title: 'Create a world', body: 'Name it; you get a seed and you own the world.' },
          { title: 'Invite people', body: 'Share the link. Their client generates the same terrain and applies your edits on top.' },
        ],
      },
      {
        id: 'sharing',
        heading: 'Digging together',
        paragraphs: [
          'Edits are batched, so a run of mining goes to the contract as one call rather than one per tile.',
          'Overrides keyed by coordinate mean two players in different places never conflict. Two players changing the same tile converge on one result, and both then see the same world.',
        ],
      },
      {
        id: 'storage',
        heading: 'What is stored, and where',
        bullets: [
          'World name, seed and creation time.',
          'Tile overrides, keyed by coordinate.',
          'Players and their positions, refreshed by heartbeat; each player\'s row is theirs alone to write.',
        ],
      },
      OFFLINE,
      {
        id: 'trouble',
        heading: 'When something looks wrong',
        concepts: [
          { term: 'The world looks different to them', def: 'Terrain comes from the seed, so different terrain means different worlds. Check you opened the same invite link.' },
          { term: 'A tile you mined came back', def: 'Someone placed one there concurrently. One of the two wins; mine it again.' },
          { term: 'Offline progress is missing', def: 'Offline worlds live in that browser’s storage and are separate from any shared world.' },
        ],
      },
    ],
    previewSteps: [
      { title: 'A world from a seed', body: 'Side-on terrain generated identically on every machine — none of it is transmitted.' },
      { title: 'Tiles are mined', body: 'Each change is an override keyed by coordinate, batched into one call.' },
      { title: 'A second player digs', body: 'Presence arrives separately, so another player joining never rewrites your world.' },
      { title: 'No game server', body: 'Seed plus overrides is the entire world. Nobody hosts it.' },
    ],
  },

  'mero-support': {
    docs: [
      {
        id: 'concepts',
        heading: 'The words, and what they mean here',
        paragraphs: [
          'A help desk is your support team and the inboxes it answers. Customers write in from the widget on your website; agents answer from the console.',
        ],
        concepts: [
          { term: 'Organization', def: 'Your support team: the people who can be agents. Owners and admins change the desk’s settings and invite agents.' },
          { term: 'Desk', def: 'One inbox, and one app in the organization: its conversations, knowledge base, widget and settings. Most teams need one; add another per product or language.' },
          { term: 'Conversation', def: 'A live chat from the widget, or a ticket an agent opened for a customer who called or emailed. Open, pending (waiting for the customer), solved or closed.' },
          { term: 'Internal note', def: 'A message in a conversation that only agents see. Customers never receive it.' },
          { term: 'Public link', def: 'What the widget uses to reach the desk: it may call the customer methods only, and each visitor only ever sees their own conversations.' },
          { term: 'First-response target', def: 'Minutes to the first reply, per priority. The inbox shows when a reply is due and flags breaches.' },
        ],
      },
      {
        id: 'start',
        heading: 'Getting started',
        steps: [
          { title: 'Sign in', body: 'Press Sign in and use a passkey, or create an account with a new one.' },
          { title: 'Create your help desk', body: 'Name the organization and yourself, approve it with your passkey, and its first desk opens.' },
          { title: 'Put the widget on your website', body: 'In Settings, create a public link and paste the script tag it gives you before </body>.' },
          { title: 'Answer', body: 'Mark yourself available. New chats arrive live, go round robin to available agents, and appear in the inbox with their customer and suggested answers.' },
        ],
      },
      {
        id: 'sharing',
        heading: 'Working as a team',
        paragraphs: [
          'Invite agents with a link from the sidebar or the Agents page; they join with a passkey. Everyone in the organization works the same inbox.',
          'Agents see who else has a conversation open and who is writing a reply or a note, so two people do not answer the same customer. Presence never enters the desk’s log.',
          'Assign a conversation to anyone, or leave it unassigned for whoever is free. Saved replies insert common answers; the knowledge base suggests the rest.',
        ],
      },
      {
        id: 'storage',
        heading: 'What is stored, and where',
        bullets: [
          'Conversations, messages, attachments, articles and settings, in one app per desk on attested Calimero nodes, which apply every change in one ordered log.',
          'Visitors sign their requests with a key their browser keeps; the desk stores who they are, and identity verification marks signed-in customers your server vouched for.',
          'The identity-verification secret is write-only: nobody reads it back.',
          'Agents’ files reach customers only while bytes egress is on, which the desk’s owner or an admin switches with a passkey.',
        ],
      },
      {
        id: 'trouble',
        heading: 'When something looks wrong',
        concepts: [
          { term: 'The widget says you are away', def: 'Nobody is marked available, or it is outside business hours. Customers can still write; the conversation waits in the inbox.' },
          { term: 'Settings are greyed out', def: 'Only the organization’s owners and admins change the widget, hours, targets and identity verification. Every agent sets their own name.' },
          { term: 'A customer cannot open a file', def: 'Bytes egress is off for the desk. Settings shows its state and, for the owner or an admin, the switch.' },
        ],
      },
    ],
    previewSteps: [
      { title: 'A customer writes in', body: 'A chat from the widget appears in Open, live, with the customer’s name and the first line of what they asked.' },
      { title: 'It routes itself', body: 'New chats go round robin to the agents marked available; the one it went to sees it under Mine.' },
      { title: 'An answer is suggested', body: 'The knowledge base matched the customer’s words: one click puts the article in the reply as a draft.' },
      { title: 'Solved, and rated', body: 'Send · solved closes the loop, and the customer rates the conversation from the widget.' },
    ],
  },
};
