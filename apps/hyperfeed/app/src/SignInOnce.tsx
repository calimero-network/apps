import { useContext, useState } from "react";
import { describeError } from "@calimero-apps/connect";
import { stopOpening } from "@calimero-apps/passkey";
import { SessionContext } from "./session";
import { asksEachApp, setAsksEachApp } from "./openable";

/** Whether signing in to Hyperfeed signs this browser in to its other apps too. */
export function SignInOnce() {
  const api = useContext(SessionContext);
  const session = api?.session;
  const [once, setOnce] = useState(() => !asksEachApp());
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The sign-in to `merod local`, and the demo's, open nothing.
  if (session?.status !== "signed-in" || session.target.kind !== "cloud") return null;
  const { client } = session;
  const change = async (on: boolean) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      if (!on) await stopOpening(client, api?.store);
      setAsksEachApp(!on);
      setOnce(on);
      setNote(
        on
          ? "Starts the next time you sign in to Hyperfeed."
          : "Each app asks for your passkey from now on. Apps already open stay signed in until you sign out.",
      );
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="panel wide" aria-labelledby="h-sign-in-once">
      <h2 id="h-sign-in-once">Sign in once</h2>
      <label className="check">
        <input type="checkbox" checked={once} disabled={busy} onChange={(e) => void change(e.target.checked)} />
        <span>Signing in to Hyperfeed opens your other Hyperfeed apps in this browser</span>
      </label>
      <p className="muted">
        Pass always asks for your passkey, and so does every change that needs it, such as a new organization or an invite. Signing
        out of Hyperfeed, or of an app it opened, signs this browser out of all of those. Pass stays open until you sign out of it.
      </p>
      {note && <p role="status">{note}</p>}
      {error && (
        <div className="error" role="alert">
          <span>{error}</span>
        </div>
      )}
    </section>
  );
}
