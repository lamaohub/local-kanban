import { ALL_STATUSES, esc, ic, tr } from './core.js';
import { DEFAULT_TEMPLATES } from './at-rules.js';
import { KEY, OTHERS, TASK, caption, dot, part, sceneScan, sceneSync, sceneWatch, sceneWay, win } from './onboarding-scenes.js';

const STATUS = Object.fromEntries(ALL_STATUSES);
const line = (w) => `<i class="ss-line" style="--w:${w}%"></i>`;
const lines = (...w) => w.map(line).join('');
// a part that came is outlined and that is enough: a word over it hid what it had brought
const gone = (v) => (v.changed ? `<span class="onb-tag">${esc(tr('hides this'))}</span>` : '');
const mark = (v) => (v.changed ? ' onb-changed' : '');
/** What the switch brings: the part itself, or an empty outline in its place — named when it was taken away just now. */
const shown = (v, html, cls = '') => (v.on
  ? `<div class="ss-spot${mark(v)}${cls ? ` ${cls}` : ''}">${html}</div>`
  : `<div class="ss-spot ss-off${cls ? ` ${cls}` : ''}"><div class="ss-ghost" aria-hidden="true">${html}</div>${gone(v)}</div>`);
const card = (t, { st = 'todo', more = '', cls = '' } = {}) => `<div class="onb-mcard ss-card${cls ? ` ${cls}` : ''}"><span class="ss-card-t">${dot(st)}<span>${esc(tr(t))}</span></span>${more}</div>`;
const col = (st, cards) => `<div class="onb-mcol ss-col"><div class="onb-mcol-h">${dot(st)}${esc(STATUS[st])}</div>${cards}</div>`;
const blank = (n) => `<div class="onb-mcard ss-card">${lines(100, 60)}</div>`.repeat(n);
const taskTitle = (st, text = TASK) => `${st ? dot(st) : ''}<b>${KEY}</b><span>${esc(tr(text))}</span>`;
const sideRow = (icon, label, on) => `<div class="onb-vproj${on ? ' on' : ''}">${icon ? `${ic(icon, 11)} ` : ''}${esc(label)}</div>`;

/** The board in the language picked: the words are the board's own, already in it. */
function language(v) {
  return win(`<b>my-app</b>`, `<div class="onb-mboard">${part(col('todo', blank(2)), 150)}${part(col('doing', blank(1)), 350)}${part(col('review', blank(2)), 550)}</div>`,
    { right: `<span class="ss-chip">${ic('globe', 11)} ${esc(v.label || '')}</span>` })
    + caption(tr('The words of the board change; your tasks stay as you wrote them.'), 500);
}

/** The board as it opens: the dashboard, the field of a new task, or the project left last. */
function startScreen(v) {
  const main = {
    dashboard: `<div class="ss-tiles">${[1, 2, 3].map((n) => part(`<b>${[12, 4, 7][n - 1]}</b>${line(70)}`, 100 + n * 120, 'ss-tile')).join('')}</div>${bars(7, 500)}`,
    chaos: part(`<span>${esc(tr(TASK))}</span><span class="onb-caret"></span>`, 200, 'onb-app-box') + part(`<span class="onb-btn onb-btn-main">${esc(tr('Create'))}</span>`, 500, 'onb-btns onb-btns-end'),
    last: `<div class="ss-two">${part(col('todo', blank(3)), 150)}${part(col('doing', blank(1)), 350)}</div>`,
  }[v.value] || '';
  return win('<b>local-kanban</b>', `<div class="ss-app"><div class="onb-vside">${sideRow('plus', tr('New task'), v.value === 'chaos')}${sideRow('chart', tr('Dashboard'), v.value === 'dashboard')}`
    + `${sideRow('', 'my-app', v.value === 'last')}${sideRow('', 'site', false)}</div><div class="ss-main">${main}</div></div>`)
    + caption(tr('This is what you see when the board starts.'), 500);
}

