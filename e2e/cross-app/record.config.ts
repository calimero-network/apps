// Records the landing clips (landing-media.record.ts) on the cluster and dev servers of the tests.
import base from "./playwright.config.ts";

export default { ...base, testMatch: "landing-media.record.ts", timeout: 300_000, workers: 1 };
