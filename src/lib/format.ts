const dateFmt = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const timeFmt = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function startOfDay(d: Date): number {
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
}

/** Renders an ISO timestamp the way the slide grid shows it: "Today, 14:32". */
export function formatUpdatedAt(iso: string, now: Date = new Date()): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return 'Unknown';

  const days = Math.round((startOfDay(now) - startOfDay(then)) / 86_400_000);
  if (days === 0) return `Today, ${timeFmt.format(then)}`;
  if (days === 1) return `Yesterday, ${timeFmt.format(then)}`;
  if (days > 1 && days < 7) {
    return `${then.toLocaleDateString('en-GB', { weekday: 'long' })}, ${timeFmt.format(then)}`;
  }
  return dateFmt.format(then);
}