const HEIGHTS = [38, 62, 45, 80, 55, 92, 70, 48, 66, 84, 58, 74];
const bars = (n, d0 = 150) => `<div class="ss-bars">${Array.from({ length: n }, (_, i) => `<i style="--h:${HEIGHTS[i % HEIGHTS.length]}%;--d:${d0 + i * 40}ms"></i>`).join('')}</div>`;
const RANGES = [['week', 'Week', 7], ['month', 'Month', 10], ['half', 'Half a year', 26], ['year', 'Year', 12]];
function dashRange(v) {
  const now = RANGES.find(([id]) => id === v.value) || RANGES[0];
  return win(`${ic('chart', 12)} <b>${esc(tr('Dashboard'))}</b>`,
    `<div class="onb-tabs">${RANGES.map(([id, lab]) => `<span class="${id === now[0] ? 'on' : ''}">${esc(tr(lab))}</span>`).join('')}</div>${bars(now[2])}`)
    + caption(tr('The dashboard opens on this range; it can be switched there too.'), 500);
}

function keepDrawer(v) {
  const panel = `<div class="onb-vd-t">${ic('doc', 11)} ${esc(tr('Task'))}</div>${lines(100, 60, 80)}`;
  return win('<b>my-app</b>', `<div class="ss-two ss-side-r"><div class="ss-two">${col('todo', blank(2))}${col('doing', blank(1))}</div>${shown(v, panel, 'ss-drawer')}</div>`)
    + caption(tr(v.on ? 'The panel stays at the right even with no task picked.' : 'The panel comes when you open a task and leaves after it.'), 300);
}

function templates() {
  const [one, two] = DEFAULT_TEMPLATES;
  const name = (t) => tr(`@${t.name}`);
  const text = tr(one.text).split('\n').filter((s) => s.trim()).slice(0, 4);
  return win(`<b>${esc(tr('Description'))}</b>`, part('@<span class="onb-caret"></span>', 100, 'onb-app-box ss-at')
    + part(`<div class="on">${esc(name(one))}</div>${two ? `<div>${esc(name(two))}</div>` : ''}`, 500, 'ss-menu')
    + part(text.map((s) => `<div>${esc(s)}</div>`).join(''), 1300, 'onb-note'))
    + caption(tr('Type @, pick a name — its text goes in.'), 700);
}

/** Two boards side by side in the colours of the themes (`v.themes` — THEMES of settings.js), the picked one marked. */
function theme(v) {
  const board = (t, d) => `<div class="onb-a ss-th${v.value === t.v || v.value === 'system' ? ' on' : ''}" style="--d:${d}ms;--t-bg:${t.sw[0]};--t-panel:${t.sw[1]};--t-hot:${t.sw[2]}">`
    + '<span class="ss-th-w"><span><i></i><i></i></span><span><i class="ss-th-hot"></i></span><span><i></i></span></span>'
    + `<span class="ss-th-n">${esc(tr(t.label))}</span></div>`;
  const two = (v.themes || []).filter((t) => t.v !== 'system');
  return `<div class="ss-themes">${two.map((t, i) => board(t, 100 + i * 200)).join('')}</div>`
    + caption(tr(v.value === 'system' ? 'The board turns dark and light together with the computer.' : 'The board keeps this theme whatever the computer does.'), 400);
}

const SYMBOLS = ['x7Fq  kR2p   9vLm', '  Qw3s8 aZ  hT4n', 'pL  0dKf2 Wy  cV', ' 6rNb  Xe1g jU5 ', 'mH4  tS9o  Pq7 i', '  zA3v  Lk  8wEf'];
function glyphs(v) {
  return win('<b>local-kanban</b>', shown(v, `<div class="ss-glyphs">${SYMBOLS.map((s, i) => part(esc(s), 80 + i * 90, `ss-g${i % 3}`)).join('')}<span class="ss-ping"></span></div>`, 'ss-tall'))
    + caption(tr(v.on ? 'Symbols drift behind the board; a click on empty space sends a pulse.' : 'The background is plain.'), 400);
}

function compactCards(v) {
  const more = v.on ? '' : `<span class="ss-preview">${lines(100, 70)}</span>`;
  const n = v.on ? 4 : 3;
  const tasks = [OTHERS[0], TASK, OTHERS[1], OTHERS[2]];
  return win('<b>my-app</b>', `<div class="ss-spot${mark(v)}">${tasks.slice(0, n).map((t, i) => part(card(t, { more }), 100 + i * 120)).join('')}</div>`)
    + caption(tr(v.on ? 'Only titles — more cards on the screen.' : 'Each card shows how its description starts.'), 500);
}

