// A profile's saved logins: each site's username, password and 2FA secret, with the live 2FA code. Flows type them
// in with {{ logins["example.com"].password }} and .code. Passwords are shown only when asked, and stored locked
// with a key kept in the system's keychain (a private key file on Linux).
import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { useDismiss } from "./Sheets";
import { errorText } from "../kit/format";
import type { Login, LoginCode, LoginInput } from "../kit/models";
import { copyText, platform } from "../native";
import { Alert, Button, Icon, InlineNotice, Input, Menu, Panel, ProgressView, Sheet, SheetLayout, Spacer, StackedField, TextArea } from "../ui";
import "./Logins.css";

/** Where the key that locks saved logins is kept: as core's logins.rs keeps it on each system. */
const KEY_PLACE =
  platform === "mac"
    ? "the key is kept in this Mac's Keychain."
    : platform === "windows"
      ? "the key is kept in Windows Credential Manager."
      : "the key is kept in a file beside Masq's data that only your account can read.";

export function LoginsTab({ profileId, name }: { profileId: string; name: string }) {
  useStore();
  const app = useApp();
  const [logins, setLogins] = useState<Login[] | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [removing, setRemoving] = useState<Login | undefined>(undefined);
  const noSheet = app.sheet === undefined;

  // Again when a sheet closes: it may have saved one.
  useEffect(() => {
    let gone = false;
    app.api
      .listLogins(profileId)
      .then((l) => !gone && (setLogins(l), setError(undefined)))
      .catch((e) => !gone && setError(errorText(e)));
    return () => {
      gone = true;
    };
  }, [app, profileId, noSheet]);

  const remove = (l: Login) =>
    void app.attempt(async () => {
      await app.api.deleteLogin(l.id);
      setLogins((all) => all?.filter((x) => x.id !== l.id));
      app.notify(`Login for ${l.site} deleted`);
    });

  const add = () => (app.sheet = { kind: "login", profileId });
  return (
    <>
      <Panel
        title="Saved logins"
        note={
          <>
            Flows type them in with <code className="lg-code">{'{{ logins["example.com"].password }}'}</code> and <code className="lg-code">.code</code> for the 2FA
            code. They are stored locked; {KEY_PLACE}
          </>
        }
      >
        {error !== undefined && <InlineNotice tone="error" text={error} title="Couldn't read the saved logins." />}
        {logins === undefined && error === undefined ? (
          <ProgressView size={14} label="Loading" />
        ) : logins?.length === 0 ? (
          <div className="lg-empty">
            <span className="lg-emptyicon" aria-hidden="true">
              <Icon name="key" size={16} />
            </span>
            <span className="lg-emptytext">No saved logins yet. Keep the accounts {name} signs in to here, with their 2FA secrets, so the code is always at hand.</span>
            <Button icon="plus" onClick={add}>
              Add Login
            </Button>
          </div>
        ) : (
          <>
            <div className="lg-list" role="list" aria-label="Saved logins">
              {logins?.map((l) => <LoginRow key={l.id} login={l} onEdit={() => (app.sheet = { kind: "login", profileId, login: l })} onRemove={() => setRemoving(l)} />)}
            </div>
            <div className="m-hstack">
              <Button icon="plus" onClick={add}>
                Add Login
              </Button>
            </div>
          </>
        )}
      </Panel>
      <Alert
        open={removing !== undefined}
        title={`Delete the login for ${removing?.site ?? "this site"}?`}
        message="Its password and 2FA secret are deleted from Masq. Flows that type it in will stop at that step."
        buttons={[
          { label: "Cancel", role: "cancel" },
          { label: "Delete Login", role: "destructive", action: () => removing && remove(removing) },
        ]}
        onClose={() => setRemoving(undefined)}
      />
    </>
  );
}

