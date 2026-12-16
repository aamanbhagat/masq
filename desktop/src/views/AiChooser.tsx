// "Which AI" for a flow (Flow settings) or one of its AI steps: Settings' choice, any AI on this computer, any
// online one, or one by name. The runner reads it in runner/llm.py for_step.
import { useEffect } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { Dropdown } from "../ui";
import { flowAiChoices, flowAiLabel } from "../kit/aiConnections";

export function AiChooser({ label, value, onChange, where, flowChoice = "", width }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  where: "flow" | "step";
  flowChoice?: string;
  width?: number;
}) {
  useStore();
  const app = useApp();
  useEffect(() => {
    if (!app.settingsSaved) void app.loadSettings();
  }, [app]);
  const s = app.settingsSaved;
  const choices = flowAiChoices(s, where, flowChoice);
  const options = choices.map((c) => ({ value: c.id, label: c.label }));
  if (!choices.some((c) => c.id === value)) options.push({ value, label: flowAiLabel(s, where, value, flowChoice) });
  return (
    <Dropdown
      title={label}
      value={value}
      onChange={(v) => onChange(v)}
      current={flowAiLabel(s, where, value, flowChoice)}
      options={options}
      width={width}
    />
  );
}
