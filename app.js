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

const CONCURRENCY = 5;

let pausedUntil = 0;

const rateLimitedFor = () => Math.max(0, pausedUntil - Date.now());

async function waitOutRateLimit() {
  while (rateLimitedFor() > 0) {
    if (S.abort) throw new Error('stopped');
    await new Promise((r) => setTimeout(r, Math.min(rateLimitedFor(), 500)));
  }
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
  elite: null, level: 1, potential: null,
  skillIndex: -1, skillMin: 7, moduleId: '', moduleMin: 3,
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
  if (S.elite !== null && S.elite > max) S.elite = null;
  seg.innerHTML = `<button type="button" data-e="" aria-pressed="${S.elite === null}">Any</button>` +
    Array.from({ length: max + 1 }, (_, e) =>
      `<button type="button" data-e="${e}" aria-pressed="${S.elite === e}">
        <img src="${CDN}/textures/arts/elite_hub/elite_${e}.png" alt="" onerror="this.remove()">E${e}</button>`).join('');
  seg.onclick = (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    S.elite = b.dataset.e === '' ? null : +b.dataset.e;
    [...seg.children].forEach((c) => c.setAttribute('aria-pressed',
      String((c.dataset.e === '' ? null : +c.dataset.e) === S.elite)));
    syncLevel(); refreshActive();
  };
  syncLevel();
}

function syncLevel() {
  const op = S.byId.get(S.opId);
  const on = S.elite !== null && !!op;
  const sel = $('levelSel'), num = $('levelNum');
  sel.disabled = !on; num.disabled = !on;
  if (!on) {
    sel.innerHTML = '<option value="1">Any level</option>';
    num.value = 1; S.level = 1;
    return;
  }
  const max = op.phaseMaxLevels?.[S.elite] ?? 90;
  num.max = max;
  S.level = Math.max(1, Math.min(max, S.level));
  num.value = S.level;
  paintLevelOptions(max);
  $('levelHint').textContent = `Max level at E${S.elite} is ${max}. A higher promotion always outranks a lower one.`;
}

function paintLevelOptions(max) {
  const stops = [...new Set([1, Math.round(max / 2), max - 20, max - 10, max]
    .filter((v) => v >= 1 && v <= max))].sort((a, b) => a - b);
  $('levelSel').innerHTML =
    stops.map((v) => `<option value="${v}"${v === S.level ? ' selected' : ''}>${v === 1 ? 'Lv 1+ (any)' : 'Lv ' + v + '+'}</option>`).join('') +
    (stops.includes(S.level) ? '' : `<option value="${S.level}" selected>Lv ${S.level}+</option>`);
}
$('levelSel').addEventListener('change', (e) => {
  S.level = +e.target.value || 1;
  $('levelNum').value = S.level;
  refreshActive();
});
$('levelNum').addEventListener('input', (e) => {
  const op = S.byId.get(S.opId);
  const max = op?.phaseMaxLevels?.[S.elite ?? 0] ?? 90;
  S.level = Math.max(1, Math.min(max, +e.target.value || 1));
  paintLevelOptions(max);
  refreshActive();
});

function buildPot() {
  const seg = $('pot');
  seg.innerHTML = `<button type="button" data-p="" aria-pressed="${S.potential === null}">Any</button>` +
    Array.from({ length: 5 }, (_, i) => i + 1).map((p) =>
      `<button type="button" data-p="${p}" aria-pressed="${S.potential === p}">
        <img src="${CDN}/textures/arts/potential_hub/potential_${p}.png" alt="" onerror="this.remove()">P${p + 1}</button>`).join('');
  seg.onclick = (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    S.potential = b.dataset.p === '' ? null : +b.dataset.p;
    [...seg.children].forEach((c) => c.setAttribute('aria-pressed',
      String((c.dataset.p === '' ? null : +c.dataset.p) === S.potential)));
    refreshActive();
  };
}

const skillName = (d, i) =>
  d?.skills?.[i]?.static?.Levels?.[0]?.name || d?.skills?.[i]?.skillId || `Skill ${i + 1}`;