function linkLines(v) {
  const chain = v.on ? '' : `<span class="ss-chip ss-chain">${ic('link', 11)} 1</span>`;
  return win('<b>my-app</b>', `<div class="ss-links">${col('todo', card(OTHERS[1], { more: chain }))}${col('doing', card(TASK, { st: 'doing', more: chain }))}`
    + `${v.on ? '<svg class="ss-wire onb-a" style="--d:400ms" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true"><path d="M2 6 C 50 6, 50 34, 98 34" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>' : ''}</div>`)
    + caption(tr(v.on ? 'Linked cards are joined by a line.' : 'A linked card carries a chain with the number of its links.'), 500);
}

/** A card comes to Review (or Done) and the board rings. */
function sound(v, st) {
  const bell = `<span class="ss-bell${v.on ? ' on' : ''}">${ic(v.on ? 'bell' : 'soundOff', 22)}</span>`;
  return win('<b>my-app</b>', `<div class="ss-two">${col('doing', '')}${col(st, part(card(TASK, { st, cls: 'onb-mcard-hot' }), 300, 'ss-in'))}</div>`)
    + `<div class="ss-ring">${bell}<span>${esc(v.on ? (v.label || tr('Sound notifications')) : tr('silence'))}</span></div>`
    + caption(tr(!v.on ? 'Cards move without a sound.' : st === 'done' ? 'This sound plays when a task is done.' : 'This sound plays when Claude hands a task over for your check.'), 700);
}

function notify(v) {
  const banner = `<span class="ss-app-ic">${ic('chart', 14)}</span><span><b>local-kanban</b><small>${KEY} · ${esc(STATUS.review)}</small><small>${esc(tr(TASK))}</small></span>`;
  return `<div class="ss-desk onb-a"><div class="ss-desk-bar"></div>${v.on ? `<div class="ss-banner${mark(v)}">${banner}</div>` : `<div class="ss-banner ss-off"><div class="ss-ghost" aria-hidden="true">${banner}</div>${gone(v)}</div>`}`
    + `<div class="ss-desk-win">${lines(60, 100, 80, 40)}</div></div>`
    + caption(tr(v.on ? 'It comes over any program, even when the board is behind it.' : 'You learn about it only when you look at the board.'), 500);
}

function call(v) {
  const box = `<span class="ss-call-ic">${ic('phone', 22)}</span><b>${esc(tr('Claude is calling'))}</b><small>${KEY} · ${esc(tr(TASK))}</small>`
    + `<span class="onb-btns"><span class="onb-btn onb-btn-main">${esc(tr('Take'))}</span><span class="onb-btn">${esc(tr('Decline the call'))}</span></span>`;
  return win('<b>local-kanban</b>', shown(v, box, 'ss-call'))
    + caption(tr(v.on ? 'Claude says what it has done and hears your answer.' : 'Claude does not call: its questions wait on the card.'), 400);
}

/** The way of a task: with the wait for the word it stops in Ready to ship. */
function gate(v) {
  const steps = [['doing', 'Claude is working'], ...(v.on ? [['ready', 'waits for you to say «ship it»']] : []), ['deploy', 'goes out to people'], ['review', 'ready for your check']];
  return win(taskTitle(), `<div class="ss-way">${steps.map(([st, note], i) => part(
    `${dot(st)}<b>${esc(STATUS[st] || tr('Ready to ship'))}</b><small>${esc(tr(note))}</small>`, 150 + i * 350, `ss-step${st === 'ready' ? ` ss-stop${mark(v)}` : ''}`)).join('')}</div>`)
    + caption(tr(v.on ? 'Nothing goes to people until you say so.' : 'Claude ships a finished task by itself.'), 500);
}

function app() {
  return `<div class="ss-desk ss-desk-app onb-a"><div class="ss-desk-bar"></div><div class="ss-desk-win ss-in" style="--d:500ms"><span class="onb-lights"><i></i><i></i><i></i></span><div class="ss-two">${col('todo', card(OTHERS[0]))}${col('doing', card(TASK, { st: 'doing' }))}</div></div>`
    + `<div class="ss-dock"><i></i><i></i><span class="ss-app-ic ss-hop">${ic('chart', 14)}</span><i></i></div></div>`
    + caption(tr('Its own icon and window — no tabs, no address bar.'), 700);
}

