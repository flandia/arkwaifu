import { use } from "react";
import { useParams } from "react-router";
import { getGalleries } from "../../api/galleries";
import type { ArchiveCategory, GallerySummary, Locale, StoryParent } from "../../api/types";
import { useUi } from "../../i18n";
import {
  archiveCategoryLabel,
  localeLanguageTag,
  requiredLocale,
  TransitionLink,
} from "../../navigation";
import { CollectionControls, NoMatches, useCollectionIndex } from "../../shared/CollectionIndex";
import { ArchivePage, EmptyState, PageHeader } from "../../shared/Page";
import { CardBackdrop } from "../../shared/ui/CardBackdrop";
import { Eyebrow } from "../../shared/ui/Typography";

function gallerySearchValues(gallery: GallerySummary): string[] {
  const parent = gallery.parent;
  return [
    gallery.name,
    gallery.id,
    gallery.description,
    parent.kind === "score" ? parent.movementName : parent.groupName,
    parent.kind === "score" ? parent.sectionName : parent.archiveCategory,
  ];
}

interface OwnerGroup {
  key: string;
  parent: StoryParent;
  galleries: GallerySummary[];
}

interface OwnerBranch {
  key: string;
  name: string;
  owners: OwnerGroup[];
}

interface GalleryHierarchy {
  score: OwnerBranch[];
  archive: OwnerBranch[];
}

