import { KEYS, type Unsaved } from "../../lib/messages";
import { useStored } from "../hooks";
import { AlertIcon, Spinner } from "../icons";
import { ask } from "../rpc";

/** Finished calls not saved yet: saving now, or what is kept and when it is tried again. */
export function UnsavedCalls() {
  const all = useStored<Record<string, Unsaved>>("local", KEYS.unsaved);
  return Object.values(all ?? {}).map((u) => {
    const name = u.title ? `“${u.title}”` : "An earlier meeting";
    if (u.retryAt === 0) {
      return (
        <div className="banner" key={u.meetingId} data-testid={`unsaved-${u.meetingId}`}>
          <Spinner size={14} />
          <span className="grow">Saving {u.title ? name : "an earlier meeting"}…</span>
        </div>
      );
    }
    const kept = [u.lines > 0 && `${u.lines} ${u.lines === 1 ? "line" : "lines"}`, u.end && "its end", u.audio && "the recording", u.improve && "the switch to the improved transcript"].filter(
      (x): x is string => !!x,
    );
    const list = kept.length > 1 ? `${kept.slice(0, -1).join(", ")} and ${kept.at(-1)}` : (kept[0] ?? "the rest");
    const verb = kept.length > 1 || u.lines > 1 ? "are" : "is";
    const at = new Date(u.retryAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    return (
      <div className="banner" key={u.meetingId} data-testid={`unsaved-${u.meetingId}`}>
        <AlertIcon size={14} />
        <span className="grow">
          {name} isn't saved yet: {list} {verb} kept on this laptop. Sylence tries again at {at}.
          {u.lastError && <span className="small muted"> ({u.lastError})</span>}
        </span>
        <button className="btn link" onClick={() => void ask({ type: "retrySaving" })}>
          Try now
        </button>
      </div>
    );
  });
}
