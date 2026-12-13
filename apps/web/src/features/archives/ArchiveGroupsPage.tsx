import { use } from "react";
import { useParams, useSearchParams } from "react-router";
import { getArchiveGroups } from "../../api/archives";
import { useUi } from "../../i18n";
import { archiveCategoryLabel, requiredArchiveCategory, requiredLocale } from "../../navigation";
import { CollectionControls, NoMatches, useCollectionIndex } from "../../shared/CollectionIndex";
import { ArchivePage, BackLink, EmptyState, PageHeader } from "../../shared/Page";
import { ArchiveGroupCard } from "./ArchiveCards";
import { groupSearchValues, sourceKind } from "./groupKinds";

export function ArchiveGroupsPage() {
  const { t } = useUi();
  const params = useParams();
  const locale = requiredLocale(params.locale);
  const category = requiredArchiveCategory(params["archive-category"]);
  const groups = use(getArchiveGroups(locale, category));
  const [searchParams, setSearchParams] = useSearchParams();
  const byKind =
    category === "others" ? Map.groupBy(groups, (group) => sourceKind(group.name)) : null;
  const kinds = byKind ? [...byKind.keys()] : [];
  const kind = kinds.find((value) => value === searchParams.get("kind")) ?? "";
  const filtered = (kind && byKind?.get(kind)) || groups;
  const index = useCollectionIndex(filtered, (group) => groupSearchValues(group, t));
  const title = archiveCategoryLabel(category, t);

  function setKind(value: string) {
    const next = new URLSearchParams(searchParams);
    if (value) next.set("kind", value);
    else next.delete("kind");
    setSearchParams(next, { replace: true });
  }

  return (
    <ArchivePage description={t("archive.categoryDescription", { name: title })} title={title}>
      <BackLink to={`/${locale}/archives`}>{t("archive.backToArchives")}</BackLink>
      <PageHeader
        eyebrow={t("archive.categoryEyebrow")}
        meta={<span>{t("common.locale", { locale })}</span>}
        title={title}
        description={
          category === "events"
            ? t("archive.specialEventsHint")
            : category === "others"
              ? t("archive.othersHint")
              : undefined
        }
      />
      <CollectionControls
        count={index.visible.length}
        noun={t("collection.groupNoun", { count: index.visible.length })}
        onOrder={index.setOrder}
        onQuery={index.setQuery}
        order={index.order}
        query={index.query}
      />
      {byKind && kinds.length > 0 && (
        <label className="mb-6 flex flex-wrap items-center gap-3 text-sm font-bold">
          {t("archive.sourceLabel")}
          <select
            name="kind"
            className="min-h-11 max-w-full rounded-none border-2 border-ink bg-surface px-3"
            value={kind}
            onChange={(event) => setKind(event.currentTarget.value)}
          >
            <option value="">
              {t("archive.allSources")} ({groups.length})
            </option>
            {kinds.map((value) => (
              <option key={value} value={value}>
                {t(`archive.sources.${value}`)} ({byKind.get(value)?.length})
              </option>
            ))}
          </select>
        </label>
      )}
      {index.visible.length ? (
        <section
          className="grid border-t-2 border-l-2 border-ink @min-[40rem]/page:grid-cols-2"
          aria-label={title}
        >
          {index.visible.map((group) => (
            <ArchiveGroupCard group={group} key={group.id} locale={locale} />
          ))}
        </section>
      ) : index.term ? (
        <NoMatches onClear={() => index.setQuery("")} />
      ) : (
        <EmptyState title={t("archive.noGroups")}>{t("archive.noGroupsHint")}</EmptyState>
      )}
    </ArchivePage>
  );
}
