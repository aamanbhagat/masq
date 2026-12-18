// Backing profiles up into one password-locked file, and restoring them from one: on this computer or another.
// A backup holds each profile's settings, browser data (cookies, sign-ins, history; not caches), saved logins and
// warm-up. A whole-app backup holds everything in this Masq, to move it to a new computer.
import { useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { useDismiss } from "./Sheets";
import { errorText, plural } from "../kit/format";
import type { RestoreResult } from "../kit/api";
import type { Profile } from "../kit/models";
import { MiddleText } from "./ProfileList";
import { askOpenPaths, askSavePath, Button, InlineNotice, Input, ProgressView, Sheet, SheetLayout, Spacer, StackedField } from "../ui";

const MIN_PASSWORD = 8;
const EXT = "masqbackup";

function sizeText(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

function PasswordFields({ password, setPassword, again, setAgain, disabled }: { password: string; setPassword: (s: string) => void; again?: string; setAgain?: (s: string) => void; disabled: boolean }) {
  const short = password !== "" && [...password].length < MIN_PASSWORD;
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

/** Asks for a password, then where to save, and writes the backup: of these profiles, or (`whole`) of everything. */
export function BackupSheet({ profiles, whole = false }: { profiles: Profile[]; whole?: boolean }) {
  useStore();
  const app = useApp();
  const dismiss = useDismiss();
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [done, setDone] = useState<{ path: string; bytes: number; count: number; locked: string[] } | undefined>(undefined);
  const open = profiles.filter((p) => app.isActive(p.id));
  const ready = [...password].length >= MIN_PASSWORD && again === password && open.length === 0 && (whole || profiles.length > 0);
  const one = !whole && profiles.length === 1 ? profiles[0].name : undefined;

  const run = () =>
    void (async () => {
      // Today's date as this computer has it: the UTC date is yesterday's or tomorrow's for part of each day.
      const now = new Date();
      const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      const name = whole ? `Masq ${today}` : (one ?? `${profiles.length} profiles`);
      const path = await askSavePath(`${name.replace(/[^\p{L}\p{N}_.-]+/gu, "_")}.${EXT}`, [EXT]);
      if (!path) return;
      setBusy(true);
      setError(undefined);
      try {
        const got = whole
          ? await app.api.backupApp(path, password)
          : await app.api.backupProfiles(
              profiles.map((p) => p.id),
              path,
              password,
            );
        setDone({ path, bytes: got.bytes, count: got.profiles, locked: got.locked_cookies });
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
        title={whole ? "Back up everything" : one ? `Back up ${one}` : `Back up ${plural(profiles.length, "profile")}`}
        message={
          whole
            ? "One file with everything in this Masq: the profiles with their cookies, sign-ins and history, groups, flows and schedules, run history, proxies, warm-ups, saved logins, extensions and settings. Restore it with Masq on the new computer before adding anything there. It is locked with the password you choose: without it, nobody can open it, Masq included."
            : "One file with the settings, cookies and sign-ins, history, saved logins and warm-up. Restore it here or on another computer with Masq. It is locked with the password you choose: without it, nobody can open it, Masq included."
        }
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
            <InlineNotice tone="success" title="Backed up." text={`${whole ? "Everything, with " : ""}${plural(done.count, "profile")}, ${sizeText(done.bytes)}.`} />
            <StackedField title="Saved to">
              <MiddleText text={done.path} title={done.path} className="mono selectable" />
            </StackedField>
            {done.locked.length > 0 && (
              <InlineNotice
                tone="caution"
                title="Sign-ins of some profiles stay on this computer."
                text={`Masq couldn't read the cookies of ${done.locked.join(", ")}: ${done.locked.length === 1 ? "its" : "their"} browser or license key isn't on this computer. Restored here they work; on another computer those sites ask to sign in again. Open ${done.locked.length === 1 ? "it" : "each"} once, then back up again.`}
              />
            )}
          </>
        ) : (
          <>
            {open.length > 0 && <InlineNotice tone="caution" text={`Close ${open.map((p) => p.name).join(", ")} first: a browser changes its files while it is open.`} />}
            {whole && <InlineNotice tone="info" text="Downloaded browsers aren't in it: Masq downloads them again on the new computer. Unpacked extensions from your own folders aren't in it either." />}
            <PasswordFields password={password} setPassword={setPassword} again={again} setAgain={setAgain} disabled={busy} />
            {busy && (
              <div className="m-hstack">
                <ProgressView size={13} label="Backing up" /> <span>Reading each profile's cookies, then writing the backup. That takes a few seconds a profile, and a minute for one with a lot of data.</span>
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
export function RestoreSheet({ file }: { file?: string }) {
  useStore();
  const app = useApp();
  const dismiss = useDismiss();
  const [path, setPath] = useState<string | undefined>(file);
  const [password, setPassword] = useState("");
  // Kept on the app, not here: quitting has to know a restore is going on.
  const busy = app.restoring;
  const [error, setError] = useState<string | undefined>(undefined);
  const [done, setDone] = useState<RestoreResult | undefined>(undefined);

  const choose = () =>
    void (async () => {
      const got = (await askOpenPaths({ types: [EXT] }))[0];
      if (got) {
        setPath(got);
        setError(undefined);
      }
    })();

  const [stopping, setStopping] = useState(false);

  const run = () => {
    if (!path) return;
    setStopping(false);
    setError(undefined);
    app.restoring = true;
    void (async () => {
      try {
        const got = await app.api.restoreBackup(path, password);
        setDone(got);
        setPassword("");
        // Restored by now: a list that can't be read again is told as that, not as a failed restore.
        await app.attempt(async () => {
          await app.reload();
          if (got.app) await app.loadSettings(); // the rest is told by the core's change events
        });
      } catch (e) {
        setError(errorText(e));
      }
      app.restoreEnded(); // a quit that waited for it goes on now
    })();
  };
  const quitting = busy && app.quitAfterRestore !== undefined;

  return (
    // Not closed while it runs: it has to be there to say what a quit is waiting for.
    <Sheet open={true} onCancel={busy ? () => {} : dismiss}>
      <SheetLayout
        title="Restore from a backup"
        message="Makes the profiles in a Masq backup file, with their cookies and sign-ins, saved logins and warm-up. Profiles already here are left as they are. A backup of a whole Masq restores everything, into a Masq with nothing in it yet."
        width={520}
        actions={
          done ? (
            <>
              {done.ids?.length === 1 && (
                <Button
                  onClick={() => {
                    dismiss();
                    app.openProfile(done.ids![0]);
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
          ) : quitting ? (
            <>
              <Button
                destructive
                onClick={() => {
                  setStopping(true);
                  app.stopRestore();
                }}
                disabled={stopping}
              >
                Stop and Undo It
              </Button>
              <Spacer />
              <Button keyboardShortcut="cancelAction" onClick={() => (app.quitAfterRestore = undefined)} disabled={stopping}>
                Don't Quit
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
            {done.app ? (
              <InlineNotice
                tone="success"
                title="Restored everything."
                text={`${plural(done.profiles ?? 0, "profile")} and ${plural(done.flows ?? 0, "flow")}, with the groups, schedules, run history, proxies, warm-ups, saved logins, extensions and settings.`}
              />
            ) : (
              <InlineNotice tone="success" title="Restored." text={`${(done.ids ?? []).map((id) => app.name(id)).join(", ")}.`} />
            )}
            {done.app && (done.paused_warmups > 0 || (done.paused_schedules ?? 0) > 0) ? (
              <InlineNotice
                tone="info"
                text="Schedules are turned off and warm-ups are paused, so the same accounts aren't driven from two computers at once. Turn them on again once the proxies work here and the old computer no longer runs them."
              />
            ) : (
              done.paused_warmups > 0 && (
                <InlineNotice
                  tone="info"
                  text={
                    done.paused_warmups === 1
                      ? "The warm-up is paused. Resume it from the Warm-up tab once the proxy works on this computer."
                      : `${done.paused_warmups} warm-ups are paused. Resume each from its profile's Warm-up tab once its proxy works on this computer.`
                  }
                />
              )
            )}
            {done.app && <InlineNotice tone="info" text="Masq downloads each profile's browser the first time it opens here. Sites stay signed in: each profile's cookies go back in when it first opens." />}
            {done.telegram_off && (
              <InlineNotice
                tone="info"
                title="The Telegram bot is turned off."
                text="The backup's bot came over turned off, with its token and linked accounts, because two computers can't read one bot. Turn it on in Settings → Telegram once the old computer no longer runs it."
              />
            )}
            {done.api_error && <InlineNotice tone="caution" title="The Automation API couldn't start." text={`${done.api_error} Choose another port in Settings.`} />}
            {(done.without_launch_args ?? 0) > 0 && (
              <InlineNotice
                tone="info"
                title="Launch arguments were left out."
                text={`${plural(done.without_launch_args ?? 0, "profile")} in the backup had launch arguments. They change how the browser starts, so a backup doesn't bring them: add them again on the profile's Extensions tab if you want them.`}
              />
            )}
            {done.missing_extensions.length > 0 && (
              <InlineNotice
                tone="caution"
                title="Some extensions aren't on this computer."
                text={`${done.missing_extensions.join(", ")}. Add them again from the Extensions tab: the profiles open without them until then.`}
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
            {quitting ? (
              <InlineNotice
                tone="info"
                title={stopping ? "Stopping the restore…" : "Finishing the restore…"}
                text={
                  stopping
                    ? "Undoing what it did so far. Masq quits when that is done."
                    : "Masq quits when it is done. Stop it now and what it did so far is undone; run it again later."
                }
              />
            ) : (
              busy && (
                <div className="m-hstack">
                  <ProgressView size={13} label="Restoring" /> <span>Unlocking and unpacking the backup.</span>
                </div>
              )
            )}
            {error !== undefined && <InlineNotice tone="error" text={error} title="Couldn't restore." />}
          </>
        )}
      </SheetLayout>
    </Sheet>
  );
}
