// An SF Symbol, drawn with the lucide icon icons.ts gives it.
import type { CSSProperties } from "react";
import { fallbackIcon, icons } from "./icons";

export type IconWeight = "regular" | "medium" | "semibold" | "bold";

/** How thick the lines are for a symbol's font weight. */
const strokes: Record<IconWeight, number> = { regular: 1.8, medium: 2, semibold: 2.3, bold: 2.6 };

/** A symbol drawn at a font size of `size` points looks about this much bigger than its number, as lucide icons
 *  leave a margin around the mark. */
const scale = 1.2;

const warned = new Set<string>();

export interface IconProps {
  /** The SF Symbol's name, as the Swift code has it: "chevron.left", "checkmark.circle.fill". */
  name: string;
  /** The font size the Swift code drew the symbol at (`.font(.system(size: 12))` → 12). Left out, it follows the
   *  text around it. */
  size?: number;
  weight?: IconWeight;
  className?: string;
  style?: CSSProperties;
  /** For a symbol that is the only thing saying what something is. Left out, the icon is hidden from VoiceOver. */
  label?: string;
}

export function Icon({ name, size, weight = "medium", className, style, label }: IconProps) {
  let entry = icons[name];
  if (!entry) {
    if (!warned.has(name)) {
      warned.add(name);
      console.warn(`Icon: no lucide icon for the SF Symbol "${name}"; add it to ui/icons.ts`);
    }
    entry = fallbackIcon;
  }
  const Glyph = entry.icon;
  const box = size === undefined ? "1.2em" : size * scale;
  const a11y = { "aria-hidden": label ? undefined : true, "aria-label": label, role: label ? "img" : undefined } as const;
  if (entry.fill === "cutout") {
    // Two copies, one over the other: the outer shape filled, then the mark inside it in the colour behind. (A
    // lucide icon may list the mark before the shape, which would draw it under the fill.)
    const shape = entry.shape ?? 0;
    return (
      <span className={["m-icon", "m-icon-pair", className ?? ""].filter(Boolean).join(" ")} style={{ width: box, height: box, ...style }} {...a11y}>
        <Glyph className={`m-cut-shape-${shape}`} size={box} strokeWidth={strokes[weight]} aria-hidden focusable="false" />
        <Glyph className={`m-cut-marks-${shape}`} size={box} strokeWidth={strokes[weight]} aria-hidden focusable="false" />
      </span>
    );
  }
  const cls = ["m-icon", entry.fill ? `m-icon-${entry.fill}` : "", className ?? ""].filter(Boolean).join(" ");
  return <Glyph className={cls} size={box} strokeWidth={strokes[weight]} style={style} {...a11y} focusable="false" />;
}
