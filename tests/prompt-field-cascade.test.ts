import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import postcss, { type AtRule, type Container, type Rule } from 'postcss';

/* Which rule wins on the composer field. jsdom does not know cascade layers, so
   this resolves them: the layer first, then the specificity, then the order. */

const field = readFileSync('components/odysseyui/prompt-input.css', 'utf8');
/** What the global styles give: the reset, and the classes of a caller. */
const globals = `
  @layer theme, base, components, utilities;
  @layer base { * { border-color: reset; box-shadow: reset; padding: reset } }
  @layer utilities { .caller { border-color: caller; box-shadow: caller; padding: caller } }`;

function winner(sheets: string[], classes: string[], property: string, state: string[] = [], media = '') {
  const layers: string[] = [];
  let best = { layer: -1, weight: -1, value: '' };
  const place = (name: string) => {
    if (!layers.includes(name)) layers.push(name);
    return layers.indexOf(name);
  };
  const walk = (parent: Container, layer: number) => {
    parent.each((node) => {
      if (node.type === 'atrule') {
        const rule = node as AtRule;
        if (rule.name === 'layer' && !rule.nodes)
          for (const name of rule.params.split(',')) place(name.trim());
        else if (rule.name === 'layer') walk(rule, place(rule.params));
        else if (rule.name === 'media' && media && rule.params.includes(media)) walk(rule, layer);
      } else if (node.type === 'rule') {
        const [, name, pseudo] = (node as Rule).selector.match(/^(?:\.([\w-]+)|\*)(?::([\w-]+))?$/) ?? [];
        if ((name && !classes.includes(name)) || (pseudo && !state.includes(pseudo))) return;
        const weight = (name ? 1 : 0) + (pseudo ? 1 : 0);
        (node as Rule).walkDecls((decl) => {
          if (decl.prop !== property && !(property === 'border-color' && decl.prop === 'border')) return;
          if (layer < best.layer || (layer === best.layer && weight < best.weight)) return;
          best = { layer, weight, value: decl.value };
        });
      }
    });
  };
  for (const sheet of sheets) walk(postcss.parse(sheet), Number.POSITIVE_INFINITY);
  return best.value;
}

// The field can arrive before the global styles or after them.
for (const [order, sheets] of [
  ['after the global styles', [globals, field]],
  ['before the global styles', [field, globals]],
] as const) {
  describe(`the composer field, ${order}`, () => {
    const on = (classes: string[], property: string, state?: string[], media?: string) =>
      winner([...sheets], ['prompt-field', ...classes], property, state, media);

    test('a class of the caller wins at rest and on hover', () => {
      expect(on(['caller'], 'border-color')).toBe('caller');
      expect(on(['caller'], 'border-color', ['hover'])).toBe('caller');
      expect(on(['caller'], 'box-shadow')).toBe('caller');
      expect(winner([...sheets], ['prompt-field__actions', 'caller'], 'padding')).toBe('caller');
    });

    test('without one, the field keeps its own edge, shadow, and space', () => {
      expect(on([], 'border-color')).toContain('--color-control-border');
      expect(on([], 'border-color', ['hover'])).toBe('var(--color-border-strong)');
      expect(on([], 'box-shadow')).toBe('var(--shadow-soft)');
      expect(winner([...sheets], ['prompt-field__text'], 'padding')).toBe('14px 16px 6px');
    });

    test('a caller cannot hide the focus, or the edge for more contrast', () => {
      for (const property of ['border-color', 'box-shadow'])
        expect(on(['caller'], property, ['hover', 'focus-within'])).toContain('--color-accent');
      expect(on(['caller'], 'border-color', [], 'prefers-contrast')).toBe('var(--color-border-strong)');
    });
  });
}
