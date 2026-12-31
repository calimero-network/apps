import { describe, expect, it } from "vitest";

import { DESIGN_PACKAGE, SHEETS_PACKAGE, parsePlace, readSheetPath, sheetPath } from "./embedLink";

const SHEETS = "https://sheets.test";
const DESIGN = "https://design.test";
const sheets = (text: string) => parsePlace(text, SHEETS_PACKAGE, [SHEETS]);
const design = (text: string) => parsePlace(text, DESIGN_PACKAGE, [DESIGN]);

describe("the address of a sheet", () => {
  it("reads back as the place it was made from, and stays readable", () => {
    for (const place of [
      { app: "book-1", item: "sheet_2", range: "A1:C5" },
      { app: "book-1", item: "sheet_2", range: "" },
      { app: "book-1", item: "", range: "" },
    ]) {
      const path = sheetPath(place);
      expect(sheets(`${SHEETS}${path}`)).toEqual({ place, href: `${SHEETS}${path}` });
    }
    expect(sheetPath({ app: "book-1", item: "s1", range: "A1:C5" })).toBe("/mero-sheets/book-1/s1?range=A1:C5");
  });

  it("keeps a range that is none, for the page to refuse it", () => {
    expect(readSheetPath("/mero-sheets/book-1/s1", "?range=a1:b2")?.range).toBe("A1:B2");
    expect(readSheetPath("/mero-sheets/book-1/s1", "?range=junk")?.range).toBe("JUNK");
    expect(readSheetPath("/mero-sheets", "")).toBeNull();
  });
});

describe("an address pasted in a document", () => {
  it("names a sheet or a board, however the app wrote it, and drops what else it carried", () => {
    expect(sheets(` ${SHEETS}/1.2.3/mero-sheets/book-1/s1?range=A1%3AB2&invite=secret#x\n`)).toEqual({
      place: { app: "book-1", item: "s1", range: "A1:B2" },
      href: `${SHEETS}/1.2.3/mero-sheets/book-1/s1?range=A1:B2`,
    });
    expect(sheets(`${SHEETS}/?open=book-1&item=s1%3Ar%3Ac`)?.place).toEqual({ app: "book-1", item: "s1", range: "" });
    for (const path of ["/boards/b1", "/teams/t1/projects/b1", "/1.2.3/teams/t1/projects/b1/"])
      expect(design(`${DESIGN}${path}?comment=c1`)).toEqual({ place: { app: "b1", item: "", range: "" }, href: `${DESIGN}${path}` });
  });

  it("is nothing for any other text", () => {
    for (const text of [
      "",
      `${SHEETS}/`,
      `${SHEETS}/mero-sheets`,
      `${SHEETS}/mero-sheets/a/b/c`,
      `${SHEETS}/mero-sheets/%2e%2e%2fx`,
      `see ${SHEETS}/mero-sheets/book-1/s1`,
      `${SHEETS}/mero-sheets/book-1/s1 ${SHEETS}/mero-sheets/book-1/s2`,
      "https://sheets.test.evil.example/mero-sheets/book-1/s1",
      "https://sheets.test@evil.example/mero-sheets/book-1/s1",
      "https://user@sheets.test/mero-sheets/book-1/s1",
      `${SHEETS}/?open=../../x`,
      `${SHEETS}/mero-sheets/${"a".repeat(2048)}`,
    ])
      expect(sheets(text)).toBeNull();
    expect(design(`${DESIGN}/teams/t1/projects`)).toBeNull();
  });
});
