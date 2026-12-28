import { AppListing, PasskeySignIn } from "@calimero-apps/passkey";
import "@calimero-apps/passkey/passkey.css";
import { BrandLockup } from "./brand";
import { askedApp } from "./openApp";
import { openable } from "./openable";
import { LISTING, useSessionApi } from "./session";

/** Hyperfeed's site (`../landing`). */
const SITE_URL: string = import.meta.env.VITE_HYPERFEED_SITE_URL || "https://hyperfeed.me/";

/**
 * The one sign-in for Hyperfeed and its apps: a passkey, or a new account with
 * a new one. An app that sent someone here is named, and opens once they are in.
 */
export function Login() {
  const api = useSessionApi();
  const { session } = api;
  const app = askedApp();
  return (
    <main className="login">
      <section className="login-card" aria-labelledby="login-title">
        <BrandLockup size={28} />
        <h1 id="login-title">{app ? `Sign in to open ${app.name}` : "Sign in to Hyperfeed"}</h1>
        {session.status === "listing" ? (
          <AppListing {...LISTING} />
        ) : (
          <>
            <p className="login-text">
              {app ? `${app.name} is part of Hyperfeed. It opens as soon as you are signed in.` : "One account for your feed and every Hyperfeed app."}
            </p>
            {openable().length > 0 && (
              <p className="login-text">Signing in here also signs you in to the other apps in this browser. Pass always asks again.</p>
            )}
            <PasskeySignIn api={api} />
          </>
        )}
        <a className="login-about" href={SITE_URL}>
          About Hyperfeed
        </a>
      </section>
    </main>
  );
}
