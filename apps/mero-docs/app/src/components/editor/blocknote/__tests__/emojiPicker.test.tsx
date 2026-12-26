import { describe, expect, it } from 'vitest';

import { EMOJI_MENU } from '../EmojiPicker';
import { typingEditor } from './editorTyping';

describe('the emoji picker', () => {
  it('stays shut in a time, so the next Enter breaks the line', () => {
    const { editor, menus, type } = typingEditor('We go live at ', [EMOJI_MENU]);
    type('11:00.');
    expect(menus.store.state?.show).toBeFalsy();
    editor.unmount();
  });

  it('opens on a colon that starts a word', () => {
    const { editor, menus, type } = typingEditor('Well done ', [EMOJI_MENU]);
    type(':ta');
    expect(menus.store.state).toMatchObject({ show: true, triggerCharacter: ':', query: 'ta' });
    editor.unmount();
  });
});
