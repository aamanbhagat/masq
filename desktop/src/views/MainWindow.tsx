// Port of MasqUI/MainWindow.swift: the app's one window, where to go on the left and the page for it on the right,
// with the first-setup screen, the bottom notice, the sheets and the questions over it. TopBar, BackButton, MaskShape
// and BrandMark from the same Swift file are in ui/parts.tsx. Settings, a window of its own in Swift, is a page here.
import { useEffect, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { sameSidebarItem, sheetId, type SidebarItem } from "../app/AppModel";
import { plural } from "../kit/format";
import { isMac, quitApp, trashName } from "../native";
import { useStore } from "../store";
import { BrandMark, ContextMenu, Alert, Icon, NoticeView, Paint, hexColor, useAppearance, windowDrag } from "../ui";
import { useCommands } from "./Commands";
import { useApp } from "./context";
import { SetupScreen } from "./FirstSetup";
import { FlowsArea } from "./FlowEditor";
import { PlansArea } from "./Plans";
import { ProfileEditor } from "./ProfileEditor";
import { ProfilesPage } from "./ProfileList";
import { BackupSheet, RestoreSheet } from "./Backup";
import { CheckSheet } from "./Check";
import { BulkCheckSheet } from "./BulkCheck";
import { ImportLoginsSheet, LoginSheet } from "./Logins";
import { AddProxiesSheet, ChangeIpSheet, GeoProxySheet, MobilerunProxiesSheet, NewMobilerunProxySheet, ProxiesPage } from "./Proxies";
import { NewPhoneSheet, PhonesArea } from "./Phones";
import { CloudArea, CloudCookiesSheet, CloudLoginSheet, CloudRenameSheet, CloudShareSheet, NewCloudBrowserSheet, NewCloudRunSheet } from "./Cloud";
import { SettingsView } from "./SettingsView";
import { CleanupPage } from "./Cleanup";
import { AccountLoginSheet, AccountsPage, SignupSheet } from "./Accounts";
import { BulkCreateSheet, ClearDataSheet, GroupSheet, ProxySheet, SyncSheet } from "./Sheets";
import { BulkWarmupSheet } from "./Warmup";
import { TemplatesSheet } from "./Templates";
import { WebWatchButton } from "./WebConnect";
import "./MainWindow.css";

/** The app's one window: where to go on the left, the page for it on the right. */
export function MainWindow() {
  useStore();
  const model = useApp();
  useCommands(model);
  // "2 minutes ago" goes on counting while nothing else changes: the window is drawn again each minute.
  const [, setMinute] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setMinute((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);

  const deleting = model.deleting, reseeding = model.reseeding;
  const deleteTitle = !deleting ? "" : deleting.length === 1 ? `Delete “${model.name(deleting[0])}”?` : `Delete ${deleting.length} profiles?`;
  const reseedTitle = !reseeding
    ? ""
    : reseeding.length === 1
      ? `Give “${model.name(reseeding[0])}” a new fingerprint seed?`
      : `Give ${reseeding.length} profiles new fingerprint seeds?`;

  return (
    <div className="m-window">
      {/* While the setup screen covers the window, what is behind it takes neither the pointer nor the keyboard. */}
      <div className="m-window-behind" {...(model.firstSetup ? { inert: "" } : {})}>
        <Sidebar />
        <main className="m-page">
          <Page />
        </main>
      </div>
      {model.firstSetup && <SetupScreen setup={model.firstSetup} />}
      {/* In <body>, as sheets are: over their dim (a sheet's own error is read, not hidden behind it), and live
          while the window behind a sheet is not. */}
      {createPortal(
        <div className="m-notice-place" aria-live="polite">
          {model.notice && (
            <div className="m-notice-slot" key={model.notice.id}>
              <NoticeView notice={model.notice} />
            </div>
          )}
        </div>,
        document.body,
      )}
      <SheetRouter />

      <Alert
        open={deleting !== undefined}
        title={deleteTitle}
        message={`Open profiles close first. Their browser data moves to the ${trashName}, so you can still recover it from there.`}
        buttons={[
          {
            label: deleting && deleting.length !== 1 ? `Delete ${deleting.length} Profiles` : "Delete Profile",
            role: "destructive",
            action: () => deleting && model.delete(deleting),
          },
          { label: "Cancel", role: "cancel" },
        ]}
        onClose={() => (model.deleting = undefined)}
      />
      <Alert
        open={reseeding !== undefined}
        title={reseedTitle}
        message={
          reseeding
            ? `Sites will see ${reseeding.length === 1 ? "it" : "each one"} as a different browser from its next launch. Cookies and other browser data stay, so a site you are signed in to may ask you to confirm it's you. The ${reseeding.length === 1 ? "seed it has now" : "seeds they have now"} can't be brought back.`
            : undefined
        }
        buttons={[
          {
            label: reseeding && reseeding.length !== 1 ? `Change ${reseeding.length} Seeds` : "Change Seed",
            default: true,
            action: () => reseeding && model.reseed(reseeding),
          },
          { label: "Cancel", role: "cancel" },
        ]}
        onClose={() => (model.reseeding = undefined)}
      />
      <Alert
        open={model.pending !== undefined}
        title={`Save changes to “${model.dirtyName}”?`}
        message="Your edits haven't been saved. If you don't save, they're lost."
        buttons={[
          {
            label: "Save",
            default: true,
            action: () => {
              const next = model.pending;
              void (async () => {
                if (await model.saveCurrent()) next?.();
              })();
            },
          },
          {
            label: "Don’t Save",
            role: "destructive",
            action: () => {
              const next = model.pending;
              model.discardCurrent();
              next?.();
            },
          },
          { label: "Cancel", role: "cancel" },
        ]}
        onClose={() => (model.pending = undefined)}
      />
      <Alert
        open={model.settingsPending !== undefined}
        title="Save changes to Settings?"
        message="Your edits haven't been saved. If you don't save, they're lost."
        buttons={[
          {
            label: "Save",
            default: true,
            action: () => {
              const next = model.settingsPending;
              void (async () => {
                if (await model.saveSettings()) next?.();
              })();
            },
          },
          {
            label: "Don’t Save",
            role: "destructive",
            action: () => {
              const next = model.settingsPending;
              model.revertSettings();
              next?.();
            },
          },
          { label: "Cancel", role: "cancel" },
        ]}
        onClose={() => (model.settingsPending = undefined)}
      />
      {/* Not dismissed by its button: the flag says the core is gone for good, which Quit reads. */}
      <Alert
        open={model.coreStopped}
        title="Masq's background service stopped"
        message={`${model.coreStoppedWhy && model.coreStoppedWhy !== "Masq's background service stopped." ? `${model.coreStoppedWhy} ` : ""}Open browsers were closed. Open Masq again to carry on.`}
        buttons={[{ label: "Quit Masq", default: true, action: () => void quitApp() }]}
      />
    </div>
  );
}

/** The page for the sidebar's choice. */
function Page() {
  const model = useApp();
  if (model.settingsInFront) return <SettingsView />;
  if (model.inCleanup) return <CleanupPage />;
  if (model.inProxies) return <ProxiesPage />;
  if (model.inPhones) return <PhonesArea />;
  if (model.inCloud) return <CloudArea />;
  if (model.inAccounts) return <AccountsPage />;
  if (model.inAutomations) return <FlowsArea />;
  if (model.inPlans) return <PlansArea />;
  const profile = model.selected, fields = model.fields;
  if (profile && fields) return <ProfileEditor key={profile.id} profile={profile} fields={fields} />;
  return <ProfilesPage />;
}

/** The sheet `model.sheet` names (Swift's `.sheet(item:)`). Each sheet draws its own kit Sheet. */
function SheetRouter() {
  const model = useApp();
  const sheet = model.sheet;
  if (!sheet) return null;
  const key = sheetId(sheet);
  switch (sheet.kind) {
    case "clear":
      return <ClearDataSheet key={key} profiles={model.profilesWith(sheet.ids)} />;
    case "bulkCreate":
      return <BulkCreateSheet key={key} />;
    case "templates":
      return <TemplatesSheet key={key} />;
    case "group":
      return <GroupSheet key={key} group={sheet.group} />;
    case "warmup":
      return <BulkWarmupSheet key={key} profiles={model.profilesWith(sheet.ids)} />;
    case "sync":
      return <SyncSheet key={key} selected={model.profilesWith(sheet.ids)} />;
    case "proxy":
      return <ProxySheet key={key} profiles={model.profilesWith(sheet.ids)} />;
    case "addProxies":
      return <AddProxiesSheet key={key} />;
    case "bulkCheck":
      return <BulkCheckSheet key={key} />;
    case "geoProxy":
      return <GeoProxySheet key={key} ids={sheet.ids} />;
    case "newPhone":
      return <NewPhoneSheet key={key} />;
    case "newCloudBrowser":
      return <NewCloudBrowserSheet key={key} login={sheet.login} />;
    case "newCloudRun":
      return <NewCloudRunSheet key={key} />;
    case "cloudLogin":
      return <CloudLoginSheet key={key} name={sheet.name} />;
    case "cloudRename":
      return <CloudRenameSheet key={key} id={sheet.id} />;
    case "cloudShare":
      return <CloudShareSheet key={key} id={sheet.id} video={sheet.video} />;
    case "cloudCookies":
      return <CloudCookiesSheet key={key} id={sheet.id} />;
    case "check":
      return <CheckSheet key={key} profile={model.profiles.find((p) => p.id === sheet.id)} />;
    case "changeIp":
      return <ChangeIpSheet key={key} proxy={model.proxyPool.find((p) => p.id === sheet.id)} />;
    case "mobilerunProxies":
      return <MobilerunProxiesSheet key={key} />;
    case "newMobilerunProxy":
      return <NewMobilerunProxySheet key={key} profileId={sheet.profileId} />;
    case "login":
      return <LoginSheet key={key} profileId={sheet.profileId} login={sheet.login} />;
    case "importLogins":
      return <ImportLoginsSheet key={key} profileId={sheet.profileId} name={sheet.name} />;
    case "backup":
      return <BackupSheet key={key} profiles={model.profilesWith(sheet.ids)} />;
    case "backupAll":
      return <BackupSheet key={key} profiles={model.profiles} whole />;
    case "restore":
      return <RestoreSheet key={key} file={sheet.file} />;
    case "signup":
      return <SignupSheet key={key} profileId={sheet.profileId} url={sheet.url} />;
    case "accountLogin":
      return <AccountLoginSheet key={key} id={sheet.id} />;
  }
}

// MARK: Sidebar

function SidebarRow({
  title,
  count,
  active,
  onEdit,
  action,
  icon,
  onContextMenu,
}: {
  title: string;
  count?: number;
  active: boolean;
  onEdit?: () => void;
  action: () => void;
  icon: ReactNode;
  onContextMenu?: (e: ReactMouseEvent) => void;
}) {
  return (
    <div className={`m-siderow-wrap${onEdit ? " m-siderow-editable" : ""}`} onContextMenu={onContextMenu}>
      <button type="button" className={`m-siderow${active ? " m-siderow-on" : ""}`} aria-current={active ? "page" : undefined} onClick={action}>
        <span className="m-siderow-icon">{icon}</span>
        <span className="m-siderow-title">{title}</span>
        {count !== undefined && count > 0 && <span className="m-siderow-count">{count}</span>}
      </button>
      {onEdit && (
        <button type="button" className="m-siderow-edit" title={`Edit ${title}`} aria-label={`Edit ${title}`} onClick={onEdit}>
          <Icon name="ellipsis" />
        </button>
      )}
    </div>
  );
}

const live = hexColor("#40CB8E"), warm = hexColor("#E8AE4C");

export function Sidebar() {
  useStore();
  const model = useApp();
  const [appearance, setAppearance] = useAppearance();
  const host = isMac ? "the Mac" : "the system";

  const row = (item: SidebarItem, title: string, symbol: string, tint?: string) => {
    const active = sameSidebarItem(model.sidebar, item);
    return (
      <SidebarRow
        key={item.kind}
        title={title}
        count={model.count(item)}
        active={active}
        action={() => model.show(item)}
        icon={<span style={{ color: tint ?? (active ? "#fff" : Paint.sidebarMuted), display: "inline-flex" }}><Icon name={symbol} /></span>}
      />
    );
  };

  return (
    <nav className="m-sidebar" aria-label="Sidebar">
      {/* The window's close, minimise and zoom buttons sit over this strip (only on a Mac, where there is no title bar). */}
      {isMac && <div className="m-sidebar-strip" {...windowDrag} />}
      <div className="m-sidebar-brand" {...windowDrag}>
        <BrandMark />
        <span className="m-sidebar-name">Masq</span>
      </div>

      <div className="m-sidebar-scroll">
        <div className="m-sidebar-list">
          <Heading title="Profiles" />
          {row({ kind: "all" }, "All profiles", "square.grid.2x2")}
          {row({ kind: "running" }, "Running", "play.circle", model.runningIds.size === 0 ? undefined : live)}
          {row({ kind: "warming" }, "Warming up", "flame", model.warmingIds.size === 0 ? undefined : warm)}
          {row({ kind: "ungrouped" }, "Ungrouped", "tray")}

          <div className="m-sidebar-heading-row">
            <Heading title="Groups" />
            <button type="button" className="m-sidebar-add" title="New Group" aria-label="New Group" onClick={() => (model.sheet = { kind: "group" })}>
              <Icon name="plus" size={11} weight="semibold" />
            </button>
          </div>
          {model.groups.map((g) => (
            <ContextMenu key={g.id} items={[{ label: "Edit Group…", action: () => (model.sheet = { kind: "group", group: g }) }]}>
              <SidebarRow
                title={g.name}
                count={model.count({ kind: "group", id: g.id })}
                active={sameSidebarItem(model.sidebar, { kind: "group", id: g.id })}
                onEdit={() => (model.sheet = { kind: "group", group: g })}
                action={() => model.show({ kind: "group", id: g.id })}
                icon={<span className="m-sidebar-dot" style={{ background: hexColor(g.color) }} />}
              />
            </ContextMenu>
          ))}
          {model.groups.length === 0 && <div className="m-sidebar-hint">Group profiles by client, project or platform.</div>}

          <Heading title="Automations" />
          {row({ kind: "flows" }, "Flows", "arrow.triangle.branch")}
          {row({ kind: "scrapers" }, "Scrapers", "tablecells")}
          {row({ kind: "search" }, "Search Traffic", "magnifyingglass")}
          {row({ kind: "accounts" }, "Accounts", "person.badge.plus", model.count({ kind: "accounts" }) === 0 ? undefined : warm)}
          {row({ kind: "plans" }, "Run Plans", "list.number")}
          {row({ kind: "schedules" }, "Schedules", "calendar.badge.clock")}

          <Heading title="Network" />
          {row({ kind: "proxies" }, "Proxies", "network")}

          <Heading title="Cloud" />
          {row({ kind: "cloud" }, "Cloud Browsers", "cloud")}
          {row({ kind: "phones" }, "Phones", "iphone")}

          <Heading title="Storage" />
          {row({ kind: "cleanup" }, "Clean Up", "trash")}
        </div>
      </div>

      <div className="m-sidebar-license">
        <WebWatchButton />
        <LicenseStatus />
      </div>
      <div className="m-sidebar-foot">
        <SidebarRow
          title="Settings"
          active={model.settingsInFront}
          action={() => model.show({ kind: "settings" })}
          icon={<Icon name="gearshape" />}
        />
        <button
          type="button"
          className="m-sidebar-appearance"
          aria-label="Appearance"
          title={
            appearance === "light"
              ? "Light appearance. Click for dark."
              : appearance === "dark"
                ? `Dark appearance. Click to follow ${host}.`
                : `Follows ${host}'s appearance. Click for light.`
          }
          onClick={() => setAppearance(appearance === "system" ? "light" : appearance === "light" ? "dark" : "system")}
        >
          <Icon name={appearance === "light" ? "sun.max" : appearance === "dark" ? "moon" : "circle.lefthalf.filled"} />
        </button>
      </div>
    </nav>
  );
}

function Heading({ title }: { title: string }) {
  return <div className="m-sidebar-heading">{title}</div>;
}

/** The state of the license keys, at the foot of the sidebar. A click opens Settings. */
export function LicenseStatus() {
  useStore();
  const model = useApp();
  const k = model.keys, cc = model.clearcoteKeys, info = model.info;

  let headline: string;
  if (!model.infoLoaded) headline = "Checking browser…";
  else if (model.infoError !== undefined) headline = "Couldn't check the keys";
  else if (k) headline = k.valid === 0 ? "No valid license keys" : `${k.free} of ${plural(k.valid, "key")} free`;
  else if (info?.license_valid === true && info.license_plan) headline = `${capitalized(info.license_plan)} key`;
  else headline = "Add a license key";

  let ok: boolean | undefined;
  if (!model.infoLoaded) ok = undefined;
  else if (model.infoError !== undefined) ok = false;
  else if (k) ok = k.free > 0;
  else ok = info?.license_valid === true;

  return (
    <button
      type="button"
      className="m-license"
      title={model.infoError !== undefined ? `Open Settings. The check failed: ${model.infoError}` : "Open Settings"}
      onClick={() => model.show({ kind: "settings" })}
    >
      <span className="m-license-head">
        <span className="m-license-dot" style={{ background: ok === undefined ? Paint.sidebarMuted : ok ? live : warm }} />
        <span className="m-license-headline">{headline}</span>
      </span>
      {k && k.valid > 0 && (
        <span className="m-license-bar" role="img" aria-label={`${k.valid - k.free} of ${k.valid} keys in use`}>
          <span
            className="m-license-bar-fill"
            style={{ width: `max(4px, ${((k.valid - k.free) / k.valid) * 100}%)`, opacity: k.free === k.valid ? 0 : 1 }}
          />
        </span>
      )}
      <span className="m-license-lines">
        {info?.binary_version ? (
          <span>CloakBrowser {info.binary_version}</span>
        ) : (
          model.infoLoaded && model.infoError === undefined && <span>CloakBrowser not downloaded yet</span>
        )}
        {cc && cc.total > 0 && <span>Clearcote: {cc.valid === 0 ? "no valid keys" : cc.capacity >= 1000 ? "no seat limit" : `${cc.free} free`}</span>}
      </span>
    </button>
  );
}

/** Swift's `.capitalized`. */
function capitalized(s: string): string {
  return s.replace(/\p{L}[\p{L}\p{N}']*/gu, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
}
