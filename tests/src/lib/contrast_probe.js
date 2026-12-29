// @ts-check
/**
 * Measures the page that is on screen, as the person sees it: can its text be
 * read, can its controls be made out, and (in Dark) is anything still light.
 *
 * `probePage` runs inside the page (page.evaluate) and takes no picture: it
 * reads the computed colors and lays them over one another the way the browser
 * paints them, so it answers in milliseconds and the same every time.
 *
 * What it measures
 * ----------------
 *   text     every piece of text, placeholders and words drawn by ::before and
 *            ::after: 4.5 or more against what is painted behind it.
 *   control  the border of a field, a select or a button that is only an icon;
 *            a checkbox, radio or switch (its border or its fill); and an icon
 *            that is the whole of a button or link: 3 or more against what is
 *            around it. A button with words is known by its words.
 *   chosen   the open tab, or the chosen one of a few side by side, against
 *            each of the others: a fill, a line or an ink that is 3 or more
 *            apart, or a mark that is no color (an icon, an underline, bold).
 *   light    in Dark, a surface that is light, or anything whose light
 *            background is the same in Light: a color that does not follow.
 *   native   in Dark, a field or scrollbar the browser itself draws light,
 *            because the page did not say `color-scheme: dark`.
 *
 * What it leaves out: what is hidden, covered, or faded out until the pointer
 * is over it; what is switched off (disabled); pictures, and what is inside an
 * iframe (an artifact has its own look); hairlines between rows and around
 * cards, and the border of a button with words; and `ignore`, the swatches that ARE a color.
 */

/** Swatches: their color is what they show. */
export const SWATCHES = ['[data-testid="settings-nav-color"] button[title]', '[data-testid="nav-color-picker"]', '[data-testid="nav-color-preview"]', 'input[type="color"]'];

/**
 * @param {{ dark?: boolean, text?: number, control?: number, ignore?: string[], lightIsFine?: string[], within?: string | null, toasts?: boolean }} opts
 *   dark: also look for light areas. ignore: not measured at all.
 *   lightIsFine: may be light (a brand's own header), its text is measured.
 *   within: only this part of the page. toasts: measure a toast too (they come and go).
 * @returns {{ measured: { text: number, controls: number, chosen: number }, switches: Array<{ on: boolean, track: string, knob: string, apart: number }>, found: Array<{ kind: string, ratio: number | null, need: number | null, front: string | null, back: string, what: string, where: string }> }}
 */
