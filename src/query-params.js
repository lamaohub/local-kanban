
export function scalarParam(value, name) {
  if (value === undefined || value === null) return { value: undefined };
  if (Array.isArray(value)) return { error: `${name}: given more than once` };
  if (typeof value === 'object') return { error: `${name}: expected a single value` };
  return { value: String(value) };
}

/** The first of `names` in the body that is neither text nor a number (absent and null pass) as an answer of 400, or null. Before
    `String()`: an object like {toString: 1} makes it throw — a 500 for what is only a wrong field. */
export function textProblem(body, names) {
  for (const k of names) {
    const v = body?.[k];
    if (v !== undefined && v !== null && typeof v !== 'string' && typeof v !== 'number') return { error: `${k}: expected a string`, field: k };
  }
  return null;
}

export function scalarQuery(query, names) {
  const out = {};
  for (const name of names) {
    const r = scalarParam(query?.[name], name);
    if (r.error) return { error: r.error };
    out[name] = r.value;
  }
  return { values: out };
}
