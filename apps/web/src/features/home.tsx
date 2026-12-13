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
        "group @container/entry grid min-h-32 grid-cols-[auto_minmax(0,1fr)_auto] gap-3 border-r-2 border-b-2 border-ink bg-surface p-4 no-underline transition-colors last:odd:col-span-full hover:bg-brand-soft @min-[44rem]/page:min-h-44 @min-[44rem]/page:gap-5 @min-[44rem]/page:p-5",
        featured && "bg-brand text-white hover:bg-brand/90",
      )}
      to={to}
    >
      <span className="font-mono text-xs font-extrabold opacity-70 tabular-nums" aria-hidden="true">
        {index}
      </span>
      <h3 className="m-0 self-center text-[clamp(1.125rem,8cqi,2.75rem)] leading-[1.12] font-black tracking-tight text-balance uppercase [overflow-wrap:anywhere]">
        {label}
      </h3>
      <strong className="self-end font-mono text-[clamp(1.75rem,13cqi,4.5rem)] leading-none tabular-nums">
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
      <section className="grid grid-cols-1 border-[3px] border-ink bg-surface @min-[34rem]/page:min-h-[clamp(23rem,min(52cqi,57svh),35rem)] @min-[34rem]/page:grid-cols-[minmax(0,1.35fr)_minmax(0,0.65fr)]">
        <div className="@container/intro self-center px-[clamp(1.125rem,7cqi,5rem)] py-[clamp(2rem,5cqi,4.5rem)]">
          <Eyebrow>{t("home.eyebrow", { locale })}</Eyebrow>
          <h1
            className="m-0 font-display text-[clamp(2.75rem,26cqi,10rem)] [font-size-adjust:ch-width_0.53] leading-[0.94] font-black tracking-[-0.035em]"
            translate="no"
          >
            {t("home.title")}
          </h1>
          <p className="mt-5 max-w-3xl text-[clamp(1rem,4cqi,1.35rem)] leading-relaxed text-balance text-ink/75 @min-[26rem]/intro:mt-7">
            {t("home.description")}
          </p>
          <div className="mt-6 grid grid-cols-2 gap-3 text-center @min-[22rem]/intro:flex @min-[22rem]/intro:flex-wrap @min-[22rem]/intro:gap-4 @min-[26rem]/intro:mt-8">
            <ActionLink
              className="@max-[22rem]/intro:gap-2 @max-[17rem]/intro:gap-1 @max-[22rem]/intro:px-1.5"
              adornment="forward"
              to={`/${locale}/scores`}
              transition="forward"
            >
              {t("home.openScores")}
            </ActionLink>
            <ActionLink
              className="@max-[22rem]/intro:px-1.5"
              variant="secondary"
              to={`/${locale}/archives`}
            >
              {t("home.openArchives")}
            </ActionLink>
          </div>
        </div>
        <div className="@container/mark relative flex items-center justify-between overflow-hidden border-t-[3px] border-ink bg-brand px-[7cqi] py-4 text-white @min-[34rem]/page:justify-center @min-[34rem]/page:border-t-0 @min-[34rem]/page:border-l-[3px] @min-[34rem]/page:p-0">
          <span
            className="pr-[0.06em] font-display text-[clamp(4rem,32cqi,8rem)] [font-size-adjust:ch-width_0.51] leading-[0.92] tracking-[-0.06em] opacity-50 @min-[34rem]/page:text-[min(72cqi,19rem)]"
            aria-hidden="true"
          >
            AW
          </span>
          <small className="border-2 border-white px-2 py-2 font-mono text-[0.65rem] font-black tracking-widest uppercase @min-[34rem]/page:absolute @min-[34rem]/page:right-[clamp(1rem,7cqi,1.5rem)] @min-[34rem]/page:bottom-[clamp(1rem,7cqi,1.5rem)] @min-[34rem]/page:px-3 @min-[34rem]/page:text-xs">
            {t("home.signal")}
          </small>
        </div>
      </section>

      <section aria-labelledby="latest-section-title" className="mt-6 border-y-2 border-ink">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-ink/25 py-3">
          <h2 id="latest-section-title" className="text-sm font-extrabold">
            {t("home.updated")}
          </h2>
          <p className="text-sm text-ink/75">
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
                  className="group flex h-full items-center gap-3 py-4 no-underline hover:text-brand @min-[44rem]/page:flex-col @min-[44rem]/page:items-stretch @min-[44rem]/page:gap-3 @min-[44rem]/page:py-5"
                  to={`/${locale}/scores/${encodeURIComponent(section.movementID)}/${encodeURIComponent(section.id)}`}
                  transition="forward"
                >
                  {section.keyVisualUrl && (
                    <img
                      alt=""
                      loading="lazy"
                      decoding="async"
                      key={section.keyVisualUrl}
                      src={section.keyVisualUrl}
                      onError={(event) => {
                        event.currentTarget.hidden = true;
                      }}
                      className="aspect-[4/3] w-20 shrink-0 object-contain @min-[44rem]/page:aspect-[2/1] @min-[44rem]/page:w-full"
                    />
                  )}
                  <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="mb-1 text-sm font-bold text-brand">
                        {t(`score.sectionTypes.${section.type}`)}
                      </p>
                      <h3
                        lang={localeLanguageTag(locale)}
                        className="text-lg leading-tight font-black @min-[22rem]/page:text-xl [overflow-wrap:anywhere] group-hover:underline decoration-2 underline-offset-4"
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
        <div className="grid border-t-2 border-l-2 border-ink @min-[44rem]/page:grid-cols-2">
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
