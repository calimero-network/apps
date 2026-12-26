// The : emoji picker, BlockNote's own but for when it opens. Its default opens on every
// colon, and an open menu takes the next Enter: "at 11:00" then lost its line break.

import { GridSuggestionMenuController } from '@blocknote/react';

import { startsWord } from './docLinks';

export const EMOJI_MENU = { triggerCharacter: ':', shouldOpen: startsWord };

export function EmojiPicker() {
  return <GridSuggestionMenuController {...EMOJI_MENU} columns={10} minQueryLength={2} />;
}
