export default function KarakeepLogo({ height }: { height: number }) {
  return (
    <span
      className="inline-flex items-center gap-[0.36em] font-semibold tracking-tight text-foreground"
      style={{ fontSize: Math.min(height * 0.6, 36) }}
    >
      <svg
        viewBox="0 0 40 40"
        aria-hidden
        className="size-[1.34em] text-teal-700 dark:text-teal-400"
      >
        <circle
          cx="20"
          cy="20"
          r="17"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
        />
        <path d="m30 9-6.5 14.5L9 31l7.5-15Z" fill="currentColor" />
        <circle cx="20" cy="20" r="2.5" className="fill-background" />
      </svg>
      DenAtlas
    </span>
  );
}
