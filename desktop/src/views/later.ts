// For work an editor starts and that answers later (a pick in a browser, a picture taken, a file chosen): the answer
// goes into what the editor shows when it comes, not what it showed when the work started.
import { useEffect, useMemo, useRef } from "react";
import { useApp } from "./context";

export interface Later<T> {
  /** The editor's props as they are now, or nothing when it is gone (its row removed, another step shown). */
  now(): T | undefined;
  /** Runs a pick, and hands back its answer with the props as they are when it comes; nothing when the editor went
   *  meanwhile. A pick still waiting when the editor goes is cancelled, so it lands nowhere. */
  pick<R>(run: () => Promise<R | undefined>): Promise<{ got: R; now: T } | undefined>;
}

export function useLater<T>(props: T): Later<T> {
  const flows = useApp().flows;
  const latest = useRef(props);
  latest.current = props;
  const state = useRef({ alive: true, picks: 0 });
  useEffect(() => {
    const s = state.current;
    s.alive = true;
    return () => {
      s.alive = false;
      if (s.picks > 0) flows.cancelPick();
    };
  }, [flows]);
  return useMemo(
    () => ({
      now: () => (state.current.alive ? latest.current : undefined),
      async pick<R>(run: () => Promise<R | undefined>) {
        const s = state.current;
        s.picks += 1;
        let got: R | undefined;
        try {
          got = await run();
        } finally {
          s.picks -= 1;
        }
        if (got === undefined || !s.alive) return undefined;
        return { got, now: latest.current };
      },
    }),
    [],
  );
}
