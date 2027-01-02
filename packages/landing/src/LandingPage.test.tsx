import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { LandingPage, type LandingConfig } from './index';

const Icon = () => null;
const config: LandingConfig = {
  name: 'Mero Test',
  packageId: 'com.calimero.test',
  tagline: 'A test app.',
  dir: 'mero-test',
  markSrc: '/favicon.svg',
  iconSrc: '/icon-512.png',
  availability: 'web',
  themeStorageKey: 'mero-test:theme',
  trust: ['one', 'two', 'three'],
  explainer: ['What it is.'],
  features: [{ icon: Icon, title: 'A feature', body: 'What it does.' }],
  docs: [{ id: 'start', heading: 'Getting started', paragraphs: ['Begin here.'] }],
  previewSteps: [{ title: 'A step', body: 'What it shows.' }],
};

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  vi.stubGlobal('scrollTo', vi.fn()); // jsdom has none
});
afterEach(cleanup);

it("shows the app's own text on each of its pages", () => {
  render(<LandingPage config={config} />);
  expect(screen.getByRole('heading', { level: 1, name: 'Mero Test' })).toBeTruthy();
  expect(screen.getByText('A feature')).toBeTruthy();
  fireEvent.click(screen.getAllByRole('link', { name: 'Docs' })[0]!);
  expect(screen.getByText('Begin here.')).toBeTruthy();
  fireEvent.click(screen.getAllByRole('link', { name: 'Preview' })[0]!);
  expect(screen.getByText('What it shows.')).toBeTruthy();
});

it("starts the app's sign-in, or opens the app for someone signed in", () => {
  const onConnect = vi.fn();
  const onOpenApp = vi.fn();
  const { rerender } = render(<LandingPage config={config} onConnect={onConnect} />);
  fireEvent.click(screen.getAllByRole('button', { name: 'Sign in' })[0]!);
  expect(onConnect).toHaveBeenCalledOnce();
  rerender(<LandingPage config={config} onConnect={onConnect} isAuthenticated onOpenApp={onOpenApp} />);
  fireEvent.click(screen.getAllByRole('button', { name: 'Open application' })[0]!);
  expect(onOpenApp).toHaveBeenCalledOnce();
});

it("keeps the theme choice under the app's key too", () => {
  render(<LandingPage config={config} />);
  fireEvent.click(screen.getByRole('button', { name: /dark/i }));
  expect(localStorage.getItem('mero-test:theme')).toBe('dark');
});
