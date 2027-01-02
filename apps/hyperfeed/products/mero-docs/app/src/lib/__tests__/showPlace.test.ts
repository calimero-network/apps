import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { showPlace, useShowing, type FoundPlace } from '../showPlace';

const app = vi.hoisted(() => ({ answer: (_answer: { name: string } | { failed: string }) => {}, offered: null as unknown }));
vi.mock('@calimero-apps/connect', async (original) => ({
  ...(await original<typeof import('@calimero-apps/connect')>()),
  offerEmbed: (_popup: unknown, _origins: unknown, offer: unknown, answer: typeof app.answer) => {
    app.offered = offer;
    app.answer = answer;
  },
}));

const FOUND: FoundPlace = {
  kind: 'sheet',
  place: { app: 'book', item: 'sheet-1', range: 'A1:B2' },
  href: 'http://sheets.test/mero-sheets/book/sheet-1?range=A1:B2',
};
const SPOT = { docs: 'docs-1', org: 'org-1', title: 'Plan' };
const onShown = vi.fn();
const show = (embed: string) => act(() => showPlace(FOUND, SPOT, null, async () => embed, onShown));

describe('showPlace', () => {
  const popup = { closed: false, close: vi.fn() };
  beforeEach(() => {
    vi.useFakeTimers();
    onShown.mockReset();
    popup.closed = false;
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('has the other app ask first for an address that was there already', async () => {
    await show('pasted');
    expect(app.offered).toMatchObject({ at: 'book/sheet-1/A1:B2' });
    expect(app.offered).not.toHaveProperty('ask');
    await act(() => showPlace(FOUND, { ...SPOT, ask: true }, null, async () => 'left', onShown));
    expect(app.offered).toMatchObject({ at: 'book/sheet-1/A1:B2', ask: true });
  });

  it('is on its way until the page has had time to read what was sent', async () => {
    const { result } = renderHook(() => useShowing('a'));
    await show('a');
    act(() => app.answer({ name: 'Budget' }));
    expect(onShown).toHaveBeenCalledWith('Budget', 'a');
    popup.closed = true;
    act(() => void vi.advanceTimersByTime(4_000));
    expect(result.current?.state).toBe('asking');
    act(() => void vi.advanceTimersByTime(2_000));
    expect(result.current).toBeUndefined();
  });

  it('says why when the other app refuses, is closed, or stays silent', async () => {
    const { result } = renderHook(() => useShowing('b'));
    await show('b');
    act(() => app.answer({ failed: 'You can only view it.' }));
    expect(result.current).toMatchObject({ state: 'failed', why: 'You can only view it.' });
    await show('b');
    popup.closed = true;
    act(() => void vi.advanceTimersByTime(3_000));
    expect(result.current).toMatchObject({ why: 'Hyperfeed Sheets was closed before it could show this.' });
    popup.closed = false;
    await show('b');
    act(() => void vi.advanceTimersByTime(180_000));
    expect(result.current).toMatchObject({ why: 'Hyperfeed Sheets did not answer.' });
    expect(onShown).not.toHaveBeenCalled();
  });

  it('hears an answer that lands after the window is seen closed', async () => {
    const { result } = renderHook(() => useShowing('c'));
    await show('c');
    popup.closed = true;
    act(() => void vi.advanceTimersByTime(1_000));
    act(() => app.answer({ failed: 'You can only view it.' }));
    act(() => void vi.advanceTimersByTime(3_000));
    expect(result.current).toMatchObject({ state: 'failed', why: 'You can only view it.' });
  });
});
