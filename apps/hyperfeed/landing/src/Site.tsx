import { lazy, Suspense } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AppPage, AppsPage } from "./AppPages";
import DocsPage from "./DocsPage";
import LandingPage from "./LandingPage";

/** The app's own screens, loaded only by someone who tries them. */
const Demo = lazy(() => import("./Demo"));

/** Hyperfeed's site: what it is, a page for each of its apps, its docs, and a demo with no account. Signing in is the app's (`../app`). */
export function Site() {
  return (
    <BrowserRouter>
      <Suspense fallback={null}>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/apps" element={<AppsPage />} />
          <Route path="/apps/:slug" element={<AppPage />} />
          <Route path="/docs" element={<DocsPage />} />
          <Route path="/demo/*" element={<Demo />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
