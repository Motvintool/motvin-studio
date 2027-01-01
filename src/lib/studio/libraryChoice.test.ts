import { expect, it } from 'vitest';
import { libraryChanges, libraryItems, libraryWithout, sameLibrary, type Library } from './libraries';

const lib = {
  id: 'f',
  name: 'File',
  at: 1,
  styles: { colour: [{ id: 's1', name: 'Red', color: '#f00' }], text: [], effect: [] },
  variables: {
    collections: [
      { id: 'c1', name: 'One', modes: [{ id: 'm', name: 'Mode' }] },
      { id: 'c2', name: 'Two', modes: [{ id: 'm', name: 'Mode' }] },
    ],
    vars: [
      { id: 'v1', name: 'base', collection: 'c1', values: { m: { color: '#123456' } } },
      { id: 'v2', name: 'link', collection: 'c2', values: { m: { alias: 'v1' } } },
    ],
  },
  components: [
    { key: 'a', name: 'A', inner: '<path d="M0 0H1"/>' },
    { key: 'b', name: 'B', inner: '<path d="M0 0H2"/>' },
  ],
  brushes: [],
} as unknown as Library;
const ids = (l: Library) =>
  libraryItems(l)
    .map((i) => i.id)
    .join();

it('publishes only what is ticked, and remembers what was not', () => {
  expect(ids(lib)).toBe('a,b,s1,v1,v2');
  const some = libraryWithout(lib, ['b', 'v1', 'deleted long ago']);
  expect(ids(some)).toBe('a,s1,v2');
  expect(some.skip).toEqual(['b', 'v1']);
  // A variable that followed one left out keeps its value, and an empty collection goes.
  expect(some.variables.vars[0].values).toEqual({ m: { color: '#123456' } });
  expect(some.variables.collections.map((c) => c.id)).toEqual(['c2']);
  expect(sameLibrary(libraryWithout(lib, []), lib)).toBe(true);
  expect(libraryWithout(some, []).skip).toBeUndefined();
});

it('says what is new, changed and gone', () => {
  const now = {
    ...lib,
    components: [
      { ...lib.components[0], inner: '<g/>' },
      { key: 'c', name: 'C', inner: '' },
    ],
  };
  const c = libraryChanges(lib, now);
  expect([c.added, c.changed, c.removed].map((x) => x.map((i) => i.name).join())).toEqual(['C', 'A', 'B']);
});
