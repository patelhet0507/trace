import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError, apiBaseUrl } from "../api/client";
import { authApi } from "../api/endpoints";
import { useAuth } from "../auth/AuthContext";
import {
  Badge,
  Button,
  Card,
  Field,
  Input,
  PageHeader,
  SuccessBanner,
} from "../components/ui";
import { detectExtension } from "../extension-bridge";
import type { PingResponse } from "@trace/shared-types";
import { formatDate } from "../lib/format";

export function SettingsPage() {
  const { user, setUser, logout } = useAuth();
  const navigate = useNavigate();
  const [displayName, setDisplayName] = useState(user?.display_name ?? "");
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordNotice, setPasswordNotice] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const [extension, setExtension] = useState<"checking" | "installed" | "missing">(
    "checking",
  );
  const [ping, setPing] = useState<PingResponse | null>(null);

  useEffect(() => {
    setDisplayName(user?.display_name ?? "");
  }, [user?.display_name]);

  const checkExtension = async () => {
    setExtension("checking");
    const response = await detectExtension();
    setPing(response);
    setExtension(response ? "installed" : "missing");
  };

  useEffect(() => {
    void checkExtension();
  }, []);

  const saveProfile = async (event: FormEvent) => {
    event.preventDefault();
    setProfileBusy(true);
    setProfileError(null);
    setProfileNotice(null);
    try {
      const updated = await authApi.updateProfile({
        display_name: displayName.trim(),
      });
      setUser(updated);
      setProfileNotice("Profile updated.");
    } catch (error) {
      setProfileError(
        error instanceof ApiError ? error.message : "Could not update your profile.",
      );
    } finally {
      setProfileBusy(false);
    }
  };

  const changePassword = async (event: FormEvent) => {
    event.preventDefault();
    setPasswordError(null);
    setPasswordNotice(null);
    if (newPassword.length < 10) {
      setPasswordError("Use at least 10 characters for the new password.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("The new passwords do not match.");
      return;
    }
    setPasswordBusy(true);
    try {
      await authApi.changePassword({
        current_password: currentPassword,
        new_password: newPassword,
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordNotice("Password changed.");
    } catch (error) {
      setPasswordError(
        error instanceof ApiError ? error.message : "Could not change your password.",
      );
    } finally {
      setPasswordBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Account"
        title="Settings"
        description="Profile, password, extension connection and session controls."
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="text-sm font-semibold text-white">Profile</h2>
          <p className="mt-1 text-[11.5px] text-slate-500">
            This name appears on workflow shares you create.
          </p>
          <form className="mt-4 space-y-4" onSubmit={(event) => void saveProfile(event)}>
            {profileNotice ? <SuccessBanner message={profileNotice} /> : null}
            {profileError ? (
              <p role="alert" className="text-xs text-rose-300">
                {profileError}
              </p>
            ) : null}
            <Field label="Display name" htmlFor="settings-name">
              <Input
                id="settings-name"
                value={displayName}
                maxLength={80}
                required
                onChange={(event) => setDisplayName(event.target.value)}
              />
            </Field>
            <Field label="Email" htmlFor="settings-email" hint="Email cannot be changed yet.">
              <Input id="settings-email" value={user?.email ?? ""} disabled />
            </Field>
            <div className="flex items-center gap-3">
              <Button type="submit" size="sm" loading={profileBusy}>
                Save profile
              </Button>
              <span className="text-[10.5px] text-slate-500">
                Member since {formatDate(user?.created_at)}
              </span>
            </div>
          </form>
        </Card>

        <Card className="p-5">
          <h2 className="text-sm font-semibold text-white">Password</h2>
          <p className="mt-1 text-[11.5px] text-slate-500">
            Use a strong, unique password. Existing signed-in sessions keep
            access until their tokens expire.
          </p>
          <form className="mt-4 space-y-4" onSubmit={(event) => void changePassword(event)}>
            {passwordNotice ? <SuccessBanner message={passwordNotice} /> : null}
            {passwordError ? (
              <p role="alert" className="text-xs text-rose-300">
                {passwordError}
              </p>
            ) : null}
            <Field label="Current password" htmlFor="settings-current">
              <Input
                id="settings-current"
                type="password"
                autoComplete="current-password"
                required
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
              />
            </Field>
            <Field label="New password" htmlFor="settings-new" hint="At least 10 characters.">
              <Input
                id="settings-new"
                type="password"
                autoComplete="new-password"
                minLength={10}
                required
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
              />
            </Field>
            <Field label="Confirm new password" htmlFor="settings-confirm">
              <Input
                id="settings-confirm"
                type="password"
                autoComplete="new-password"
                required
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
              />
            </Field>
            <Button type="submit" size="sm" variant="secondary" loading={passwordBusy}>
              Change password
            </Button>
          </form>
        </Card>

        <Card className="p-5">
          <h2 className="text-sm font-semibold text-white">Extension</h2>
          <p className="mt-1 text-[11.5px] text-slate-500">
            The extension performs recording and replay locally. The dashboard imports and shares workflows.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <span className="flex items-center gap-2 text-[12px] text-slate-300">
              <span
                aria-hidden="true"
                className={
                  extension === "installed"
                    ? "h-2 w-2 rounded-full bg-emerald-400"
                    : extension === "checking"
                      ? "h-2 w-2 animate-pulse rounded-full bg-amber-400"
                      : "h-2 w-2 rounded-full bg-slate-500"
                }
              />
              {extension === "installed"
                ? `TRACE extension detected${ping ? ` v${ping.extensionVersion}` : ""}`
                : extension === "checking"
                  ? "Checking for the TRACE extension…"
                  : "TRACE extension not detected"}
            </span>
            <Button variant="secondary" size="sm" onClick={() => void checkExtension()}>
              Check again
            </Button>
          </div>
        </Card>

        <Card className="p-5">
          <h2 className="text-sm font-semibold text-white">Session &amp; data</h2>
          <div className="mt-3 space-y-2.5 text-[11.5px] leading-5 text-slate-400">
            <p>
              Access tokens are kept in this browser tab's session storage, not in a
              long-lived cookie or local storage.
            </p>
            <p>
              API endpoint: <span className="font-mono text-[10.5px] text-slate-300">{apiBaseUrl()}</span>
            </p>
            <div>
              <Badge tone="success">Local-first extension</Badge>
            </div>
          </div>
          <Button
            variant="danger"
            size="sm"
            className="mt-4"
            onClick={() => {
              logout();
              navigate("/login", { replace: true });
            }}
          >
            Sign out
          </Button>
        </Card>
      </div>
    </div>
  );
}
