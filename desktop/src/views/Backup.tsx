// Backing profiles up into one password-locked file, and restoring them from one: on this computer or another.
// A backup holds each profile's settings, browser data (cookies, sign-ins, history; not caches), saved logins and
// warm-up.
import { useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { useDismiss } from "./Sheets";
import { errorText, plural } from "../kit/format";
import type { Profile } from "../kit/models";
import { MiddleText } from "./ProfileList";
import { askOpenPaths, askSavePath, Button, InlineNotice, Input, ProgressView, Sheet, SheetLayout, Spacer, StackedField } from "../ui";

const MIN_PASSWORD = 8;
const EXT = "masqbackup";

function sizeText(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

function PasswordFields({ password, setPassword, again, setAgain, disabled }: { password: string; setPassword: (s: string) => void; again?: string; setAgain?: (s: string) => void; disabled: boolean }) {
  const short = password !== "" && password.length < MIN_PASSWORD;
  const differ = again !== undefined && again !== "" && again !== password;
  return (
    <>
      <StackedField title="Password" error={setAgain && short ? `At least ${MIN_PASSWORD} characters.` : undefined}>
        <Input value={password} onChange={setPassword} type="password" aria-label="Password" disabled={disabled} data-autofocus={setAgain ? true : undefined} />
      </StackedField>
      {setAgain && (
        <StackedField title="Password again" error={differ ? "The two passwords aren't the same." : undefined}>
          <Input value={again ?? ""} onChange={setAgain} type="password" aria-label="Password again" disabled={disabled} />
        </StackedField>
      )}
    </>
  );
}

/** Asks for a password, then where to save, and writes the backup. */
export function BackupSheet({ profiles }: { profiles: Profile[] }) {
  useStore();
  const app = useApp();
  const dismiss = useDismiss();
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [done, setDone] = useState<{ path: string; bytes: number; locked: string[] } | undefined>(undefined);
  const open = profiles.filter((p) => app.isActive(p.id));
  const ready = password.length >= MIN_PASSWORD && again === password && open.length === 0 && profiles.length > 0;
  const one = profiles.length === 1 ? profiles[0].name : undefined;

  const run = () =>
    void (async () => {
      const safe = (one ?? `${profiles.length} profiles`).replace(/[^\p{L}\p{N}_.-]+/gu, "_");
      const path = await askSavePath(`${safe}.${EXT}`, [EXT]);
      if (!path) return;
      setBusy(true);
      setError(undefined);
      try {
        const got = await app.api.backupProfiles(
          profiles.map((p) => p.id),
          path,
          password,
        );
        setDone({ path, bytes: got.bytes, locked: got.locked_cookies });
        setPassword("");
        setAgain("");
      } catch (e) {
        setError(errorText(e));
      }
      setBusy(false);
    })();

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title={one ? `Back up ${one}` : `Back up ${plural(profiles.length, "profile")}`}
        message="One file with the settings, cookies and sign-ins, history, saved logins and warm-up. Restore it here or on another computer with Masq. It is locked with the password you choose: without it, nobody can open it, Masq included."
        width={520}
        actions={
          done ? (
            <>
              <Spacer />
              <Button kind="primary" keyboardShortcut="defaultAction" onClick={dismiss}>
                Done
              </Button>
            </>
          ) : (
            <>
              <Spacer />
              <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
                Cancel
              </Button>
              <Button kind="primary" keyboardShortcut="defaultAction" onClick={run} disabled={busy || !ready}>
                {busy ? "Backing Up…" : "Choose Where to Save…"}
              </Button>
            </>
          )
        }
      >
        {done ? (
          <>
            <InlineNotice tone="success" title="Backed up." text={`${plural(profiles.length, "profile")}, ${sizeText(done.bytes)}.`} />
            <StackedField title="Saved to">
              <MiddleText text={done.path} title={done.path} className="mono selectable" />
            </StackedField>
            {done.locked.length > 0 && (
              <InlineNotice
                tone="caution"
                title="Sign-ins of some profiles stay on this computer."
                text={`${done.locked.join(", ")} ${done.locked.length === 1 ? "saves" : "save"} cookies locked to this computer's keychain (Portable cookies is off). Restored here they work; on another computer those sites ask to sign in again. Turn on Portable cookies on the Compatibility tab before signing in to make them move.`}
              />
            )}
          </>
        ) : (
          <>
            {open.length > 0 && <InlineNotice tone="caution" text={`Close ${open.map((p) => p.name).join(", ")} first: a browser changes its files while it is open.`} />}
            <PasswordFields password={password} setPassword={setPassword} again={again} setAgain={setAgain} disabled={busy} />
            {busy && (
              <div className="m-hstack">
                <ProgressView size={13} label="Backing up" /> <span>Writing the backup. A profile with a lot of data takes a minute.</span>
              </div>
            )}
            {error !== undefined && <InlineNotice tone="error" text={error} title="Couldn't back up." />}
          </>
        )}
      </SheetLayout>
    </Sheet>
  );
}

/** Chooses a backup file, takes its password and makes the profiles in it. */
export function RestoreSheet() {
  useStore();
  const app = useApp();
  const dismiss = useDismiss();
  const [path, setPath] = useState<string | undefined>(undefined);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [done, setDone] = useState<{ ids: string[]; missing: string[]; paused: number } | undefined>(undefined);

  const choose = () =>
    void (async () => {
      const got = (await askOpenPaths({ types: [EXT] }))[0];
      if (got) {
        setPath(got);
        setError(undefined);
      }
    })();

  const run = () => {
    if (!path) return;
    setBusy(true);
    setError(undefined);
    void (async () => {
      try {
        const got = await app.api.restoreBackup(path, password);
        await app.reload();
        setDone({ ids: got.ids, missing: got.missing_extensions, paused: got.paused_warmups });
        setPassword("");
      } catch (e) {
        setError(errorText(e));
      }
      setBusy(false);
    })();
  };

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title="Restore from a backup"
        message="Makes the profiles in a Masq backup file, with their cookies and sign-ins, saved logins and warm-up. Profiles already here are left as they are."
        width={520}
        actions={
          done ? (
            <>
              {done.ids.length === 1 && (
                <Button
                  onClick={() => {
                    dismiss();
                    app.openProfile(done.ids[0]);
                  }}
                >
                  Open Profile
                </Button>
              )}
              <Spacer />
              <Button kind="primary" keyboardShortcut="defaultAction" onClick={dismiss}>
                Done
              </Button>
            </>
          ) : (
            <>
              <Spacer />
              <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
                Cancel
              </Button>
              <Button kind="primary" keyboardShortcut="defaultAction" onClick={run} disabled={busy || !path || password === ""}>
                {busy ? "Restoring…" : "Restore"}
              </Button>
            </>
          )
        }
      >
        {done ? (
          <>
            <InlineNotice tone="success" title="Restored." text={`${done.ids.map((id) => app.name(id)).join(", ")}.`} />
            {done.paused > 0 && <InlineNotice tone="info" text="The warm-up is paused. Resume it from the Warm-up tab once the proxy works on this computer." />}
            {done.missing.length > 0 && (
              <InlineNotice
                tone="caution"
                title="Some extensions aren't on this computer."
                text={`${done.missing.join(", ")}. Add them again from the Extensions tab: the profiles open without them until then.`}
              />
            )}
          </>
        ) : (
          <>
            <StackedField title="Backup file">
              <div className="m-hstack">
                {path ? <MiddleText text={path} title={path} className="mono selectable" /> : <span style={{ color: "var(--text3)" }}>No file chosen</span>}
                <Spacer />
                <Button onClick={choose} disabled={busy} data-autofocus>
                  {path ? "Choose Another…" : "Choose File…"}
                </Button>
              </div>
            </StackedField>
            {path && <PasswordFields password={password} setPassword={setPassword} disabled={busy} />}
            {busy && (
              <div className="m-hstack">
                <ProgressView size={13} label="Restoring" /> <span>Unlocking and unpacking the backup.</span>
              </div>
            )}
            {error !== undefined && <InlineNotice tone="error" text={error} title="Couldn't restore." />}
          </>
        )}
      </SheetLayout>
    </Sheet>
  );
}
