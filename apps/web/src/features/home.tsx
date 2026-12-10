import { use } from "react";
import { useParams } from "react-router";
import { getHomeCollections } from "../api/home";
import type { ArchiveCategory } from "../api/types";
import { useUi } from "../i18n";
import {
  archiveCategoryLabel,
  archiveCategories,
  localeLanguageTag,
  requiredLocale,
  TransitionLink,
} from "../navigation";
import { ArchivePage } from "../shared/Page";
import { ActionLink } from "../shared/ui/Action";
import { cn } from "../shared/ui/cn";
import { Eyebrow, SectionHeading } from "../shared/ui/Typography";

function EntryCard({
  count,
  featured = false,
  index,
  label,
  to,
}: {
  count: number;
  featured?: boolean;
  index: string;
  label: string;
  to: string;
}) {
  return (
    <TransitionLink
      className={cn(
        "group grid min-h-48 grid-cols-[2.5rem_minmax(0,1fr)_auto] gap-4 border-r-2 border-b-2 border-ink bg-surface p-5 no-underline transition-colors hover:bg-brand-soft [contain-intrinsic-block-size:auto_12rem] [content-visibility:auto]",
        featured && "bg-brand text-white hover:bg-brand/90",
      )}
      to={to}
    >
      <span className="font-mono text-xs font-extrabold opacity-70 tabular-nums" aria-hidden="true">
        {index}
      </span>
      <h3 className="m-0 self-center text-[clamp(1.5rem,3vw,2.75rem)] leading-none font-black tracking-tight text-balance uppercase">
        {label}
      </h3>
      <strong className="self-end font-mono text-[clamp(2.5rem,5vw,4.5rem)] leading-none tabular-nums">
        {new Intl.NumberFormat().format(count)}
      </strong>
    </TransitionLink>
  );
}

