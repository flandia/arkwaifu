import { expect, it } from "bun:test";
import { sourceKind } from "./groupKinds";

it("classifies script folders without guessing the purpose of unknown paths", () => {
  const examples = {
    "activities/act13side/ref": "ref",
    "activities/act13side/training": "training",
    "activities/act13side/guide": "guide",
    "activities/act11d0/level": "level",
    "activities/act29side/mark": "mark",
    "activities/act21side/task": "task",
    "activities/act12d6": "activity",
    "activities/act12d6/unknown": "activity",
    "obt/tutorial/level": "guide",
    "obt/guide/equip": "guide",
    "obt/rogue/rogue_2/endbook": "rogue",
    "obt/roguelike/ro1": "rogue",
    "obt/sandboxperm/sandbox_1": "sandbox",
    "obt/record/main_10": "record",
    obt: "misc",
    "elsewhere/a/ref": "misc",
  };
  for (const [path, expected] of Object.entries(examples)) {
    expect(sourceKind(path)).toBe(expected);
    expect(sourceKind(path.toUpperCase())).toBe(expected);
  }
});
