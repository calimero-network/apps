# @calimero-apps/glass

The fleet's shared light-glass look, as one stylesheet: the same look Hyperfeed and the generated
landing pages (`scripts/landing/template`) use.

- A cool off-white ground with soft colour fields behind everything, tinted per app.
- Frosted, translucent surfaces for the frame: headers, sidebars, toolbars, panels, cards.
- One near-black ink for primary controls, pill-shaped buttons, Figtree throughout (self-hosted, never fetched from Google).
- The blue, violet and pink brand gradient for marks and for anything an assistant prepared.

Hyperfeed's apps (Chat, CRM, Calendar, Docs, Sheets, Issues, Design, Sign, Forms, Pass and Support) import
`hyperfeed.css` instead: `glass.css` with Hyperfeed's own fields for all of them and its blue on the
main action, so they read as one product. Their icons come from `scripts/brand-icons.mjs` (one square
in Hyperfeed's gradient, one white mark per app), and the iOS and Android apps get the same colours,
corners, face and icon from `scripts/brand-mobile.mjs`: a `Brand.swift` and a `Brand.kt` per app.
Change a value there and run it again; CI fails when an app's copy differs.

An app of Calimero's own (none today) imports `calimero.css`: the same tokens and classes with the
values of the Calimero brand book. See [The Calimero brand book](#the-calimero-brand-book).

It is plain CSS because the apps style four different ways (styled-components, CSS modules,
Tailwind, plain CSS) and all of them can import a stylesheet. Every name is a `--glass-*` custom
property or a `glass-` class, so nothing collides with an app's own.

## Adopting it in an app

1. Add `"@calimero-apps/glass": "workspace:*"` to the app's `dependencies` and import the
   stylesheet once, first, in the app's entry: `import '@calimero-apps/glass/glass.css';`
2. Set the app's tint on `:root` in its own stylesheet, from its icon colour:
   `:root { --glass-tint: #ffc93c; }` (the same value as `TINTS` in
   `scripts/landing/generate.mjs`).
3. Map the app's OWN tokens onto glass values (`--bg: var(--glass-ground)`,
   `--surface: var(--glass-surface)`, `--text: var(--glass-ink)`, its primary-button colour onto
   `--glass-ink`, its radii up). Change values, not names: every component keeps its classes, so
   behaviour and tests do not move.
4. Give the page background `glass-fields` (or the same three declarations in the app's body
   rule), and the app header the floating look (`glass-header`, or its declarations).
5. Restyle the frame, not the content.

## Light and dark

`@calimero-apps/glass/theme` is the switch: `themeStore("my-app:theme")` keeps the choice under the
app's own key and puts `data-theme="dark"` on `<html>`, and `useThemeStore(store)` gives a screen the
theme and its setters. The app's `public/theme-init.js` applies the same key before the first paint;
`themeInitProblems` (`@calimero-apps/glass/testing`) checks the two agree.

## The Calimero brand book

`import '@calimero-apps/glass/calimero.css';` in place of `glass.css` (which it includes) makes an
app follow brand book v1.5:

- Paper, ink and one blue. The primary button is blue (`--glass-primary`, `--glass-on-primary`), not ink.
- Flat surfaces with a 1px line. No blur, colour fields, gradients or shadows, except under a menu or
  dialog that floats.
- 8px controls (`--glass-radius-control`), 14px cards, round tags and avatars.
- Inter Tight for text and JetBrains Mono (`--glass-mono`) for eyebrows and code. The book's headline
  face, Power Grotesk, is commercial and this repository is public, so headlines are Inter Tight too.
- The app's icon comes from `scripts/brand-icons.mjs`: one blue square, one white mark per app.
- The app's landing page takes the same values through `BRANDED` in `scripts/landing/generate.mjs`.

An app that reads the tokens needs no other change. The step about a tint does not apply: these apps
have none. Every other app stays on `glass.css` or `hyperfeed.css`.

## The rules

These are for `glass.css`; an app on the brand book keeps the second, fourth and fifth.


- **Glass for the frame, not the content.** Grids, documents, canvases, code and long text stay
  solid and sharp; only the chrome around them is frosted.
- **Solid when it floats.** Menus, popovers, dialogs and dropdowns over content use
  `glass-float` (opaque). Nested blur paints in the wrong order and lets the content behind bleed
  through the text.
- **Frost means private.** Private events, sealed ballots and secrets may sit behind heavier frost
  until opened.
- **Light first.** Every app opens light. Dark stays available through the app's own switch;
  `:root[data-theme='dark']`, `:root.dark` and `[data-glass-theme='dark']` all switch the tokens.
- **No behaviour changes.** A migration changes how an app looks, never what it does. Its tests
  must pass unchanged, except assertions that read a colour this look replaces.
