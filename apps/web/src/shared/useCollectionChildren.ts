import { useEffect, useState } from "react";
import type { Locale } from "../api/types";

// Display each collection as it arrives, even if another request stalls or fails.
export function useCollectionChildren<P, C>(
  locale: Locale,
  parents: P[],
  load: (locale: Locale, parent: P) => Promise<C[]>,
  enabled: boolean,
) {
  const [batch, setBatch] = useState<{
    locale: Locale;
    parents: P[];
    children: Map<P, C[]>;
    settled: number;
  }>();
  const active = batch?.locale === locale && batch.parents === parents ? batch : undefined;
  const pending = enabled && (active?.settled ?? 0) < parents.length;

  useEffect(() => {
    if (!pending) return;
    let current = true;
    let settled = 0;
    const loaded = new Map<P, C[]>();
    function finish(parent: P, items?: C[]) {
      if (!current) return;
      if (items) loaded.set(parent, items);
      settled++;
      setBatch({ locale, parents, children: new Map(loaded), settled });
    }
    for (const parent of parents) {
      void load(locale, parent).then(
        (items) => finish(parent, items),
        () => finish(parent),
      );
    }
    return () => {
      current = false;
    };
  }, [locale, parents, load, pending]);

  return {
    children: active?.children,
    pending,
    incomplete: enabled && !!active && active.children.size < active.settled,
  };
}
