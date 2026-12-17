// A profile's Sign-up details (docs/dev/signup-engine.md §2): the name, birthday and username its accounts are made
// with, and where their mail is read. Part of the profile's draft, so it waits for Save like every other setting.
import { useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { emptySignupDetails, type ProfileFields, type SignupDetails } from "../kit/models";
import { ageOn, localDay } from "../kit/accounts";
import { Button, Disabled, Explained, InlineNotice, Input, Panel, Row, Segmented, Switch } from "../ui";

export function SignupDetailsPanel({ profileId, fields }: { profileId: string; fields: ProfileFields }) {
  useStore();
  const app = useApp();
  const d = fields.signup ?? emptySignupDetails();
  const set = <K extends keyof SignupDetails>(k: K, v: SignupDetails[K]) => app.setField("signup", { ...d, [k]: v });
  const [showPw, setShowPw] = useState(false);
  const googleEmail = app.google[profileId]?.live?.email ?? "";
  const age = ageOn(d.birthday);
  /** The port as it is typed; what is kept shows otherwise (Revert, too, puts that back). */
  const [port, setPort] = useState<string | undefined>(undefined);
  return (
    <>
      <Panel
        title="Sign-up details"
        note="Who the accounts this profile makes are for. The Sign up step and the Accounts page use these; the country comes from the profile's proxy."
      >
        <Row label="First name">
          <Input value={d.first_name} onChange={(v) => set("first_name", v)} aria-label="First name" width={240} prompt="From the Google account" />
        </Row>
        <Row label="Last name">
          <Input value={d.last_name} onChange={(v) => set("last_name", v)} aria-label="Last name" width={240} prompt="From the Google account" />
        </Row>
        <Row label={<Explained title="Birthday" hint="Sites that ask get this one, always the same." />}>
          <Input type="date" value={d.birthday} onChange={(v) => set("birthday", v)} aria-label="Birthday" width={160} max={localDay()} />
          {d.birthday !== "" && (
            <Button kind="icon" icon="xmark.circle" title="Clear the birthday" aria-label="Clear the birthday" onClick={() => set("birthday", "")} />
          )}
        </Row>
        {age !== undefined && age < 18 && <InlineNotice tone="caution" text={`This birthday makes them ${Math.max(0, age)}. Most sites only take people 18 or older, and Masq doesn't sign up anyone younger.`} />}
        <Row label={<Explained title="Username" hint="Used where a site asks for one. Empty: made from the name; a number is added when it's taken." />}>
          <Input value={d.username} onChange={(v) => set("username", v.trim())} aria-label="Username" width={240} mono />
        </Row>
      </Panel>
      <Panel title="Email" note="Where the codes and links sites send are read. Masq checks each one is from the site, to this address, sent after the step started and not used before.">
        <Row label="Read mail from">
          <Segmented<SignupDetails["mail"]>
            aria-label="Read mail from"
            value={d.mail}
            onChange={(v) => set("mail", v)}
            width={300}
            options={[
              { value: "gmail", label: "Gmail in this profile" },
              { value: "imap", label: "An IMAP mailbox" },
            ]}
          />
        </Row>
        <Row
          label={
            <Explained
              title="Email address"
              hint={d.mail === "gmail" ? (googleEmail ? `Empty: ${googleEmail}, the Google account this profile is signed in to.` : "Empty: the Google account this profile is signed in to (Check Google finds it).") : "The address sites are given."}
            />
          }
        >
          <Input value={d.address} onChange={(v) => set("address", v.trim())} aria-label="Email address" width={260} prompt={d.mail === "gmail" ? googleEmail || "The Google account's" : "name@example.com"} />
        </Row>
        {d.mail === "imap" && (
          <>
            <Row label="Server">
              <Input value={d.imap_host} onChange={(v) => set("imap_host", v.trim())} aria-label="IMAP server" width={200} mono prompt="imap.example.com" />
              <Input
                value={port ?? String(d.imap_port)}
                onChange={(t) => {
                  setPort(t);
                  const n = /^\s*\d+\s*$/.test(t) ? Number(t.trim()) : NaN;
                  if (n >= 1 && n <= 65535) set("imap_port", n);
                }}
                onBlur={() => setPort(undefined)}
                aria-label="IMAP port"
                width={64}
                mono
              />
            </Row>
            <Row label="User">
              <Input value={d.imap_user} onChange={(v) => set("imap_user", v.trim())} aria-label="IMAP user" width={260} prompt="name@example.com" />
            </Row>
            <Row label={<Explained title="App password" hint="Make one in the mail account's security settings; the normal password usually won't work." />}>
              <Input
                value={d.imap_password}
                onChange={(v) => set("imap_password", v)}
                type={showPw || d.imap_password === "" ? "text" : "password"}
                aria-label="IMAP app password"
                mono
                width={200}
              />
              {d.imap_password !== "" && (
                <Button kind="textLink" onClick={() => setShowPw(!showPw)}>
                  {showPw ? "Hide" : "Show"}
                </Button>
              )}
            </Row>
            <Disabled when={fields.proxy.trim() === ""}>
              <Switch checked={d.imap_proxy && fields.proxy.trim() !== ""} onChange={(on) => set("imap_proxy", on)}>
                <Explained
                  title="Through the profile's proxy"
                  hint={fields.proxy.trim() === "" ? "This profile has no proxy: mail is read on this computer's own connection." : "The mail server sees the same IP as the sites. Off: this computer's own connection."}
                />
              </Switch>
            </Disabled>
          </>
        )}
      </Panel>
    </>
  );
}
