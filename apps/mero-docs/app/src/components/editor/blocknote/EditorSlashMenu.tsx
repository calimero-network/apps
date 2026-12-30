// The / menu, drawn in the app's popover look instead of BlockNote's Mantine one.

import { useCallback } from 'react';
import { filterSuggestionItems } from '@blocknote/core/extensions';
import { SuggestionMenuController } from '@blocknote/react';

import { SlashMenu } from '@/components/editor/SlashMenu';
import { SLASH_TRIGGER, slashMenuItems, type SlashItem, type PickFiles } from './slashMenu';
import type { DriveEditor } from './schema';

export function EditorSlashMenu({
  editor,
  pickFiles,
}: {
  editor: DriveEditor;
  pickFiles?: PickFiles;
}) {
  const getItems = useCallback(
    async (query: string) =>
      filterSuggestionItems(slashMenuItems(editor, pickFiles), query),
    [editor, pickFiles],
  );
  return (
    <SuggestionMenuController
      triggerCharacter={SLASH_TRIGGER}
      getItems={getItems}
      suggestionMenuComponent={SlashMenu}
      onItemClick={(item: SlashItem) => item.onItemClick()}
    />
  );
}
