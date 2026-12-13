import { Suspense, use } from "react";
import { useParams } from "react-router";
import { getMovement, getMovements } from "../../api/scores";
import type { Locale, MovementSummary, SectionSummary } from "../../api/types";
import { useUi } from "../../i18n";
import { localeLanguageTag, requiredLocale, TransitionLink } from "../../navigation";
import {
  CollectionControls,
  includesQuery,
  NoMatches,
  useCollectionParams,
} from "../../shared/CollectionIndex";
import { useCollectionChildren } from "../../shared/useCollectionChildren";
import { useNearViewport } from "../../shared/useNearViewport";
import { ArchivePage, EmptyState, PageHeader } from "../../shared/Page";
import { Eyebrow } from "../../shared/ui/Typography";
import { ScoreArchiveMark, ScoreImageAsset } from "../hierarchy/ScoreVisual";
import { SectionCard } from "./ScoreCards";
import { matchingSections, movementSections } from "./sections";

async function loadSections(locale: Locale, movement: MovementSummary) {
  return movementSections(await getMovement(locale, movement.id));
}

function MovementHeading({
  locale,
  movement,
  compact,
}: {
  locale: Locale;
  movement: MovementSummary;
  compact?: boolean;
}) {
  const { t } = useUi();
  const language = localeLanguageTag(locale);
  const movementPath = `/${locale}/scores/${encodeURIComponent(movement.id)}`;

  if (compact) {
    return (
      <h2 className="mb-5 border-b border-white/35 pb-3 text-xl font-black" lang={language}>
        <TransitionLink
          className="flex min-h-11 items-center gap-3 text-white no-underline hover:underline"
          to={movementPath}
          transition="forward"
        >
          <ScoreImageAsset
            alt=""
            asset={movement.logo}
            className="size-10 shrink-0 object-contain"
          />
          {movement.name || t("score.untitledMovement")}
          <span
            className="ml-auto grid size-11 shrink-0 place-items-center border-2 border-white bg-brand"
            aria-hidden="true"
          >
            ↗
          </span>
        </TransitionLink>
      </h2>
    );
  }

  return (
    <header className="mb-10 grid items-center gap-6 border-b-[3px] border-white pb-7 sm:grid-cols-[8rem_minmax(0,1fr)_auto]">
      <div className="grid aspect-square w-28 place-items-center bg-ink p-3">
        <ScoreImageAsset alt="" asset={movement.logo} className="size-full object-contain" />
      </div>
      <div className="min-w-0">
        <ScoreImageAsset
          alt=""
          asset={movement.icon}
          className="mb-3 max-h-9 max-w-32 object-contain object-left"
        />
        <Eyebrow>{t("score.movement")}</Eyebrow>
        <h2
          className="mb-3 break-words text-[clamp(2.25rem,6.5cqi,6rem)] leading-[1.06] font-black tracking-[-0.035em] uppercase"
          lang={language}
        >
          {movement.name || t("score.untitledMovement")}
        </h2>
        <code className="text-white/60" translate="no">
          {movement.id}
        </code>
      </div>
      <TransitionLink
        aria-label={t("common.open", { name: movement.name })}
        className="grid size-12 place-items-center border-2 border-white bg-brand font-black text-white no-underline hover:bg-white hover:text-black"
        to={movementPath}
        transition="forward"
      >
        ↗
      </TransitionLink>
    </header>
  );
}

function SectionIndex({
  locale,
  movement,
  sections,
  searching = false,
}: {
  locale: Locale;
  movement: MovementSummary;
  sections: SectionSummary[];
  searching?: boolean;
}) {
  return (
    <>
      <MovementHeading locale={locale} movement={movement} compact={searching} />
      {sections.length ? (
        <ol className="m-0 grid list-none gap-7 p-0 @min-[38rem]/page:grid-cols-2 @min-[57rem]/page:grid-cols-3">
          {sections.map((section) => (
            <SectionCard
              key={section.id}
              locale={locale}
              movementID={movement.id}
              section={section}
              layout={searching ? "above" : "below"}
            />
          ))}
        </ol>
      ) : null}
    </>
  );
}

