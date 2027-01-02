'use client';

import { syncNow } from '@/lib/studio/driveSync';
import { THEME_OPTIONS, useStudioTheme } from '@/lib/studio/theme';
import { useOnline } from '@/lib/studio/online';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useAuth } from '@/components/shared/AuthProvider';
import { createProject, deleteProject, listProjects, onFilesChange, renameProject, type StudioProject } from '@/lib/studio/files';
import { backupNote } from '@/lib/studio/backupNote';
import { ConfirmDialog, I, Popover, useDriveState, useNow, useSignOut, type ConfirmRequest } from './common';

/**
 * The Studio's frame: the left sidebar (account, places, projects, storage)
 * around a page. `active` marks the current place: 'files', 'drafts', 'templates',
 * 'trash', 'settings' or a project id.
 */

type Props = {
  owner: string;
  active: string;
  /** The files search, shown under the account between two lines (like Framer). */
  search?: ReactNode;
  children: ReactNode;
};

/** Ask the sidebar to open its New project box (the empty page's quick-start list sends it). */
export const NEW_PROJECT_EVENT = 'motvin-studio:new-project';

export function StudioShell({ owner, active, search, children }: Props) {
  const { theme, setTheme } = useStudioTheme();
  const { user } = useAuth();
  const router = useRouter();
  const [projects, setProjects] = useState<StudioProject[]>([]);
  const [accountOpen, setAccountOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const signOut = useSignOut(owner, setConfirm);
  // Phones: the sidebar slides in from the left, like Framer's.
  const [drawer, setDrawer] = useState(false);
  const drive = useDriveState(owner);
  const now = useNow();
  const online = useOnline();
  // ⌘S, for the habit: files are saved already, so it only sends what waits to Drive (not the browser's own Save page).
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 's') return;
      e.preventDefault();
      if (!e.repeat) syncNow(owner);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [owner]);
  const backup = backupNote(online, drive, now);

  const load = useCallback(async () => {
    setProjects(await listProjects(owner));
  }, [owner]);

  useEffect(() => {
    let live = true;
    const run = () => void load().catch(() => live && setProjects([]));
    run();
    const off = onFilesChange(run);
    return () => {
      live = false;
      off();
    };
  }, [load]);

  useEffect(() => {
    const open = () => {
      setDrawer(true);
      setAdding(true);
    };
    window.addEventListener(NEW_PROJECT_EVENT, open);
    return () => window.removeEventListener(NEW_PROJECT_EVENT, open);
  }, []);

  const name = user?.displayName || user?.email?.split('@')[0] || 'You';
  const initial = name.charAt(0).toUpperCase();

  const nav = [
    // (Every file, the newest first.)
    { id: 'files', label: 'Recents', href: '/studio', icon: I.recents },
    { id: 'drafts', label: 'Drafts', href: '/studio?view=drafts', icon: I.draft },
    { id: 'favourites', label: 'Favourites', href: '/studio?view=favourites', icon: I.star },
    { id: 'templates', label: 'Templates', href: '/studio?view=templates', icon: I.template },
    { id: 'trash', label: 'Trash', href: '/studio?view=trash', icon: I.trash },
  ];

  return (
    <div className={`sth-app${drawer ? ' is-drawer' : ''}`}>
      <div className="sth-mobilebar">
        <button type="button" className="sth-mobilebar-btn" aria-label="Menu" aria-expanded={drawer} onClick={() => setDrawer(true)}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <path d="M4.5 7h15M4.5 12h15M4.5 17h15" />
          </svg>
        </button>
        <span className="sth-mobilebar-title">Motvin Studio</span>
      </div>
      {drawer && <button type="button" className="sth-drawer-scrim" aria-label="Close menu" onClick={() => setDrawer(false)} />}
      <aside className="sth-side" onClick={(e) => (e.target as HTMLElement).closest('a') && setDrawer(false)}>
        <div className="sth-account">
          <button type="button" className="sth-account-btn" onClick={() => setAccountOpen((v) => !v)} aria-expanded={accountOpen}>
            {user?.photoURL ? (
              // -- account photo from Google
              <img src={user.photoURL} alt="" width={24} height={24} referrerPolicy="no-referrer" />
            ) : (
              <span className="sth-avatar">{initial}</span>
            )}
            <span className="sth-account-name">{name}</span>
            <I.chevron />
          </button>
          <Popover
            open={accountOpen}
            onClose={() => setAccountOpen(false)}
            align="left"
            items={[
              { label: 'Settings', onSelect: () => router.push('/studio/settings') },
              { label: 'Motvin icons library', onSelect: () => router.push('/icons') },
              null,
              {
                label: 'Theme',
                onSelect: () => {},
                items: THEME_OPTIONS.map((o) => ({ label: o.label, checked: theme === o.value, onSelect: () => setTheme(o.value) })),
              },
              null,
              { label: 'Sign out', onSelect: signOut },
            ]}
          />
        </div>

        {search && <div className="sth-side-search">{search}</div>}

        <nav className="sth-nav" aria-label="Studio">
          {nav.map((n) => (
            <Link key={n.id} href={n.href} className={`sth-nav-item${active === n.id ? ' is-on' : ''}`} aria-current={active === n.id ? 'page' : undefined}>
              <n.icon />
              <span>{n.label}</span>
            </Link>
          ))}
        </nav>

        <div className="sth-side-head">
          <span>Projects</span>
          <button type="button" className="sth-icon-btn" aria-label="New project" title="New project" onClick={() => setAdding(true)}>
            <I.plus />
          </button>
        </div>
        <div className="sth-projects">
          {projects.map((p) =>
            renaming === p.id ? (
              <div key={p.id} className="sth-nav-item sth-project-name">
                <I.folder />
                <NameInput
                  initial={p.name}
                  onDone={async (value) => {
                    setRenaming(null);
                    if (value !== null) await renameProject(owner, p.id, value);
                  }}
                />
              </div>
            ) : (
              <div key={p.id} className={`sth-nav-item sth-project${active === p.id ? ' is-on' : ''}`}>
                <Link href={`/studio?project=${p.id}`} className="sth-project-link" aria-current={active === p.id ? 'page' : undefined}>
                  <I.folder />
                  <span>{p.name}</span>
                </Link>
                <button
                  type="button"
                  className="sth-icon-btn sth-project-more"
                  aria-expanded={menuFor === p.id}
                  aria-label={`${p.name} options`}
                  onClick={() => setMenuFor(menuFor === p.id ? null : p.id)}
                >
                  <I.more />
                </button>
                <Popover
                  open={menuFor === p.id}
                  onClose={() => setMenuFor(null)}
                  items={[
                    { label: 'Rename', onSelect: () => setRenaming(p.id) },
                    {
                      label: 'Delete project',
                      danger: true,
                      onSelect: () =>
                        setConfirm({
                          title: `Delete “${p.name}”?`,
                          body: 'Its files are kept: they move to Drafts.',
                          typed: p.name,
                          action: 'Delete project',
                          danger: true,
                          onConfirm: async () => {
                            await deleteProject(owner, p.id);
                            if (active === p.id) router.push('/studio');
                          },
                        }),
                    },
                  ]}
                />
              </div>
            ),
          )}
          {adding && (
            <div className="sth-nav-item sth-project-name">
              <I.folder />
              <NameInput
                initial=""
                placeholder="Project name"
                onDone={async (value) => {
                  setAdding(false);
                  if (value) {
                    const p = await createProject(owner, value);
                    router.push(`/studio?project=${p.id}`);
                  }
                }}
              />
            </div>
          )}
          {!projects.length && !adding && (
            <button type="button" className="sth-nav-item sth-nav-ghost" onClick={() => setAdding(true)}>
              <I.plus />
              <span>New project</span>
            </button>
          )}
        </div>

        <div className="sth-side-foot">
          <Link href="/studio/settings#storage" className={`sth-storage${active === 'settings' ? ' is-on' : ''}`} title={backup.why}>
            {online && drive.account ? <I.cloud /> : <I.cloudOff />}
            <span role="status">
              <strong>{backup.title}</strong>
              <small>{backup.note}</small>
            </span>
          </Link>
          <Link href="/studio/settings" className={`sth-nav-item${active === 'settings' ? ' is-on' : ''}`}>
            <I.settings />
            <span>Settings</span>
          </Link>
        </div>
      </aside>

      <main className="sth-main">{children}</main>
      <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />
    </div>
  );
}

/** An inline name field: Enter or blur saves, Escape cancels (null). */
export function NameInput({
  initial,
  placeholder,
  onDone,
  className = 'sth-name-input',
}: {
  initial: string;
  placeholder?: string;
  onDone: (value: string | null) => void;
  className?: string;
}) {
  const [value, setValue] = useState(initial);
  const [finished, setFinished] = useState(false);
  const finish = (v: string | null) => {
    if (finished) return;
    setFinished(true);
    onDone(v);
  };
  return (
    <input
      className={className}
      autoFocus
      value={value}
      placeholder={placeholder}
      onChange={(e) => setValue(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => finish(value.trim() ? value : null)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(value.trim() ? value : null);
        if (e.key === 'Escape') finish(null);
      }}
      onClick={(e) => e.stopPropagation()}
    />
  );
}
