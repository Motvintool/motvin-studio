'use client';

import { I, useDriveState, useNow } from '@/components/studio-home/common';
import { backupNote } from '@/lib/studio/backupNote';
import { useOnline } from '@/lib/studio/online';

/**
 * The cloud after the file's name, there only when there is something to know: the work isn't in Google Drive, the
 * internet is gone, a save or sync takes a while, or one failed. What it is shows in a small card under the pointer
 * (the same words as the home page's storage card). A save that failed also says so beside it, since that can't wait
 * for a pointer.
 */
export function SaveMark({
  owner,
  state,
  problem,
  onOpen,
}: {
  owner: string;
  state: 'saved' | 'saving' | 'error';
  /** Why it isn't saved, when known. */
  problem: { short: string; message: string } | null;
  /** Opens the storage settings. */
  onOpen: () => void;
}) {
  const drive = useDriveState(owner);
  const online = useOnline();
  const now = useNow();
  const failed = state === 'error';
  const [failTitle, failNote] = (problem?.message ?? 'Not saved: Your last change isn’t kept yet. Keep this tab open.').split(/: (.*)/s);
  const { title, note, why }: ReturnType<typeof backupNote> = failed
    ? { title: failTitle, note: failNote[0].toUpperCase() + failNote.slice(1) }
    : state === 'saving'
      ? { title: 'Saving…', note: 'In this browser.' }
      : backupNote(online, drive, now);
  const synced = online && !!drive.account && drive.auto && drive.phase !== 'paused' && drive.phase !== 'error';
  const busy = state === 'saving' || (online && drive.phase === 'saving');
  // All well and nothing going on: no mark at all.
  const shown = failed || busy || !synced;
  return (
    <span className={`mvs-save${failed ? ' is-failed' : ''}${busy ? ' is-busy' : ''}${synced && !failed ? ' is-passing' : ''}`}>
      {shown && (
        <>
          <button type="button" className="mvs-save-btn" aria-label={`${title}. ${why ?? note}`} onClick={onOpen}>
            {synced && !failed ? <I.cloud /> : <I.cloudOff />}
            {failed && <span>{problem?.short ?? 'Not saved'}</span>}
          </button>
          <span className="mvs-save-tip" aria-hidden="true">
            <strong>{title}</strong>
            <small>{why ?? note}</small>
          </span>
        </>
      )}
      <span className="mvs-save-said" role="status">
        {state === 'saving' ? 'Saving…' : failed ? (problem?.short ?? 'Not saved') : online ? 'Saved' : 'Saved · Offline'}
      </span>
    </span>
  );
}
