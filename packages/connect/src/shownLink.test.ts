import { afterEach, describe, expect, it } from "vitest";

import { DESIGN_PACKAGE, SHEETS_PACKAGE, dropTicket, parseShownLink, shownLink, withoutTicket } from "./embedLink";

const TICKET = "0f".repeat(24);
const SHEETS = "https://sheets.hyperfeed.me";
const DESIGN = "https://design.hyperfeed.me";

describe("a link that shows a sheet or a board in a document", () => {
  it("opens the place, carries the ticket where no server sees it, and reads back", () => {
    const range = { app: "book-1", item: "s1:0:0", ticket: TICKET };
    const sheet = shownLink(`${SHEETS}/1.2.0/`, SHEETS_PACKAGE, range);
    expect(sheet).toBe(`${SHEETS}/1.2.0/?open=book-1&item=s1%3A0%3A0#show-ticket=${TICKET}`);
    expect(parseShownLink(` ${sheet}\n`, SHEETS_PACKAGE, [SHEETS])).toEqual(range);
    expect(withoutTicket(sheet)).toBe(`${SHEETS}/1.2.0/?open=book-1&item=s1%3A0%3A0`);

    const board = shownLink(`${DESIGN}/`, DESIGN_PACKAGE, { app: "board-1", item: "", ticket: TICKET });
    expect(board).toBe(`${DESIGN}/boards/board-1#show-ticket=${TICKET}`);
    expect(parseShownLink(board, DESIGN_PACKAGE, [DESIGN])).toEqual({ app: "board-1", item: "", ticket: TICKET });
  });

  it("is nothing else that looks like one", () => {
    const good = `${SHEETS}/?open=book-1#show-ticket=${TICKET}`;
    for (const text of [
      `${SHEETS}/?open=book-1`,
      `see ${good}`,
      `${good} ${good}`,
      good.replace(SHEETS, "https://sheets.hyperfeed.me.evil.test"),
      good.replace("https://", "https://sheets.hyperfeed.me@"),
      good.replace("https://", "https://me:pw@"),
      good.replace("https://", "http://"),
      good.replace(TICKET, TICKET.slice(1)),
      good.replace(TICKET, `${TICKET}&x=1`),
      good.replace("book-1", "../x"),
      good.replace("?open=book-1", ""),
      `${good.replace("#", `?${"x".repeat(2_100)}#`)}`,
      "javascript:alert(1)",
      "",
    ])
      expect(parseShownLink(text, SHEETS_PACKAGE, [SHEETS]), text).toBeNull();
    expect(parseShownLink(good, SHEETS_PACKAGE, [])).toBeNull();
    expect(parseShownLink(good, DESIGN_PACKAGE, [SHEETS])).toBeNull();
  });
});

describe("the page it opens", () => {
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("takes the ticket off the address, and leaves any other fragment", () => {
    window.history.replaceState(null, "", `/boards/b1?x=1#show-ticket=${TICKET}`);
    dropTicket();
    expect(window.location.pathname + window.location.search + window.location.hash).toBe("/boards/b1?x=1");
    window.history.replaceState(null, "", "/#show-in-docs");
    dropTicket();
    expect(window.location.hash).toBe("#show-in-docs");
  });
});
