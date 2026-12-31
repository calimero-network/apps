// What the / menu offers: the blocks the app supports in sentence case, and
// links that open the @ picker for a document or for a section.

import {
  FileText,
  Hash,
  Heading1,
  Heading2,
  Heading3,
  ImageIcon,
  ImageUp,
  List,
  Paperclip,
  PenTool,
  Pilcrow,
  Table2,
  type LucideIcon,
} from 'lucide-react';
import type { Dictionary } from '@blocknote/core';
import {
  getDefaultSlashMenuItems,
  SuggestionMenu,
} from '@blocknote/core/extensions';
import {
  blockTypeSelectItems as defaultBlockTypeSelectItems,
  type BlockTypeSelectItem,
} from '@blocknote/react';
import type { SlashMenuItem } from '@/components/editor/SlashMenu';
import type { EmbedKind } from '@/lib/embeds';
import { DOC_LINK_TRIGGER } from './docLinks';
import type { DriveEditor } from './schema';

export const SLASH_TRIGGER = '/';
export const SECTION_LINK_TRIGGER = '#'; // the section picker's menu; typing # never opens it
const LINKS_GROUP = 'Links';
const MEDIA_GROUP = 'Media';
const APPS_GROUP = 'From other apps';
// The blocks offered anywhere, by BlockNote's slash_menu key; the schema allows more than the app shows.
const HEADING_BLOCKS = ['heading', 'heading_2', 'heading_3'] as const;
const BASIC_BLOCKS = ['bullet_list', 'paragraph'] as const;
const BASIC_BLOCK_TYPES = ['paragraph', 'bulletListItem']; // BASIC_BLOCKS as block types, for the toolbar
const PLATFORM_MOD = /^(⌘|Ctrl)-/; // how BlockNote's badge spells Mod on this platform

export type SlashItem = SlashMenuItem & {
  aliases: string[];
  onItemClick: () => void;
};

const ICONS: Record<string, LucideIcon> = {
  heading: Heading1,
  heading_2: Heading2,
  heading_3: Heading3,
  bullet_list: List,
  paragraph: Pilcrow,
};

const sentenceCase = (text: string) =>
  text.charAt(0) + text.slice(1).toLowerCase();

/** What the file chooser offers: any file, or pictures (shrunk, or as they are). */
export type PickFiles = (what: 'file' | 'image' | 'original') => void;

/** Picks something of another app to show, for the apps this cluster has. */
export interface PickEmbed {
  kinds: EmbedKind[];
  pick: (kind: EmbedKind) => void;
}

const EMBED_ITEMS: Record<EmbedKind, Pick<SlashItem, 'title' | 'aliases' | 'icon'>> = {
  sheet: { title: 'Spreadsheet', aliases: ['sheet', 'sheets', 'table', 'cells', 'embed'], icon: Table2 },
  design: { title: 'Design board', aliases: ['design', 'board', 'drawing', 'canvas', 'embed'], icon: PenTool },
};

/** `pickFiles` and `pickEmbed` are left out for someone who may not add those, and their items with them. */
export function slashMenuItems(
  editor: DriveEditor,
  pickFiles?: PickFiles,
  pickEmbed?: PickEmbed,
): SlashItem[] {
  const openPicker = (trigger: string) => () =>
    editor.getExtension(SuggestionMenu)?.openSuggestionMenu(trigger);
  const blocks = getDefaultSlashMenuItems(editor).map((item) => ({
    key: item.key,
    title: sentenceCase(item.title),
    group: sentenceCase(item.group ?? ''),
    aliases: item.aliases ?? [],
    shortcut: item.badge?.replace(PLATFORM_MOD, 'Mod-'),
    icon: ICONS[item.key] ?? Pilcrow,
    onItemClick: item.onItemClick,
  }));
  const pick = (keys: readonly string[]) =>
    blocks.filter((item) => keys.includes(item.key));
  return [
    ...pick(HEADING_BLOCKS),
    {
      key: 'doc_link',
      title: 'Link to a document',
      group: LINKS_GROUP,
      aliases: ['link', 'doc', 'document', 'page', 'mention'],
      icon: FileText,
      onItemClick: openPicker(DOC_LINK_TRIGGER),
    },
    {
      key: 'section_link',
      title: 'Link to a section',
      group: LINKS_GROUP,
      aliases: ['link', 'section', 'heading', 'anchor'],
      icon: Hash,
      onItemClick: openPicker(SECTION_LINK_TRIGGER),
    },
    ...pick(BASIC_BLOCKS),
    ...(pickFiles
      ? [
          {
            key: 'image',
            title: 'Image',
            group: MEDIA_GROUP,
            aliases: ['picture', 'photo', 'upload', 'img'],
            icon: ImageIcon,
            onItemClick: () => pickFiles('image'),
          },
          {
            key: 'image_original',
            title: 'Image, original quality',
            group: MEDIA_GROUP,
            aliases: ['original', 'full size', 'quality'],
            icon: ImageUp,
            onItemClick: () => pickFiles('original'),
          },
          {
            key: 'file',
            title: 'File',
            group: MEDIA_GROUP,
            aliases: ['pdf', 'attachment', 'attach', 'upload', 'word', 'excel', 'zip', 'video'],
            icon: Paperclip,
            onItemClick: () => pickFiles('file'),
          },
        ]
      : []),
    ...(pickEmbed?.kinds ?? []).map((kind) => ({
      key: kind,
      group: APPS_GROUP,
      ...EMBED_ITEMS[kind],
      onItemClick: () => pickEmbed?.pick(kind),
    })),
  ];
}

/** The formatting toolbar's block type choices, cut to the same blocks as the / menu. */
export function blockTypeSelectItems(dict: Dictionary): BlockTypeSelectItem[] {
  const offered = ({ type, props }: BlockTypeSelectItem) =>
    type === 'heading'
      ? !props?.isToggleable && Number(props?.level) <= HEADING_BLOCKS.length
      : BASIC_BLOCK_TYPES.includes(type);
  return defaultBlockTypeSelectItems(dict)
    .filter(offered)
    .map((item) => ({ ...item, name: sentenceCase(item.name) }));
}
