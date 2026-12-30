// A range of a spreadsheet or a board, shown in the document. The other app
// sends it here; this block only names it, and links to where it is edited.

import { createBlockConfig } from '@blocknote/core';
import { createReactBlockSpec } from '@blocknote/react';
import { EmbedView } from '@/components/embeds/EmbedView';

const createEmbedBlockConfig = createBlockConfig(
  () =>
    ({
      type: 'embed',
      // `link`: the address it was pasted as, without what lets a document show it.
      propSchema: { embed: { default: '' }, link: { default: '' } },
      content: 'none',
    }) as const,
);

// No `parse` rule, as for a file: pasted HTML never becomes an embed, except one copied from a document here.
export const embedBlock = createReactBlockSpec(createEmbedBlockConfig, {
  render: ({ block }) => <EmbedView id={block.props.embed} link={block.props.link} />,
  // The id means nothing outside this app.
  toExternalHTML: () => <p />,
})();
