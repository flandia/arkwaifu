import { useSyncExternalStore } from "react";

const preference =
  typeof window === "undefined" ? undefined : window.matchMedia("(prefers-reduced-motion: reduce)");

function subscribe(listener: () => void) {
  preference?.addEventListener("change", listener);
  return () => preference?.removeEventListener("change", listener);
}

function current() {
  return preference?.matches ?? false;
}

export function useReducedMotion() {
  return useSyncExternalStore(subscribe, current, current);
}
