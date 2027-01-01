/**
 * Development only: React notes a stack trace for every element it makes, for its warnings. Here one undo makes
 * thousands (a drawing's layers), and the notes took most of a quarter of a second, so what's felt at localhost was
 * nothing like the built app. Told it has made enough of them, it skips them; warnings still say which component.
 * `?stacks` in the address brings them back.
 */
import * as React from 'react';

type Internals = { recentlyCreatedOwnerStacks?: number };
if (import.meta.env.DEV && !location.search.includes('stacks')) {
  const inside = (React as unknown as Record<string, Internals | undefined>)['__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE'];
  if (inside && 'recentlyCreatedOwnerStacks' in inside)
    Object.defineProperty(inside, 'recentlyCreatedOwnerStacks', { configurable: true, get: () => 1e9, set: () => {} });
}
