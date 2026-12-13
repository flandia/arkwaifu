import { use, useLayoutEffect, useMemo, useState, type MouseEvent } from "react";
import { useLocation, useParams, useSearchParams } from "react-router";
import { getOrphanNarrativeAssets } from "../../api/orphans";
import type { Locale, OrphanNarrativeAsset } from "../../api/types";
import { useUiLanguage } from "../../i18n";
import { requiredLocale, useCategoryLabel } from "../../navigation";
import { ArchivePage, EmptyState, PageHeader } from "../../shared/Page";
import { assetGridHeights, LazyAssetGrid } from "../../shared/LazyAssetGrid";
import { MediaCard } from "../hierarchy/MediaCollection";
import { ArtworkCard } from "./ArtworkCard";
import { categoryOrder } from "./ArtworkCollection";

const categories = [...categoryOrder, "video", "audio"] as const;
type Category = (typeof categories)[number];

// Only the last trip to an asset detail needs a return position. Keep URLs shareable.
let returnPoint:
  | {
      from: string;
      href: string;
      top: number;
      open: Map<string, number[]>;
    }
  | undefined;

function rememberAsset(event: MouseEvent<HTMLDivElement>, from: string) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.target instanceof Element && event.target.closest("a");
  if (!link) return;
  const open = new Map<string, number[]>();
  for (const section of event.currentTarget.querySelectorAll("section")) {
    if (section.querySelector('button[aria-expanded="true"]')) {
      open.set(section.id, assetGridHeights(section));
    }
  }
  returnPoint = { from, href: link.href, top: link.getBoundingClientRect().top, open };
}

function readCategory(value: string | null): Category | "" {
  return categories.find((category) => category === value) ?? "";
}

function groupAssets(assets: OrphanNarrativeAsset[], category: Category | "", needle: string) {
  const groups = new Map<Category, OrphanNarrativeAsset[]>();
  let count = 0;
  let image: string | undefined;
  for (const item of assets) {
    if (category && item.category !== category) continue;
    if (needle && !item.id.toLowerCase().includes(needle)) continue;
    if (item.format === "image") image ??= item.previewUrl;
    const group = groups.get(item.category);
    if (group) group.push(item);
    else groups.set(item.category, [item]);
    count++;
  }
  return { groups, count, image };
}

function OrphanAssetGroup({
  kind,
  items,
  from,
  locale,
  initiallyExpanded,
  initialHeights,
}: {
  kind: Category;
  items: OrphanNarrativeAsset[];
  from: string;
  locale: Locale;
  initiallyExpanded: boolean;
  initialHeights?: number[];
}) {
  const { t, language } = useUiLanguage();
  const labelCategory = useCategoryLabel();
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const [heights, setHeights] = useState(initialHeights);
  const title =
    kind === "video" || kind === "audio" ? t(`story.${kind}`) : labelCategory(kind, true);
  const panel = "assets-" + kind;

  return (
    <section
      id={kind}
      className="scroll-mt-[calc(4rem+env(safe-area-inset-top))] min-[56.001rem]:scroll-mt-0"
    >
      <h2 className="sticky top-[calc(4rem+env(safe-area-inset-top))] z-20 bg-paper min-[56.001rem]:top-0">
        <button
          type="button"
          className="group flex w-full items-center gap-3 border-b-2 border-ink py-4 text-left @min-[38rem]/page:gap-5 @min-[38rem]/page:py-5"
          aria-controls={panel}
          aria-expanded={expanded}
          onClick={(event) => {
            const section = event.currentTarget.closest("section");
            if (
              expanded &&
              section &&
              section.getBoundingClientRect().top < event.currentTarget.getBoundingClientRect().top
            ) {
              section.scrollIntoView({ block: "start" });
            }
            setHeights(undefined);
            setExpanded(!expanded);
          }}
        >
          <span className="min-w-0 text-[clamp(1.5rem,4.5cqi,3rem)] leading-tight font-black tracking-tight uppercase [overflow-wrap:anywhere]">
            {title}
          </span>
          <span className="mr-auto font-mono text-sm font-bold tabular-nums">
            {new Intl.NumberFormat(language).format(items.length)}
          </span>
          <span className="flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-3 border-2 border-ink bg-surface px-3 text-xs font-black tracking-wide uppercase group-hover:bg-ink group-hover:text-surface">
            <span className={language === "en" ? "@max-[23rem]/page:sr-only" : undefined}>
              {expanded ? t("orphan.collapse") : t("orphan.expand")}
            </span>
            <span
              aria-hidden="true"
              className={`size-2 border-r-2 border-b-2 ${expanded ? "mt-1 rotate-225" : "mb-1 rotate-45"}`}
            />
          </span>
        </button>
      </h2>
      <div id={panel} hidden={!expanded} className="py-6">
        {expanded && (
          <LazyAssetGrid
            items={items}
            initialHeights={heights}
            singleColumn={kind === "video"}
            renderItem={(asset) =>
              asset.format === "image" ? (
                <ArtworkCard
                  category={asset.category}
                  from={from}
                  id={asset.id}
                  key={asset.id}
                  language={language}
                  locale={locale}
                  thumbnailUrl={asset.previewUrl}
                  title={`${labelCategory(asset.category)} ${asset.id}`}
                />
              ) : (
                <MediaCard from={from} locale={locale} media={asset} key={asset.id} />
              )
            }
          />
        )}
      </div>
    </section>
  );
}

