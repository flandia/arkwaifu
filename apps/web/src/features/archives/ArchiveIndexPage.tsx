import { use } from "react";
import { useParams } from "react-router";
import { getArchiveCategories, getArchiveGroups } from "../../api/archives";
import type { ArchiveCategory, ArchiveCategorySummary, Locale } from "../../api/types";
import { useUi } from "../../i18n";
import { archiveCategories, archiveCategoryLabel, requiredLocale } from "../../navigation";
import {
  CollectionSearch,
  includesQuery,
  NoMatches,
  useCollectionQuery,
} from "../../shared/CollectionIndex";
import { useCollectionChildren } from "../../shared/useCollectionChildren";
import { ArchivePage, EmptyState, PageHeader } from "../../shared/Page";
import { ArchiveCategoryCard, ArchiveGroupCard } from "./ArchiveCards";
import { groupSearchValues } from "./groupKinds";

function loadGroups(locale: Locale, summary: ArchiveCategorySummary) {
  return getArchiveGroups(locale, summary.archiveCategory);
}

export function ArchiveIndexPage() {
  const { t } = useUi();
  const locale = requiredLocale(useParams().locale);
  const summaries = use(getArchiveCategories(locale));
  const counts = new Map(summaries.map((summary) => [summary.archiveCategory, summary.groupCount]));
  const { query, term, setQuery } = useCollectionQuery();
  const { children, pending, incomplete } = useCollectionChildren(
    locale,
    summaries,
    loadGroups,
    !!term,
  );
  const categories = (Object.keys(archiveCategories) as ArchiveCategory[]).filter((category) =>
    includesQuery([category, archiveCategoryLabel(category, t)], term),
  );
  const groups =
    term && children
      ? summaries
          .flatMap((summary) => children.get(summary) ?? [])
          .filter((group) => includesQuery(groupSearchValues(group, t), term))
      : [];

  return (
    <ArchivePage description={t("archive.description")} title={t("archive.title")}>
      <PageHeader
        description={t("archive.description")}
        eyebrow={t("archive.indexEyebrow")}
        meta={<span>{t("common.locale", { locale })}</span>}
        title={t("archive.title")}
      />
      {summaries.length > 0 && (
        <div className="mt-6">
          <CollectionSearch query={query} onQuery={setQuery} placeholder={t("archive.search")} />
        </div>
      )}
      {pending && <output className="mt-4 block">{t("collection.searching")}</output>}
      {incomplete && <output className="mt-4 block">{t("collection.incomplete")}</output>}
      {summaries.length > 0 && categories.length > 0 && (
        <ol className="m-0 mt-6 grid @min-[44rem]/page:mt-9 list-none border-t-2 border-l-2 border-ink p-0 @min-[40rem]/page:grid-cols-2">
          {categories.map((category) => (
            <ArchiveCategoryCard
              category={category}
              count={counts.get(category) ?? 0}
              index={archiveCategories[category].index}
              key={category}
              locale={locale}
            />
          ))}
        </ol>
      )}
      {groups.length > 0 && (
        <section
          aria-label={t("archive.title")}
          className="mt-6 grid border-t-2 border-l-2 border-ink @min-[40rem]/page:grid-cols-2"
        >
          {groups.map((group) => (
            <ArchiveGroupCard key={group.id} group={group} locale={locale} />
          ))}
        </section>
      )}
      {!pending && !incomplete && !groups.length && !categories.length && summaries.length > 0 && (
        <NoMatches onClear={() => setQuery("")} />
      )}
      {!summaries.length && (
        <EmptyState title={t("archive.noCategories")}>{t("archive.noCategoriesHint")}</EmptyState>
      )}
    </ArchivePage>
  );
}
