import { AlertIcon, CheckIcon } from './icons.tsx';

export type SaveTone = 'ok' | 'warn' | 'error' | 'busy' | 'local';

/**
 * Status is never color alone: a check, an alert or a spinner carries the
 * meaning, with text beside it and a larger colored badge behind it.
 */
export function SaveStatusIcon({ tone, size = 12 }: { tone: SaveTone; size?: number }) {
  if (tone === 'busy') {
    return <span className="status-spinner" style={{ width: size, height: size }} aria-hidden />;
  }
  if (tone === 'warn' || tone === 'error') {
    return <AlertIcon size={size} strokeWidth={2.5} />;
  }
  return <CheckIcon size={size} strokeWidth={3} />;
}
