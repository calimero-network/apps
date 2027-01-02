// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LinksPanel, { type LinkOut } from './LinksPanel';

afterEach(() => cleanup());

const link = (id: string, active: boolean): LinkOut => ({ id, name: id, where: 'A1:B2', target: 'Budget', canStop: true, active });

describe('LinksPanel', () => {
  it('says which links no longer go out, and lets an owner stop them', async () => {
    const onUnpublish = vi.fn(async () => {});
    render(createElement(LinksPanel, {
      selection: null, workbooks: [], outgoing: [link('live', true), link('stopped', false)], incoming: [], canEdit: true,
      onPublish: vi.fn(), onPush: vi.fn(), onUnpublish, onUnlink: vi.fn(), onClose: vi.fn(),
    }));
    expect(screen.getAllByTestId('link-stopped')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Push now' })).toHaveLength(1);
    fireEvent.click(screen.getAllByRole('button', { name: 'Stop' })[1]);
    await waitFor(() => expect(onUnpublish).toHaveBeenCalledWith('stopped'));
  });
});