function LoginRow({ login, onEdit, onRemove }: { login: Login; onEdit: () => void; onRemove: () => void }) {
  const app = useApp();
  const [password, setPassword] = useState<string | undefined>(undefined);
  // A shown password is hidden again once the login is saved anew, so an old one is never left on screen.
  useEffect(() => setPassword(undefined), [login.updated_at]);

  const reveal = async () => (await app.api.revealLogin(login.id)).password;
  const copy = (what: string, text: string) => void copyText(text).then(() => app.notify(`${what} copied`), () => app.notify(`${what} couldn't be copied.`, true));
  const copyPassword = () => void app.attempt(async () => copy("Password", password ?? (await reveal())));

  return (
    <div className="lg-row" role="listitem">
      <div className="lg-site">
        <span className="lg-mark" aria-hidden="true">
          {login.site.charAt(0).toUpperCase()}
        </span>
        <div className="lg-lines">
          <span className="lg-sitename" title={login.site}>{login.site}</span>
          <span className="lg-user selectable" title={[login.username, login.note].filter((x) => x !== "").join(" · ") || undefined}>
            {login.username || <span className="lg-none">No username</span>}
            {login.note !== "" && <span className="lg-note"> · {login.note}</span>}
          </span>
        </div>
      </div>
      <div className="lg-password">
        {login.has_password ? (
          <>
            <span className={password === undefined ? "lg-dots" : "mono selectable"} title={password}>{password ?? "••••••••"}</span>
            <Button
              kind="icon"
              icon={password === undefined ? "eye" : "eye.slash"}
              title={password === undefined ? "Show password" : "Hide password"}
              aria-label={password === undefined ? `Show the password for ${login.site}` : `Hide the password for ${login.site}`}
              onClick={() => (password === undefined ? void app.attempt(async () => setPassword(await reveal())) : setPassword(undefined))}
            />
            <Button kind="icon" icon="doc.on.doc" title="Copy password" aria-label={`Copy the password for ${login.site}`} onClick={copyPassword} />
          </>
        ) : (
          <span className="lg-none">No password</span>
        )}
      </div>
      <div className="lg-totp">{login.has_totp ? <LiveCode login={login} onCopy={(code) => copy("2FA code", code)} /> : <span className="lg-none">No 2FA</span>}</div>
      <Menu
        kind="icon"
        icon="ellipsis"
        small
        align="end"
        title="More"
        aria-label={`More for ${login.site}`}
        items={[
          { label: "Edit…", icon: "slider.horizontal.3", action: onEdit },
          login.username !== "" && { label: "Copy Username", icon: "person", action: () => copy("Username", login.username) },
          { divider: true },
          { label: "Delete…", icon: "trash", destructive: true, action: onRemove },
        ]}
      />
    </div>
  );
}

/** The 2FA code now, with the time it has left; a new one is fetched when it runs out. */
function LiveCode({ login, onCopy }: { login: Login; onCopy: (code: string) => void }) {
  const app = useApp();
  const [code, setCode] = useState<LoginCode | undefined>(undefined);
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const [now, setNow] = useState(() => Date.now());
  const got = useRef(0);

  useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asking = false;
    /** When the code shown runs out. */
    let ends = 0;
    const fetch = () => {
      clearTimeout(timer);
      asking = true;
      app.api
        .loginCode(login.id)
        .then((c) => {
          if (gone) return;
          got.current = Date.now();
          ends = got.current + c.left * 1000;
          setCode(c);
          setFailed(undefined);
          timer = setTimeout(fetch, c.left * 1000 + 150);
        })
        .catch((e) => {
          if (gone) return;
          ends = 0;
          setFailed(errorText(e));
          timer = setTimeout(fetch, 10_000); // the keychain question dismissed, the core busy: asked again
        })
        .finally(() => (asking = false));
    };
    fetch();
    const tick = setInterval(() => {
      setNow(Date.now());
      // A timer stands still while the computer sleeps: a code that ran out meanwhile is replaced now.
      if (!asking && ends > 0 && Date.now() > ends + 1000) fetch();
    }, 1000);
    return () => {
      gone = true;
      clearTimeout(timer);
      clearInterval(tick);
    };
  }, [app, login.id, login.updated_at]);

  if (failed !== undefined) {
    return (
      <span className="lg-none" title={failed}>
        <Icon name="exclamationmark.triangle" size={11} /> Code unavailable
      </span>
    );
  }
  if (!code) return <ProgressView size={11} label="Loading the code" />;
  const left = Math.max(0, code.left - Math.floor((now - got.current) / 1000));
  const shown = code.code.length === 6 ? `${code.code.slice(0, 3)} ${code.code.slice(3)}` : code.code;
  return (
    <button type="button" className={`lg-codebtn${left <= 5 ? " lg-ending" : ""}`} onClick={() => onCopy(code.code)} title="Copy the 2FA code" aria-label={`2FA code ${code.code}, ${left} seconds left. Copy`}>
      <span className="mono">{shown}</span>
      <span className="lg-ring" style={{ ["--left" as string]: `${(left / code.period) * 100}%` }} aria-hidden="true" />
      <span className="lg-left">{left}s</span>
    </button>
  );
}

