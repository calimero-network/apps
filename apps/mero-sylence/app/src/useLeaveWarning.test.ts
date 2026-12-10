import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useLeaveWarning } from "./useLeaveWarning";

function leave(): Event {
  const e = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(e);
  return e;
}

describe("useLeaveWarning", () => {
  it("asks before the page closes only while busy", () => {
    const { rerender, unmount } = renderHook(({ busy }) => useLeaveWarning(busy), { initialProps: { busy: false } });
    expect(leave().defaultPrevented).toBe(false);
    rerender({ busy: true });
    expect(leave().defaultPrevented).toBe(true);
    rerender({ busy: false });
    expect(leave().defaultPrevented).toBe(false);
    rerender({ busy: true });
    unmount();
    expect(leave().defaultPrevented).toBe(false);
  });
});