function buildSkills(op, d) {
  const n = op?.skillCount ?? d?.skills?.length ?? 0;
  const sel = $('skill');
  sel.innerHTML = '<option value="-1">Any skill</option>' +
    Array.from({ length: n }, (_, i) => `<option value="${i}">S${i + 1} · ${esc(skillName(d, i))}</option>`).join('');
  sel.disabled = n === 0;
  S.skillIndex = -1;
  $('skillMin').innerHTML = Array.from({ length: 10 }, (_, i) => i + 1)
    .map((v) => `<option value="${v}"${v === 7 ? ' selected' : ''}>${v <= 7 ? 'Lv ' + v + '+' : 'M' + (v - 7)}</option>`).join('');
  S.skillMin = 7;
  $('skillMin').disabled = true;
}
$('skill').addEventListener('change', (e) => {
  S.skillIndex = +e.target.value;
  $('skillMin').disabled = S.skillIndex < 0;
  refreshActive();
});
$('skillMin').addEventListener('change', (e) => { S.skillMin = +e.target.value; refreshActive(); });

function buildModules(op, d) {
  const names = new Map((d?.modules || []).map((m) => [m.uniEquipId, m.uniEquipName]));
  const mods = (op?.modules || []).filter((m) => (m.rankCount ?? 0) > 0);
  const sel = $('mod');
  sel.innerHTML = '<option value="">Any module</option>' + mods.map((m) => {
    const tag = [m.typeName1, m.typeName2].filter(Boolean).join('-');
    return `<option value="${esc(m.uniEquipId)}">${esc(tag)} · ${esc(names.get(m.uniEquipId) || m.uniEquipId)}</option>`;
  }).join('');
  sel.disabled = mods.length === 0;
  $('modHint').textContent = mods.length
    ? `${mods.length} upgradable module${mods.length > 1 ? 's' : ''}.`
    : 'This operator has no upgradable module.';
  S.moduleId = '';
  $('modMin').innerHTML = [1, 2, 3].map((v) => `<option value="${v}"${v === 3 ? ' selected' : ''}>Lv ${v}+</option>`).join('');
  S.moduleMin = 3;
  $('modMin').disabled = true;
}
$('mod').addEventListener('change', (e) => {
  S.moduleId = e.target.value;
  $('modMin').disabled = !S.moduleId;
  refreshActive();
});
$('modMin').addEventListener('change', (e) => { S.moduleMin = +e.target.value; refreshActive(); });

function resetSkillMod() {
  $('skill').innerHTML = '<option value="-1">Any skill</option>'; $('skill').disabled = true;
  $('mod').innerHTML = '<option value="">Any module</option>'; $('mod').disabled = true;
  $('skillMin').disabled = true; $('modMin').disabled = true;
  S.skillIndex = -1; S.moduleId = '';
}

$('clear').addEventListener('click', () => {
  S.elite = null; S.level = 1; S.potential = null; S.skillIndex = -1; S.moduleId = '';
  buildElite(S.byId.get(S.opId) || null);
  buildPot();
  $('skill').value = '-1'; $('skillMin').disabled = true;
  $('mod').value = ''; $('modMin').disabled = true;
  $('q').value = '';
  refreshActive();
});

$('dir').addEventListener('click', () => {
  const b = $('dir');
  b.dataset.dir = b.dataset.dir === 'desc' ? 'asc' : 'desc';
  $('dirLabel').textContent = b.dataset.dir === 'desc' ? 'High to low' : 'Low to high';
});

