import type { ArchiveGroupSummary, ArchiveCategory, Locale } from "../../api/types";
import { useUi } from "../../i18n";
import { archiveCategoryLabel, localeLanguageTag, TransitionLink } from "../../navigation";
import { CardBackdrop } from "../../shared/ui/CardBackdrop";
import { Eyebrow } from "../../shared/ui/Typography";
import { groupLabel } from "./groupKinds";

function previewUrls(group: ArchiveGroupSummary): string[] {
  const references = group.previewAssetReferences.length
    ? group.previewAssetReferences
    : group.representativeAssetReference
      ? [group.representativeAssetReference]
      : [];
  return references.flatMap((reference) => (reference.previewUrl ? [reference.previewUrl] : []));
}

export function ArchiveGroupCard({
  group,
  locale,
}: {
  group: ArchiveGroupSummary;
  locale: Locale;
}) {
  const { t } = useUi();
  const backgrounds = previewUrls(group);
  return (
    <article className="min-w-0">
      <TransitionLink
        className="group relative flex h-full min-h-64 flex-col @min-[44rem]/page:min-h-80 justify-end overflow-hidden border-r-2 border-b-2 border-ink bg-brand p-6 text-white no-underline"
        to={`/${locale}/archives/${group.archiveCategory}/${encodeURIComponent(group.id)}`}
        transition="forward"
      >
        <CardBackdrop scrim={backgrounds.length ? "dark" : "brand"} sources={backgrounds} />
        <span
          className="relative z-10 mb-auto ml-auto grid size-10 place-items-center border-2 border-white bg-black/35 font-black"
          aria-hidden="true"
        >
          ↗
        </span>
        <div className="relative z-10">
          <Eyebrow className="text-white/70">{groupLabel(group, t)}</Eyebrow>
          <h2
            className="mb-4 max-w-[22ch] break-words text-[clamp(1.6rem,3.5cqi,2.7rem)] leading-[1.1] font-black text-balance"
            lang={localeLanguageTag(locale)}
          >
            {group.name || t("archive.untitledGroup")}
          </h2>
          <code className="text-xs text-white/65" translate="no">
            {group.id}
          </code>
        </div>
      </TransitionLink>
    </article>
  );
}

export function ArchiveCategoryCard({
  category,
  count,
  index,
  locale,
}: {
  category: ArchiveCategory;
  count: number;
  index: string;
  locale: Locale;
}) {
  const { t } = useUi();
  return (
    <li className="min-w-0 last:odd:col-span-full">
      <TransitionLink
        className="@container/category grid min-h-32 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 border-r-2 border-b-2 border-ink bg-surface p-4 @min-[40rem]/page:min-h-44 @min-[40rem]/page:gap-5 @min-[40rem]/page:p-6 no-underline hover:bg-brand-soft"
        to={`/${locale}/archives/${category}`}
        transition="forward"
      >
        <span className="font-mono text-xs font-black text-muted" aria-hidden="true">
          {index}
        </span>
        <h2 className="m-0 text-[clamp(1.125rem,8cqi,2.75rem)] leading-[1.12] font-black tracking-tight uppercase [overflow-wrap:anywhere]">
          {archiveCategoryLabel(category, t)}
        </h2>
        <strong className="font-mono text-[clamp(1.75rem,13cqi,4.5rem)] leading-none tabular-nums">
          {new Intl.NumberFormat().format(count)}
        </strong>
      </TransitionLink>
    </li>
  );
}
