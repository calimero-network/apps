/**
 * A spreadsheet's own address: the workbook, the sheet, and the cells selected
 * when there is more than one. It is kept in the address bar while the workbook
 * is open, so it can be copied from there, and it only says where to go: whoever
 * opens it sees what they already reach.
 */
import { captureOpenAt, keepOpenAt, readSheetPath, sheetPath } from '@calimero-apps/connect';
import { APP_ROUTE } from '../config';
import { rangeRef, type Rect } from '../spreadsheet/refs';

/** Before anything renders: notes the place this tab opens at, for `useWorkspace` to open and the page to go to. */
export function capturePlace(location: Pick<Location, 'pathname' | 'search'> = window.location): void {
  captureOpenAt();
  const at = readSheetPath(location.pathname, location.search);
  if (at) keepOpenAt(at);
}

/** The cells `rect` names in an address, or empty for a single one. */
export const addressRange = (rect: Rect | null): string =>
  rect && (rect.top !== rect.bottom || rect.left !== rect.right)
    ? rangeRef({ row: rect.top, col: rect.left }, { row: rect.bottom, col: rect.right })
    : '';

/** The route while workbook `app` is open on `sheet`; the list's, with none open. */
export const addressOf = (app: string | null, sheet: string | null, selection: Rect | null): string =>
  app ? sheetPath({ app, item: sheet ?? '', range: sheet ? addressRange(selection) : '' }) : APP_ROUTE;