function share(v) {
  const phone = `<span class="ss-ph-h">${ic('wifi', 11)}</span>${v.on ? part(card(OTHERS[0]), 900) + part(card(TASK, { st: 'doing' }), 1100) : `<span class="ss-ph-lock">${ic('lock', 18)}</span>`}`;
  return `<div class="ss-share">${win('<b>local-kanban</b>', card(OTHERS[0]) + card(TASK, { st: 'doing' }))}<div class="${v.on ? 'onb-wire ' : 'ss-cut '}onb-a" style="--d:400ms"></div>${part(phone, 300, 'ss-phone')}</div>`
    + caption(tr(v.on ? 'The same board on a phone of this network — by the QR code.' : 'Closed: the board opens only on this computer.'), 500);
}

function usage(v) {
  return win(`${ic('chart', 12)} <b>${esc(tr('Dashboard'))}</b>`, `<div class="ss-tiles">${[12, 4].map((n) => `<div class="ss-tile"><b>${n}</b>${line(60)}</div>`).join('')}</div>`
    + shown(v, `<span class="ss-spot-h">${esc(tr('Claude usage'))}</span><span class="ss-big">84k <small>${esc(tr('tokens'))} · ≈ $1.20</small></span>${bars(12, 200)}`))
    + caption(tr(v.on ? 'What Claude has spent — on the dashboard and in the ⋯ menu of a card.' : 'The board says nothing about what Claude spends.'), 400);
}

function limits(v) {
  const bar = (n, w) => `<span class="ss-lim"><span>${n}</span><i><b style="width:${w}%"></b></i><span>${w}%</span></span>`;
  return win('<b>local-kanban</b>', `<div class="ss-app"><div class="onb-vside">${sideRow('grid', tr('All projects'))}${sideRow('', 'my-app', true)}${sideRow('', 'site')}${shown(v, bar('5h', 41) + bar('7d', 12), 'ss-low')}</div>`
    + `<div class="ss-main">${col('doing', card(TASK, { st: 'doing' }))}</div></div>`)
    + caption(tr(v.on ? 'How much of the subscription is spent is always in sight.' : 'The sidebar ends with your projects.'), 400);
}

function editor(v) {
  const btn = v.on ? part(`<span class="onb-btn onb-press">${ic('code', 11)} ${esc(v.label)}</span>`, 300, 'onb-btns') : '';
  return win(taskTitle('doing'), `${lines(100, 70)}${btn}`)
    + (v.on ? win(`<b>${esc(v.label)}</b> — my-app`, `<div class="ss-code"><span>${['src', 'auth', 'refresh.ts'].map((s, i) => `<i style="--in:${i}">${s}</i>`).join('')}</span><span>${lines(80, 55, 90, 40)}</span></div>`, { d: 1300 }) : '')
    + caption(tr(v.on ? 'One click on a card opens the folder of its task.' : 'The card has no such button.'), 500);
}

const launch = (v) => sceneWay(v.way, v.prompt || '', tr(v.note || ''), v.view);

/** What Claude inside the board does by itself, asks about or leaves alone in each mode of permissions. */
const RIGHTS = [['Board commands (kb)', { auto: 'ok', acceptEdits: 'ok', manual: 'ok', plan: 'ok' }],
  ['Edit a file', { auto: 'ok', acceptEdits: 'ok', manual: 'ask', plan: 'no' }],
  ['Run the tests', { auto: 'ok', acceptEdits: 'ask', manual: 'ask', plan: 'no' }],
  ['Something risky', { auto: 'stop', acceptEdits: 'ask', manual: 'ask', plan: 'no' }]];
const RIGHT_WORD = { ok: 'does it', ask: 'asks you', stop: 'is held back', no: 'only plans it' };
function permission(v) {
  return win(`${ic('bot', 12)} <b>Claude</b>`, RIGHTS.map(([what, by], i) => {
    const r = by[v.value] || 'ask';
    return part(`<span class="ss-right-i ss-r-${r}">${r === 'ok' ? ic('check', 12) : r === 'ask' ? '?' : r === 'stop' ? '!' : '–'}</span><span>${esc(tr(what))}</span><small>${esc(tr(RIGHT_WORD[r]))}</small>`, 150 + i * 220, 'ss-right');
  }).join('')) + caption(tr('The fewer questions, the less you wait — and the more you trust it.'), 600);
}

