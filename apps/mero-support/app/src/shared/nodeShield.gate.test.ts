// @vitest-environment jsdom
import { nodeShieldGate } from "@calimero-apps/passkey/testing";

import { APP, connect } from "./session";

nodeShieldGate(APP, (deps) => void connect(deps));
