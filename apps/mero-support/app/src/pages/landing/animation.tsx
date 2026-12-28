/**
 * Hyperfeed Support: a minimal mock of the console itself.
 *
 * HAND-OWNED: `pnpm landing:generate` wires this in but never rewrites it.
 *
 * Real labels, as the other apps' previews do: an inbox of conversations on the left, the open
 * chat on the right with the customer's message, a suggested article and the agent's reply
 * arriving, so the page says what the app is for at a glance.
 *
 * Coordinates are literal pixels against a 495x341 box (see STAGE_DESIGN_W in LandingPage.tsx).
 */

const LIST_X = 18;
const LIST_W = 168;
const ROW_H = 46;
const ROW_TOP = 46;
const CONV_X = LIST_X + LIST_W + 10;
const CONV_W = 495 - CONV_X - 18;

const ROWS: [string, string, string, boolean][] = [
  ['Maya Chen', 'Can’t find my invoice', '2m', true],
  ['Leo Park', 'Export to CSV fails', '9m', false],
  ['Ana Silva', 'Change my plan?', '24m', false],
  ['Tom Weiss', 'Password reset link', '1h', false],
];

export default function SupportAnimation() {
  return (
    <div className="cal-lp-a" aria-hidden="true">
      <span className="cal-lp-a-txt cal-lp-a-txt--head" style={{ left: LIST_X + 4, top: 10 }}>Open</span>
      <span className="cal-lp-a-txt cal-lp-a-txt--accent" style={{ right: 20, top: 10 }}>2 agents here · you are available</span>

      {/* The inbox. */}
      <span className="cal-lp-a-pane" style={{ left: LIST_X, top: 34, width: LIST_W, bottom: 26 }} />
      {ROWS.map(([name, subject, ago, on], i) => (
        <span key={name}>
          {on && (
            <span
              className="cal-lp-a-box"
              style={{ left: LIST_X + 6, top: ROW_TOP + i * ROW_H - 6, width: LIST_W - 12, height: ROW_H - 6, borderRadius: 6 }}
            />
          )}
          <span
            className="cal-lp-a-dot"
            style={{
              left: LIST_X + 14,
              top: ROW_TOP + 4 + i * ROW_H,
              width: 6,
              height: 6,
              background: i < 2 ? 'var(--cal-lp-accent)' : 'var(--cal-lp-border-strong)',
            }}
          />
          <span className="cal-lp-a-txt" style={{ left: LIST_X + 26, top: ROW_TOP - 1 + i * ROW_H, fontSize: 9.5, fontWeight: 650 }}>
            {name}
          </span>
          <span className="cal-lp-a-txt cal-lp-a-txt--dim" style={{ left: LIST_X + LIST_W - 30, top: ROW_TOP - 1 + i * ROW_H, fontSize: 8 }}>
            {ago}
          </span>
          <span className="cal-lp-a-txt cal-lp-a-txt--dim" style={{ left: LIST_X + 26, top: ROW_TOP + 13 + i * ROW_H, fontSize: 8.5 }}>
            {subject}
          </span>
        </span>
      ))}

      {/* The open conversation. */}
      <span className="cal-lp-a-pane" style={{ left: CONV_X, top: 34, width: CONV_W, bottom: 26 }} />
      <span className="cal-lp-a-txt cal-lp-a-txt--head" style={{ left: CONV_X + 12, top: 44 }}>Can’t find my invoice</span>
      <span className="cal-lp-a-txt cal-lp-a-txt--dim" style={{ left: CONV_X + 12, top: 58, fontSize: 8 }}>Live chat · verified customer</span>

      <span className="cal-lp-a-box" style={{ left: CONV_X + 12, top: 78, width: 170, height: 34, borderRadius: 10 }} />
      <span className="cal-lp-a-txt" style={{ left: CONV_X + 22, top: 84, width: 152, whiteSpace: 'normal', fontSize: 8.5, lineHeight: 1.4 }}>
        Hi, where do I download last month’s invoice?
      </span>

      {/* The suggested answer from the knowledge base. */}
      <span
        className="cal-lp-a-box"
        style={{ left: CONV_X + 12, top: 124, width: CONV_W - 24, height: 40, borderRadius: 8, borderStyle: 'dashed' }}
      />
      <span className="cal-lp-a-txt cal-lp-a-txt--accent" style={{ left: CONV_X + 22, top: 130, fontSize: 8 }}>Suggested answer</span>
      <span className="cal-lp-a-txt" style={{ left: CONV_X + 22, top: 144, fontSize: 9, fontWeight: 600 }}>Billing → Invoices</span>

      {/* The agent's reply arriving. */}
      <span
        className="cal-lp-a-box cal-lp-a-drift"
        style={{
          left: CONV_X + CONV_W - 178,
          top: 196,
          width: 166,
          height: 34,
          borderRadius: 10,
          background: 'var(--cal-lp-accent)',
          borderColor: 'transparent',
          ['--dx' as string]: '0px',
          ['--dy' as string]: '-18px',
          ['--t' as string]: '5s',
        }}
      />
      <span
        className="cal-lp-a-txt cal-lp-a-drift"
        style={{
          left: CONV_X + CONV_W - 168,
          top: 202,
          width: 150,
          whiteSpace: 'normal',
          fontSize: 8.5,
          lineHeight: 1.4,
          color: '#fff',
          ['--dx' as string]: '0px',
          ['--dy' as string]: '-18px',
          ['--t' as string]: '5s',
        }}
      >
        It’s under Billing → Invoices. Sending the link now.
      </span>

      <span className="cal-lp-a-box" style={{ left: CONV_X + 12, top: 248, width: CONV_W - 24, height: 34, borderRadius: 8 }} />
      <span className="cal-lp-a-txt cal-lp-a-txt--dim" style={{ left: CONV_X + 22, top: 260, fontSize: 8.5 }}>Reply to Maya…</span>
      <span
        className="cal-lp-a-dot"
        style={{ left: CONV_X + CONV_W - 62, top: 256, width: 38, height: 18, borderRadius: 6, background: 'var(--cal-lp-accent)' }}
      />

      <span className="cal-lp-a-txt cal-lp-a-txt--dim" style={{ left: LIST_X + 4, bottom: 6, fontSize: 8.5 }}>
        Chats, tickets and the help center, inside attested nodes
      </span>
    </div>
  );
}
