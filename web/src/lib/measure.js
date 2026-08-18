/** Text width measurement, cached - the SVG layout needs exact widths. */
const cache = new Map();
let context = null;

export const MONO_FONT = '12px ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace';
export const HEADER_FONT = '600 12.5px ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace';

export function measureText(text, font = MONO_FONT) {
    const key = `${font} ${text}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    if (context === null) {
        context = typeof document === 'undefined' ? false : (document.createElement('canvas').getContext('2d') ?? false);
    }
    // No canvas (tests, SSR): estimate from the character count - the font is monospace.
    const width = context
        ? ((context.font = font), context.measureText(String(text ?? '')).width)
        : String(text ?? '').length * 7.2;
    cache.set(key, width);
    return width;
}
