export default function KarakeepLogo({ height }: { height: number }) {
  const iconSize = Math.round(Math.min(height * 0.72, 48));
  return (
    <span
      className="inline-flex items-center gap-[0.42em] font-semibold tracking-tight text-foreground"
      style={{ fontSize: Math.min(height * 0.56, 34) }}
    >
      <img
        src="/icons/logo-icon.svg"
        alt=""
        width={iconSize}
        height={iconSize}
        className="rounded-[22%] shadow-sm"
      />
      DenAtlas
    </span>
  );
}
