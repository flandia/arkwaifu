import { use, useLayoutEffect, useMemo, useRef } from "react";
import { useParams } from "react-router";
import { getMovement } from "../../api/scores";
import type { MovementDetail, SectionItem, SectionSummary, MovementDivider } from "../../api/types";
import { useUi } from "../../i18n";
import { localeLanguageTag, requiredLocale } from "../../navigation";
import { ArchivePage, BackLink, EmptyState } from "../../shared/Page";
import { CollectionSearch, NoMatches, useCollectionQuery } from "../../shared/CollectionIndex";
import { Eyebrow } from "../../shared/ui/Typography";
import { ScoreBackdrop, ScoreImageAsset } from "../hierarchy/ScoreVisual";
import { MainThemeSectionRow, SectionCard, MovementDividerCard } from "./ScoreCards";
import { matchingSections, movementSections } from "./sections";

function lastDivider(movement: MovementDetail): MovementDivider | undefined {
  return movement.items.findLast((item): item is MovementDivider => item.kind === "divider");
}

function lastSection(movement: MovementDetail): SectionItem | undefined {
  return movement.items.findLast((item): item is SectionItem => item.kind === "section");
}

function MainlineSectionShortcuts({ sections }: { sections: SectionSummary[] }) {
  const { t } = useUi();
  if (!sections.length) return null;

  return (
    <nav aria-label={t("score.orderedSections")} className="mt-8 bg-black py-4">
      <ol className="m-0 grid list-none grid-cols-2 gap-4 p-0 @min-[34rem]/page:grid-cols-3 @min-[54rem]/page:grid-cols-4">
        {sections.map((section) => (
          <li className="min-w-0" key={section.id}>
            <a
              className="group relative grid aspect-square overflow-hidden bg-black text-white no-underline"
              href={`#movement-section-${section.id}`}
              aria-label={section.name || section.id}
              title={section.name}
            >
              <ScoreImageAsset
                alt=""
                asset={section.keyVisual}
                className="absolute inset-0 size-full object-contain opacity-70 transition-opacity group-hover:opacity-100"
              />
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

function SectionList({
  locale,
  movementID,
  sections,
}: {
  locale: ReturnType<typeof requiredLocale>;
  movementID: string;
  sections: SectionSummary[];
}) {
  const { t } = useUi();
  const listRef = useRef<HTMLOListElement>(null);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === "undefined") return;
    const cards = [...list.querySelectorAll<HTMLElement>(":scope > li > a")];
    const update = () => {
      const style = getComputedStyle(list);
      const masonry = style.gridTemplateColumns.split(" ").length > 1;
      const gap = parseFloat(style.columnGap);
      const heights = cards.map((card) => card.getBoundingClientRect().height);
      cards.forEach((card, index) => {
        card.parentElement!.style.gridRowEnd = masonry
          ? `span ${Math.ceil(heights[index]! + gap)}`
          : "";
      });
      list.dataset.masonry = String(masonry);
    };
    const observer = new ResizeObserver(update);
    cards.forEach((card) => observer.observe(card, { box: "border-box" }));
    update();
    return () => {
      observer.disconnect();
      delete list.dataset.masonry;
      cards.forEach((card) => card.parentElement!.style.removeProperty("grid-row-end"));
    };
  }, [sections]);

  return (
    <ol
      aria-label={t("score.orderedSections")}
      className="relative z-10 mt-16 grid list-none grid-cols-1 items-start gap-8 p-0 data-[masonry=true]:auto-rows-[1px] data-[masonry=true]:gap-y-0 @min-[42rem]/page:grid-cols-2 [&>li]:[content-visibility:visible]"
      ref={listRef}
    >
      {sections.map((section) => (
        <SectionCard key={section.id} locale={locale} movementID={movementID} section={section} />
      ))}
    </ol>
  );
}

export function MovementPage() {
  const { t } = useUi();
  const params = useParams();
  const locale = requiredLocale(params.locale);
  const movement = use(getMovement(locale, params["movement-id"] ?? ""));
  const language = localeLanguageTag(locale);
  const isMainline = movement.id === "mainline";
  const { query, term, setQuery } = useCollectionQuery();
  const sections = useMemo(
    () => matchingSections(movementSections(movement), term, t),
    [movement, term, t],
  );
  const activeSplit = isMainline ? lastDivider(movement) : undefined;
  const activeSection = isMainline ? lastSection(movement)?.section : undefined;
  const heroVideo = activeSplit?.video ?? movement.backgroundVideo;
  const heroImage = activeSection?.background ?? movement.background;
  const heroRatio = heroVideo?.video
    ? `${heroVideo.video.width} / ${heroVideo.video.height}`
    : undefined;
  const hero = (
    <header
      className={
        isMainline
          ? "relative grid w-full content-end overflow-hidden bg-black text-white"
          : "relative grid min-h-[min(48rem,78vh)] content-end overflow-hidden bg-black text-white"
      }
      style={isMainline && heroRatio ? { aspectRatio: heroRatio } : undefined}
    >
      <ScoreBackdrop
        image={heroImage}
        imageClassName={isMainline ? "object-cover" : "object-contain object-center"}
        priority
        video={heroVideo}
      />
      <span
        className="absolute inset-0 bg-gradient-to-tr from-black/95 via-black/30 to-transparent"
        aria-hidden="true"
      />
      <div className="relative z-10 flex w-full items-end gap-6 p-[clamp(2rem,6vw,6rem)]">
        <ScoreImageAsset
          alt=""
          asset={movement.logo}
          className="hidden aspect-square w-[clamp(5rem,11vw,10rem)] shrink-0 object-contain sm:block"
        />
        <div className="min-w-0 flex-1">
          <ScoreImageAsset
            alt=""
            asset={movement.icon}
            className="mb-5 max-h-12 max-w-40 object-contain object-left"
          />
          <Eyebrow className="text-white/70">{t("score.movement")}</Eyebrow>
          <h1
            className="m-0 max-w-full font-display text-[clamp(3.4rem,9vw,8rem)] leading-[0.86] font-black tracking-tight text-balance uppercase"
            lang={language}
          >
            {movement.name || t("score.untitledMovement")}
          </h1>
          <code className="mt-6 block text-xs text-white/65" translate="no">
            {movement.id}
          </code>
        </div>
      </div>
    </header>
  );

  return (
    <ArchivePage
      description={t("score.movementDescription", { name: movement.name })}
      image={movement.logo?.image?.url ?? heroImage?.image?.url ?? undefined}
      theme="dark"
      title={movement.name || t("score.untitledMovement")}
    >
      <BackLink tone="dark" to={`/${locale}/scores`}>
        {t("score.backToScores")}
      </BackLink>
      {hero}
      {movement.items.length > 0 && (
        <div className="mt-8">
          <CollectionSearch
            query={query}
            onQuery={setQuery}
            label={t("score.searchSections")}
            tone="dark"
          />
        </div>
      )}
      {isMainline && !term && <MainlineSectionShortcuts sections={sections} />}
      {sections.length ? <h2 className="sr-only">{t("score.orderedSections")}</h2> : null}
      {sections.length || (!term && movement.items.length) ? (
        isMainline ? (
          <ol aria-label={t("score.orderedSections")} className="mt-16 grid list-none gap-8 p-0">
            {movement.items.map((item) => {
              if (term && (item.kind === "divider" || !sections.includes(item.section)))
                return null;
              return item.kind === "divider" ? (
                <MovementDividerCard divider={item} key={`divider:${item.id}`} />
              ) : (
                <MainThemeSectionRow
                  key={`section:${item.section.id}`}
                  locale={locale}
                  movementID={movement.id}
                  section={item.section}
                />
              );
            })}
          </ol>
        ) : (
          <SectionList locale={locale} movementID={movement.id} sections={sections} />
        )
      ) : term ? (
        <NoMatches onClear={() => setQuery("")} />
      ) : (
        <EmptyState tone="dark" title={t("score.noSections")}>
          {t("score.noSectionsHint")}
        </EmptyState>
      )}
    </ArchivePage>
  );
}