/** Adds or edits one login. Nothing is stored until Save. */
export function LoginSheet({ profileId, login }: { profileId: string; login?: Login }) {
  useStore();
  const app = useApp();
  const dismiss = useDismiss();
  const editing = login !== undefined;
  const [site, setSite] = useState(login?.site ?? "");
  const [username, setUsername] = useState(login?.username ?? "");
  const [note, setNote] = useState(login?.note ?? "");
  // Left undefined while editing: the stored one is kept unless something is typed (or it is removed).
  const [password, setPassword] = useState<string | undefined>(editing ? undefined : "");
  const [totp, setTotp] = useState<string | undefined>(editing ? undefined : "");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const changed =
    !editing ||
    site.trim() !== login.site ||
    username.trim() !== login.username ||
    note.trim() !== login.note ||
    password !== undefined ||
    totp !== undefined;

  const save = () => {
    setBusy(true);
    setError(undefined);
    const input: LoginInput = { id: login?.id, profile_id: profileId, site, username, note, password, totp };
    void (async () => {
      try {
        const saved = await app.api.saveLogin(input);
        dismiss();
        app.notify(editing ? `Login for ${saved.site} saved` : `Login for ${saved.site} added`);
      } catch (e) {
        setError(errorText(e));
        setBusy(false);
      }
    })();
  };

  // The field the person just asked for ("Change or Remove", "Add"): it takes the keyboard as it appears, as the
  // button they pressed is gone.
  const [opened, setOpened] = useState<"password" | "totp" | undefined>(undefined);
  const kept = (has: boolean | undefined, what: string, change: () => void) => (
    <div className="lg-kept">
      <span>{has ? `The saved ${what} is kept.` : `No ${what} saved.`}</span>
      <Button kind="textLink" onClick={change}>
        {has ? "Change or Remove" : "Add"}
      </Button>
    </div>
  );

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title={editing ? `Edit the login for ${login.site}` : "Add a login"}
        message="Saved for this profile only. The password and 2FA secret are stored locked."
        width={520}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={save} disabled={busy || !changed || site.trim() === ""}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </>
        }
      >
        <StackedField title="Site" hint="Its address, like example.com. Flows find the login by it.">
          <Input value={site} onChange={setSite} prompt="example.com" aria-label="Site" data-autofocus={!editing || undefined} />
        </StackedField>
        <StackedField title="Username or email">
          <Input value={username} onChange={setUsername} aria-label="Username or email" data-autofocus={editing || undefined} />
        </StackedField>
        <StackedField title="Password">
          {password === undefined ? (
            kept(login?.has_password, "password", () => {
              setOpened("password");
              setPassword("");
            })
          ) : (
            <div className="m-hstack">
              <Input
                value={password}
                onChange={setPassword}
                type={showPassword ? "text" : "password"}
                mono={showPassword}
                aria-label="Password"
                boxStyle={{ flex: "1 1 auto" }}
                data-autofocus={editing || undefined}
                autoFocus={opened === "password"}
              />
              <Button
                kind="icon"
                icon={showPassword ? "eye.slash" : "eye"}
                title={showPassword ? "Hide" : "Show"}
                aria-label={showPassword ? "Hide the password" : "Show the password"}
                onClick={() => setShowPassword((s) => !s)}
              />
            </div>
          )}
          {editing && password === "" && login.has_password && <span className="lg-hint">Left empty, the saved password is removed.</span>}
        </StackedField>
        <StackedField title="2FA secret" hint="The line of letters and digits the site shows under “can't scan the code?”, or the otpauth:// link in its QR code. Masq then makes the 6-digit codes.">
          {totp === undefined ? (
            kept(login?.has_totp, "2FA secret", () => {
              setOpened("totp");
              setTotp("");
            })
          ) : (
            <Input value={totp} onChange={setTotp} mono prompt="JBSW Y3DP EHPK 3PXP" aria-label="2FA secret" autoFocus={opened === "totp"} />
          )}
          {editing && totp === "" && login.has_totp && <span className="lg-hint">Left empty, the saved 2FA secret is removed.</span>}
        </StackedField>
        <StackedField title="Note">
          <TextArea value={note} onChange={setNote} height={52} aria-label="Note" placeholder="Recovery email, security answers' hint…" />
        </StackedField>
        {error !== undefined && <InlineNotice tone="error" text={error} />}
      </SheetLayout>
    </Sheet>
  );
}
