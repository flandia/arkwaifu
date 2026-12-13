import { useCallback, useState } from "react";

export function useNearViewport<T extends Element>(enabled = true) {
  const [nearby, setNearby] = useState(() => typeof IntersectionObserver === "undefined");
  const ref = useCallback(
    (node: T | null) => {
      if (!node || !enabled || nearby) return;
      const observer = new IntersectionObserver(
        ([entry]) => {
          if (entry?.isIntersecting) setNearby(true);
        },
        { rootMargin: "160px 0px" },
      );
      observer.observe(node);
      return () => observer.disconnect();
    },
    [enabled, nearby],
  );

  return { nearby, ref };
}
