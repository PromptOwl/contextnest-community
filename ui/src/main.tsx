import React from "react";
import ReactDOM from "react-dom/client";
import { Toaster } from "sonner";
import App from "./App";
import { SetupPage } from "./pages/setup/SetupPage";
import { SignedOutPage } from "./pages/signed-out/SignedOutPage";
import { AuthProvider } from "./auth/AuthContext";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { ReadCacheProvider } from "./lib/query-provider";
import { BreadcrumbProvider } from "./lib/breadcrumb";
import { landingAttribution } from "./lib/analytics";
import "./index.css";

// Before the first render: App keeps a copy of the address to return to after
// sign-in, and `ph_did` must be out of it by then.
landingAttribution();

const root = ReactDOM.createRoot(document.getElementById("root")!);

// The public pages (`ctx setup` opens the first): no account, so none of the auth tree.
const PublicPage = { "/setup": SetupPage, "/signed-out": SignedOutPage }[window.location.pathname];
if (PublicPage) {
  root.render(
    <React.StrictMode>
      <PublicPage />
    </React.StrictMode>,
  );
} else root.render(
  <React.StrictMode>
    <ErrorBoundary>
      {/* Outside AuthProvider: its login/logout handlers call into the api
          module's invalidation hooks, which this provider registers. */}
      <ReadCacheProvider>
        <AuthProvider>
          <BreadcrumbProvider>
            <App />
          </BreadcrumbProvider>
          {/* Mounted at the root so it never unmounts during view swaps.
              A Toaster inside App's conditional return tree gets torn down
              on logout (auth flip → <Login /> branch), which throws away
              any toast queued in the same tick. */}
          <Toaster richColors position="bottom-right" />
        </AuthProvider>
      </ReadCacheProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);
