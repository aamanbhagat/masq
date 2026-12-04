import { useCallback, useEffect, useState } from "react";
import { Check, Download } from "lucide-react";
import { AliasEngine, api, Engine, EngineInfo, engineName, ENGINES } from "../api";
import { Button, Group as Block, Notice } from "./ui";

const SUMMARY: Record<Engine, string> = {
  cloak: "Chromium. Each open profile uses one of your license keys.",
  "aliasmode-chromium": "Open-source Chromium 155. Needs no license key, so any number can run at once. Works with sync and the automation API.",
  "aliasmode-firefox": "Open-source Firefox built on Camoufox. Needs no license key. Shows sites a Mac with Firefox. Sync, Chrome extensions and the CDP endpoint aren't available.",
  clearcote: "Clearcote's licensed Chromium 155, with its private stealth patches. Needs your Clearcote key: a free key opens one Clearcote profile at a time, Pro up to 250. Shows sites a Mac; the seed also sets the screen.",
};

const mb = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;

/** Install state of the AliasMode engines, with a download action. */
export function useEngines(notify?: (m: string, e?: boolean) => void) {
  const [engines, setEngines] = useState<Record<AliasEngine, EngineInfo> | null>(null);
  const [installing, setInstalling] = useState<AliasEngine | null>(null);
  const refresh = useCallback(() => { api.listEngines().then(setEngines).catch(() => setEngines(null)); }, []);
  useEffect(refresh, [refresh]);
  const install = async (engine: AliasEngine) => {
    setInstalling(engine);
    try {
      await api.installEngine(engine);
      notify?.(`${engineName(engine)} is ready`);
    } catch (e) {
      notify?.(String(e), true);
    } finally {
      setInstalling(null);
      refresh();
    }
  };
  return { engines, installing, install };
}

function installNote(info: EngineInfo | undefined) {
  if (!info) return null;
  if (!info.supported) return "Needs Apple silicon";
  return info.installed ? "Installed" : `${mb(info.size)} download`;
}

/** Chooses the browser a profile runs on. */
export function EnginePicker({ value, onChange, saved, launched, clearcoteKey }: {
  value: Engine; onChange: (e: Engine) => void; saved: Engine; launched: boolean; clearcoteKey: boolean;
}) {
  const { engines } = useEngines();
  return (
    <Block title="Browser" description="The engine this profile runs on. Each one is a different browser to sites.">
      <div role="radiogroup" aria-label="Browser engine" className="grid grid-cols-2 gap-2 p-3">
        {ENGINES.map((e) => {
          const on = value === e.id;
          const info = e.id === "cloak" || e.id === "clearcote" ? undefined : engines?.[e.id];
          const note = e.id === "cloak" ? "License key" : e.id === "clearcote" ? (clearcoteKey ? "Key added" : "Needs a key") : installNote(info);
          return (
            <button key={e.id} type="button" role="radio" aria-checked={on} onClick={() => onChange(e.id)}
              disabled={info ? !info.supported : false}
              className={`rounded-[8px] border px-3 py-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-foil/70 disabled:opacity-50 ${
                on ? "border-foil/70 bg-foil/[0.08]" : "border-rule bg-ink/40 hover:border-rule hover:bg-raised/60"}`}>
              <span className="flex items-center gap-2">
                <span className={`grid size-3.5 shrink-0 place-items-center rounded-full border ${on ? "border-foil" : "border-muted"}`}>
                  {on && <span className="size-1.5 rounded-full bg-foil" />}
                </span>
                <span className="truncate text-md font-medium text-text">{e.name}</span>
              </span>
              <span className="mt-1 block pl-[22px] text-sm text-muted">{e.family}{note && <> · {note}</>}</span>
            </button>
          );
        })}
      </div>
      <div className="px-4 py-3 text-sm text-soft">{SUMMARY[value]}</div>
      {launched && value !== saved && (
        <div className="px-4 py-3">
          <Notice tone="caution">
            This profile was used with {engineName(saved)}. With {engineName(value)} sites see a different browser, and its logins and history
            may not carry over. A new profile is the cleaner choice for a new identity.
          </Notice>
        </div>
      )}
    </Block>
  );
}

/** Settings: the AliasMode engines and their downloads. */
export function EngineSettings({ notify }: { notify: (m: string, e?: boolean) => void }) {
  const { engines, installing, install } = useEngines(notify);
  return (
    <Block title="Browser engines" description="AliasMode engines are free and open source (github.com/aliasmode). Every browser, the CloakBrowser wrapper and the Clearcote SDK update themselves when Masq starts, and every download is checked against its published SHA-256.">
      {ENGINES.filter((e): e is typeof e & { id: AliasEngine } => e.id === "aliasmode-chromium" || e.id === "aliasmode-firefox").map((e) => {
        const info = engines?.[e.id];
        return (
          <div key={e.id} className="flex items-center justify-between gap-4 px-4 py-3">
            <div className="min-w-0">
              <div className="text-md">{e.name} <span className="text-muted">{info?.version}</span></div>
              <div className="text-sm text-muted">{info ? (info.supported ? (info.installed ? "Installed" : `Not downloaded yet, ${mb(info.size)}`) : "Needs a Mac with Apple silicon") : "Checking…"}</div>
            </div>
            {info?.installed ? (
              <span className="inline-flex items-center gap-1.5 text-sm text-go"><Check size={14} /> Ready</span>
            ) : (
              <Button size="sm" onClick={() => install(e.id)} disabled={!info?.supported || installing !== null}>
                <Download size={13} /> {installing === e.id ? "Downloading…" : "Download"}
              </Button>
            )}
          </div>
        );
      })}
    </Block>
  );
}
