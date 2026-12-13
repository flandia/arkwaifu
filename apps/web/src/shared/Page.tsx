import { useEffect, type ReactNode } from "react";
import { useLocation } from "react-router";
import { useUi } from "../i18n";
import { PageTransition, TransitionLink } from "../navigation";
import { applyPageMetadata, canonicalUrl } from "../seo";
import { Eyebrow } from "./ui";
import { cn } from "./ui/cn";

export function ArchivePage({
  canonicalPath,
  children,
  description,
  image,
  noIndex = false,
  theme = "light",
  title,
}: {
  canonicalPath?: string;
  children: ReactNode;
  description: string;
  image?: string;
  noIndex?: boolean;
  theme?: "light" | "dark";
  title: string;
}) {
  const { pathname } = useLocation();
  const pageCanonicalUrl = canonicalUrl(canonicalPath ?? pathname);
  const pageTitle = `Arkwaifu | ${title}`;

  useEffect(() => {
    applyPageMetadata({
      canonicalUrl: pageCanonicalUrl,
      description,
      image,
      noIndex,
      title: pageTitle,
    });
  }, [description, image, noIndex, pageCanonicalUrl, pageTitle]);

  return (
    <PageTransition
      className={
        theme === "dark"
          ? "bg-black text-white [color-scheme:dark] transition-colors duration-500 ease-out motion-reduce:transition-none"
          : "bg-paper text-ink transition-colors duration-500 ease-out motion-reduce:transition-none"
      }
    >
      {children}
    </PageTransition>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  meta,
  titleLanguage,
  identifier = false,
  descriptionLanguage,
  tone = "light",
}: {
  eyebrow: string;
  title: string;
  description?: string;
  meta?: ReactNode;
  titleLanguage?: string;
  identifier?: boolean;
  descriptionLanguage?: string;
  tone?: "light" | "dark";
}) {
  return (
    <header
      className={`grid grid-cols-1 border-b-[3px] pb-[clamp(1.25rem,3cqi,2.5rem)] ${tone === "dark" ? "border-white" : "border-ink"}`}
    >
      <Eyebrow>{eyebrow}</Eyebrow>
      <h1
        className={cn(
          identifier
            ? "text-[clamp(1.875rem,6.5cqi,5rem)] [text-wrap:wrap]"
            : "max-w-[18ch] text-[clamp(2.75rem,11cqi,7.5rem)] @max-[34rem]/page:text-[clamp(2.625rem,14cqi,3.75rem)] uppercase",
          "font-display leading-[1.08] font-black tracking-[-0.035em] [overflow-wrap:anywhere]",
        )}
        translate={identifier ? "no" : undefined}
        lang={titleLanguage}
      >
        {title}
      </h1>
      {description ? (
        <p
          className={`mt-5 max-w-3xl text-[clamp(1rem,2cqi,1.35rem)] leading-relaxed [overflow-wrap:anywhere] ${tone === "dark" ? "text-white/80" : "text-ink/80"}`}
          lang={descriptionLanguage}
        >
          {description}
        </p>
      ) : null}
      {meta ? (
        <div className="mt-5 flex flex-wrap gap-x-6 gap-y-2 text-xs font-bold tracking-[0.05em] uppercase [&>*]:[overflow-wrap:anywhere]">
          {meta}
        </div>
      ) : null}
    </header>
  );
}

export function BackLink({
  children,
  tone = "light",
  to,
}: {
  children: ReactNode;
  tone?: "light" | "dark";
  to: string;
}) {
  return (
    <TransitionLink
      className={
        tone === "dark"
          ? "mb-4 inline-flex min-h-11 items-center gap-2 text-xs font-extrabold tracking-[0.04em] text-white uppercase underline decoration-2 underline-offset-4 before:content-['←'] hover:bg-white/15"
          : "mb-4 inline-flex min-h-11 items-center gap-2 text-xs font-extrabold tracking-[0.04em] uppercase underline decoration-2 underline-offset-4 before:content-['←'] hover:bg-brand-soft"
      }
      to={to}
      transition="back"
    >
      {children}
    </TransitionLink>
  );
}

export function EmptyState({
  title,
  children,
  tone = "light",
}: {
  title: string;
  children: ReactNode;
  tone?: "light" | "dark";
}) {
  const { t } = useUi();

  return (
    <section
      className={`mt-6 border-2 p-[clamp(1.25rem,4cqi,3rem)] ${tone === "dark" ? "border-white bg-black text-white" : "border-ink bg-surface"}`}
    >
      <Eyebrow>{t("empty.eyebrow")}</Eyebrow>
      <h2 className="mb-4 text-[clamp(1.5rem,4cqi,3.2rem)] leading-tight font-black uppercase [overflow-wrap:anywhere]">
        {title}
      </h2>
      <p
        className={`mb-0 max-w-2xl leading-relaxed ${tone === "dark" ? "text-white/70" : "text-muted"}`}
      >
        {children}
      </p>
    </section>
  );
}
