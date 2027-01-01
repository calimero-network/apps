# @calimero-apps/workspace

What Hyperfeed CRM, Issues and Support share. The three are the same kind of app, a sidebar of
instances (pipelines, projects, desks) in an organization, and started as copies of one another.

| Piece | What it is |
| --- | --- |
| `workspace.css`, `tokens`, `AppThemeProvider` | The design tokens (`--ws-*`) over `@calimero-apps/glass`. Import the stylesheet after `hyperfeed.css`. |
| `Overlay`, `Dialog`, `Field`, `PrimaryBtn`, … | The dialogs' one look. |
| `SelectMenu`, `Popover`, `AvatarGlyph`, `ThemeToggle` | Small controls. |
| `SignInModal`, `InvitationHost`, `AliasGate`, `SetAliasModal` | Signing in, an invitation link, and your name in an organization. |
| `useMemberRoles`, `MemberRoleControl`, `roles` | Who may do what in an organization, and changing it. |
| `workspaceConsent` | Those changes on the node's consent page, when the session is the app's own frontend's. |
| `display` helpers | Avatar colours, short keys, relative times. |

An app's words (what it calls an organization, its stored keys) are passed in once, in its own
small file of the same name: `src/orgConsent.ts`, `src/components/AliasGate.tsx`.
