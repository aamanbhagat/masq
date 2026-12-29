// A profile's saved logins: each site's username, password and 2FA secret, with the live 2FA code. Flows type them
// in with {{ logins["example.com"].password }} and .code. Passwords are shown only when asked, and stored locked
// with a key kept in the system's keychain (a private key file on Linux).
import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { useDismiss } from "./Sheets";
import { readTextFile, writeTextFile } from "../app/files";
import { errorText, plural } from "../kit/format";
import type { Login, LoginCode, LoginCsvImportResult, LoginInput, Passkey, ProfileFields } from "../kit/models";
import { chooseFile, chooseSaveFile, copyText, platform } from "../native";
import { Alert, Button, Icon, InlineNotice, Input, Menu, Panel, ProgressView, Segmented, Sheet, SheetLayout, Spacer, StackedField, Switch, TextArea } from "../ui";
import "./Logins.css";

/** Where the key that locks saved logins is kept: as core's logins.rs keeps it on each system. */
const KEY_PLACE =
  platform === "mac"
    ? "the key is kept in this Mac's Keychain."
    : platform === "windows"
      ? "the key is kept in Windows Credential Manager."
      : "the key is kept in a file beside Masq's data that only your account can read.";

export function LoginsTab({ profileId, name, fields, active }: { profileId: string; name: string; fields: ProfileFields; active: boolean }) {
  useStore();
  const app = useApp();
  const [logins, setLogins] = useState<Login[] | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [removing, setRemoving] = useState<Login | undefined>(undefined);
  const [exporting, setExporting] = useState(false);
  const noSheet = app.sheet === undefined;

  // Again when a sheet closes: it may have saved or imported one.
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

  const exportCsv = (format: "apple" | "chrome") => {
    setExporting(true);
    void (async () => {
      try {
        const res = await app.api.exportLoginsCsv(profileId, format);
        const path = await chooseSaveFile({
          title: format === "apple" ? "Export for Apple Passwords / iCloud" : "Export CSV for Chrome",
          defaultPath: res.filename,
          filters: [{ name: "CSV", extensions: ["csv"] }],
        });
        if (!path) return;
        await writeTextFile(path, res.csv);
        app.notify(`Exported ${plural(res.count, "login")} to CSV`);
      } catch (e) {
        app.notify(errorText(e), true);
      } finally {
        setExporting(false);
      }
    })();
  };

  const add = () => (app.sheet = { kind: "login", profileId });
  const importCsv = () => (app.sheet = { kind: "importLogins", profileId, name });
  const csvActions = (
    <>
      <Button icon="square.and.arrow.down" onClick={importCsv}>
        Import CSV…
      </Button>
      <Menu
        kind="secondary"
        icon="square.and.arrow.up"
        disabled={exporting || !logins || logins.length === 0}
        align="end"
        items={[
          { label: "Apple Passwords / iCloud (.csv)", icon: "key", action: () => exportCsv("apple") },
          { label: "Chrome / Chromium (.csv)", icon: "doc.text", action: () => exportCsv("chrome") },
        ]}
      >
        {exporting ? "Exporting…" : "Export"}
      </Menu>
    </>
  );

  return (
    <>
      <Panel
        title="Saved logins"
        note={
          <>
            Flows type them in with <code className="lg-code">{'{{ logins["example.com"].password }}'}</code> and <code className="lg-code">.code</code> for the 2FA
            code. You can import from Apple Passwords / iCloud Keychain, Chrome, or Bitwarden CSV. They are stored locked; {KEY_PLACE}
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
            <span className="lg-emptytext">No saved logins yet. Add them manually or import a CSV from Apple Passwords / iCloud Keychain, Chrome, or Bitwarden.</span>
            <Button icon="plus" onClick={add}>
              Add Login
            </Button>
            <Button icon="square.and.arrow.down" onClick={importCsv}>
              Import CSV…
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
              {csvActions}
            </div>
          </>
        )}
      </Panel>
      <PasskeysPanel profileId={profileId} name={name} fields={fields} active={active} />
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

function PasskeysPanel({ profileId, name, fields, active }: { profileId: string; name: string; fields: ProfileFields; active: boolean }) {
  useStore();
  const app = useApp();
  const isFirefox = fields.engine === "aliasmode-firefox";
  const enabled = fields.passkeys === true;
  const savedProfile = app.profiles.find((p) => p.id === profileId);
  const toggleDirty = savedProfile !== undefined && Boolean(savedProfile.passkeys) !== enabled;
  const [passkeys, setPasskeys] = useState<Passkey[] | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [removing, setRemoving] = useState<Passkey | undefined>(undefined);
  const version = app.passkeysVersion;

  useEffect(() => {
    let gone = false;
    app.api
      .listPasskeys(profileId)
      .then((items) => !gone && (setPasskeys(items), setError(undefined)))
      .catch((e) => !gone && setError(errorText(e)));
    return () => {
      gone = true;
    };
  }, [app, profileId, version]);

  const remove = (pk: Passkey) =>
    void app.attempt(async () => {
      await app.api.deletePasskey(pk.id);
      setPasskeys((all) => all?.filter((x) => x.id !== pk.id));
      app.notify(`Passkey for ${pk.rp_id} deleted`);
    });

  const copy = (what: string, text: string) => void copyText(text).then(() => app.notify(`${what} copied`), () => app.notify(`${what} couldn't be copied.`, true));

  return (
    <>
      <Panel
        title="Passkeys"
        note={
          <>
            Built-in per-profile WebAuthn passkeys stored encrypted with the same key as Saved logins.{" "}
            {isFirefox
              ? "Requires a Chromium engine (AliasMode Chromium, CloakBrowser, or Clearcote)."
              : "Custom builds cannot trigger macOS iCloud Keychain / Touch ID directly, so Masq provides its own per-profile authenticator."}
          </>
        }
      >
        <div className="m-vstack" style={{ gap: 10 }}>
          <Switch checked={enabled} disabled={isFirefox && !enabled} onChange={(v) => app.setField("passkeys", v)}>
            Use built-in passkeys in {name}
          </Switch>
          {isFirefox && (
            <InlineNotice
              tone="info"
              text="AliasMode Firefox does not support CDP WebAuthn virtual authenticators. Switch this profile to AliasMode Chromium, CloakBrowser, or Clearcote to use passkeys."
            />
          )}
          {!isFirefox && active && toggleDirty && (
            <InlineNotice tone="info" text="Save changes and restart this profile for the passkeys switch to take effect." />
          )}
          {error !== undefined && <InlineNotice tone="error" text={error} title="Couldn't read saved passkeys." />}
          {passkeys === undefined && error === undefined ? (
            <ProgressView size={14} label="Loading" />
          ) : passkeys?.length === 0 ? (
            <div className="lg-empty">
              <span className="lg-emptyicon" aria-hidden="true">
                <Icon name="person.badge.shield.checkmark" size={16} />
              </span>
              <span className="lg-emptytext">
                {enabled
                  ? "No passkeys saved yet. Open this profile and register a passkey on any site — it will be encrypted and listed here automatically."
                  : "Turn on built-in passkeys above (and save) to let sites create and verify passkeys inside this profile."}
              </span>
            </div>
          ) : (
            <div className="lg-list" role="list" aria-label="Saved passkeys">
              {passkeys?.map((pk) => {
                const shortId = pk.credential_id.length > 14 ? `${pk.credential_id.slice(0, 6)}…${pk.credential_id.slice(-6)}` : pk.credential_id;
                return (
                  <div className="lg-pk-row" role="listitem" key={pk.id}>
                    <div className="lg-site">
                      <span className="lg-mark" aria-hidden="true">
                        <Icon name="person.badge.shield.checkmark" size={14} />
                      </span>
                      <div className="lg-lines">
                        <span className="lg-sitename" title={pk.rp_id}>{pk.rp_id}</span>
                        <span className="lg-user selectable" title={pk.user_name || undefined}>
                          {pk.user_name || <span className="lg-none">No username</span>}
                        </span>
                      </div>
                    </div>
                    <span className="mono lg-pk-id" title={pk.credential_id}>
                      {shortId}
                    </span>
                    <span className="lg-pk-meta" title={`Sign count: ${pk.sign_count}`}>
                      {plural(pk.sign_count, "use")} · {pk.is_resident ? "Passkey" : "Non-res."}
                    </span>
                    <Menu
                      kind="icon"
                      icon="ellipsis"
                      small
                      align="end"
                      title="More"
                      aria-label={`More for ${pk.rp_id} passkey`}
                      items={[
                        { label: "Copy Site (RP ID)", icon: "doc.on.doc", action: () => copy("Site", pk.rp_id) },
                        { label: "Copy Credential ID", icon: "key", action: () => copy("Credential ID", pk.credential_id) },
                        { divider: true },
                        { label: "Delete…", icon: "trash", destructive: true, action: () => setRemoving(pk) },
                      ]}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Panel>
      <Alert
        open={removing !== undefined}
        title={`Delete the passkey for ${removing?.rp_id ?? "this site"}?`}
        message="It will be removed from Masq and from the open browser if running. You won't be able to sign in with it unless you have another login method on that site."
        buttons={[
          { label: "Cancel", role: "cancel" },
          { label: "Delete Passkey", role: "destructive", action: () => removing && remove(removing) },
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

const FORMAT_LABELS: Record<LoginCsvImportResult["format"], string> = {
  apple: "Apple Passwords / iCloud",
  chrome: "Chrome / Chromium",
  bitwarden: "Bitwarden",
  csv: "CSV",
};

/** Imports saved logins from Apple Passwords / iCloud Keychain, Chrome, or Bitwarden CSV. */
export function ImportLoginsSheet({ profileId, name }: { profileId: string; name: string }) {
  useStore();
  const app = useApp();
  const dismiss = useDismiss();
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState<string | undefined>(undefined);
  const [onExists, setOnExists] = useState<"skip" | "update">("skip");
  const [preview, setPreview] = useState<LoginCsvImportResult | undefined>(undefined);
  const [parseError, setParseError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const trimmed = csv.trim();
    if (trimmed === "") {
      setPreview(undefined);
      setParseError(undefined);
      return;
    }
    let gone = false;
    const timer = setTimeout(() => {
      app.api
        .importLoginsCsv(profileId, csv, onExists, true)
        .then((res) => !gone && (setPreview(res), setParseError(undefined)))
        .catch((e) => !gone && (setPreview(undefined), setParseError(errorText(e))));
    }, 180);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [app, profileId, csv, onExists]);

  const pickFile = () => {
    void (async () => {
      try {
        const path = await chooseFile({
          title: "Choose a passwords CSV file",
          filters: [{ name: "CSV", extensions: ["csv"] }],
        });
        if (!path) return;
        const text = await readTextFile(path);
        setCsv(text);
        setFileName(path.split(/[\\/]/).pop());
      } catch (e) {
        setParseError(errorText(e));
      }
    })();
  };

  const runImport = () => {
    setBusy(true);
    setParseError(undefined);
    void (async () => {
      try {
        const res = await app.api.importLoginsCsv(profileId, csv, onExists, false);
        dismiss();
        const parts: string[] = [];
        if (res.added > 0) parts.push(`${res.added} added`);
        if (res.updated > 0) parts.push(`${res.updated} updated`);
        if (res.skipped > 0) parts.push(`${res.skipped} skipped`);
        if (res.failed > 0) parts.push(`${res.failed} failed`);
        app.notify(`Imported into ${name}: ${parts.join(", ") || "no changes"}`, res.failed > 0 && res.added === 0 && res.updated === 0);
      } catch (e) {
        setParseError(errorText(e));
        setBusy(false);
      }
    })();
  };

  const willChange = preview ? preview.added + preview.updated : 0;

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title={`Import logins into ${name}`}
        message="On macOS, export from the Passwords app (File → Export Passwords…) or Safari, or use a Chrome or Bitwarden CSV. Passwords and 2FA codes are stored encrypted in Masq."
        width={580}
        actions={
          <>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={runImport} disabled={busy || !preview || willChange === 0}>
              {busy ? "Importing…" : willChange > 0 ? `Import ${plural(willChange, "Login")}` : "Import"}
            </Button>
          </>
        }
      >
        <div className="m-hstack" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <div className="m-hstack">
            <Button icon="doc.text" onClick={pickFile} disabled={busy}>
              Choose CSV File…
            </Button>
            {fileName && <span className="lg-note">{fileName}</span>}
          </div>
          <Segmented
            value={onExists}
            onChange={(v) => setOnExists(v as "skip" | "update")}
            options={[
              { value: "skip", label: "Skip existing" },
              { value: "update", label: "Update existing" },
            ]}
          />
        </div>
        <StackedField title="Or paste CSV text" hint="Supports Apple Passwords (Title,URL,Username,Password,Notes,OTPAuth), Chrome, and Bitwarden formats.">
          <TextArea
            value={csv}
            onChange={(v) => {
              setCsv(v);
              setFileName(undefined);
            }}
            height={110}
            aria-label="Passwords CSV text"
            placeholder="Title,URL,Username,Password,Notes,OTPAuth"
          />
        </StackedField>
        {parseError !== undefined && <InlineNotice tone="error" text={parseError} />}
        {preview !== undefined && (
          <div className="m-vstack" style={{ gap: 8 }}>
            <div className="lg-imp-summary">
              <strong>{FORMAT_LABELS[preview.format]}</strong>
              <span>{preview.added} new</span>
              {preview.updated > 0 && <span>{preview.updated} to update</span>}
              {preview.skipped > 0 && <span>{preview.skipped} skipped</span>}
              {preview.failed > 0 && <span>{preview.failed} invalid</span>}
            </div>
            {preview.preview.length > 0 && (
              <div className="lg-imp-preview" role="list" aria-label="Import preview">
                {preview.preview.map((row, idx) => (
                  <div className="lg-imp-row" role="listitem" key={`${row.site}-${idx}`}>
                    <span className="lg-sitename" title={row.site}>{row.site}</span>
                    <span className="lg-user" title={row.username}>{row.username || "No username"}</span>
                    <span className="lg-note">{row.has_totp ? "PW + 2FA" : row.has_password ? "PW" : "No PW"}</span>
                    <span className={`lg-imp-tag${row.status === "add" ? " lg-imp-tag-add" : row.status === "update" ? " lg-imp-tag-update" : ""}`}>
                      {row.status === "add" ? "Add" : row.status === "update" ? "Update" : row.status === "duplicate_in_file" ? "Duplicate" : "Skip"}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {preview.warnings.length > 0 && (
              <div className="lg-imp-warnings">
                {preview.warnings.map((w, idx) => (
                  <span key={idx}>{w}</span>
                ))}
              </div>
            )}
          </div>
        )}
      </SheetLayout>
    </Sheet>
  );
}
