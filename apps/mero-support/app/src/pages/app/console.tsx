/**
 * The console's entry, loaded when first opened (App.tsx): with it come mero-design's toasts,
 * which only the console shows, so the landing page's first load does not carry mero-design.
 */
import React from 'react';
import { ToastProvider } from '@calimero-network/mero-design';

import AppPage from './AppPage';
import DevAppPage from './DevAppPage';

/** The console on a cluster. */
export function ClusterConsole(): React.ReactElement {
  return (
    <ToastProvider>
      <AppPage />
    </ToastProvider>
  );
}

/** The console on the devserver. */
export function DevConsole(): React.ReactElement {
  return (
    <ToastProvider>
      <DevAppPage />
    </ToastProvider>
  );
}