export function HomePage() {
  const { t, i18n } = useUi();
  const locale = requiredLocale(useParams().locale);
  const { movements, archives, galleries, update } = use(getHomeCollections(locale));
  const { latestSections, databaseUpdatedAt } = update;
  const updatedAt = databaseUpdatedAt ? Date.parse(databaseUpdatedAt) : NaN;
  const archiveCounts = new Map(
    archives.map((summary) => [summary.archiveCategory, summary.groupCount]),
  );
  const scoreCollectionCount = movements.reduce(
    (count, movement) => count + movement.sectionCount,
    0,
  );

  return (
    <ArchivePage description={t("home.description")} title={t("home.pageTitle")}>
      <section className="grid min-h-[min(44rem,calc(100vh-9rem))] border-[3px] border-ink bg-surface min-[56rem]:grid-cols-[minmax(0,1.35fr)_minmax(16rem,0.65fr)]">
        <div className="self-center p-[clamp(2rem,6vw,6rem)]">
          <Eyebrow>{t("home.eyebrow", { locale })}</Eyebrow>
          <h1
            className="m-0 max-w-[9ch] font-display text-[clamp(4.5rem,10vw,10rem)] leading-[0.88] font-black tracking-[-0.035em] text-balance max-sm:text-[clamp(3rem,17vw,5rem)]"
            translate="no"
          >
            {t("home.title")}
          </h1>
          <p className="mt-7 max-w-3xl text-[clamp(1.05rem,1.8vw,1.35rem)] leading-relaxed text-ink/75">
            {t("home.description")}
          </p>
          <div className="mt-8 flex flex-wrap gap-4 max-[42rem]:grid">
            <ActionLink adornment="forward" to={`/${locale}/scores`} transition="forward">
              {t("home.openScores")}
            </ActionLink>
            <ActionLink variant="secondary" to={`/${locale}/archives`}>
              {t("home.openArchives")}
            </ActionLink>
          </div>
        </div>
        <div className="relative grid min-h-64 overflow-hidden border-t-[3px] border-ink bg-brand text-white min-[56rem]:border-t-0 min-[56rem]:border-l-[3px]">
          <span
            className="m-auto font-display text-[clamp(9rem,22vw,22rem)] leading-[0.75] tracking-[-0.12em] opacity-50"
            aria-hidden="true"
          >
            AW
          </span>
          <small className="absolute right-6 bottom-6 border-2 border-white px-3 py-2 font-mono text-xs font-black tracking-widest uppercase">
            {t("home.signal")}
          </small>
        </div>
      </section>

      <section aria-labelledby="latest-section-title" className="mt-6 border-y-2 border-ink">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 border-b border-ink/25 py-3">
          <h2 id="latest-section-title" className="text-lg font-black">
            {t("home.latestSections")}
          </h2>
          <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-ink/75">
            {t("home.databaseUpdated")}
            {Number.isFinite(updatedAt) ? (
              <time className="font-mono tabular-nums" dateTime={new Date(updatedAt).toISOString()}>
                {new Intl.DateTimeFormat(i18n.resolvedLanguage, {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                  timeZoneName: "short",
                }).format(updatedAt)}
              </time>
            ) : (
              t("home.timeUnavailable")
            )}
          </p>
        </div>
        {latestSections.length > 0 ? (
          <ol className="grid divide-y divide-ink/20 @min-[44rem]/page:grid-cols-3 @min-[44rem]/page:divide-y-0 @min-[44rem]/page:gap-6">
            {latestSections.map((section) => (
              <li key={section.id} className="min-w-0">
                <TransitionLink
                  className="group flex h-full items-center gap-4 py-3 no-underline hover:text-brand @min-[44rem]/page:flex-col @min-[44rem]/page:items-stretch @min-[44rem]/page:gap-3 @min-[44rem]/page:py-5"
                  to={`/${locale}/scores/${encodeURIComponent(section.movementID)}/${encodeURIComponent(section.id)}`}
                  transition="forward"
                >
                  {section.keyVisualUrl && (
                    <img
                      alt=""
                      loading="lazy"
                      decoding="async"
                      src={section.keyVisualUrl}
                      className="aspect-[4/3] w-20 shrink-0 object-contain @min-[44rem]/page:aspect-[2/1] @min-[44rem]/page:w-full"
                    />
                  )}
                  <div className="flex flex-1 items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="mb-1 text-sm font-bold text-brand">
                        {t(`score.sectionTypes.${section.type}`)}
                      </p>
                      <h3
                        lang={localeLanguageTag(locale)}
                        className="text-xl leading-tight font-black [overflow-wrap:anywhere] group-hover:underline decoration-2 underline-offset-4"
                      >
                        {section.name || t("score.untitledSection")}
                      </h3>
                    </div>
                    <span aria-hidden="true" className="text-xl text-brand">
                      →
                    </span>
                  </div>
                </TransitionLink>
              </li>
            ))}
          </ol>
        ) : (
          <p className="py-6 text-ink/75">{t("home.noSection")}</p>
        )}
      </section>

      <section className="mt-6 @min-[44rem]/page:mt-10" aria-labelledby="archive-summary-title">
        <SectionHeading
          eyebrow={t("home.indexEyebrow")}
          title={t("home.indexTitle")}
          titleId="archive-summary-title"
        />
        <div className="grid border-t-2 border-l-2 border-ink md:grid-cols-2">
          <EntryCard
            count={scoreCollectionCount}
            featured
            index="S"
            label={t("score.title")}
            to={`/${locale}/scores`}
          />
          {(Object.keys(archiveCategories) as ArchiveCategory[]).map((category) => (
            <EntryCard
              count={archiveCounts.get(category) ?? 0}
              index={archiveCategories[category].index}
              key={category}
              label={archiveCategoryLabel(category, t)}
              to={`/${locale}/archives/${category}`}
            />
          ))}
          <EntryCard
            count={galleries.length}
            index="C1"
            label={t("gallery.title")}
            to={`/${locale}/galleries`}
          />
        </div>
      </section>
    </ArchivePage>
  );
}
