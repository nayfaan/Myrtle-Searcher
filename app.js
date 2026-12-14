const API = 'https://api.myrtle.moe/api';
const CDN = 'https://assets.eltik.net/myrtle/en';

const RARITY = { 6: '#d96a1e', 5: '#d4b840', 4: '#9e87c7', 3: '#62a2bd', 2: '#57ab72', 1: '#aaaaaa' };
const PROF = {
  PIONEER: 'Vanguard', WARRIOR: 'Guard', TANK: 'Defender', SNIPER: 'Sniper',
  CASTER: 'Caster', MEDIC: 'Medic', SUPPORT: 'Supporter', SPECIAL: 'Specialist',
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const norm = (s) => String(s ?? '').toLowerCase().normalize('NFD')
  .replace(/[̀-ͯ]/g, '').replace(/[’'`\-·.,()]/g, '');

const COPY_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';

function sinceText(ts) {
  if (!ts) return 'unknown';
  const s = Date.now() / 1000 - ts;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  const d = Math.round(s / 86400);
  if (d < 30) return `${d}d ago`;
  if (d < 365) return `${Math.round(d / 30)}mo ago`;
  return `${(d / 365).toFixed(1)}y ago`;
}

function avatarPath(id) {
  if (!id) return '';
  if (id.includes('@')) return encodeURIComponent(id.replaceAll('@', '_'));
  const t = id.endsWith('#1') ? id.slice(0, -2) : id.replace(/#(\d+\+?)$/, '_$1');
  return encodeURIComponent(t);
}
const avatarUrl = (id) => `${API}/avatar/${avatarPath(id)}`;
const userAvatar = (u) => avatarUrl(u.secretary_skin_id || u.secretary || u.avatar_id || 'avatar_special_05');

const storedTheme = localStorage.getItem('ms-theme');
const prefersLight = window.matchMedia?.('(prefers-color-scheme: light)').matches;
document.documentElement.dataset.theme = storedTheme || (prefersLight ? 'light' : 'dark');
$('theme').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('ms-theme', next);
});

const CONCURRENCY = 3;
const BULK_MAX = 100;

let pausedUntil = 0;
let bulkOk = true;
let bulkGap = 0;
let bulkNextAt = 0;

const rateLimitedFor = () => Math.max(0, pausedUntil - Date.now());

async function waitOutRateLimit() {
  while (rateLimitedFor() > 0) {
    if (S.abort) throw new Error('stopped');
    await new Promise((r) => setTimeout(r, Math.min(rateLimitedFor(), 500)));
  }
}

async function takeBulkSlot() {
  for (;;) {
    await waitOutRateLimit();
    if (!bulkGap) return;
    const wait = bulkNextAt - Date.now();
    if (wait <= 0) { bulkNextAt = Date.now() + bulkGap; return; }
    if (S.abort) throw new Error('stopped');
    await new Promise((r) => setTimeout(r, Math.min(wait, 250)));
  }
}

async function fetchBuilds(uids, operatorId) {
  const out = new Map();
  if (!uids.length) return out;
  for (let attempt = 0; attempt < 4; attempt++) {
    await takeBulkSlot();
    if (S.abort) throw new Error('stopped');
    const url = `${API}/roster/${encodeURIComponent(operatorId)}/bulk` +
      `?uids=${uids.map(encodeURIComponent).join(',')}`;
    const res = await fetch(url);
    if (res.status === 429) {
      const secs = Number(res.headers.get('retry-after')) || 60;
      pausedUntil = Math.max(pausedUntil, Date.now() + secs * 1000);
      bulkGap = 3000;
      continue;
    }
    if (res.status === 404 || res.status === 405) { bulkOk = false; return null; }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    for (const entry of await res.json()) out.set(entry.uid, entry);
    for (const uid of uids) if (!out.has(uid)) out.set(uid, null);
    return out;
  }
  throw new Error('rate limited');
}

async function fetchBuild(uid, operatorId) {
  for (let attempt = 0; attempt < 4; attempt++) {
    await waitOutRateLimit();
    const url = `${API}/roster/${encodeURIComponent(operatorId)}?uid=${encodeURIComponent(uid)}`;
    const res = await fetch(url);
    if (res.status === 429) {
      const secs = Number(res.headers.get('retry-after')) || 60;
      pausedUntil = Math.max(pausedUntil, Date.now() + secs * 1000);
      continue;
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }
  throw new Error('rate limited');
}

const S = {
  ops: [], byId: new Map(), opId: '', detail: null,
  elite: 0, level: 1, potential: 0,
  skillIndex: -1, skillMin: 7, moduleId: '', moduleMin: 3, modLetter: new Map(),
  running: false, abort: false, runId: 0,
};

const RENDER_CAP = 300;
const store = new Map();

buildElite(null);
buildPot();
refreshActive();
loadOperators();

async function loadOperators() {
  try {
    const res = await fetch(`${API}/operators/index`);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const all = await res.json();
    S.ops = all.filter((o) => !o.isNotObtainable)
      .sort((a, b) => b.rarity - a.rarity || a.name.localeCompare(b.name));
    for (const o of S.ops) S.byId.set(o.id, o);
    $('opSearch').disabled = false;
    $('opSearch').placeholder = 'Add an operator…';
  } catch (err) {
    $('opSearch').placeholder = 'Could not load operators';
    setState(`Could not load the operator list: ${err.message}`, true);
  }
}

const pop = $('pop');
let matches = [], activeIdx = 0;

function renderPop(term) {
  const t = norm(term.trim());
  matches = (!t ? S.ops : S.ops.filter((o) =>
    norm(o.name).includes(t) ||
    norm(o.appellation).includes(t) ||
    norm(o.subProfessionName).includes(t) ||
    norm(PROF[o.profession] || o.professionName).includes(t))).slice(0, 60);
  activeIdx = 0;
  pop.innerHTML = matches.length
    ? matches.map((o, i) => `<button class="opt${i === 0 ? ' active' : ''}" type="button" data-i="${i}">
        <img loading="lazy" src="${avatarUrl(o.id)}" alt="">
        <span class="col">
          <span class="nm" style="color:${RARITY[o.rarity] || 'inherit'}">${esc(o.name)}</span>
          <span class="sub">${'★'.repeat(o.rarity)} · ${esc(PROF[o.profession] || o.professionName || '')}</span>
        </span></button>`).join('')
    : '<div class="empty">No operator matches that.</div>';
}
$('opSearch').addEventListener('input', (e) => { renderPop(e.target.value); pop.hidden = false; });
$('opSearch').addEventListener('focus', (e) => { renderPop(e.target.value); pop.hidden = false; });
$('opSearch').addEventListener('keydown', (e) => {
  if (pop.hidden) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    activeIdx = Math.max(0, Math.min(matches.length - 1, activeIdx + (e.key === 'ArrowDown' ? 1 : -1)));
    [...pop.children].forEach((c, i) => c.classList?.toggle('active', i === activeIdx));
    pop.children[activeIdx]?.scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter') { e.preventDefault(); if (matches[activeIdx]) pick(matches[activeIdx].id); }
  else if (e.key === 'Escape') { pop.hidden = true; }
});
pop.addEventListener('click', (e) => {
  const b = e.target.closest('.opt');
  if (b) pick(matches[+b.dataset.i].id);
});
document.addEventListener('click', (e) => { if (!$('combo').contains(e.target)) pop.hidden = true; });

async function pick(id) {
  S.opId = id;
  const o = S.byId.get(id);
  $('cards').innerHTML = '';
  setCount('');
  setState('');
  setStatus(store.has(id) ? 'Cached from earlier — adjust filters freely.' : 'Set your minimums, then search.');
  pop.hidden = true;
  $('comboField').hidden = true;
  $('chosen').hidden = false;
  $('chosenImg').src = avatarUrl(id);
  $('chosenName').textContent = o.name;
  $('chosenName').style.color = RARITY[o.rarity] || '';
  $('chosenSub').textContent =
    `${'★'.repeat(o.rarity)} · ${PROF[o.profession] || o.professionName || ''} · ${o.subProfessionName || ''}`;
  $('go').disabled = false;

  buildElite(o);
  S.detail = null;
  $('skill').innerHTML = '<option value="-1">Loading…</option>';
  $('mod').innerHTML = '<option value="">Loading…</option>';
  try {
    const d = await (await fetch(`${API}/operators/${encodeURIComponent(id)}`)).json();
    if (S.opId !== id) return;
    S.detail = d;
    buildSkills(o, d);
    buildModules(o, d);
  } catch {
    buildSkills(o, null);
    buildModules(o, null);
  }
  refreshActive();
}
$('chosenClear').addEventListener('click', () => {
  S.opId = ''; S.detail = null;
  $('chosen').hidden = true; $('comboField').hidden = false;
  $('opSearch').value = ''; $('go').disabled = true;
  $('cards').innerHTML = '';
  setCount('');
  setState('');
  setStatus('Pick an operator and set the minimum build you want.');
  setCacheInfo(null);
  buildElite(null); resetSkillMod(); refreshActive();
});

function buildElite(op) {
  const max = op ? Math.max(0, (op.phaseMaxLevels?.length ?? 3) - 1) : 2;
  const seg = $('elite');
  if (S.elite > max) S.elite = max;
  seg.innerHTML = Array.from({ length: max + 1 }, (_, e) =>
    `<button type="button" data-e="${e}" aria-pressed="${S.elite === e}">
      <img src="${CDN}/textures/arts/elite_hub/elite_${e}.png" alt="" onerror="this.remove()">E${e}</button>`).join('');
  seg.onclick = (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    S.elite = +b.dataset.e;
    [...seg.children].forEach((c) => c.setAttribute('aria-pressed', String(+c.dataset.e === S.elite)));
    syncLevel();
    refreshActive();
  };
  syncLevel();
}

function levelMax() {
  return S.byId.get(S.opId)?.phaseMaxLevels?.[S.elite] ?? 90;
}

function syncLevel() {
  const num = $('levelNum');
  const on = !!S.byId.get(S.opId);
  num.disabled = !on;
  const max = levelMax();
  num.max = max;
  S.level = Math.max(1, Math.min(max, S.level));
  num.value = S.level;
  $('levelHint').textContent = on ? `Max ${max} at E${S.elite}. E2 Lv1 > E1 Lv90.` : 'E2 Lv1 > E1 Lv90.';
}

$('levelNum').addEventListener('input', (ev) => {
  const max = levelMax();
  if (ev.target.value === '') { S.level = 1; refreshActive(); return; }
  let v = Math.floor(Number(ev.target.value));
  if (!Number.isFinite(v) || v < 1) v = 1;
  if (v > max) { v = max; ev.target.value = String(max); }
  S.level = v;
  refreshActive();
});
$('levelNum').addEventListener('blur', () => { $('levelNum').value = S.level; });

function buildPot() {
  const seg = $('pot');
  seg.innerHTML = Array.from({ length: 6 }, (_, p) =>
    `<button type="button" data-p="${p}" aria-pressed="${S.potential === p}">
      <img src="${CDN}/textures/arts/potential_hub/potential_${p}.png" alt="" onerror="this.remove()">P${p + 1}</button>`).join('');
  seg.onclick = (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    S.potential = +b.dataset.p;
    [...seg.children].forEach((c) => c.setAttribute('aria-pressed', String(+c.dataset.p === S.potential)));
    refreshActive();
  };
}

const skillName = (d, i) =>
  d?.skills?.[i]?.static?.Levels?.[0]?.name || d?.skills?.[i]?.skillId || `Skill ${i + 1}`;

const pressAll = (seg, attr, value) =>
  [...seg.querySelectorAll('button')].forEach((c) => c.setAttribute('aria-pressed', String(c.dataset[attr] === value)));

function buildSkills(op, d) {
  const n = op?.skillCount ?? d?.skills?.length ?? 0;
  const seg = $('skill');
  S.skillIndex = -1;
  seg.innerHTML = n
    ? Array.from({ length: n }, (_, i) => {
      const img = d?.skills?.[i]?.static?.Image;
      return `<button type="button" data-s="${i}" aria-pressed="false" title="${esc(skillName(d, i))}">
        ${img ? `<img src="${CDN}${img}" alt="" onerror="this.remove()">` : ''}S${i + 1}</button>`;
    }).join('')
    : '<span class="hint">None.</span>';
  $('skillMin').innerHTML = Array.from({ length: 10 }, (_, i) => i + 1)
    .map((v) => `<option value="${v}"${v === 7 ? ' selected' : ''}>${v <= 7 ? `Lv ${v}+` : v === 10 ? 'M3' : `M${v - 7}+`}</option>`).join('');
  S.skillMin = 7;
  $('skillMin').disabled = true;
  seg.onclick = (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    const i = +b.dataset.s;
    S.skillIndex = S.skillIndex === i ? -1 : i;
    pressAll(seg, 's', S.skillIndex < 0 ? null : String(S.skillIndex));
    $('skillMin').disabled = S.skillIndex < 0;
    refreshActive();
  };
}
$('skillMin').addEventListener('change', (ev) => { S.skillMin = +ev.target.value; refreshActive(); });

function buildModules(op, d) {
  const detail = new Map((d?.modules || []).map((m) => [m.uniEquipId, m]));
  S.modLetter = new Map((op?.modules || []).map((m) => [m.uniEquipId, m.typeName2 || '']));
  const mods = (op?.modules || []).filter((m) => (m.rankCount ?? 0) > 0);
  const seg = $('mod');
  S.moduleId = '';
  seg.innerHTML = mods.length
    ? mods.map((m) => {
      const dm = detail.get(m.uniEquipId);
      const tag = [m.typeName1, m.typeName2].filter(Boolean).join('-');
      return `<button type="button" data-m="${esc(m.uniEquipId)}" aria-pressed="false" title="${esc(dm?.uniEquipName || tag)}">
        ${dm?.image ? `<img src="${CDN}${dm.image}" alt="" onerror="this.remove()">` : ''}${esc(tag)}</button>`;
    }).join('')
    : '<span class="hint">None.</span>';
  $('modMin').innerHTML = [1, 2, 3]
    .map((v) => `<option value="${v}"${v === 3 ? ' selected' : ''}>${v === 3 ? 'Lv 3' : `Lv ${v}+`}</option>`).join('');
  S.moduleMin = 3;
  $('modMin').disabled = true;
  seg.onclick = (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    const id = b.dataset.m;
    S.moduleId = S.moduleId === id ? '' : id;
    pressAll(seg, 'm', S.moduleId || null);
    $('modMin').disabled = !S.moduleId;
    refreshActive();
  };
}
$('modMin').addEventListener('change', (ev) => { S.moduleMin = +ev.target.value; refreshActive(); });

function resetSkillMod() {
  $('skill').innerHTML = '';
  $('mod').innerHTML = '';
  $('skillMin').disabled = true;
  $('modMin').disabled = true;
  S.skillIndex = -1;
  S.moduleId = '';
}

$('clear').addEventListener('click', () => {
  S.elite = 0; S.level = 1; S.potential = 0; S.skillIndex = -1; S.moduleId = '';
  $('supportOnly').dataset.on = '0';
  $('supportOnly').setAttribute('aria-pressed', 'false');
  buildElite(S.byId.get(S.opId) || null);
  buildPot();
  pressAll($('skill'), 's', null);
  pressAll($('mod'), 'm', null);
  $('skillMin').disabled = true;
  $('modMin').disabled = true;
  $('q').value = '';
  refreshActive();
});

$('supportOnly').addEventListener('click', () => {
  const b = $('supportOnly');
  const on = b.dataset.on !== '1';
  b.dataset.on = on ? '1' : '0';
  b.setAttribute('aria-pressed', String(on));
  refreshActive();
  if (S.opId && store.has(S.opId) && !S.running) run(false);
});

$('server').addEventListener('change', () => refreshActive());
$('sort').addEventListener('change', () => refreshActive());

$('dir').addEventListener('click', () => {
  const b = $('dir');
  b.dataset.dir = b.dataset.dir === 'desc' ? 'asc' : 'desc';
  $('dirLabel').textContent = b.dataset.dir === 'desc' ? 'High to low' : 'Low to high';
});

function activeReqs() {
  const r = [];
  if (S.elite > 0 || S.level > 1) r.push(S.level > 1 ? `E${S.elite} Lv${S.level}+` : `E${S.elite}+`);
  if (S.potential > 0) r.push(`P${S.potential + 1}+`);
  if (S.skillIndex >= 0) {
    r.push(`S${S.skillIndex + 1} ${S.skillMin <= 7 ? `Lv${S.skillMin}+` : S.skillMin === 10 ? 'M3' : `M${S.skillMin - 7}+`}`);
  }
  if (S.moduleId) r.push(`Mod ${S.moduleMin === 3 ? 'Lv3' : `Lv${S.moduleMin}+`}`);
  if (supportOnly()) r.push('on support');
  return r;
}
function refreshActive() {
  const r = activeReqs();
  $('active').textContent = r.length ? r.join(' · ') : 'none active';
  if (!S.running && S.opId) applyFilter();
}

const effSkill = (rec, i) => {
  const m = (rec.masteries || []).find((x) => x.index === i)?.mastery ?? 0;
  return m > 0 ? 7 + m : (rec.skill_level ?? 1);
};
const modLevel = (rec, id) => (rec.modules || []).find((m) => m.id === id)?.level ?? 0;

function passes(rec) {
  if (!rec) return false;
  if (S.elite !== null) {
    const e = rec.elite ?? 0;
    if (e < S.elite) return false;

    if (e === S.elite && (rec.level ?? 1) < S.level) return false;
  }
  if (S.potential !== null && (rec.potential ?? 0) < S.potential) return false;
  if (S.skillIndex >= 0 && effSkill(rec, S.skillIndex) < S.skillMin) return false;
  if (S.moduleId && modLevel(rec, S.moduleId) < S.moduleMin) return false;
  return true;
}
function strength(rec) {
  if (!rec) return -1;
  const mast = Math.max(0, ...(rec.masteries || []).map((m) => m.mastery), 0);
  const mods = Math.max(0, ...(rec.modules || []).map((m) => m.level), 0);
  return (rec.elite ?? 0) * 1e8 + (rec.level ?? 0) * 1e5 + (rec.potential ?? 0) * 1e4
    + (rec.skill_level ?? 0) * 1e3 + mast * 100 + mods * 10;
}

const setStatus = (t) => { $('status').textContent = t; };
const setCount = (html) => { $('count').innerHTML = html; };
const setState = (t, err) => {
  const el = $('state');
  el.textContent = t || '';
  el.className = 'state' + (err ? ' err' : '');
};
function setCacheInfo(e) {
  const el = $('cacheInfo');
  if (!e || !e.builds.size) { el.textContent = ''; $('rescan').hidden = true; return; }
  el.textContent = `${e.builds.size.toLocaleString()} builds held for this session · filters apply locally`;
  $('rescan').hidden = false;
}

const SERVER_SORTS = new Set(['score', 'operators', 'joined', 'enemies', 'potentials', 'masteries', 'modules', 'skins']);
function serverSort() {
  return SERVER_SORTS.has($('sort').value) ? $('sort').value : 'score';
}
function clientOrder() {
  return SERVER_SORTS.has($('sort').value) ? 'rank' : $('sort').value;
}

function supportOnly() {
  return $('supportOnly').dataset.on === '1';
}
const orderKeyNow = () => `${serverSort()}|${$('dir').dataset.dir}|${$('q').value.trim()}|${supportOnly() ? 'sup' : ''}`;

function entryFor(opId) {
  let e = store.get(opId);
  if (!e) {
    e = { users: new Map(), builds: new Map(), order: [], orderKey: '', total: 0 };
    store.set(opId, e);
  }
  return e;
}

function applyFilter() {
  const opId = S.opId;
  const e = opId ? store.get(opId) : null;
  setCacheInfo(e);
  if (!e || !e.order.length) return false;
  const op = S.byId.get(opId);

  const srv = $('server').value;
  const matches = [];
  let scanned = 0;
  for (const uid of e.order) {
    if (!e.builds.has(uid)) continue;
    const user = e.users.get(uid);
    if (srv && user?.server !== srv) continue;
    scanned++;
    const rec = e.builds.get(uid);
    if (rec && passes(rec)) matches.push({ user, rec });
  }
  const ord = clientOrder();
  if (ord === 'build') matches.sort((a, b) => strength(b.rec) - strength(a.rec));
  else if (ord === 'seen') matches.sort((a, b) => (b.user?.last_online_ts || 0) - (a.user?.last_online_ts || 0));

  $('cards').innerHTML = matches.slice(0, RENDER_CAP).map((f) => cardHTML(f.user, f.rec, op)).join('');
  setCount(`<b>${matches.length.toLocaleString()}</b> matched / ${scanned.toLocaleString()} scanned`);
  const reqs = activeReqs().filter((x) => x !== 'on support');
  const noun = supportOnly() ? 'support users' : 'owners';
  setStatus(`${matches.length.toLocaleString()} of ${scanned.toLocaleString()} ${noun} ` +
    (reqs.length ? `meet ${reqs.join(' · ')}` : 'checked') +
    (e.total > scanned ? ` — ${(e.total - scanned).toLocaleString()} more not scanned` : ''));
  setState(
    matches.length > RENDER_CAP
      ? `Showing the first ${RENDER_CAP} of ${matches.length.toLocaleString()} matches.`
      : matches.length ? '' : 'Nobody in the scanned range has that operator built to those minimums.');
  return true;
}

function etaText(ms) {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `~${s}s left`;
  const m = Math.floor(s / 60);
  return s % 60 < 5 ? `~${m}m left` : `~${m}m ${s % 60}s left`;
}

async function collectOwners(e, opId, cap, my, quiet) {
  const key = orderKeyNow();
  if (key !== e.orderKey) { e.order = []; e.orderKey = key; }
  if (e.order.length >= cap) return;
  if (e.total && e.order.length >= e.total) return;

  let offset = e.order.length;
  while (e.order.length < cap) {
    if (S.abort || my !== S.runId) break;
    const qs = new URLSearchParams({
      has: opId, limit: '100', offset: String(offset),
      sort: serverSort(), dir: $('dir').dataset.dir,
    });
    const q = $('q').value.trim();
    if (q) qs.set('q', q);
    if (supportOnly()) qs.set('support', opId);
    const res = await fetch(`${API}/search?${qs}`);
    if (!res.ok) throw new Error('player search failed (HTTP ' + res.status + ')');
    const data = await res.json();
    e.total = data.total ?? 0;
    const batch = data.entries || [];
    if (!batch.length) break;
    for (const u of batch) {
      if (!e.users.has(u.uid)) e.users.set(u.uid, u);
      e.order.push(u.uid);
    }
    offset += batch.length;
    if (!quiet) setStatus(`Collecting owners… ${e.order.length.toLocaleString()} of ${e.total.toLocaleString()}`);
    if (offset >= e.total) break;
  }
}

async function scanAll(e, opId, cap, my) {
  $('prog').hidden = false;
  $('progFill').style.width = '0%';

  let ownersDone = false;
  const owners = collectOwners(e, opId, cap, my, true).then(() => { ownersDone = true; });

  const target = () => (cap === Infinity ? (e.total || 0) : Math.min(cap, e.total || cap));
  const available = () => (cap === Infinity ? e.order.length : Math.min(cap, e.order.length));

  let cursor = 0, fetched = 0;
  const started = performance.now();

  const tick = () => {
    const total = target();
    if (total) $('progFill').style.width = (Math.min(cursor / total, 1) * 100).toFixed(1) + '%';
    applyFilter();
    const paused = rateLimitedFor();
    if (paused > 0) {
      setStatus(`Rate limited by myrtle.moe — resuming in ${Math.ceil(paused / 1000)}s · ` +
        `${cursor.toLocaleString()}${total ? ' of ' + total.toLocaleString() : ''} read`);
      return;
    }
    let left = '';
    if (fetched >= 24 && total && cursor < total) {
      left = ' · ' + etaText((performance.now() - started) / fetched * (total - cursor));
    }
    setStatus(`Reading builds… ${cursor.toLocaleString()}${total ? ' of ' + total.toLocaleString() : ''}${left}`);
  };

  let lastTick = 0;
  const tickSoon = () => {
    const t = performance.now();
    if (t - lastTick < 200) return;
    lastTick = t;
    tick();
  };

  const readOneByOne = async (uids) => {
    for (const uid of uids) {
      if (S.abort || my !== S.runId) return;
      try { e.builds.set(uid, await fetchBuild(uid, opId)); }
      catch { /* transient: leave unset so a later run retries it */ }
      fetched++;
      if (fetched % 8 === 0) tickSoon();
    }
  };

  const worker = async () => {
    for (;;) {
      if (S.abort || my !== S.runId) return;
      const batch = [];
      while (batch.length < BULK_MAX && cursor < available()) {
        const uid = e.order[cursor++];
        if (!e.builds.has(uid)) batch.push(uid);
      }
      if (!batch.length) {
        if (cursor < available()) continue;
        if (ownersDone) return;
        await new Promise((r) => setTimeout(r, 100));
        continue;
      }
      let done = false;
      if (bulkOk) {
        try {
          const got = await fetchBuilds(batch, opId);
          if (got) {
            for (const [uid, rec] of got) e.builds.set(uid, rec);
            fetched += batch.length;
            done = true;
          }
        } catch (err) {
          if (String(err && err.message) === 'stopped') return;
        }
      }
      if (!done) await readOneByOne(batch);
      if (S.abort || my !== S.runId) return;
      tickSoon();
    }
  };

  const ticker = setInterval(tick, 1000);
  try { await Promise.all([owners, ...Array.from({ length: CONCURRENCY }, worker)]); }
  finally { clearInterval(ticker); }
  tick();
}

$('stop').addEventListener('click', () => { S.abort = true; });
$('go').addEventListener('click', () => run(false));
$('rescan').addEventListener('click', () => run(true));
$('q').addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !$('go').disabled) run(false); });

