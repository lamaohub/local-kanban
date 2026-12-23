
export const HINT_STATUSES = new Set(['doing', 'deploy']);
export const HINT_ACTIVITY = new Set(['idle', 'background']);

export function termSuggestion({ key, status, activity, gate = false }, tr = (s) => s) {
  if (!key || !HINT_STATUSES.has(status) || !HINT_ACTIVITY.has(activity)) return null;
  if (gate && status === 'doing') return tr('Move {key} to Ready to ship and wait for my word').replace('{key}', key);
  return tr('Move {key} to Review, so I can check it later').replace('{key}', key);
}

export function withPath(value, start, end, path) {
  const p = /\s/.test(path) ? `"${path}"` : path;
  const before = value.slice(0, start);
  const after = value.slice(end);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const tail = after && /^\s/.test(after) ? '' : ' ';
  const head = before + lead + p + tail;
  return { value: head + after, caret: head.length };
}

/** `post(body)` — sends, true when the board took it; `drafts` — key → the words not sent; `grow` — the field's height. */
export function answerField(input, { post, grow = () => {}, drafts = new Map() }) {
  let owner = null; // whose words the field holds
  let going = 0;
  const keep = (key, text) => { if (text) drafts.set(key, text); else drafts.delete(key); };
  const put = (key, text) => {
    keep(key, text);
    if (key === owner) { input.value = text; grow(input); }
  };
  return {
    /** The field is now the one of `key`: its own words in it, those of the one before kept for it. */
    show(key) {
      if (!key || key === owner) return;
      if (owner !== null) keep(owner, input.value);
      owner = key;
      input.value = drafts.get(key) || '';
      grow(input);
    },
    typed() { keep(owner, input.value); grow(input); },
    async send() {
      const key = owner;
      const text = input.value;
      // the second press of the same ↵: bare, it would answer whatever Claude asks by then
      if (!text && going) return;
      going += 1;
      put(key, '');
      let ok = false;
      try { ok = await post(text ? { text, key: 'Enter' } : { key: 'Enter' }); } finally {
        going -= 1;
        if (!ok && text) put(key, [text, key === owner ? input.value : drafts.get(key)].filter(Boolean).join('\n'));
      }
    },
  };
}
