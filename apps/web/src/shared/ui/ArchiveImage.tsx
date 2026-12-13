import { useState } from "react";
import { useUi } from "../../i18n";

export function ImageFallback() {
  const { t } = useUi();
  return (
    <div className="grid size-full min-h-[inherit] place-items-center bg-paper text-ink">
      <span className="border-2 border-ink bg-surface p-2 font-mono text-[0.67rem] font-extrabold tracking-wider uppercase">
        {t("artwork.imageUnavailable")}
      </span>
    </div>
  );
}

export function ArchiveImage({
  alt,
  className = "size-full object-contain",
  height,
  priority = false,
  src,
  width,
}: {
  alt: string;
  className?: string;
  height: number;
  priority?: boolean;
  src: string;
  width: number;
}) {
  const [failedUrl, setFailedUrl] = useState<string>();
  if (failedUrl === src) return <ImageFallback />;
  return (
    <img
      alt={alt}
      className={className}
      decoding="async"
      fetchPriority={priority ? "high" : "auto"}
      height={height}
      loading={priority ? "eager" : "lazy"}
      onError={() => setFailedUrl(src)}
      src={src}
      width={width}
    />
  );
}
