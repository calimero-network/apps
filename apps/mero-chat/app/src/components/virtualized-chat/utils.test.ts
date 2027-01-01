import { describe, expect, it } from "vitest";

import { markdownParser } from "../../utils/markdownParser";
import { sanitizeHtml } from "./utils";

describe("a message's markup", () => {
  it("looks the way Chat draws it, not the way it asks to", () => {
    expect(
      sanitizeHtml(
        '<p style="position:fixed;inset:0">hi <span class="fixed mention z-50" id="x">@al</span></p>',
      ),
    ).toBe('<p>hi <span class="mention">@al</span></p>');
    expect(sanitizeHtml('<p class="absolute inset-0">hi</p>')).toBe(
      "<p>hi</p>",
    );
  });

  it("keeps mentions, lists and formatting", () => {
    const mention = markdownParser("hi @al.b and @everyone", ["al.b"]);
    expect(sanitizeHtml(mention)).toBe(mention.replace(/'/g, '"'));
    const list =
      '<ol><li data-list="bullet" class="ql-indent-1"><strong>a</strong></li></ol>';
    expect(sanitizeHtml(list)).toBe(list);
  });

  it("opens every link in a new tab", () => {
    expect(
      sanitizeHtml(
        '<a href="https://calimero.network" target="_self">site</a>',
      ),
    ).toBe(
      '<a href="https://calimero.network" target="_blank" rel="noopener noreferrer">site</a>',
    );
  });
});
