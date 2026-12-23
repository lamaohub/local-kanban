
const BOX = /^(\s*(?:[-*+]|\d{1,9}[.)])\s+\[)([ xX])(\]\s+)(\S.*)$/;
const FENCE = /^\s*(`{3,}|~{3,})/;

/** The boxes of a text, in its order: [{line, text, done}]; the ones inside a fenced block are an example, not items. */
export function textBoxes(text) {
  const out = [];
  let fence = null;
  String(text ?? '').split('\n').forEach((raw, line) => {
    const f = raw.match(FENCE);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      return;
    }
    const m = fence ? null : raw.replace(/\r$/, '').match(BOX);
    if (m) out.push({ line, text: m[4].trim(), done: m[2] !== ' ' });
  });
  return out;
}

/** The text with its n-th box (from 1) ticked or cleared, every other character as it was. */
export function tickBox(text, n, done) {
  const box = textBoxes(text)[n - 1];
  if (!box) return String(text ?? '');
  const lines = String(text).split('\n');
  lines[box.line] = lines[box.line].replace(/\[[ xX]\]/, `[${done ? 'x' : ' '}]`);
  return lines.join('\n');
}
