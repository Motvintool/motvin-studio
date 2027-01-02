import { applyEdits, attr, parseSvg, removeAttrEdit, setAttrEdit, type SvgNode } from './svgDoc';
import { shapesWithin } from './edit';
import { INSTANCE_ATTR, refreshSymbols, swapInstance, type Masters } from './symbols';
import { PROP_VARS } from './variantNotes';
import { modesAt, refreshVariables, resolveValue, type Variables } from './variables';
import { nestedOf, setsOf, setSwap, variantFor } from './variants';

/** Variant properties that follow variables, like Figma's: a string names the value, a boolean turns On / Off. */

/** An instance's variant properties' variables: property → variable. */
export const propVars = (n: SvgNode | undefined): Record<string, string> =>
  Object.fromEntries(
    ((n && attr(n, PROP_VARS)) ?? '')
      .split(';')
      .map((p) => p.split(':'))
      .filter((p) => p.length === 2 && p[0] && p[1])
      .map(([k, v]) => [decodeURIComponent(k), v]),
  );

/** Makes a property follow a variable (null: no more). */
export function bindVariant(source: string, inst: number, prop: string, id: string | null): string {
  const n = parseSvg(source).nodes[inst];
  if (!n) return source;
  const all = propVars(n);
  if (id) all[prop] = id;
  else delete all[prop];
  const value = Object.entries(all).map(([k, v]) => `${encodeURIComponent(k)}:${v}`).join(';'); // prettier-ignore
  const edit = value ? setAttrEdit(n, PROP_VARS, value) : removeAttrEdit(source, n, PROP_VARS);
  return edit ? applyEdits(source, [edit]) : source;
}

/** A property of a component inside the instance (its place there), as the instance keeps it. */
export const nestedProp = (index: number, prop: string) => `@${index}/${prop}`;
const NESTED = /^@(\d+)\/([\s\S]*)$/;

const SWITCH = { true: /^(true|on|yes)$/i, false: /^(false|off|no)$/i };
/** The one of a property's values that a variable's value means. */
export const meant = (values: string[], is: string | number | boolean | null): string | undefined =>
  typeof is === 'boolean'
    ? values.find((v) => SWITCH[`${is}`].test(v))
    : values.find(
        (v) =>
          v.toLowerCase() ===
          String(is ?? '')
            .trim()
            .toLowerCase(),
      );

/** Every instance that follows variables, showing the variant they say in its modes. A variable that's gone lets go. */
export function followVariants(source: string, model: Variables, sources: string[], masters: Masters): string {
  if (!source.includes(`${PROP_VARS}="`)) return source;
  const was = source;
  const sets = [...setsOf([source, ...sources]).values()];
  const all = (src: string) => parseSvg(src).nodes.filter((n) => attr(n, PROP_VARS) !== undefined);
  for (let k = 0; k < all(source).length; k++) {
    const at = () => all(source)[k];
    for (const [prop, id] of Object.entries(propVars(at()))) {
      const doc = parseSvg(source);
      const g = at();
      if (!model.vars.some((v) => v.id === id)) {
        source = bindVariant(source, g.id, prop, null);
        if (!all(source)[k] || !Object.keys(propVars(at())).length) break;
        continue;
      }
      const inside = NESTED.exec(prop);
      if (inside) {
        const [at, name] = [Number(inside[1]), inside[2]];
        const n = nestedOf(doc, g, masters).find((x) => x.index === at);
        const of = n && sets.find((s) => s.variants.some((v) => v.key === n.key));
        const now = of?.props.find((p) => p.name === name)?.values;
        const want = now && meant(now, resolveValue(model, id, modesAt(doc, doc.nodes[n!.id])));
        const other = want !== undefined && of ? variantFor(of, n!.key, name, want) : null;
        if (other && other !== n!.key) source = refreshSymbols(setSwap(source, shapesWithin(doc, g), at, other, masters), masters);
        continue;
      }
      const key = attr(g, INSTANCE_ATTR);
      const set = sets.find((s) => s.variants.some((v) => v.key === key));
      const values = set?.props.find((p) => p.name === prop)?.values;
      const value = values && meant(values, resolveValue(model, id, modesAt(doc, g)));
      const to = value !== undefined && set && key ? variantFor(set, key, prop, value) : null;
      if (to && to !== key) source = swapInstance(source, shapesWithin(doc, g), to, attr(g, 'data-name') ?? set!.name, masters, true);
    }
  }
  // (A redrawn instance shows its main's colours until its own modes are read again.)
  return source === was ? source : refreshVariables(source, model);
}
