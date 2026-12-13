import type { TFunction } from "i18next";
import type { ArchiveGroupSummary } from "../../api/types";

export function sourceKind(path: string) {
  const [root, folder, part] = path.toLowerCase().split("/");
  if (root === "activities") {
    switch (part) {
      case "training":
      case "guide":
      case "ref":
      case "level":
      case "mark":
      case "task":
        return part;
      default:
        return "activity";
    }
  }
  if (root === "obt") {
    switch (folder) {
      case "guide":
      case "tutorial":
        return "guide";
      case "rogue":
      case "roguelike":
        return "rogue";
      case "sandboxperm":
        return "sandbox";
      case "record":
        return "record";
    }
  }
  return "misc";
}

export function groupLabel(group: ArchiveGroupSummary, t: TFunction) {
  return group.archiveCategory === "others"
    ? t(`archive.sources.${sourceKind(group.name)}`)
    : t(`archive.groupTypes.${group.type}`);
}

export function groupSearchValues(group: ArchiveGroupSummary, t: TFunction) {
  return [group.name, group.id, group.type, groupLabel(group, t)];
}
