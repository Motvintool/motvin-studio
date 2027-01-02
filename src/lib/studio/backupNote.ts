import type { DriveState } from './driveSync';

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function timeAgo(at: number, now: number): string {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

/** Where the work is kept now, in a title and a line: the home page's storage card and the editor's save mark both say it.
 * `why` is the reason a sync failed, in full, where there's room for it. */
export function backupNote(
  online: boolean,
  drive: Pick<DriveState, 'account' | 'phase' | 'auto' | 'pending' | 'last' | 'error'>,
  now: number,
): { title: string; note: string; why?: string } {
  return !online
    ? {
        title: 'You’re offline',
        note:
          !drive.account || drive.phase === 'paused'
            ? 'Saved in this browser.'
            : drive.auto
              ? 'Saved here. Syncs when you’re back online.'
              : 'Saved in this browser. Auto sync is off.',
      }
    : !drive.account
      ? { title: 'Saved in this browser', note: 'Back up to Google Drive.' }
      : drive.phase === 'saving'
        ? { title: 'Syncing with Drive…', note: drive.account }
        : drive.phase === 'paused'
          ? { title: 'Drive sync paused', note: 'Sign in again to keep syncing.' }
          : drive.phase === 'error'
            ? { title: 'Drive sync failed', note: 'Open to try again.', why: drive.error ?? undefined }
            : !drive.auto
              ? { title: 'Saved in this browser', note: drive.last ? `Drive backup ${timeAgo(drive.last, now)}` : 'Drive sync is off.' }
              : drive.pending
                ? { title: 'Synced to Google Drive', note: 'New changes sync in a moment.' }
                : { title: 'Synced to Google Drive', note: drive.last ? timeAgo(drive.last, now) : drive.account };
}
