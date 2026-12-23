import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { Brand } from "../components/Brand";
import { Button, Field, Input } from "../components/ui";

function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="relative min-h-screen overflow-hidden bg-ink text-slate-100">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(900px 420px at 80% -10%, rgba(124,92,255,0.20), transparent 60%), radial-gradient(700px 340px at 0% 20%, rgba(78,168,255,0.12), transparent 60%)",
        }}
      />
      <div className="relative mx-auto flex min-h-screen w-full max-w-md flex-col justify-center px-5 py-12">
        <Link to="/" className="mb-8 self-start" aria-label="TRACE home">
          <Brand />
        </Link>
        <div className="rounded-3xl border border-white/10 bg-panel/80 p-6 shadow-[0_30px_80px_-20px_rgba(2,6,18,0.9)] backdrop-blur sm:p-8">
          {children}
        </div>
        <p className="mt-6 text-center text-[11px] leading-5 text-slate-500">
          Local-first recording and replay in the extension. Your account keeps
          workflows and replay history in sync.
        </p>
      </div>
    </div>
  );
}

function authErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return "Invalid email or password.";
    if (error.status === 409) return "An account with this email already exists.";
    return error.message;
  }
  return "Something went wrong. Try again.";
}

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const from =
    (location.state as { from?: string } | null)?.from ?? "/app";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(email.trim(), password);
      navigate(from, { replace: true });
    } catch (reason) {
      setError(authErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout>
      <h1 className="text-2xl font-semibold tracking-[-0.02em] text-white">
        Welcome back
      </h1>
      <p className="mt-1.5 text-sm text-slate-400">
        Sign in to your TRACE workspace.
      </p>
      <form className="mt-6 space-y-4" onSubmit={(event) => void submit(event)}>
        {error ? (
          <div
            role="alert"
            className="rounded-xl border border-rose-400/25 bg-rose-400/[0.07] px-3 py-2 text-xs text-rose-200"
          >
            {error}
          </div>
        ) : null}
        <Field label="Email" htmlFor="login-email">
          <Input
            id="login-email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="you@example.com"
          />
        </Field>
        <Field label="Password" htmlFor="login-password">
          <Input
            id="login-password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="••••••••••"
          />
        </Field>
        <Button type="submit" className="w-full" loading={busy}>
          Sign in
        </Button>
      </form>
      <p className="mt-5 text-center text-xs text-slate-500">
        New to TRACE?{" "}
        <Link to="/register" className="font-semibold text-brand-2 hover:underline">
          Create an account
        </Link>
      </p>
    </AuthLayout>
  );
}

export function RegisterPage() {
  const { register } = useAuth();
  const navigate = useNavigate();
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (password.length < 10) {
      setError("Use at least 10 characters for your password.");
      return;
    }
    if (password !== confirm) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await register({
        email: email.trim(),
        password,
        display_name: displayName.trim(),
      });
      navigate("/app", { replace: true });
    } catch (reason) {
      setError(authErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout>
      <h1 className="text-2xl font-semibold tracking-[-0.02em] text-white">
        Create your account
      </h1>
      <p className="mt-1.5 text-sm text-slate-400">
        Sync workflows and replay history across your devices.
      </p>
      <form className="mt-6 space-y-4" onSubmit={(event) => void submit(event)}>
        {error ? (
          <div
            role="alert"
            className="rounded-xl border border-rose-400/25 bg-rose-400/[0.07] px-3 py-2 text-xs text-rose-200"
          >
            {error}
          </div>
        ) : null}
        <Field label="Display name" htmlFor="register-name">
          <Input
            id="register-name"
            required
            maxLength={80}
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            placeholder="Ada Lovelace"
          />
        </Field>
        <Field label="Email" htmlFor="register-email">
          <Input
            id="register-email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="you@example.com"
          />
        </Field>
        <Field
          label="Password"
          htmlFor="register-password"
          hint="At least 10 characters."
        >
          <Input
            id="register-password"
            type="password"
            autoComplete="new-password"
            required
            minLength={10}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="••••••••••"
          />
        </Field>
        <Field label="Confirm password" htmlFor="register-confirm">
          <Input
            id="register-confirm"
            type="password"
            autoComplete="new-password"
            required
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            placeholder="••••••••••"
          />
        </Field>
        <Button type="submit" className="w-full" loading={busy}>
          Create account
        </Button>
      </form>
      <p className="mt-5 text-center text-xs text-slate-500">
        Already have an account?{" "}
        <Link to="/login" className="font-semibold text-brand-2 hover:underline">
          Sign in
        </Link>
      </p>
    </AuthLayout>
  );
}
