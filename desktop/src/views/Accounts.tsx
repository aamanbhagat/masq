// Automations → Accounts: every account the sign-up engine made (docs/dev/signup-engine.md), with its status and
// health, the runs waiting on an answer to the AI's idea, and the sheets that start a sign-up and show an account's
// login. A password is shown only in its sheet, and only while that is open.
import { useEffect, useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { useDismiss } from "./Sheets";
import { errorText, plural, timeAgo } from "../kit/format";
import {
  accountCounts, accountHealthLabel, accountHealthTone, accountStatusLabel, accountStatusTone, defaultSignupOptions, detailsMissing, exportFileName, screenLabel, siteBlocked, siteHost,
  siteUrl, statusFilters, type Tone,
} from "../kit/accounts";
import { flowAiChoices } from "../kit/aiConnections";
import { countryFlag, engineShort, type AccountItem, type AccountSecret, type AppSettings, type Profile, type SignupOptions } from "../kit/models";
import { copyText } from "../native";
import type { RescueWait } from "../app/AccountsModel";
import { openSettingsAt } from "./SettingsView";
import {
  Alert, askSavePath, Button, Dropdown, EmptyState, Explained, Icon, InlineNotice, Input, InputBox, Menu, Paint, Panel, Pill, ProfilePicker, ProgressView, Row, SearchField,
  Sheet, SheetLayout, Spacer, Switch, TopBar,
} from "../ui";
import "./ProfileList.css";
import "./Accounts.css";

function tonePaint(t: Tone): { color: string; fill: string } {
  switch (t) {
    case "good": return { color: Paint.good, fill: Paint.goodSoft };
    case "warn": return { color: Paint.warn, fill: Paint.warnSoft };
    case "bad": return { color: Paint.bad, fill: Paint.badSoft };
    case "info": return { color: Paint.accentText, fill: Paint.accentSoft };
    default: return { color: Paint.text2, fill: Paint.hover };
  }
}

export function AccountsPage() {
  useStore();
  const app = useApp();
  const m = app.accounts;
  const all = m.accounts;
  const shown = m.shown;
  const counts = accountCounts(all);
  const filtered = m.filter.profile !== "" || m.filter.status !== "all" || m.filter.search.trim() !== "";
  const profileName = m.filter.profile === "" ? "Every profile" : app.name(m.filter.profile);
  const withAccounts = app.profiles.filter((p) => all.some((a) => a.profile_id === p.id));

  useEffect(() => {
    if (!m.loaded) void m.load();
  }, [m]);

  const exportCsv = () =>
    void app.attempt(async () => {
      const path = await askSavePath(exportFileName(), ["csv"]);
      if (!path) return;
      await m.exportTo(path, filtered ? shown.map((a) => a.id) : undefined);
    });

  return (
    <div className="pl-page">
      <TopBar
        leading={
          <>
            <span className="pl-title">Accounts</span>
            <span className="pl-count" aria-label={plural(all.length, "account")}>
              {all.length}
            </span>
          </>
        }
        trailing={
          <>
            {all.length > 0 && (
              <Button icon="square.and.arrow.up" onClick={exportCsv} disabled={shown.length === 0} title={filtered ? "Saves the accounts shown, with their passwords, as a CSV file" : "Saves every account, with its password, as a CSV file"}>
                Export CSV
              </Button>
            )}
            <Button kind="primary" icon="plus" onClick={() => (app.sheet = { kind: "signup" })}>
              Sign Up…
            </Button>
          </>
        }
      />
      {m.error !== undefined && !m.loaded ? (
        <div className="pl-fill pl-center">
          <InlineNotice tone="error" title="Couldn't read the accounts." text={m.error}>
            <Button onClick={() => void m.load()}>Try Again</Button>
          </InlineNotice>
        </div>
      ) : !m.loaded ? (
        <div className="pl-fill pl-center">
          <ProgressView size={16} label="Loading" />
        </div>
      ) : all.length === 0 && m.waits.length === 0 ? (
        <div className="pl-fill">
          <EmptyState
            symbol="person.badge.plus"
            title="No accounts yet"
            text="Sign Up makes an account on a site with a profile's own email, name and birthday (its Sign-up details), and keeps the password in the profile's saved logins. A Sign up step in a flow does the same."
          >
            <Button kind="primary" icon="plus" onClick={() => (app.sheet = { kind: "signup" })}>
              Sign Up…
            </Button>
          </EmptyState>
        </div>
      ) : (
        <div className="pl-scroll">
          {m.waits.length > 0 && (
            <div className="ac-waits" aria-label="Waiting for your answer">
              {m.waits.map((w) => (
                <WaitCard key={`${w.run}/${w.profile}`} wait={w} />
              ))}
            </div>
          )}
          <div className="ac-bar">
            <SearchField value={m.filter.search} onChange={(v) => (m.filter = { ...m.filter, search: v })} prompt="Site, email or username" width={240} />
            <Dropdown<string>
              title="Profile"
              value={m.filter.profile}
              current={profileName}
              width={180}
              onChange={(v) => (m.filter = { ...m.filter, profile: v })}
              options={[{ value: "", label: "Every profile" }, ...withAccounts.map((p) => ({ value: p.id, label: p.name }))]}
            />
            <Dropdown
              title="Status"
              value={m.filter.status}
              current={statusFilters.find((f) => f.value === m.filter.status)?.label ?? ""}
              width={170}
              onChange={(v) => (m.filter = { ...m.filter, status: v })}
              options={statusFilters}
            />
            <Spacer />
            <div className="ac-summary" aria-live="polite">
              <span>
                <b>{counts.done}</b> made
              </span>
              <span>
                <b style={{ color: counts.verified > 0 ? Paint.good : undefined }}>{counts.verified}</b> verified
              </span>
              {counts.needs > 0 && (
                <span>
                  <b style={{ color: Paint.warn }}>{counts.needs}</b> {counts.needs === 1 ? "needs" : "need"} you
                </span>
              )}
              {counts.failed > 0 && (
                <span>
                  <b style={{ color: Paint.bad }}>{counts.failed}</b> failed
                </span>
              )}
            </div>
          </div>
          {shown.length === 0 ? (
            <div className="ac-none">
              No accounts match.{" "}
              <Button kind="textLink" onClick={() => (m.filter = { profile: "", status: "all", search: "" })}>
                Show All
              </Button>
            </div>
          ) : (
            <div className="pl-table ac-table" role="table" aria-label="Accounts">
              <div className="pl-header ac-header" role="row">
                <div className="ac-col-site" role="columnheader">Site</div>
                <div className="ac-col-profile" role="columnheader">Profile</div>
                <div className="ac-col-status" role="columnheader">Status</div>
                <div className="ac-col-health" role="columnheader">Health</div>
                <div className="ac-col-where" role="columnheader">Country</div>
                <div className="ac-col-when" role="columnheader">Created</div>
                <div className="ac-col-more" />
              </div>
              {shown.map((a, i) => (
                <AccountRow key={a.id} account={a} last={i === shown.length - 1} />
              ))}
            </div>
          )}
          <div className="ac-foot">
            Passwords and 2FA secrets are kept in each profile's saved logins (its Logins tab), locked on this computer. Flows read them as{" "}
            <code className="ac-code">{'{{ logins["site.com"].password }}'}</code>.
          </div>
        </div>
      )}
      <DeleteAccountAlert />
    </div>
  );
}

function AccountRow({ account: a, last }: { account: AccountItem; last: boolean }) {
  useStore();
  const app = useApp();
  const m = app.accounts;
  const busy = m.busy.has(a.id);
  const status = tonePaint(accountStatusTone(a.status));
  const health = tonePaint(accountHealthTone(a.health));
  const created = timeAgo(a.created_at);
  const verified = a.verified_at ? timeAgo(a.verified_at) : undefined;
  const checked = a.checked_at ? timeAgo(a.checked_at) : undefined;
  const who = a.username && a.username !== a.email ? `${a.email} · ${a.username}` : a.email;
  const needs = a.status === "needs_you" || (a.status === "failed" && a.note !== "");
  const copy = (what: string, text: string) => void copyText(text).then(() => app.notify(`${what} copied`), () => app.notify(`${what} couldn't be copied.`, true));
  const hasLogin = a.status !== "failed" && a.status !== "working";

  return (
    <div className={`ac-rowwrap${last ? " ac-rowwrap-last" : ""}`} role="rowgroup">
      <div className="pl-row ac-row pl-row-last" role="row">
        <div className="ac-col-site" role="cell">
          <span className="ac-mark" aria-hidden="true">
            {a.site.charAt(0).toUpperCase()}
          </span>
          <div className="ac-lines">
            <span className="ac-site" title={a.url}>
              <span className="ac-ellipsis">{a.site}</span>
              {a.has_totp && (
                <span className="ac-2fa" title="Has a 2FA code">
                  2FA
                </span>
              )}
            </span>
            <span className="ac-who selectable" title={who || undefined}>
              {who || <span className="ac-dim">No email yet</span>}
            </span>
          </div>
        </div>
        <div className="ac-col-profile" role="cell">
          <span className="ac-ellipsis" title={a.profile_name}>
            {a.profile_name}
          </span>
        </div>
        <div className="ac-col-status" role="cell">
          {a.status === "working" ? (
            <span className="ac-working" title={a.note || undefined}>
              <ProgressView size={11} label="Signing up" /> Signing up
            </span>
          ) : (
            <Pill text={accountStatusLabel(a.status)} color={status.color} fill={status.fill} dot title={a.note || undefined} />
          )}
        </div>
        <div className="ac-col-health" role="cell">
          {a.health === "" ? (
            <span className="ac-dim">Not checked</span>
          ) : (
            <Pill text={accountHealthLabel(a.health)} color={health.color} fill={health.fill} title={checked ? `Checked ${checked}` : undefined} />
          )}
        </div>
        <div className="ac-col-where" role="cell">
          {a.country ? (
            <span>
              <span aria-hidden="true">{countryFlag(a.country)}</span> {a.country.toUpperCase()}
            </span>
          ) : (
            <span className="ac-dim">—</span>
          )}
        </div>
        <div className="ac-col-when" role="cell">
          <div className="ac-lines">
            <span>{created ?? "—"}</span>
            <span className="ac-sub">{verified ? `Verified ${verified}` : a.status === "verified" ? "Verified" : "Not verified"}</span>
          </div>
        </div>
        <div className="ac-col-more" role="cell">
          <Button kind="icon" icon="key" title="Show the login" aria-label={`Show the login for ${a.site}`} disabled={!hasLogin} onClick={() => (app.sheet = { kind: "accountLogin", id: a.id })} />
          <Menu
            kind="icon"
            icon="ellipsis"
            small
            align="end"
            title="More"
            aria-label={`More for ${a.site}`}
            items={[
              { label: "Open in the Profile", icon: "globe", action: () => m.open(a), disabled: busy },
              { label: "Check", icon: "checkmark.shield", action: () => m.check(a), disabled: busy || !hasLogin },
              { label: "Log In", icon: "person.badge.key", action: () => m.login(a), disabled: busy || !hasLogin },
              { label: "Show Login…", icon: "key", action: () => (app.sheet = { kind: "accountLogin", id: a.id }), disabled: !hasLogin },
              { divider: true },
              a.email !== "" && { label: "Copy Email", icon: "doc.on.doc", action: () => copy("Email", a.email) },
              a.username !== "" && { label: "Copy Username", icon: "person", action: () => copy("Username", a.username) },
              { label: "Sign Up Again…", icon: "person.badge.plus", action: () => (app.sheet = { kind: "signup", profileId: a.profile_id, url: a.url }), disabled: a.status !== "failed" },
              { divider: true },
              { label: "Delete…", icon: "trash", destructive: true, action: () => (m.deleting = a) },
            ]}
          />
        </div>
      </div>
      {needs && (
        <div className={`ac-needs ac-needs-${a.status === "failed" ? "bad" : "warn"}`} role="row">
          <div role="cell" className="ac-needs-cell">
            <Icon name={a.status === "failed" ? "xmark.octagon.fill" : "exclamationmark.triangle.fill"} />
            <div className="ac-needs-lines">
              <span className="selectable">
                {a.screen !== "" && <b>Stopped on {screenLabel(a.screen)}. </b>}
                {a.note}
              </span>
              {a.suggestion !== "" && (
                <span className="ac-idea selectable">
                  <Icon name="wand.and.stars" size={11} /> The AI suggests: {a.suggestion}
                </span>
              )}
            </div>
            <Spacer min={8} />
            {a.status === "needs_you" && (
              <Button small onClick={() => m.open(a)} disabled={busy}>
                Open in the Profile
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** A run waiting on the person: what it is stuck on, the AI's idea, and the three answers. */
function WaitCard({ wait: w }: { wait: RescueWait }) {
  useStore();
  const app = useApp();
  const m = app.accounts;
  const sending = m.answering.has(`${w.run}/${w.profile}`);
  return (
    <div className="ac-wait" role="group" aria-label={`${w.profileName} is waiting for you`}>
      <div className="ac-wait-head">
        <span className="ac-wait-icon" aria-hidden="true">
          <Icon name="wand.and.stars" />
        </span>
        <div className="ac-lines">
          <span className="ac-wait-title">
            {w.profileName} is waiting for you{w.rescue.screen !== "" ? ` on ${screenLabel(w.rescue.screen)}` : ""}
          </span>
          {w.rescue.why !== "" && <span className="ac-sub selectable">{w.rescue.why}</span>}
        </div>
      </div>
      {w.rescue.suggestion !== "" && (
        <div className="ac-wait-idea selectable">
          <b>The AI suggests:</b> {w.rescue.suggestion}
        </div>
      )}
      <div className="ac-wait-actions">
        <Button kind="primary" small disabled={sending || w.rescue.suggestion === ""} onClick={() => void m.answer(w, "do")} title="Masq carries out the AI's idea and goes on">
          Do It
        </Button>
        <Button small disabled={sending} onClick={() => void m.answer(w, "self")} title="Finish this screen yourself in the profile's browser, then press Resume on the run">
          I'll Do It
        </Button>
        <Spacer />
        <Button small destructive disabled={sending} onClick={() => void m.answer(w, "stop")} title="Stops this sign-up; the account is left as needing you">
          Stop
        </Button>
      </div>
    </div>
  );
}

function DeleteAccountAlert() {
  useStore();
  const app = useApp();
  const m = app.accounts;
  const a = m.deleting;
  const del = (alsoLogin: boolean) => {
    if (!a) return;
    void app.attempt(() => m.remove(a, alsoLogin));
  };
  return (
    <Alert
      open={a !== undefined}
      title={`Delete the account on ${a?.site ?? "this site"}?`}
      message={`It goes from this list; the account on the site itself stays. ${a?.profile_name ?? "The profile"} can keep its saved login for ${a?.site ?? "the site"}, so flows still log in with it, or you can delete that too.`}
      buttons={[
        { label: "Delete Account and Login", role: "destructive", action: () => del(true) },
        { label: "Keep the Login", action: () => del(false) },
        { label: "Cancel", role: "cancel" },
      ]}
      onClose={() => (m.deleting = undefined)}
    />
  );
}

// MARK: Sign up sheet

const mailChoices: { value: SignupOptions["mail"]; label: string }[] = [
  { value: "profile", label: "The profile's own (Sign-up details)" },
  { value: "imap", label: "The profile's IMAP mailbox" },
];
const existsChoices: { value: SignupOptions["exists"]; label: string }[] = [
  { value: "resume", label: "Finish it, or log in" },
  { value: "fail", label: "Stop with an error" },
  { value: "skip", label: "Do nothing" },
];

export function SignupSheet({ profileId, url: givenUrl }: { profileId?: string; url?: string }) {
  useStore();
  const app = useApp();
  const dismiss = useDismiss();
  const [ids, setIds] = useState<string[]>(profileId ? [profileId] : []);
  const [url, setUrl] = useState(givenUrl ?? "");
  const [opts, setOpts] = useState<SignupOptions>(defaultSignupOptions);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [blockList, setBlockList] = useState<string[]>([]);
  const [settings, setSettings] = useState<AppSettings | undefined>(undefined);
  useEffect(() => {
    let live = true;
    app.api.getSettings().then((s) => {
      if (!live) return;
      setBlockList(s.signup.block_list);
      setSettings(s);
    }, () => undefined);
    return () => {
      live = false;
    };
  }, [app]);
  const aiChoicesList = flowAiChoices(settings, "flow");
  const aiValue = opts.ai ?? "";

  const typed = url.split(/[\s,]+/).filter((t) => t !== "");
  const fulls = typed.map((t) => siteUrl(t));
  const wrong = typed.filter((_t, i) => fulls[i] === undefined);
  const urls = fulls.filter((f): f is string => f !== undefined);
  const hosts = urls.map((f) => siteHost(f));
  const many = typed.length > 1;
  const twice = hosts.find((h, i) => hosts.indexOf(h) !== i);
  const blockedHosts = hosts.filter((h) => siteBlocked(h, blockList));
  const host = many ? undefined : hosts[0];
  const blocked = blockedHosts.length > 0;
  const profile = app.profile(ids[0] ?? "");
  const missing = profile && detailsMissing(profile.signup, opts.mail);
  // one site: a profile with an account there can't be chosen; several: those sites are skipped (or as the options say)
  const hasOne = (p: Profile) =>
    host !== undefined && app.accounts.accounts.some((a) => a.profile_id === p.id && a.site === host && a.status !== "failed") ? `Has an account on ${host}` : null;
  const ready = typed.length > 0 && typed.length <= 20 && wrong.length === 0 && twice === undefined && profile !== undefined && !blocked && hasOne(profile) === null;
  const set = <K extends keyof SignupOptions>(k: K, v: SignupOptions[K]) => setOpts((o) => ({ ...o, [k]: v }));

  const start = () => {
    if (!ready || !profile) return;
    setBusy(true);
    setError(undefined);
    void (async () => {
      try {
        if (many) await app.accounts.signupSites(profile.id, urls, opts);
        else await app.accounts.signup(profile.id, urls[0], opts);
        dismiss();
      } catch (e) {
        setError(errorText(e));
        setBusy(false);
      }
    })();
  };

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title="Sign up on a site"
        message="Makes one account on the site with one profile: its own email, name and birthday, in whatever order the site's screens come. Several sites are done one after another in one run. Accounts show on the Accounts page as they go."
        width={600}
        actions={
          <>
            <Button
              kind="textLink"
              onClick={() => {
                openSettingsAt("signup");
                dismiss();
                app.show({ kind: "settings" });
              }}
            >
              Sign-up Settings…
            </Button>
            <Spacer />
            <Button keyboardShortcut="cancelAction" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={start} disabled={busy || !ready}>
              {busy ? "Starting…" : "Start Sign-up"}
            </Button>
          </>
        }
      >
        <Panel>
          <Row label={<Explained title="Site" hint="Its home page or its sign-up page. For several sites, put commas between them (up to 20)." />}>
            <Input value={url} onChange={setUrl} onCommit={start} prompt="example.com, other.org" aria-label="Site" width={340} mono data-autofocus />
          </Row>
        </Panel>
        {wrong.length > 0 && <InlineNotice tone="caution" text={`${wrong.join(", ")} ${wrong.length > 1 ? "aren't sites' addresses" : "isn't a site's address"}. Type it as example.com or https://example.com.`} />}
        {twice !== undefined && <InlineNotice tone="caution" text={`${twice} is in the list twice.`} />}
        {typed.length > 20 && <InlineNotice tone="caution" text="One run signs up on at most 20 sites. Split the list." />}
        {blocked && <InlineNotice tone="caution" text={`${blockedHosts.join(", ")} ${blockedHosts.length > 1 ? "are" : "is"} on your block list (Settings → Sign up), so Masq won't sign up there.`} />}
        {many && wrong.length === 0 && <InlineNotice tone="info" text={`${typed.length} sites, one after another with a short pause between them. A site that stops for you doesn't hold up the rest.`} />}
        <ProfilePicker
          profiles={app.profiles}
          chosen={ids}
          onChange={setIds}
          single
          fit
          unavailable={hasOne}
          isRunning={(id) => app.statuses[id]?.status === "running"}
          engineShort={(p) => engineShort(p.engine)}
        />
        {profile && missing && (
          <InlineNotice tone="info" text={`${profile.name} ${missing}`}>
            <Button
              onClick={() => {
                dismiss();
                app.openProfile(profile.id);
                app.tab = "logins";
              }}
            >
              Open Its Details
            </Button>
          </InlineNotice>
        )}
        <Panel>
          <Row label="Email">
            <Dropdown title="Email" value={opts.mail} current={mailChoices.find((c) => c.value === opts.mail)?.label ?? ""} width={270} onChange={(v) => set("mail", v)} options={mailChoices} />
          </Row>
          <Row label="If it already has an account there">
            <Dropdown title="If it already has an account there" value={opts.exists} current={existsChoices.find((c) => c.value === opts.exists)?.label ?? ""} width={200} onChange={(v) => set("exists", v)} options={existsChoices} />
          </Row>
          <Row label={<Explained title="Which AI" hint="Who helps if the sign-up gets stuck or can't find a code in an email: Settings → AI's default, Claude chat (MCP), or one of your AI connections (like OpenAI OAuth)." />}>
            <Dropdown
              title="Which AI"
              value={aiValue}
              current={aiChoicesList.find((c) => c.id === aiValue)?.label ?? "As in Settings → AI"}
              width={270}
              onChange={(v) => set("ai", v)}
              options={aiChoicesList.map((c) => ({ value: c.id, label: c.label }))}
            />
          </Row>
          <Row label={<Explained title="Wait for each mail up to" hint="Empty: the time in Settings → Sign up." />}>
            <InputBox width={90}>
              <Input plain aria-label="Wait for each mail up to, in seconds" value={opts.wait} onChange={(v) => set("wait", v.replace(/[^0-9]/g, ""))} prompt="300" />
              <span className="m-field-unit" aria-hidden="true">
                s
              </span>
            </InputBox>
          </Row>
          <Switch checked={opts.google} onChange={(v) => set("google", v)}>
            Use Continue with Google when offered
          </Switch>
          <Switch checked={opts.browse} onChange={(v) => set("browse", v)}>
            Look round the site first
          </Switch>
          <Switch checked={opts.tutorials} onChange={(v) => set("tutorials", v)}>
            Close tutorials afterwards
          </Switch>
        </Panel>
        <div className="ac-rules">
          One account per site in each profile, at most 3 new accounts on a site a day. Masq stops for you on a phone number, card or ID check, and doesn't sign up on social networks, review sites, email providers, gambling or referral offers.
        </div>
        {error !== undefined && <InlineNotice tone="error" text={error} />}
      </SheetLayout>
    </Sheet>
  );
}

// MARK: The login sheet

/** An account's username, password and 2FA code, asked for when the sheet opens and gone when it closes. */
export function AccountLoginSheet({ id }: { id: string }) {
  useStore();
  const app = useApp();
  const dismiss = useDismiss();
  const a = app.accounts.accounts.find((x) => x.id === id);
  const [secret, setSecret] = useState<AccountSecret | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [show, setShow] = useState(false);
  useEffect(() => {
    let live = true;
    app.api.accountPassword(id).then(
      (s) => live && setSecret(s),
      (e: unknown) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [app, id]);
  const copy = (what: string, text: string) => void copyText(text).then(() => app.notify(`${what} copied`), () => app.notify(`${what} couldn't be copied.`, true));

  return (
    <Sheet open={true} onCancel={dismiss}>
      <SheetLayout
        title={`Login for ${a?.site ?? "this account"}`}
        message={a ? `${a.profile_name}'s saved login. It is hidden again when you close this.` : undefined}
        width={460}
        actions={
          <>
            <Spacer />
            <Button kind="primary" keyboardShortcut="defaultAction" onClick={dismiss}>
              Done
            </Button>
          </>
        }
      >
        {error !== undefined ? (
          <InlineNotice tone="error" text={error} />
        ) : !secret ? (
          <ProgressView size={14} label="Loading" />
        ) : (
          <Panel>
            <Row label="Username">
              <span className="ac-secret mono selectable" title={secret.username}>
                {secret.username || "—"}
              </span>
              {secret.username !== "" && <Button kind="icon" icon="doc.on.doc" title="Copy username" aria-label="Copy the username" onClick={() => copy("Username", secret.username)} />}
            </Row>
            <Row label="Password">
              <span className={show ? "ac-secret mono selectable" : "ac-secret ac-dots"}>{!secret.password ? "—" : show ? secret.password : "••••••••••"}</span>
              {secret.password && (
                <>
                  <Button kind="icon" icon={show ? "eye.slash" : "eye"} title={show ? "Hide password" : "Show password"} aria-label={show ? "Hide the password" : "Show the password"} onClick={() => setShow(!show)} />
                  <Button kind="icon" icon="doc.on.doc" title="Copy password" aria-label="Copy the password" onClick={() => copy("Password", secret.password ?? "")} />
                </>
              )}
            </Row>
            {secret.code != null && (
              <Row label={<Explained title="2FA code" hint="Changes every 30 seconds. The Logins tab shows it live." />}>
                <span className="ac-secret ac-code-big mono selectable">{secret.code}</span>
                <Button kind="icon" icon="doc.on.doc" title="Copy 2FA code" aria-label="Copy the 2FA code" onClick={() => copy("2FA code", secret.code ?? "")} />
              </Row>
            )}
          </Panel>
        )}
      </SheetLayout>
    </Sheet>
  );
}
