// The least of a page the listener of public/js/open-path.js needs: events on elements that answer `closest`.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

export function doc() {
  const on = {};
  return {
    selected: '',
    getSelection() { return this.selected; },
    addEventListener(type, fn) { on[type] = fn; },
    fire(type, path, more = {}, { link = false } = {}) {
      const el = path == null ? null : { dataset: { path }, title: '', closest: (q) => (q === 'a' ? (link ? {} : null) : el) };
      on[type]({ type, target: { closest: () => el }, preventDefault() {}, ...more });
    },
    /** The real functions of the module, its imports stood in for. */
    async load() {
      const src = readFileSync(new URL('../public/js/open-path.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '');
      const sent = [];
      const box = { api: async (method, url, body) => { sent.push(body); }, tr: (s) => s, refusalLine: () => '', styledAlert() {} };
      vm.runInNewContext(`${src}\nthis.wirePaths = wirePaths;`, box);
      return { sent, wirePaths: box.wirePaths };
    },
  };
}
