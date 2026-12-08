import { assetUrl } from '@/lib/base-url';
import { copyToClipboard } from '@/lib/ranking-export';

/**
 * Route pattern for opening a task by id. Declared once so the router table
 * (`App.tsx`) and the deep-link opener's `useMatch` cannot drift apart.
 */
export const TASK_DEEP_LINK_PATH = '/task/:taskId';

/**
 * Absolute, shareable URL for a task. The id (including a `<seriesId>:<date>`
 * occurrence id) travels in a `?task=` query parameter rather than a path
 * segment: static hosts such as GitHub Pages only serve `index.html` for the
 * base path, so a `/task/:id` deep link would 404 instead of booting the SPA.
 * The deep-link handler accepts both this query form and the `/task/:id` route.
 */
export function buildTaskLink(taskId: string): string {
  const path = `${assetUrl('/')}?task=${encodeURIComponent(taskId)}`;
  if (typeof window === 'undefined') return path;
  return `${window.location.origin}${path}`;
}

export async function copyTaskLink(taskId: string): Promise<boolean> {
  return copyToClipboard(buildTaskLink(taskId));
}
