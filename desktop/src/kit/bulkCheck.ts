// Checking many profiles: two at a time, dropping to one when the license keys don't allow two.
import type { ProfileCheck } from "./models";

export type Verdict = "pass" | "warn" | "fail";

export interface BulkCheckRow {
  state: "waiting" | "running" | "done" | "error" | "stopped";
  result?: ProfileCheck;
  error?: string;
}

export function verdict(result: ProfileCheck): Verdict {
  if (result.checks.some((c) => c.state === "bad")) return "fail";
  return result.checks.some((c) => c.state === "warn") ? "warn" : "pass";
}

export const keysBusy = (error: string): boolean => /\b(is|are) in use\b/.test(error);

export async function runQueue(
  ids: string[],
  run: (id: string) => Promise<void>,
  failed: (id: string, error: unknown) => void,
  stopped: () => boolean,
  width = 2,
): Promise<void> {
  const queue = [...ids];
  let workers = Math.min(width, queue.length);
  const worker = async () => {
    while (!stopped()) {
      const id = queue.shift();
      if (id === undefined) break;
      try {
        await run(id);
      } catch (e) {
        if (workers > 1 && keysBusy(e instanceof Error ? e.message : String(e))) {
          queue.unshift(id); // another worker takes it once its own check has let a key go
          break;
        }
        failed(id, e);
      }
    }
    workers -= 1;
  };
  await Promise.all(Array.from({ length: workers }, worker));
}