export function probePage({ dark = true, text: needText = 4.5, control: needControl = 3, ignore = [], lightIsFine = [], within = null, toasts = false }) {
  // The pointer reaches nothing under a modal, and everything here asks what is under a point.
  const still = document.createElement('style');
  still.textContent = '*,*::before,*::after{pointer-events:auto!important;transition:none!important;animation-play-state:paused!important}';
  document.head.append(still);
  try {
    const root = document.documentElement;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const pen = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
    const parsed = new Map();
    /** Any CSS color → [r, g, b, a]. */
    const rgba = (/** @type {string} */ css) => {
      let c = parsed.get(css);
      if (!c) {
        const m = css.match(/^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/);
        if (m) c = [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
        else {
          pen.clearRect(0, 0, 1, 1);
          pen.fillStyle = '#000';
          pen.fillStyle = css;
          pen.fillRect(0, 0, 1, 1);
          const d = pen.getImageData(0, 0, 1, 1).data;
          c = [d[0], d[1], d[2], d[3] / 255];
        }
        parsed.set(css, c);
      }
      return c;
    };
    const over = (/** @type {number[]} */ top, /** @type {number[]} */ under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
    const lum = (/** @type {number[]} */ c) => {
      const [r, g, b] = c.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (/** @type {number[]} */ a, /** @type {number[]} */ b) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x + 0.05) / (y + 0.05);
    };
    const hex = (/** @type {number[]} */ c) => '#' + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

    const styles = new Map();
    const styleOf = (/** @type {Element} */ el) => styles.get(el) ?? (styles.set(el, getComputedStyle(el)), styles.get(el));
    const opacities = new Map();
    /** How solid an element is drawn, its ancestors' opacity included. */
    const solidity = (/** @type {Element | null} */ el) => {
      if (!el) return 1;
      if (!opacities.has(el)) opacities.set(el, Number(styleOf(el).opacity) * solidity(el.parentElement));
      return opacities.get(el);
    };
    const faded = (/** @type {number[]} */ c, /** @type {number} */ by) => [c[0], c[1], c[2], c[3] * by];
    const isShape = (/** @type {Element} */ el) => el instanceof SVGGeometryElement;

    /** The colors one element paints behind its content; more than one for a gradient (each of its stops). */
    const paints = (/** @type {Element} */ el) => {
      const s = styleOf(el);
      if (isShape(el)) return s.fill === 'none' || s.fill.startsWith('url') ? [] : [faded(rgba(s.fill), solidity(el) * Number(s.fillOpacity || 1))];
      if (el instanceof SVGElement && !(el instanceof SVGSVGElement)) return [];
      const stops = s.backgroundImage.includes('gradient(') ? s.backgroundImage.match(/(rgba?|color|oklab|oklch|hsla?)\([^()]*\)/g) : null;
      const list = stops ? stops.map((/** @type {string} */ c) => rgba(c)) : [rgba(s.backgroundColor)];
      return list.map((/** @type {number[]} */ c) => faded(c, solidity(el))).filter((/** @type {number[]} */ c) => c[3] > 0.004);
    };
    const canvasColor = () => {
      const c = rgba(styleOf(root).backgroundColor);
      return c[3] > 0 ? over(c, [255, 255, 255, 1]) : [255, 255, 255, 1];
    };
    /** Everything painted under a list of elements (topmost first) → the color or colors one sees there. */
    const flatten = (/** @type {Element[]} */ stack) => {
      let under = [canvasColor()];
      for (const el of [...stack].reverse()) {
        const own = paints(el);
        if (own.length) under = own.flatMap((/** @type {number[]} */ c) => under.map((u) => over(c, u))).slice(0, 12);
      }
      return under;
    };
    const ancestors = (/** @type {Element | null} */ el) => {
      const list = [];
      for (let e = el; e; e = e.parentElement) list.push(e);
      return list;
    };
    const related = (/** @type {Element} */ a, /** @type {Element} */ b) => a.contains(b) || b.contains(a);
    /**
     * What is painted from `el` down at a point: its own layer first. Null when
     * something else is painted over it there. Off screen: its ancestors.
     */
    const stackAt = (/** @type {Element} */ el, /** @type {number} */ x, /** @type {number} */ y) => {
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return ancestors(el);
      const all = document.elementsFromPoint(x, y);
      const at = all.indexOf(el);
      if (at < 0) return null;
      // A picture or frame counts as covering, whatever it shows.
      if (all.slice(0, at).some((e) => !related(e, el) && (paints(e).some((/** @type {number[]} */ c) => c[3] > 0.02) || /^(IMG|VIDEO|IFRAME|CANVAS)$/.test(e.tagName)))) return null;
      return all.slice(at);
    };
    const shown = (/** @type {Element} */ el) => {
      const s = styleOf(el);
      return s.visibility === 'visible' && s.display !== 'none' && solidity(el) > 0.15;
    };
    const off = (/** @type {Element} */ el) => !!el.closest(':disabled,[aria-disabled="true"],[data-disabled]:not([data-disabled="false"]),fieldset:disabled') || (el instanceof HTMLLabelElement && !!el.control?.matches(':disabled')) || !!el.querySelector(':scope > :disabled');
    const skip = [...ignore, 'iframe', 'script', 'style', 'noscript', 'template', ...(toasts ? [] : ['[data-sonner-toaster]'])].join(',');
    const skipped = (/** @type {Element} */ el) => !!el.closest(skip);
    /** Where to find it in the code: the nearest test id, then the tag and its classes. */
    const where = (/** @type {Element} */ el) => {
      const id = el.closest('[data-testid]')?.getAttribute('data-testid');
      const cls = (el.getAttribute('class') ?? '').trim().replace(/\s+/g, ' ');
      return `${id ? `[${id}] ` : ''}<${el.tagName.toLowerCase()}${cls ? ` class="${cls.length > 110 ? cls.slice(0, 110) + '…' : cls}"` : ''}>`;
    };
    const words = (/** @type {string} */ t) => {
      const s = t.replace(/\s+/g, ' ').trim();
      return s.length > 48 ? s.slice(0, 48) + '…' : s;
    };
    const nameOf = (/** @type {Element} */ el) =>
      words(el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder') || (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent) || el.textContent || el.getAttribute('role') || el.tagName.toLowerCase());

    /** @type {any[]} */
    const found = [];
    const measured = { text: 0, controls: 0, chosen: 0 };
    const area = within ? document.querySelector(within) : document.body;
    if (!area) throw new Error(`nothing matches ${within}`);

    // ── Text ───────────────────────────────────────────────────────────────
    const checkText = (/** @type {Element} */ el, /** @type {string} */ color, /** @type {DOMRect} */ r, /** @type {string} */ said, /** @type {string} */ note) => {
      const y = r.top + r.height / 2;
      let stack = null;
      for (const x of [r.left + Math.min(4, r.width / 2), r.left + r.width / 2]) if ((stack = stackAt(el, x, y))) break;
      if (!stack) return;
      const front = faded(rgba(color), solidity(el));
      if (front[3] < 0.02) return;
      measured.text++;
      const worst = flatten(stack).map((back) => ({ back, seen: over(front, back) })).map((p) => ({ ...p, ratio: contrast(p.seen, p.back) })).sort((a, b) => a.ratio - b.ratio)[0];
      if (worst.ratio < needText - 0.005) found.push({ kind: 'text', ratio: worst.ratio, need: needText, front: hex(worst.seen), back: hex(worst.back), what: `“${words(said)}”${note}`, where: where(el) });
    };
    const walker = document.createTreeWalker(area, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!el || !/[\p{L}\p{N}]/u.test(n.data) || skipped(el) || !shown(el) || off(el)) continue;
      range.selectNodeContents(n);
      const r = [...range.getClientRects()].find((b) => b.width > 2 && b.height > 2);
      if (!r) continue;
      const s = styleOf(el);
      checkText(el, el instanceof SVGElement ? s.fill : s.webkitTextFillColor || s.color, r, n.data, '');
    }

    const every = [...area.querySelectorAll('*')].filter((el) => !skipped(el));
    for (const el of every) {
      if (el instanceof SVGElement || !shown(el) || off(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && !/^(checkbox|radio|range|color|file|hidden)$/.test(el.type)) {
        const s = el.value ? styleOf(el) : getComputedStyle(el, '::placeholder');
        if (el.value || el.placeholder) checkText(el, s.color, r, el.value || el.placeholder, el.value ? ' (typed)' : ' (placeholder)');
      }
      for (const part of ['::before', '::after']) {
        const s = getComputedStyle(el, part);
        const m = s.content.match(/^"(.*)"$/);
        if (m && /[\p{L}\p{N}]{2}/u.test(m[1])) checkText(el, s.color, r, m[1], ` (${part})`);
      }
    }

    // ── Controls ───────────────────────────────────────────────────────────
    /** What is around an element: painted under it, itself left out. */
    const around = (/** @type {Element} */ el, /** @type {DOMRect} */ r) => {
      const stack = stackAt(el, r.left + Math.min(r.width / 2, 12), r.top + r.height / 2) ?? stackAt(el, r.left + r.width / 2, r.top + 1);
      return stack && flatten(stack.slice(1).filter((e) => !el.contains(e)))[0];
    };
    const edge = (/** @type {Element} */ el) => {
      const s = styleOf(el);
      const sides = ['Top', 'Right', 'Bottom', 'Left'].filter((d) => parseFloat(s[`border${d}Width`]) > 0 && s[`border${d}Style`] !== 'none' && rgba(s[`border${d}Color`])[3] > 0);
      return sides.length ? { color: faded(rgba(s[`border${sides[0]}Color`]), solidity(el)), all: sides.length === 4 } : null;
    };
    const checkEdge = (/** @type {Element} */ el, /** @type {Element} */ drawn, /** @type {string} */ what) => {
      const r = drawn.getBoundingClientRect();
      const back = around(drawn, r);
      if (!back) return;
      measured.controls++;
      const line = edge(drawn);
      const fill = paints(drawn)[0];
      const tries = [line?.all && over(line.color, back), fill && over(fill, back)].filter(Boolean).map((c) => ({ c: /** @type {number[]} */ (c), ratio: contrast(/** @type {number[]} */ (c), back) }));
      const best = tries.sort((a, b) => b.ratio - a.ratio)[0];
      if (best && best.ratio < needControl - 0.005) found.push({ kind: 'control', ratio: best.ratio, need: needControl, front: hex(best.c), back: hex(back), what: `${what} “${nameOf(el)}”`, where: where(drawn) });
    };
    const FIELD = 'input:not([type=hidden]):not([type=file]):not([type=range]),textarea,select,[role=checkbox],[role=radio],[role=switch],[role=combobox],[contenteditable=true]';
    for (const el of area.querySelectorAll(FIELD)) {
      if (skipped(el) || !shown(el) || off(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) continue;
      if (el.matches('[role=checkbox],[role=radio],[role=switch]') && !(el instanceof HTMLInputElement)) {
        // A choice with words on it is a button with words; which one is chosen is measured below.
        if (!/[\p{L}\p{N}]/u.test(el.textContent ?? '')) checkEdge(el, el, 'field');
        continue;
      }
      // A field without an edge of its own (a search box in a frame, the message
      // box) has its frame's.
      const box = ancestors(el).slice(0, 5).find((e) => edge(e)?.all);
      const native = el instanceof HTMLInputElement && /^(checkbox|radio)$/.test(el.type) && styleOf(el).appearance !== 'none';
      if (native) continue; // the browser draws it, by color-scheme (below)
      if (box && box.getBoundingClientRect().height <= r.height + 160) checkEdge(el, box, 'field');
    }
    for (const el of area.querySelectorAll('button,a[href],[role=button],[role=menuitem],[role=tab]')) {
      if (skipped(el) || !shown(el) || off(el) || el.matches(FIELD)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 6 || r.height < 6) continue;
      if (/[\p{L}\p{N}]/u.test(/** @type {HTMLElement} */ (el).innerText ?? '')) continue;
      if (el.matches('button,[role=button]') && edge(el)?.all && r.height < 60) checkEdge(el, el, 'button');
      const icon = el.querySelector('svg');
      if (!icon || !shown(icon)) continue;
      const b = icon.getBoundingClientRect();
      const stack = stackAt(icon, b.left + b.width / 2, b.top + b.height / 2) ?? stackAt(el, b.left + b.width / 2, b.top + b.height / 2);
      if (!stack) continue;
      const back = flatten(stack.filter((e) => !(e instanceof SVGElement)))[0];
      const inks = [icon, ...icon.querySelectorAll('*')].flatMap((e) => [styleOf(e).stroke, e instanceof SVGGeometryElement ? styleOf(e).fill : 'none']).filter((c) => c && c !== 'none' && !c.startsWith('url')).map((c) => over(faded(rgba(c), solidity(icon)), back));
      if (!inks.length) continue;
      measured.controls++;
      const best = inks.map((c) => ({ c, ratio: contrast(c, back) })).sort((x, y) => y.ratio - x.ratio)[0];
      if (best.ratio < needControl - 0.005) found.push({ kind: 'control', ratio: best.ratio, need: needControl, front: hex(best.c), back: hex(back), what: `icon “${nameOf(el)}”`, where: where(el) });
    }

    // ── What is chosen, and what is on ─────────────────────────────────────
    /** Everything that can mark an option, as colors; what it does not have is the color of its ground. */
    const looks = (/** @type {Element} */ el) => {
      const r = el.getBoundingClientRect();
      const stack = stackAt(el, r.left + r.width / 2, r.top + 3) ?? ancestors(el);
      const ground = flatten(stack.filter((e) => !el.contains(e)))[0];
      const fill = flatten([el, ...stack.filter((e) => !el.contains(e))])[0];
      const s = styleOf(el);
      /** @type {Record<string, number[]>} */
      const colors = { fill, ink: over(faded(rgba(s.color), solidity(el)), fill) };
      for (const d of ['Top', 'Right', 'Bottom', 'Left']) colors[d] = parseFloat(s[`border${d}Width`]) > 0 && s[`border${d}Style`] !== 'none' ? over(faded(rgba(s[`border${d}Color`]), solidity(el)), ground) : ground;
      // A ring or a line drawn as a shadow without blur.
      const line = [...s.boxShadow.matchAll(/(rgba?\([^)]*\)) (-?[\d.]+)px (-?[\d.]+)px ([\d.]+)px (-?[\d.]+)px/g)].find((m) => +m[4] === 0 && (+m[2] || +m[3] || +m[5]) && rgba(m[1])[3] > 0);
      colors.line = line ? over(faded(rgba(line[1]), solidity(el)), ground) : ground;
      for (const part of ['::before', '::after']) {
        const p = getComputedStyle(el, part);
        colors[part] = p.content !== 'none' && p.content !== 'normal' && p.display !== 'none' ? over(rgba(p.backgroundColor), fill) : fill;
      }
      const bar = [...el.querySelectorAll('*')].find((e) => !(e instanceof SVGElement) && !e.textContent?.trim() && !e.querySelector('svg') && shown(e) && paints(e).length);
      colors.bar = bar ? over(paints(bar)[0], fill) : fill;
      return { colors, icons: [...el.querySelectorAll('svg')].filter(shown).length, underlined: s.textDecorationLine.includes('underline'), weight: Number(s.fontWeight) };
    };
    const isOn = (/** @type {Element} */ el) => ['aria-selected', 'aria-checked', 'aria-pressed'].some((a) => el.getAttribute(a) === 'true');
    const GROUP = '[role=tablist],[role=radiogroup],[role=group]';
    for (const group of [...(area.matches(GROUP) ? [area] : []), ...area.querySelectorAll(GROUP)]) {
      if (skipped(group) || !shown(group)) continue;
      const options = [...group.querySelectorAll('[role=tab],[role=radio],button[aria-pressed]')].filter((e) => shown(e) && !off(e) && /[\p{L}\p{N}]/u.test(e.textContent ?? ''));
      const all = [...group.querySelectorAll('button,[role=tab],[role=radio]')].filter((e) => shown(e) && !off(e));
      const on = options.filter(isOn);
      // A few that exclude one another; a row of tools that each go on and off is not that.
      if (options.length < 2 || on.length !== 1 || (group.matches('[role=group]') && options.length !== all.length)) continue;
      const mine = looks(on[0]);
      measured.chosen++;
      const worst = options.filter((o) => o !== on[0]).map((o) => {
        const theirs = looks(o);
        const marked = mine.icons > theirs.icons || (mine.underlined && !theirs.underlined) || mine.weight - theirs.weight >= 200;
        const best = Object.keys(mine.colors).map((k) => ({ a: mine.colors[k], b: theirs.colors[k], ratio: contrast(mine.colors[k], theirs.colors[k]) })).sort((x, y) => y.ratio - x.ratio)[0];
        return { ...best, ratio: marked ? 21 : best.ratio, o };
      }).sort((x, y) => x.ratio - y.ratio)[0];
      if (worst.ratio < needControl - 0.005) found.push({ kind: 'chosen', ratio: worst.ratio, need: needControl, front: hex(worst.a), back: hex(worst.b), what: `“${nameOf(on[0])}” is chosen and looks like “${nameOf(worst.o)}”`, where: where(on[0]) });
    }
    const switches = [...area.querySelectorAll('[role=switch]')].filter((el) => !skipped(el) && shown(el) && !off(el) && el.firstElementChild).map((el) => {
      const track = looks(el).colors.fill;
      const knob = over(paints(/** @type {Element} */ (el.firstElementChild))[0] ?? [0, 0, 0, 0], track);
      return { on: isOn(el), track: hex(track), knob: hex(knob), apart: contrast(track, knob) };
    });

    // ── What is still light ────────────────────────────────────────────────
    if (dark) {
      const fine = lightIsFine.join(',');
      const light = [];
      for (const el of [root, document.body, ...every]) {
        if ((el instanceof SVGElement && !isShape(el)) || /^(IMG|VIDEO|CANVAS)$/.test(el.tagName)) continue;
        if (!shown(el) || (fine && el.closest(fine))) continue;
        const own = paints(el);
        if (!own.length) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 6 || r.height < 6) continue;
        const at = el === root || el === document.body ? [el] : stackAt(el, r.left + Math.min(r.width / 2, 6), r.top + Math.min(r.height / 2, 6)) ?? stackAt(el, r.left + r.width / 2, r.top + r.height / 2);
        if (!at) continue;
        const seen = flatten(at).sort((a, b) => lum(b) - lum(a))[0];
        // 0.4 leaves room for a main button's color, which is a middling one.
        if (lum(seen) > 0.4) light.push({ el, r, seen, css: styleOf(el).backgroundColor + styleOf(el).backgroundImage + (isShape(el) ? styleOf(el).fill : '') });
      }
      // The same elements in Light: a light color that is the same in both does not follow the theme.
      const was = root.className;
      root.classList.remove('dark');
      const inLight = light.map(({ el }) => { const s = getComputedStyle(el); return s.backgroundColor + s.backgroundImage + (isShape(el) ? s.fill : ''); });
      root.className = was;
      light.forEach(({ el, r, seen, css }, i) => {
        const control = el.matches('button,a,[role=button],[role=switch],[role=checkbox],[role=radio],[role=tab],[role=switch] *,[role=progressbar] *');
        const surface = !control && r.width * r.height >= 2000;
        const fixed = css === inLight[i] && lum(seen) > 0.5;
        if (surface || fixed) found.push({ kind: 'light', ratio: null, need: null, front: null, back: hex(seen), what: `${Math.round(r.width)}×${Math.round(r.height)} ${fixed ? 'fixed light color' : 'light area'} “${nameOf(el)}”`, where: where(el) });
      });
      const nativeLight = (/** @type {Element} */ el) => !/\bdark\b/.test(styleOf(el).colorScheme);
      if (nativeLight(root)) found.push({ kind: 'native', ratio: null, need: null, front: null, back: '', what: 'scrollbars and the browser’s own fields are drawn light: the page does not say color-scheme: dark', where: '<html>' });
      else for (const el of area.querySelectorAll('input,select,textarea')) if (!skipped(el) && shown(el) && nativeLight(el)) found.push({ kind: 'native', ratio: null, need: null, front: null, back: '', what: `the browser draws “${nameOf(el)}” light`, where: where(el) });
    }
    return { measured, switches, found };
  } finally {
    still.remove();
  }
}

const ORDER = { light: 0, native: 1, text: 2, control: 3, chosen: 4 };

/** One line per thing to fix: the same colors on the same kind of element are one line, with a count. */
export function readable(found) {
  const lines = new Map();
  for (const f of found) {
    const key = [f.kind, f.front, f.back, f.where].join('|');
    const line = lines.get(key);
    if (line) line.count++;
    else lines.set(key, { ...f, count: 1 });
  }
  return [...lines.values()]
    .sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || (a.ratio ?? 0) - (b.ratio ?? 0))
    .map((f) => {
      const times = f.count > 1 ? `  ×${f.count}` : '';
      if (f.kind === 'native') return `native   ${f.what}  ${f.where}${times}`;
      if (f.kind === 'light') return `light    ${f.back} ${f.what}  ${f.where}${times}`;
      if (f.kind === 'chosen') return `chosen   ${f.ratio.toFixed(2)} (needs ${f.need})  ${f.what}  ${f.where}${times}`;
      return `${f.kind.padEnd(8)} ${f.ratio.toFixed(2)} (needs ${f.need})  ${f.front} on ${f.back}  ${f.what}  ${f.where}${times}`;
    });
}