export function OrphanNarrativeAssetsPage() {
  const { t } = useUiLanguage();
  const labelCategory = useCategoryLabel();
  const locale = requiredLocale(useParams().locale);
  const { pathname, search, key } = useLocation();
  const from = pathname + search;
  const assets = use(getOrphanNarrativeAssets(locale));
  const [entry] = useState(() => ({ key, point: returnPoint }));
  const saved = entry.key === key && entry.point?.from === from ? entry.point : undefined;
  useLayoutEffect(() => {
    returnPoint = undefined;
    if (!saved) return;
    const link = Array.from(document.links).find((element) => element.href === saved.href);
    if (!link) return;
    link.focus({ preventScroll: true });
    window.scrollBy(0, link.getBoundingClientRect().top - saved.top);
  }, [saved]);
  const [params, setParams] = useSearchParams();
  const category = readCategory(params.get("category"));
  const query = params.get("q") ?? "";
  const needle = query.trim().toLowerCase();

  function setFilters(nextCategory: Category | "", nextQuery: string) {
    const next = new URLSearchParams(params);
    for (const kind of categories) next.delete("p-" + kind);
    if (nextCategory) next.set("category", nextCategory);
    else next.delete("category");
    if (nextQuery) next.set("q", nextQuery);
    else next.delete("q");
    setParams(next, { replace: true });
  }

  const { groups, count, image } = useMemo(
    () => groupAssets(assets, category, needle),
    [assets, category, needle],
  );

  return (
    <ArchivePage description={t("orphan.description")} image={image} title={t("orphan.title")}>
      <PageHeader
        description={t("orphan.description")}
        eyebrow={t("orphan.eyebrow")}
        meta={
          <span aria-live="polite" aria-atomic="true">
            {t("orphan.resourceCount", { count })}
          </span>
        }
        title={t("orphan.title")}
      />
      {assets.length ? (
        <>
          <section
            className="mt-6 grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3 border-b-2 border-ink pb-5 @min-[38rem]/page:grid-cols-[minmax(0,1fr)_minmax(10rem,0.5fr)_auto]"
            aria-label={t("collection.filtersLabel")}
          >
            <label className="col-span-full grid min-w-0 gap-1.5 text-[0.68rem] font-extrabold tracking-[0.07em] uppercase @min-[38rem]/page:col-span-1">
              {t("orphan.query")}
              <input
                type="search"
                name="q"
                value={query}
                autoComplete="off"
                spellCheck={false}
                className="min-h-12 w-full min-w-0 rounded-none border-2 border-ink bg-surface px-3 text-base font-normal tracking-normal"
                onChange={(e) => setFilters(category, e.currentTarget.value)}
              />
            </label>
            <label className="grid min-w-0 gap-1.5 text-[0.68rem] font-extrabold tracking-[0.07em] uppercase">
              {t("orphan.assetCategory")}
              <select
                name="category"
                value={category}
                className="min-h-12 w-full min-w-0 rounded-none border-2 border-ink bg-surface px-3 text-base font-normal tracking-normal"
                onChange={(e) => setFilters(readCategory(e.currentTarget.value), query)}
              >
                <option value="">{t("presentation.all")}</option>
                {categories.map((value) => (
                  <option key={value} value={value}>
                    {value === "video" || value === "audio"
                      ? t(`story.${value}`)
                      : labelCategory(value, true)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => setFilters("", "")}
              disabled={!params.has("q") && !params.has("category")}
              className="min-h-12 border-2 border-ink bg-surface px-2 text-xs @min-[24rem]/page:px-3 font-black tracking-wide uppercase enabled:hover:bg-ink enabled:hover:text-surface disabled:cursor-default disabled:text-muted"
            >
              {t("orphan.clear")}
            </button>
          </section>
          {count ? (
            <div onClickCapture={(event) => rememberAsset(event, from)}>
              {categories.map((kind) => {
                const items = groups.get(kind);
                return (
                  items && (
                    <OrphanAssetGroup
                      key={`${locale}:${kind}:${category}:${needle}`}
                      kind={kind}
                      items={items}
                      initiallyExpanded={saved?.open.has(kind) ?? Boolean(needle || category)}
                      initialHeights={saved?.open.get(kind)}
                      from={from}
                      locale={locale}
                    />
                  )
                );
              })}
            </div>
          ) : (
            <EmptyState title={t("orphan.noMatch")}>{t("orphan.noMatchHint")}</EmptyState>
          )}
        </>
      ) : (
        <EmptyState title={t("orphan.empty")}>{t("orphan.emptyHint")}</EmptyState>
      )}
    </ArchivePage>
  );
}