function activeReqs() {
  const r = [];
  if (S.elite !== null) r.push(S.level > 1 ? `E${S.elite} Lv${S.level}+` : `E${S.elite}+`);
  if (S.potential !== null) r.push(`P${S.potential + 1}+`);
  if (S.skillIndex >= 0) r.push(`S${S.skillIndex + 1} ${S.skillMin <= 7 ? 'Lv' + S.skillMin : 'M' + (S.skillMin - 7)}+`);
  if (S.moduleId) r.push(`Module Lv${S.moduleMin}+`);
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

const orderKeyNow = () => `${$('sort').value}|${$('dir').dataset.dir}|${$('q').value.trim()}`;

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

  const matches = [];
  let scanned = 0;
  for (const uid of e.order) {
    if (!e.builds.has(uid)) continue;
    scanned++;
    const rec = e.builds.get(uid);
    if (rec && passes(rec)) matches.push({ user: e.users.get(uid), rec });
  }
  if ($('order').value === 'build') matches.sort((a, b) => strength(b.rec) - strength(a.rec));

  $('cards').innerHTML = matches.slice(0, RENDER_CAP).map((f) => cardHTML(f.user, f.rec, op)).join('');
  setCount(`<b>${matches.length.toLocaleString()}</b> matched / ${scanned.toLocaleString()} scanned`);
  const reqs = activeReqs();
  setStatus(`${matches.length.toLocaleString()} of ${scanned.toLocaleString()} owners checked ` +
    (reqs.length ? `meet ${reqs.join(' · ')}` : 'own this operator') +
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
      sort: $('sort').value, dir: $('dir').dataset.dir,
    });
    const q = $('q').value.trim();
    if (q) qs.set('q', q);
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

  const worker = async () => {
    for (;;) {
      if (S.abort || my !== S.runId) return;
      if (cursor >= available()) {
        if (ownersDone) return;
        await new Promise((r) => setTimeout(r, 100));
        continue;
      }
      const uid = e.order[cursor++];
      if (!e.builds.has(uid)) {
        try { e.builds.set(uid, await fetchBuild(uid, opId)); }
        catch { /* transient: leave unset so a later run retries it */ }
        fetched++;
      }
      if (cursor % 8 === 0) tick();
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
  const head = `
    <img class="av" loading="lazy" src="${userAvatar(u)}" alt="" onerror="this.style.visibility='hidden'">
    <span class="body">
      <span class="row1"><span class="nick">${esc(u.nickname || '—')}</span><span class="grade">${esc(u.grade || '')}</span></span>
      <span class="row2"><span class="uid">${esc(u.uid)}</span><span class="srv">${esc(u.server || '')}</span></span>
      <span class="lv">Lv ${u.level ?? '—'} · ${(u.operator_count ?? 0).toLocaleString()} ops</span>`;
  const href = `https://myrtle.moe/user/${encodeURIComponent(u.uid)}?tab=roster`;

  if (!rec) return `<a class="card" href="${href}" target="_blank" rel="noopener">${head}</span></a>`;

  const sel = S.skillIndex;
  const skillPips = sel >= 0
    ? [{ i: sel, v: effSkill(rec, sel), hl: true }]
    : (rec.masteries || []).filter((m) => m.mastery > 0).sort((a, b) => a.index - b.index)
      .map((m) => ({ i: m.index, v: 7 + m.mastery, hl: false }));
  const modPips = S.moduleId
    ? [{ lv: modLevel(rec, S.moduleId), hl: true }]
    : (rec.modules || []).filter((m) => m.level > 0).map((m) => ({ lv: m.level, hl: false }));

  return `<a class="card" href="${href}" target="_blank" rel="noopener">${head}
      <span class="build">
        <img class="opav" loading="lazy" src="${avatarUrl(rec.skin_id || op.id)}" alt="" onerror="this.src='${avatarUrl(op.id)}'">
        <span class="pip${S.elite !== null ? ' hl' : ''}"><img src="${CDN}/textures/arts/elite_hub/elite_${rec.elite ?? 0}.png" alt="" onerror="this.remove()">E${rec.elite ?? 0}</span>
        <span class="pip${S.elite !== null ? ' hl' : ''}"><span class="lbl">lv</span>${rec.level ?? '—'}</span>
        <span class="pip${S.potential !== null ? ' hl' : ''}"><img src="${CDN}/textures/arts/potential_hub/potential_${rec.potential ?? 0}.png" alt="" onerror="this.remove()">P${(rec.potential ?? 0) + 1}</span>
        ${skillPips.map((s) => `<span class="pip${s.hl ? ' hl' : ''}"><span class="lbl">s${s.i + 1}</span>${s.v <= 7 ? 'Lv' + s.v : 'M' + (s.v - 7)}</span>`).join('')}
        ${modPips.map((m) => `<span class="pip${m.hl ? ' hl' : ''}"><span class="lbl">mod</span>${m.lv || 0}</span>`).join('')}
      </span>
    </span></a>`;
}