function groupByOwner(galleries: GallerySummary[]): OwnerGroup[] {
  const groups = new Map<string, OwnerGroup>();
  for (const gallery of galleries) {
    const parent = gallery.parent;
    const key =
      parent.kind === "score"
        ? `score:${parent.movementID}:${parent.sectionID}`
        : `archive:${parent.archiveCategory}:${parent.groupID}`;
    const group = groups.get(key) ?? { key, parent, galleries: [] };
    group.galleries.push(gallery);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function groupHierarchy(galleries: GallerySummary[]): GalleryHierarchy {
  const movements = new Map<string, OwnerBranch>();
  const archiveCategories = new Map<string, OwnerBranch>();

  for (const owner of groupByOwner(galleries)) {
    const parent = owner.parent;
    if (parent.kind === "score") {
      const branch = movements.get(parent.movementID) ?? {
        key: parent.movementID,
        name: parent.movementName,
        owners: [],
      };
      branch.owners.push(owner);
      movements.set(parent.movementID, branch);
      continue;
    }

    const branch = archiveCategories.get(parent.archiveCategory) ?? {
      key: parent.archiveCategory,
      name: parent.archiveCategory,
      owners: [],
    };
    branch.owners.push(owner);
    archiveCategories.set(parent.archiveCategory, branch);
  }

  return { score: [...movements.values()], archive: [...archiveCategories.values()] };
}

function GalleryIndexCard({
  gallery,
  index,
  locale,
}: {
  gallery: GallerySummary;
  index: number;
  locale: Locale;
}) {
  const { t } = useUi();
  return (
    <article className="min-w-0">
      <TransitionLink
        className="group relative flex h-full min-h-64 @min-[44rem]/page:min-h-80 flex-col justify-end overflow-hidden border-r-2 border-b-2 border-ink bg-brand p-6 text-white no-underline"
        to={`/${locale}/galleries/${encodeURIComponent(gallery.id)}`}
        transition="forward"
      >
        <CardBackdrop
          scrim={gallery.previewUrls.length ? "dark" : "brand"}
          sources={gallery.previewUrls}
        />
        <span
          className="relative z-10 mb-auto font-mono text-3xl font-black text-white/65 tabular-nums"
          aria-hidden="true"
        >
          {String(index + 1).padStart(3, "0")}
        </span>
        <div className="relative z-10">
          <Eyebrow className="text-white/75">{t("gallery.collection")}</Eyebrow>
          <h4
            className="mb-3 break-words text-[clamp(1.6rem,3.5cqi,2.7rem)] leading-[1.1] font-black text-balance"
            lang={localeLanguageTag(locale)}
          >
            {gallery.name || t("gallery.untitled")}
          </h4>
          <code className="text-xs text-white/65" translate="no">
            {gallery.id}
          </code>
        </div>
      </TransitionLink>
    </article>
  );
}

function GalleryBranch({
  branch,
  kind,
  locale,
}: {
  branch: OwnerBranch;
  kind: StoryParent["kind"];
  locale: Locale;
}) {
  const { t } = useUi();
  const title =
    kind === "score"
      ? branch.name || t("score.untitledMovement")
      : archiveCategoryLabel(branch.key as ArchiveCategory, t);
  const galleryCount = branch.owners.reduce((count, owner) => count + owner.galleries.length, 0);

  return (
    <section aria-labelledby={`gallery-branch-${kind}-${branch.key}`}>
      <div className="mb-5 grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-4 border-b-[3px] border-ink pb-4">
        <Eyebrow className="col-span-full">
          {kind === "score" ? t("score.movement") : t("archive.categoryEyebrow")}
        </Eyebrow>
        <h3
          className="m-0 max-w-[24ch] text-[clamp(1.65rem,4.75cqi,3.75rem)] leading-[1.08] [overflow-wrap:anywhere] font-black tracking-[-0.035em] uppercase"
          id={`gallery-branch-${kind}-${branch.key}`}
          lang={localeLanguageTag(locale)}
        >
          {title}
        </h3>
        <span className="pb-1 font-mono text-sm font-bold tabular-nums">
          {new Intl.NumberFormat(localeLanguageTag(locale)).format(galleryCount)}
        </span>
      </div>
      <div className="grid border-t-2 border-l-2 border-ink @min-[40rem]/page:grid-cols-2">
        {branch.owners
          .flatMap((owner) => owner.galleries)
          .map((gallery, itemIndex) => (
            <GalleryIndexCard
              key={gallery.id}
              gallery={gallery}
              index={itemIndex}
              locale={locale}
            />
          ))}
      </div>
    </section>
  );
}

function GalleryFamily({
  branches,
  kind,
  locale,
}: {
  branches: OwnerBranch[];
  kind: StoryParent["kind"];
  locale: Locale;
}) {
  const { t } = useUi();
  if (!branches.length) return null;
  const title = kind === "score" ? t("score.title") : t("archive.title");

  return (
    <section aria-labelledby={`gallery-family-${kind}`}>
      <div className="mb-6 border-b-4 border-ink pb-4 @min-[44rem]/page:mb-8">
        <Eyebrow>{t("gallery.collection")}</Eyebrow>
        <h2
          className="m-0 text-[clamp(2.25rem,7cqi,6rem)] leading-[1.04] font-black tracking-[-0.035em] [overflow-wrap:anywhere] uppercase"
          id={`gallery-family-${kind}`}
        >
          {title}
        </h2>
      </div>
      <div className="grid gap-12 @min-[44rem]/page:gap-16">
        {branches.map((branch) => (
          <GalleryBranch branch={branch} key={branch.key} kind={kind} locale={locale} />
        ))}
      </div>
    </section>
  );
}

export function GalleryIndexPage() {
  const { t } = useUi();
  const locale = requiredLocale(useParams().locale);
  const galleries = use(getGalleries(locale));
  const index = useCollectionIndex(galleries, gallerySearchValues, "archive");
  const hierarchy = groupHierarchy(index.visible);
  const hasGalleries = hierarchy.score.length > 0 || hierarchy.archive.length > 0;

  return (
    <ArchivePage description={t("gallery.description")} title={t("gallery.title")}>
      <PageHeader
        eyebrow={t("gallery.indexEyebrow")}
        meta={<span>{t("common.locale", { locale })}</span>}
        title={t("gallery.title")}
      />
      <CollectionControls
        count={index.visible.length}
        noun={t("collection.galleryNoun", { count: index.visible.length })}
        onOrder={index.setOrder}
        onQuery={index.setQuery}
        order={index.order}
        query={index.query}
      />
      {hasGalleries ? (
        <div className="grid gap-16 @min-[44rem]/page:gap-20">
          <GalleryFamily branches={hierarchy.archive} kind="archive" locale={locale} />
          <GalleryFamily branches={hierarchy.score} kind="score" locale={locale} />
        </div>
      ) : index.term && galleries.length ? (
        <NoMatches onClear={() => index.setQuery("")} />
      ) : (
        <EmptyState title={t("gallery.noMatching")}>{t("gallery.noMatchingHint")}</EmptyState>
      )}
    </ArchivePage>
  );
}
