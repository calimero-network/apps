import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FORMS_CONNECT_KEY } from '@calimero-apps/connect';
import { withRoutes } from '@calimero-apps/connect/testing';

const FORMS = 'http://forms.test';
vi.stubEnv('VITE_CALIMERO_APP_ORIGINS', JSON.stringify({ 'com.calimero.mero-forms': FORMS }));
const call = vi.fn(async (_app: string, _method: string, _args?: unknown) => ({ index: 1, result: null, events: [] }));
const view = vi.fn(async (app: string) => ({
  index: 1,
  result: app === 'p2' ? [{ id: 's9', name: 'New', order: 0, probability: 10, color: '' }] : [{ id: 's1', name: 'Lead in', order: 0, probability: 10, color: '' }],
  events: [],
}));
const signedIn = { client: withRoutes({ call, view }), target: null, source: 'b', after: () => {} };
vi.mock('../sessionContext', () => ({ useSignedIn: () => signedIn }));
vi.mock('../workspaces', () => ({
  listPipelines: async (_c: unknown, _s: unknown, org: string) =>
    org === 'org-1' ? [{ contextId: 'p1', name: 'Sales' }, { contextId: 'p2', name: 'Partners' }] : [],
}));
const { default: FormsConnect } = await import('./FormsConnect');

const opener = { postMessage: vi.fn() };
const offer = (origin: string, app = 'forms-1') =>
  window.dispatchEvent(
    new MessageEvent('message', {
      origin,
      source: opener as never,
      data: { type: 'calimero:forms-offer', app, name: 'Marketing', org: 'org-1', form: 'Contact' },
    }),
  );

beforeEach(() => {
  sessionStorage.setItem(FORMS_CONNECT_KEY, '1');
  Object.defineProperty(window, 'opener', { configurable: true, value: opener });
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.clearAllMocks();
});

describe('a tab Hyperfeed Forms opened', () => {
  it('lets the workspace in only once a person picked a pipeline, and tells Forms which', async () => {
    render(<FormsConnect />);
    offer('http://elsewhere.test', 'evil');
    offer(FORMS);
    fireEvent.change(await screen.findByLabelText('Pipeline'), { target: { value: 'p2' } });
    await screen.findByRole('option', { name: 'New' });
    expect(call).not.toHaveBeenCalled();
    expect(screen.getByText(/whole forms workspace/).textContent).toMatch(/Responses to Contact can .* forms workspace Marketing: whoever edits a form there/);
    fireEvent.click(screen.getByTestId('forms-connect-confirm'));
    await screen.findByTestId('forms-connect-done');
    expect(call).toHaveBeenCalledOnce();
    expect(call.mock.calls[0]!.slice(0, 3)).toEqual(['p2', 'connectForms', { app: 'forms-1', name: 'Marketing' }]);
    await waitFor(() =>
      expect(opener.postMessage).toHaveBeenCalledWith(
        { type: 'calimero:forms-done', pipeline: 'p2', pipelineName: 'Partners', stage: 's9', stageName: 'New' },
        FORMS,
      ),
    );
  });

  it('shows nothing in any other tab', () => {
    sessionStorage.clear();
    const { container } = render(<FormsConnect />);
    expect(container.innerHTML).toBe('');
  });
});
