// The row of quick filters above the profiles list, with what can be done about what they show.
import { useStore } from "../store";
import { useApp } from "./context";
import { profileFilters, matchesFilter } from "../kit/profileFilters";
import { Button, Chip } from "../ui";

export function FilterBar() {
  useStore();
  const app = useApp();
  const facts = app.profiles.filter((p) => app.inSidebar(p)).map((p) => app.filterFacts(p));
  const shown = app.visible.map((p) => p.id);
  const dead = shown.filter((id) => app.deadProxy(id) !== undefined);
  return (
    <div className="pl-filters" role="group" aria-label="Filters">
      {profileFilters.map((f) => {
        const n = facts.filter((x) => matchesFilter(f.id, x)).length;
        return (
          <Chip key={f.id} title={f.help} checked={app.filters.has(f.id)} disabled={n === 0 && !app.filters.has(f.id)} onChange={() => app.toggleFilter(f.id)}>
            {f.label}
            {n > 0 ? ` ${n}` : ""}
          </Chip>
        );
      })}
      {app.filters.size > 0 && (
        <Button small kind="textLink" onClick={() => (app.filters = new Set())}>
          Clear
        </Button>
      )}
      <span className="pl-filters-space" />
      {dead.length > 0 && (
        <Button small icon="arrow.triangle.2.circlepath" disabled={app.replacing.size > 0} title="A working, unused pool proxy of the same country for each" onClick={() => app.replaceDeadProxies(dead)}>
          {app.replacing.size > 0 ? "Replacing…" : `Replace ${dead.length} Dead`}
        </Button>
      )}
      {app.bulkCheck.ids.length > 0 && (
        <Button small kind="textLink" onClick={() => (app.sheet = { kind: "bulkCheck" })}>
          {app.bulkCheck.running ? "Checking…" : "Last check"}
        </Button>
      )}
      {shown.length > 1 && (
        <Button small icon="checkmark.shield" disabled={app.bulkCheck.running} title="Check Profile on every profile the list shows" onClick={() => app.checkProfiles(shown)}>
          Check {shown.length}
        </Button>
      )}
    </div>
  );
}
