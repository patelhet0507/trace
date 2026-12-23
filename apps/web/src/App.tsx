import { Navigate, Route, Routes, useParams } from "react-router-dom";
import { AuthProvider, useAuth } from "./auth/AuthContext";
import { ProtectedRoute, PublicOnlyRoute } from "./auth/ProtectedRoute";
import { AppShell } from "./components/AppShell";
import { LoginPage, RegisterPage } from "./pages/AuthPages";
import { OverviewPage } from "./pages/OverviewPage";
import { ReplayHistoryPage } from "./pages/ReplayHistoryPage";
import { SettingsPage } from "./pages/SettingsPage";
import { ShareLinkLanding, SharePreviewPage } from "./pages/SharePreviewPage";
import { SharedWithMePage } from "./pages/SharedWithMePage";
import { WorkflowDetailPage } from "./pages/WorkflowDetailPage";
import { WorkflowsPage } from "./pages/WorkflowsPage";

function RootRedirect() {
  const { user, loading } = useAuth();
  if (loading) return null;
  return <Navigate to={user ? "/app" : "/login"} replace />;
}

function PublicShareRoute() {
  const { token } = useParams<{ token: string }>();
  return token ? <SharePreviewPage token={token} /> : <Navigate to="/r" replace />;
}

function NotFoundPage() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-ink px-6 text-center text-slate-300">
      <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-brand-2">404</p>
      <h1 className="text-2xl font-semibold text-white">Page not found</h1>
      <p className="max-w-sm text-sm text-slate-500">
        The page you requested does not exist in this TRACE workspace.
      </p>
      <a href="/app" className="mt-2 text-xs font-semibold text-brand-2 hover:underline">
        Back to the dashboard
      </a>
    </div>
  );
}

export function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="/" element={<RootRedirect />} />
        <Route element={<PublicOnlyRoute />}>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
        </Route>

        <Route element={<ProtectedRoute />}>
          <Route path="/app" element={<AppShell />}>
            <Route index element={<OverviewPage />} />
            <Route path="workflows" element={<WorkflowsPage />} />
            <Route path="workflows/:workflowId" element={<WorkflowDetailPage />} />
            <Route path="shared" element={<SharedWithMePage />} />
            <Route path="replays" element={<ReplayHistoryPage />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>
        </Route>

        <Route path="/r" element={<ShareLinkLanding />} />
        <Route path="/r/:token" element={<PublicShareRoute />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </AuthProvider>
  );
}
