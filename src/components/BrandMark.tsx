interface BrandMarkProps {
  size?: number;
  /** Rounded tile background. Off for favicon-sized inline use. */
  tile?: boolean;
  title?: string;
}

/**
 * The product mark: a mosaic of tiles where one tile is highlighted, standing
 * for "the deck is assembled from slides". Drawn as geometry rather than a
 * glyph so it scales cleanly and needs no icon font.
 */
export function BrandMark({ size = 26, tile = true, title }: BrandMarkProps) {
  const tiles = [
    { x: 3, y: 3, w: 8.5, h: 8.5 },
    { x: 12.5, y: 3, w: 8.5, h: 8.5 },
    { x: 3, y: 12.5, w: 8.5, h: 8.5 },
    { x: 12.5, y: 12.5, w: 8.5, h: 8.5, accent: true },
  ];

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      {tile ? <rect width="24" height="24" rx="7" fill="url(#tessera-tile)" /> : null}
      {tiles.map((t) =>
        t.accent ? (
          <rect
            key={`${t.x}-${t.y}`}
            x={t.x}
            y={t.y}
            width={t.w}
            height={t.h}
            rx="1.6"
            fill="#fff"
          />
        ) : (
          <rect
            key={`${t.x}-${t.y}`}
            x={t.x}
            y={t.y}
            width={t.w}
            height={t.h}
            rx="1.6"
            fill={tile ? 'rgba(255,255,255,0.42)' : '#a9bdff'}
          />
        ),
      )}
      <defs>
        <linearGradient id="tessera-tile" x1="0" y1="0" x2="24" y2="24">
          <stop stopColor="#5b83ff" />
          <stop offset="1" stopColor="#1a3dbb" />
        </linearGradient>
      </defs>
    </svg>
  );
}
