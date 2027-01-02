import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeroDocsClient } from '@/generated/client';
import { useFolderFiles } from '../useFolderFiles';

vi.mock('@/calimero/react', () => ({ useMero: () => ({ admin: null }) }));
const stream = vi.hoisted(() => ({ on: (_id: string, _event?: { data: unknown }) => {} }));
vi.mock('@/hooks/useContextEvents', () => ({
  useContextEvents: (_id: string, on: typeof stream.on) => {
    stream.on = on;
  },
}));

const link = (shows: string) => ({ id: 'l1', name: 'Budget', url: 'http://sheets.test/x', embed: 'embed-1', shows });
const list = vi.fn();
const client = { listFolderFiles: list } as unknown as MeroDocsClient;
const shown = (id: string) => ({ data: { EmbedChanged: { id } } });

describe('useFolderFiles', () => {
  beforeEach(() => list.mockReset());

  it('reads again when a view comes while the link it belongs to is still being read', async () => {
    let answer = (_files: unknown[]) => {};
    list.mockReturnValueOnce(new Promise((resolve) => (answer = resolve))).mockResolvedValue([link('sheet')]);
    const { result } = renderHook(() => useFolderFiles('docs-1', client));
    act(() => stream.on('docs-1', shown('embed-1')));
    await act(async () => answer([link('')]));
    await waitFor(() => expect(result.current.files).toEqual([link('sheet')]));
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('does not read again for a view no link of the folder shows', async () => {
    list.mockResolvedValue([link('sheet')]);
    const { result } = renderHook(() => useFolderFiles('docs-1', client));
    act(() => stream.on('docs-1', shown('embed-2')));
    await waitFor(() => expect(result.current.files).toHaveLength(1));
    act(() => stream.on('docs-1', shown('embed-2')));
    expect(list).toHaveBeenCalledTimes(1);
  });
});
