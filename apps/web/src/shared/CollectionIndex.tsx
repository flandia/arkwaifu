import { useDeferredValue, useId, useMemo } from "react";
import { useSearchParams } from "react-router";
import { useUi } from "../i18n";

type CollectionOrder = "archive" | "reverse";
type SearchValue = string | null | undefined;

function normalized(value: string): string {
  return value.trim().toLocaleLowerCase();
}

export function includesQuery(values: readonly SearchValue[], query: string): boolean {
  if (!query) return true;
  return values.some((value) => {
    if (!value) return false;
    const text = value.toLocaleLowerCase();
    return text.includes(query) || (text.includes("·") && text.replaceAll("·", "").includes(query));
  });
}

function setCollectionParam(
  searchParams: URLSearchParams,
  setSearchParams: ReturnType<typeof useSearchParams>[1],
  key: string,
  value: string,
  defaultValue = "",
): void {
  const next = new URLSearchParams(searchParams);
  if (value === defaultValue) next.delete(key);
  else next.set(key, value);
  setSearchParams(next, { replace: true });
}

export function useCollectionQuery() {
  const [searchParams, setSearchParams] = useSearchParams();
  const query = searchParams.get("q") ?? "";
  const term = useDeferredValue(normalized(query));

  function setQuery(value: string): void {
    setCollectionParam(searchParams, setSearchParams, "q", value);
  }

  return { query, term, setQuery };
}

export function useCollectionParams(defaultOrder: CollectionOrder = "archive") {
  const search = useCollectionQuery();
  const [searchParams, setSearchParams] = useSearchParams();
  const orderParam = searchParams.get("order");
  const order: CollectionOrder =
    orderParam === "archive" || orderParam === "reverse" ? orderParam : defaultOrder;

  function setOrder(value: CollectionOrder): void {
    setCollectionParam(searchParams, setSearchParams, "order", value, defaultOrder);
  }

  return { ...search, order, setOrder };
}

export function useCollectionIndex<T>(
  records: T[],
  searchValues: (record: T) => readonly SearchValue[],
  defaultOrder: CollectionOrder = "reverse",
) {
  const params = useCollectionParams(defaultOrder);
  const { term, order } = params;
  const visible = useMemo(() => {
    const filtered = records.filter((record) => includesQuery(searchValues(record), term));
    return order === "reverse" ? filtered.toReversed() : filtered;
  }, [term, order, records, searchValues]);
  return { ...params, visible };
}

export function CollectionSearch({
  query,
  onQuery,
  tone = "light",
  label,
  placeholder,
}: {
  query: string;
  onQuery: (value: string) => void;
  tone?: "light" | "dark";
  label?: string;
  placeholder?: string;
}) {
  const { t } = useUi();
  return (
    <label className="grid min-w-0 gap-1.5">
      <span className="text-[0.68rem] font-extrabold tracking-[0.07em] uppercase">
        {label ?? t("collection.searchLabel")}
      </span>
      <input
        autoComplete="off"
        className={`min-h-11 w-full min-w-0 rounded-none border-2 px-3 py-2.5 ${tone === "dark" ? "border-white bg-black text-white" : "border-ink bg-surface text-ink"}`}
        name="q"
        onChange={(event) => onQuery(event.currentTarget.value)}
        placeholder={placeholder ?? t("collection.searchPlaceholder")}
        spellCheck={false}
        type="search"
        value={query}
      />
    </label>
  );
}

export function NoMatches({ onClear }: { onClear: () => void }) {
  const { t } = useUi();
  return (
    <div className="my-6 flex flex-wrap items-center gap-x-5 gap-y-1">
      <output>{t("search.noResults")}</output>
      <button
        type="button"
        className="min-h-11 font-bold underline underline-offset-4"
        onClick={(event) => {
          event.currentTarget
            .closest("main")
            ?.querySelector<HTMLInputElement>('input[name="q"]')
            ?.focus();
          onClear();
        }}
      >
        {t("collection.clearSearch")}
      </button>
    </div>
  );
}

export function CollectionControls({
  query,
  onQuery,
  order,
  onOrder,
  noun,
  count,
  placeholder,
  pending,
  tone = "light",
}: {
  query: string;
  onQuery: (value: string) => void;
  order: CollectionOrder;
  onOrder: (value: CollectionOrder) => void;
  noun: string;
  count: number;
  placeholder?: string;
  pending?: boolean;
  tone?: "light" | "dark";
}) {
  const { t } = useUi();
  const orderID = useId();

  return (
    <section
      className={`my-6 grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3 border-b-2 pb-5 @min-[36rem]/page:mb-8 @min-[36rem]/page:grid-cols-[minmax(0,1fr)_minmax(10rem,0.4fr)_auto] @min-[36rem]/page:gap-4 ${tone === "dark" ? "border-white" : "border-ink"}`}
      aria-label={t("collection.filtersLabel")}
    >
      <div className="col-span-full min-w-0 @min-[36rem]/page:col-span-1">
        <CollectionSearch query={query} onQuery={onQuery} tone={tone} placeholder={placeholder} />
      </div>
      <div className="grid min-w-0 gap-1.5">
        <label
          className="text-[0.68rem] font-extrabold tracking-[0.07em] uppercase"
          htmlFor={orderID}
        >
          {t("collection.orderLabel")}
        </label>
        <select
          className={`min-h-11 w-full min-w-0 rounded-none border-2 px-3 py-2.5 ${tone === "dark" ? "border-white bg-black text-white" : "border-ink bg-surface text-ink"}`}
          id={orderID}
          name="order"
          onChange={(event) => onOrder(event.currentTarget.value as CollectionOrder)}
          value={order}
        >
          <option value="reverse">{t("collection.reverseOrder")}</option>
          <option value="archive">{t("collection.archiveOrder")}</option>
        </select>
      </div>
      {pending ? (
        <output className="pb-3 text-sm">{t("collection.searching")}</output>
      ) : (
        <ResultCount count={count} noun={noun} />
      )}
    </section>
  );
}

function ResultCount({ count, noun }: { count: number; noun: string }) {
  const { t } = useUi();

  return (
    <p
      className="m-0 pb-3 text-right text-sm font-bold tracking-[0.05em] uppercase tabular-nums"
      aria-live="polite"
    >
      {t("collection.resultCount", { count, noun })}
    </p>
  );
}