function ResolvedSectionIndex({ locale, movement }: { locale: Locale; movement: MovementSummary }) {
  const detail = use(getMovement(locale, movement.id));
  return <SectionIndex locale={locale} movement={detail} sections={movementSections(detail)} />;
}

function SectionPlaceholder({ locale, movement }: { locale: Locale; movement: MovementSummary }) {
  return (
    <>
      <MovementHeading locale={locale} movement={movement} />
      <div className="grid min-h-96 animate-pulse place-items-center border-2 border-white/20 bg-black text-xs font-black tracking-[0.2em] text-white uppercase motion-reduce:animate-none">
        {movement.id}
      </div>
    </>
  );
}

function LazySectionIndex({
  eager,
  locale,
  movement,
  sections,
}: {
  eager: boolean;
  locale: Locale;
  movement: MovementSummary;
  sections?: SectionSummary[];
}) {
  const { ref, nearby } = useNearViewport<HTMLElement>(!eager && !sections);

  return (
    <article
      className="min-w-0 [contain-intrinsic-block-size:auto_48rem] [content-visibility:auto]"
      ref={ref}
    >
      {sections ? (
        <SectionIndex locale={locale} movement={movement} sections={sections} searching />
      ) : eager || nearby ? (
        <Suspense fallback={<SectionPlaceholder locale={locale} movement={movement} />}>
          <ResolvedSectionIndex locale={locale} movement={movement} />
        </Suspense>
      ) : (
        <SectionPlaceholder locale={locale} movement={movement} />
      )}
    </article>
  );
}

export function ScoreIndexPage() {
  const { t } = useUi();
  const locale = requiredLocale(useParams().locale);
  const movements = use(getMovements(locale));
  const index = useCollectionParams();
  const { children, pending, incomplete } = useCollectionChildren(
    locale,
    movements,
    loadSections,
    !!index.term,
  );
  const visible = movements.flatMap<{ movement: MovementSummary; sections?: SectionSummary[] }>(
    (movement) => {
      if (!index.term) return [{ movement }];
      const all = children?.get(movement) ?? [];
      const parentMatch = includesQuery([movement.name, movement.id], index.term);
      const sections = parentMatch ? all : matchingSections(all, index.term, t);
      return parentMatch || sections.length ? [{ movement, sections }] : [];
    },
  );
  if (index.order === "reverse") visible.reverse();

  return (
    <ArchivePage description={t("score.description")} theme="dark" title={t("score.title")}>
      <div className="mb-8 grid grid-cols-[5rem_minmax(0,1fr)] items-start gap-5">
        <ScoreArchiveMark className="mt-1 size-20 shrink-0 text-white" />
        <PageHeader
          description={t("score.description")}
          eyebrow={t("score.indexEyebrow")}
          meta={<span>{t("common.locale", { locale })}</span>}
          tone="dark"
          title={t("score.title")}
        />
      </div>
      <CollectionControls
        count={visible.length}
        noun={t("collection.movementNoun", { count: visible.length })}
        pending={pending}
        placeholder={t("score.search")}
        onOrder={index.setOrder}
        onQuery={index.setQuery}
        order={index.order}
        query={index.query}
        tone="dark"
      />
      {incomplete && <output>{t("collection.incomplete")}</output>}
      {visible.length ? (
        <section className="grid gap-28" aria-label={t("score.movements")}>
          {visible.map(({ movement, sections }, position) => (
            <LazySectionIndex
              eager={position === 0}
              key={movement.id}
              locale={locale}
              movement={movement}
              sections={sections}
            />
          ))}
        </section>
      ) : pending || incomplete ? null : index.term && movements.length ? (
        <NoMatches onClear={() => index.setQuery("")} />
      ) : (
        <EmptyState title={t("score.noMovements")} tone="dark">
          {t("score.noMovementsHint")}
        </EmptyState>
      )}
    </ArchivePage>
  );
}
