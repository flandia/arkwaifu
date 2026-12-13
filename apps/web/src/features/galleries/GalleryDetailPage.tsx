import { use } from "react";
import { useParams } from "react-router";
import { getGallery } from "../../api/galleries";
import { useUi } from "../../i18n";
import { localeLanguageTag, requiredLocale, storyParentPath } from "../../navigation";
import { ArchivePage, BackLink, EmptyState, PageHeader } from "../../shared/Page";
import {
  CollectionSearch,
  includesQuery,
  NoMatches,
  useCollectionQuery,
} from "../../shared/CollectionIndex";
import { GalleryGroups } from "./GalleryGroups";

export function GalleryDetailPage() {
  const { t } = useUi();
  const params = useParams();
  const locale = requiredLocale(params.locale);
  const gallery = use(getGallery(locale, params["gallery-id"] ?? ""));
  const { query, term, setQuery } = useCollectionQuery();
  const groups = gallery.groups.filter(
    (group) =>
      includesQuery([group.name, group.id, group.relatedStageID, group.relatedStoryID], term) ||
      group.references.some((entry) => includesQuery([entry.cgID, entry.asset.id], term)),
  );
  const firstArtwork = gallery.groups
    .flatMap((group) => group.references)
    .find((artwork) => artwork.previewUrl);
  const language = localeLanguageTag(locale);

  return (
    <ArchivePage
      description={gallery.description || t("gallery.detailDescription")}
      image={firstArtwork?.previewUrl ?? undefined}
      title={gallery.name || t("gallery.untitled")}
    >
      <BackLink to={storyParentPath(locale, gallery.parent)}>{t("gallery.backToOwner")}</BackLink>
      <PageHeader
        description={gallery.description || t("gallery.detailDescription")}
        descriptionLanguage={gallery.description ? language : undefined}
        eyebrow={t("gallery.title")}
        meta={
          <>
            <code translate="no">{gallery.id}</code>
            <span>{t("gallery.groupCount", { count: gallery.groups.length })}</span>
          </>
        }
        title={gallery.name || t("gallery.untitled")}
        titleLanguage={language}
      />
      {gallery.groups.length > 0 && (
        <div className="mt-6">
          <CollectionSearch query={query} onQuery={setQuery} label={t("gallery.searchGroups")} />
        </div>
      )}
      {groups.length ? (
        <GalleryGroups gallery={{ ...gallery, groups }} locale={locale} />
      ) : term && gallery.groups.length ? (
        <NoMatches onClear={() => setQuery("")} />
      ) : (
        <EmptyState title={t("gallery.noGroups")}>{t("gallery.noGroupsHint")}</EmptyState>
      )}
    </ArchivePage>
  );
}
