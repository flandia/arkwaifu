import { useEffect, useTransition } from "react";
import { useLocation, useNavigate } from "react-router";
import { localeNames, type Locale } from "../api/types";
import { useUi, useUiLanguage, type UiLanguage } from "../i18n";

const controlClass =
  "min-h-11 w-full min-w-0 rounded-none border-2 border-ink bg-surface px-2 sm:px-3 min-[74rem]:min-w-40 py-2 font-bold text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink";

export function LocaleControls({ locale }: { locale: Locale }) {
  const { t } = useUi();
  const { language, languages, changeLanguage } = useUiLanguage();
  const location = useLocation();
  const navigate = useNavigate();
  const [isLocalePending, startLocaleTransition] = useTransition();

  useEffect(() => {
    if (!isLocalePending) return;
    document.documentElement.dataset.navigationPending = "true";
    return () => {
      delete document.documentElement.dataset.navigationPending;
    };
  }, [isLocalePending]);

  function changeLocale(nextLocale: Locale) {
    try {
      localStorage.setItem("arkwaifu-locale", nextLocale);
    } catch {
      // Browsing still works when storage is unavailable.
    }
    const parts = location.pathname.split("/");
    parts[1] = nextLocale;
    startLocaleTransition(() => {
      void navigate(`${parts.join("/")}${location.search}`);
    });
  }

  return (
    <div
      aria-busy={isLocalePending || undefined}
      className="grid w-full grid-cols-2 items-end gap-3 min-[74rem]:flex min-[74rem]:w-auto"
    >
      <span aria-live="polite" className="sr-only">
        {isLocalePending ? t("loading.message") : ""}
      </span>
      <label className="grid min-w-0 gap-1 text-[0.68rem] font-extrabold tracking-wider uppercase min-[74rem]:grid-cols-[auto_minmax(10rem,1fr)] min-[74rem]:items-center">
        <span>{t("utility.archiveLocale")}</span>
        <select
          className={controlClass}
          disabled={isLocalePending}
          name="archive-locale"
          onChange={(event) => changeLocale(event.currentTarget.value as Locale)}
          value={locale}
        >
          {Object.entries(localeNames).map(([value, label]) => (
            <option key={value} value={value}>
              {value} | {label}
            </option>
          ))}
        </select>
      </label>

      <label className="grid min-w-0 gap-1 text-[0.68rem] font-extrabold tracking-wider uppercase min-[74rem]:grid-cols-[auto_minmax(9rem,1fr)] min-[74rem]:items-center">
        <span>{t("utility.uiLanguage")}</span>
        <select
          className={controlClass}
          disabled={isLocalePending}
          name="ui-language"
          onChange={(event) => void changeLanguage(event.currentTarget.value as UiLanguage)}
          value={language}
        >
          {languages.map((option) => (
            <option key={option.value} value={option.value}>
              {t(option.labelKey)}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