async function run(fresh) {
  if (S.running || !S.opId) return;
  const my = ++S.runId;
  S.running = true;
  S.abort = false;
  $('go').disabled = true;
  $('stop').hidden = false;
  setState('');

  const opId = S.opId;
  if (fresh) store.delete(opId);
  const e = entryFor(opId);
  const cap = +$('cap').value || Infinity;

  try {
    await scanAll(e, opId, cap, my);
    if (my !== S.runId) return;

    if (!e.order.length) {
      setStatus('No public profile owns that operator.');
      setCount('');
      return;
    }
    applyFilter();
    if (S.abort) setStatus('Stopped. ' + $('status').textContent);
  } catch (err) {
    setState(`Search failed: ${err.message}`, true);
    setStatus('Search failed.');
  } finally {
    if (my === S.runId) {
      S.running = false;
      $('go').disabled = false;
      $('stop').hidden = true;
      $('prog').hidden = true;
      setCacheInfo(store.get(S.opId));
    }
  }
}

function cardHTML(u, rec, op) {
  const handle = `${u.nickname || '—'}${u.nick_number ? '#' + u.nick_number : ''}`;
  const href = `https://myrtle.moe/user/${encodeURIComponent(u.uid)}?tab=roster`;
  const head = `
    <img class="av" loading="lazy" src="${userAvatar(u)}" alt="" onerror="this.style.visibility='hidden'">
    <span class="body">
      <span class="row1">
        <a class="nick" href="${href}" target="_blank" rel="noopener">${esc(handle)}</a>
        <span class="grade">${esc(u.grade || '')}</span>
        <span class="srv">${esc(u.server || '')}</span>
        <button class="copy" type="button" data-copy="${esc(handle)}" title="Copy ${esc(handle)}" aria-label="Copy ${esc(handle)}">${COPY_ICON}</button>
      </span>
      <span class="seen">Online ${sinceText(u.last_online_ts)}</span>`;

  if (!rec) return `<div class="card">${head}</span></div>`;

  const sel = S.skillIndex;
  const skillPips = sel >= 0
    ? [{ i: sel, v: effSkill(rec, sel), hl: true }]
    : (rec.masteries || []).filter((m) => m.mastery > 0).sort((a, b) => a.index - b.index)
      .map((m) => ({ i: m.index, v: 7 + m.mastery, hl: false }));
  const modTag = (id) => `mod${S.modLetter.get(id) ? '-' + S.modLetter.get(id) : ''}`;
  const modPips = S.moduleId
    ? [{ tag: modTag(S.moduleId), lv: modLevel(rec, S.moduleId), hl: true }]
    : (rec.modules || []).filter((m) => m.level > 0).map((m) => ({ tag: modTag(m.id), lv: m.level, hl: false }));
  const eliteHl = (S.elite > 0 || S.level > 1) ? ' hl' : '';

  return `<div class="card">${head}
      <span class="build">
        <img class="opav" loading="lazy" src="${avatarUrl(rec.skin_id || op.id)}" alt="" onerror="this.src='${avatarUrl(op.id)}'">
        <span class="pip${eliteHl}"><img src="${CDN}/textures/arts/elite_hub/elite_${rec.elite ?? 0}.png" alt="" onerror="this.remove()">E${rec.elite ?? 0}</span>
        <span class="pip${eliteHl}"><span class="lbl">lv</span>${rec.level ?? '—'}</span>
        <span class="pip${S.potential > 0 ? ' hl' : ''}"><img src="${CDN}/textures/arts/potential_hub/potential_${rec.potential ?? 0}.png" alt="" onerror="this.remove()">P${(rec.potential ?? 0) + 1}</span>
        ${skillPips.map((s) => `<span class="pip${s.hl ? ' hl' : ''}"><span class="lbl">s${s.i + 1}</span>${s.v <= 7 ? 'Lv' + s.v : 'M' + (s.v - 7)}</span>`).join('')}
        ${modPips.map((m) => `<span class="pip${m.hl ? ' hl' : ''}"><span class="lbl">${m.tag}</span>${m.lv || 0}</span>`).join('')}
      </span>
    </span></div>`;
}

$('cards').addEventListener('click', async (ev) => {
  const b = ev.target.closest('.copy');
  if (!b) return;
  ev.preventDefault();
  ev.stopPropagation();
  if (await copyText(b.dataset.copy)) {
    b.classList.add('done');
    setTimeout(() => b.classList.remove('done'), 1200);
  }
});

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* fall through */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}
