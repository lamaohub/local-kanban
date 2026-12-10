
export const SHOWN_PROJECTS = 2;

// the hosts that match what is typed: by the host, where an alias leads, or a project that uses it
export function hostMatches(hosts, typed) {
  const q = String(typed || '').trim().toLowerCase();
  if (!q) return hosts;
  const hits = hosts.filter((h) => [h.host, h.target || '', ...(h.projects || [])].some((s) => String(s).toLowerCase().includes(q)));
  // the field already holds a known host: the list waits for the arrow or the ▾ instead of covering the form
  return hits.some((h) => h.host.toLowerCase() === q) ? [] : hits;
}

// the grey line beside a host: where an alias leads, which projects use it, or where it was found
export function hostHint(h, tr) {
  const parts = [];
  if (h.target) parts.push(h.target);
  const names = h.projects || [];
  if (names.length) {
    const more = names.length - SHOWN_PROJECTS;
    parts.push(`${tr('on the board:')} ${names.slice(0, SHOWN_PROJECTS).join(', ')}${more > 0 ? ` +${more}` : ''}`);
  }
  if (!parts.length) parts.push(tr(h.from === 'known' ? 'connected before' : 'from ~/.ssh/config'));
  return parts.join(' · ');
}