function mind(v) {
  const chip = (label, i) => part(`<small>${esc(tr(i ? 'effort' : 'model'))}</small><b>${esc(label)}</b>`, 200 + i * 250, 'ss-mind');
  const steps = v.levels || 5;
  return win(taskTitle(v.check ? 'review' : 'doing', v.check ? 'Check of Review' : TASK), `<div class="ss-two">${chip(v.model, 0)}${chip(v.effort, 1)}</div>`
    + `<div class="ss-meter${v.level < 0 ? ' ss-meter-own' : ''}">${Array.from({ length: steps }, (_, i) => `<i class="${i <= v.level ? 'on' : ''}" style="--h:${30 + (i * 70) / (steps - 1)}%;--d:${400 + i * 110}ms"></i>`).join('')}</div>`)
    + caption(tr(v.level < 0 ? 'The board leaves it to the settings of Claude Code.' : 'The harder it thinks, the slower and dearer it is — and the fewer mistakes.'), 700);
}

function profiles() {
  return win(`${ic('layers', 12)} <b>${esc(tr('Launch profile'))}</b>`, [['Model', 'bot'], ['MCP servers', 'link'], ['Plugins', 'layers'], ['Environment', 'terminal']]
    .map(([t, i], n) => part(`${ic(i, 12)}<span>${esc(tr(t))}</span>${line(60 - n * 10)}`, 150 + n * 200, 'ss-right')).join(''))
    + caption(tr('One name for a set: give it to a project, and its tasks start with it.'), 700);
}

function automations(v) {
  const step = (icon, text, d, cls = '') => part(`<span class="ss-right-i">${ic(icon, 12)}</span><span>${esc(tr(text))}</span>`, d, `ss-right${cls}`);
  return win('<b>my-app</b>', step('check', 'Claude has finished the last task', 150) + step(v.on ? 'bolt' : 'person', v.on ? 'A check starts by itself' : 'You start the check when you are here', 650, v.on ? ` ss-stop${mark(v)}` : '')
    + step('eye', 'You see what it found in Review', 1150))
    + caption(tr(v.on ? 'By the time you come back the work is checked.' : 'Nothing starts by itself.'), 700);
}

function health(v) {
  const size = (n, w, over) => `<span class="ss-lim"><span>${n}</span><i><b class="${over ? 'ss-over' : ''}" style="width:${w}%"></b></i></span>`;
  return win('<b>local-kanban</b>', `<div class="ss-app"><div class="onb-vside">${sideRow('chart', tr('Dashboard'))}${shown(v, sideRow('pulse', tr('Health'), true), 'ss-thin')}${sideRow('', 'my-app')}</div>`
    + `<div class="ss-main"><span class="ss-spot-h">CLAUDE.md</span>${part(size('my-app', 34), 200)}${part(size('site', 88, true), 400)}${part(size('bot', 52), 600)}</div></div>`)
    + caption(tr('Instructions past the norm are read worse by Claude — here you see which.'), 500);
}

function backups() {
  const row = (d, i) => part(`${ic('download', 12)}<span>kanban-${d}.db</span>`, 150 + i * 300, 'ss-right');
  return win(`<b>${esc(tr('Backups'))}</b>`, ['03', '02', '01'].map((d, i) => row(`2026-01-${d}`, i)).join(''))
    + caption(tr('One copy a day. To look into it, upload it — it opens as a second board, and this one stays as it is.'), 700);
}

const SCENES = {
  lang: language, startScreen, dashRange, keepDrawer, templates,
  theme, glyphs, compactCards, linkLines,
  soundReview: (v) => sound(v, 'review'), soundDone: (v) => sound(v, 'done'), notify, call,
  gate, app, share,
  usage, limits, chatView: (v) => sceneWatch({ view: v.view }), editor, launch, permission, mind, profiles, automations,
  scan: (v) => sceneScan(v.lines),
  health, sync: (v) => sceneSync(v.repo), backups,
};
export const SCENE_IDS = Object.keys(SCENES);

/** The picture of a setting, '' for an id there is none for. */
export function settingScene(id, v = {}) {
  return Object.hasOwn(SCENES, id) ? SCENES[id](v) : '';
}
