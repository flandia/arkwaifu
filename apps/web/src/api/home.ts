import { cachedRequest, fetchJson } from "./client";
import { getArchiveCategories } from "./archives";
import { getGalleries } from "./galleries";
import { getMovements } from "./scores";
import type {
  ArchiveCategorySummary,
  GallerySummary,
  Locale,
  MovementSummary,
  SectionSummary,
} from "./types";

interface HomeUpdate {
  latestSections: Array<
    Pick<SectionSummary, "id" | "name" | "type"> & {
      movementID: string;
      keyVisualUrl: string | null;
    }
  >;
  databaseUpdatedAt: string | null;
}

export interface HomeCollections {
  movements: MovementSummary[];
  archives: ArchiveCategorySummary[];
  galleries: GallerySummary[];
  update: HomeUpdate;
}

/** Fetches every independent collection shown on the home page in parallel. */
export function getHomeCollections(locale: Locale): Promise<HomeCollections> {
  return cachedRequest(`home:${locale}`, () =>
    Promise.all([
      getMovements(locale),
      getArchiveCategories(locale),
      getGalleries(locale),
      fetchJson<HomeUpdate>(`/api/${locale}/home-update`),
    ]).then(([movements, archives, galleries, update]) => ({
      movements,
      archives,
      galleries,
      update,
    })),
  );
}
