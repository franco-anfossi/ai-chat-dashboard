import { formatDistanceToNow, format } from 'date-fns';
import { es } from 'date-fns/locale';

export function relativeDate(iso: string): string {
  return formatDistanceToNow(new Date(iso), { addSuffix: true, locale: es });
}

export function absoluteDate(iso: string): string {
  return format(new Date(iso), "d 'de' MMM yyyy, HH:mm", { locale: es });
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null) return '—';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m === 0) return `${s}s`;
  return `${m}m ${s}s`;
}

export function formatPercent(p: number): string {
  return `${Math.round(p * 100)}%`;
}

export function formatSeconds(s: number): string {
  return `${s.toFixed(1)}s`;
}
