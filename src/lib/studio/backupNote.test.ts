import { expect, test } from 'vitest';
import { backupNote } from './backupNote';

const drive = { account: 'me@example.test', phase: 'idle' as const, auto: true, pending: false, last: 1_000, error: null };
const title = (online: boolean, over: object = {}) => backupNote(online, { ...drive, ...over } as Parameters<typeof backupNote>[1], 1_000).title;

test('says where the work is kept', () => {
  expect(title(true)).toBe('Synced to Google Drive');
  expect(title(true, { account: null })).toBe('Saved in this browser');
  expect(title(true, { auto: false })).toBe('Saved in this browser');
  expect(title(true, { phase: 'saving' })).toBe('Syncing with Drive…');
  expect(title(true, { phase: 'paused' })).toBe('Drive sync paused');
  expect(title(true, { phase: 'error' })).toBe('Drive sync failed');
  expect(title(false)).toBe('You’re offline');
});

test('a failed sync gives its reason', () => {
  expect(backupNote(true, { ...drive, phase: 'error', error: 'Your Google Drive is full.' }, 0).why).toBe('Your Google Drive is full.');
});

test('offline never promises a sync that will not happen', () => {
  expect(backupNote(false, { ...drive, account: null }, 0).note).toBe('Saved in this browser.');
  expect(backupNote(false, drive, 0).note).toContain('Syncs when you’re back online');
});
