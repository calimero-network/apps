import { useEffect } from "react";
import { HEADS } from "./apps.data";

const HOME = "Hyperfeed";

/** The page's own title while it shows. The first page of a visit has it from the build already (`vite.config.ts`). */
export function useHead(path: string): void {
  useEffect(() => {
    document.title = HEADS.find((h) => h.path === path)?.title ?? HOME;
    document.documentElement.scrollTop = 0;
    return () => {
      document.title = HOME;
    };
  }, [path]);
}
