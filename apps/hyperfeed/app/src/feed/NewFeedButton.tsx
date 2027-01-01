

/** Making a feed with the Hyperfeed installed now: only on a node. */
export interface NewFeed {
  create: () => Promise<unknown>;
  busy: boolean;
  failed: string | null;
}

export function NewFeedButton({ newFeed }: { newFeed: NewFeed }) {
  return (
    <span className="notice-action">
      <button type="button" className="primary small" disabled={newFeed.busy} onClick={() => void newFeed.create()}>
        {newFeed.busy ? "Creating…" : "Create a new feed"}
      </button>
      {newFeed.failed && <span className="err">{newFeed.failed}</span>}
    </span>
  );
}
