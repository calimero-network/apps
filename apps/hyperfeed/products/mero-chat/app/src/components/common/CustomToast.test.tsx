import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { notificationPreview } from "../../utils/plainText";
import { CustomToast } from "./CustomToast";

it("shows a message's text as it was typed, tags included", () => {
  const message = notificationPreview("<p>use &lt;b&gt;bold&lt;/b&gt;</p>");
  render(
    <CustomToast
      title="New message"
      message={message}
      type="channel"
      onClose={vi.fn()}
    />,
  );
  expect(screen.getByText("use <b>bold</b>")).toBeTruthy();
});
