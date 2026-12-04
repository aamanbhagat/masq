// The app's state, handed to every view. main.tsx provides it once at the top.
import { createContext, useContext } from "react";
import type { AppModel } from "../app/AppModel";

export const AppContext = createContext<AppModel | null>(null);

/** The observable AppModel. Call `useStore()` too, so the view draws again when it changes. */
export function useApp(): AppModel {
  const app = useContext(AppContext);
  if (!app) throw new Error("useApp() outside <AppContext.Provider>");
  return app;
}
