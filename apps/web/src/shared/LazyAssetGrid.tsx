import { memo, useCallback, useState, type ReactNode } from "react";
import { ArtworkGrid } from "./ui/ArtworkGrid";

const margin = 800;
const videoColumns = "@min-[38rem]/page:grid-cols-1 @min-[57rem]/page:grid-cols-1";
const listeners = new WeakMap<Element, (nearby: boolean) => void>();
let observer: IntersectionObserver | undefined;

function observe(node: HTMLElement, update: (nearby: boolean) => void) {
  if (typeof IntersectionObserver === "undefined") {
    const check = () => {
      const box = node.getBoundingClientRect();
      update(box.top <= window.innerHeight + margin && box.bottom >= -margin);
    };
    check();
    window.addEventListener("scroll", check, { passive: true });
    window.addEventListener("resize", check);
    return () => {
      window.removeEventListener("scroll", check);
      window.removeEventListener("resize", check);
    };
  }
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting);
    },
    { rootMargin: `${margin}px 0px` },
  );
  listeners.set(node, update);
  observer.observe(node);
  return () => {
    observer?.unobserve(node);
    listeners.delete(node);
  };
}

type GridProps<T> = {
  items: readonly T[];
  renderItem: (item: T) => ReactNode;
  singleColumn?: boolean;
};

export function assetGridHeights(panel: HTMLElement) {
  return Array.from(
    panel.querySelectorAll<HTMLElement>("[data-asset-batch]"),
    (batch) => Number.parseFloat(batch.style.height) || 0,
  );
}

const AssetBatch = memo(function AssetBatch({
  start,
  renderBatch,
  onFocus,
  initialHeight = 0,
}: {
  start: number;
  renderBatch: (start: number) => ReactNode;
  onFocus?: () => void;
  initialHeight?: number;
}) {
  const [height, setHeight] = useState(initialHeight);
  const ref = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    return observe(node, (nearby) => {
      if (nearby) {
        setHeight(0);
      } else if (
        !node.contains(document.activeElement) &&
        !Array.from(node.querySelectorAll<HTMLMediaElement>("audio,video")).some((el) => !el.paused)
      ) {
        // Keep the scroll position without retaining thousands of offscreen players.
        setHeight(node.getBoundingClientRect().height);
      }
    });
  }, []);

  return (
    <div data-asset-batch="" ref={ref} style={height ? { height } : undefined} onFocus={onFocus}>
      {!height && renderBatch(start)}
    </div>
  );
});

export function LazyAssetGrid<T>({
  items,
  singleColumn,
  renderItem,
  initialHeights,
}: GridProps<T> & {
  initialHeights?: number[];
}) {
  const size = singleColumn ? 3 : 12;
  const [limit, setLimit] = useState(size * (initialHeights?.length || 1));
  const end = Math.min(limit, items.length);
  const grow = useCallback(() => setLimit(end + size), [end, size]);
  const tail = useCallback(
    (node: HTMLDivElement | null) => {
      if (node)
        return observe(node, (nearby) => {
          if (nearby) grow();
        });
    },
    [grow],
  );

  const renderBatch = useCallback(
    (start: number) => (
      <ArtworkGrid className={singleColumn ? videoColumns : undefined}>
        {items.slice(start, start + size).map(renderItem)}
      </ArtworkGrid>
    ),
    [items, renderItem, singleColumn, size],
  );

  if (items.length <= size) return renderBatch(0);

  const batches = [];
  for (let start = 0; start < end; start += size) {
    batches.push(
      <AssetBatch
        key={start}
        initialHeight={initialHeights?.[start / size]}
        start={start}
        renderBatch={renderBatch}
        onFocus={start + size === end && end < items.length ? grow : undefined}
      />,
    );
  }
  return (
    <>
      <div className="grid min-w-0 grid-cols-1 gap-6">{batches}</div>
      {end < items.length && <div aria-hidden="true" className="h-px" ref={tail} />}
    </>
  );
}
