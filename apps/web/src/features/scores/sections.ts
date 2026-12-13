import type { TFunction } from "i18next";
import type { MovementDetail, SectionSummary } from "../../api/types";
import { includesQuery } from "../../shared/CollectionIndex";

export function movementSections(movement: MovementDetail) {
  return movement.items.flatMap((item) => (item.kind === "section" ? [item.section] : []));
}

export function matchingSections(sections: SectionSummary[], term: string, t: TFunction) {
  if (!term) return sections;
  return sections.filter((section) =>
    includesQuery(
      [section.name, section.id, section.type, t(`score.sectionTypes.${section.type}`)],
      term,
    ),
  );
}
