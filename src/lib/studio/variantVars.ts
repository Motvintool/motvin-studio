import { applyEdits, attr, parseSvg, removeAttrEdit, setAttrEdit, type SvgNode } from './svgDoc';
import { shapesWithin } from './edit';
import { INSTANCE_ATTR, swapInstance, type Masters } from './symbols';
import { PROP_VARS } from './variantNotes';
import { modesAt, resolveValue, type Variables } from './variables';
import { setsOf, variantFor } from './variants';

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
      const key = attr(g, INSTANCE_ATTR);
      const set = sets.find((s) => s.variants.some((v) => v.key === key));
      const values = set?.props.find((p) => p.name === prop)?.values;
      const value = values && meant(values, resolveValue(model, id, modesAt(doc, g)));
      const to = value !== undefined && set && key ? variantFor(set, key, prop, value) : null;
      if (to && to !== key) source = swapInstance(source, shapesWithin(doc, g), to, attr(g, 'data-name') ?? set!.name, masters, true);
    }
  }
  return source;
}
