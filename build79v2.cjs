#!/usr/bin/env node
/**
 * 生成 79 棵树的数据文件（v2 版）。
 *
 * 数据源：
 *   - handoff-v2/works_79.json      22 列全量脱敏台账（含封面/截图/成员分工/迭代记录）
 *   - handoff-v2/claim_code_hashes.json  188 条暗号哈希
 *   - data/forest_works_full.json   12/11 抓的 30 棵线上树（有姓名/头像/海报）
 *
 * 规则（用户 12/12 定的）：
 *   1. 现有 30 棵里能对上 CSV 的 28 棵：保留姓名/头像/海报/树种，作品信息以 CSV 为准
 *   2. 剩下 51 棵：随机树种 + CSV 数据
 *   3. 封面/截图走文件路径，不塞 base64（JSON 从 3.5MB 降到几百 KB）
 *   4. 成员栏两种格式都要支持：有姓名数组的、有匿名分工的
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEV = __dirname;
const SRC = process.env.SRC || 'D:\\12412\\ai-xiangshan';
const CSV_JSON = path.join(SRC, 'handoff-v2', 'island-yuyi-handoff-2026-12-12-v2', 'works_79.json');
const HASHES = path.join(SRC, 'handoff-v2', 'island-yuyi-handoff-2026-12-12-v2', 'claim_code_hashes.json');
const OLD = path.join(SRC, 'data', 'forest_works_full.json');
const OUT = path.join(DEV, 'hall', 'forest_works_79.json');
const REPORT = path.join(DEV, 'forest_works_79.report.json');

const SPECIES = ['oak', 'maple', 'willow', 'pine', 'ginkgo'];

function normUrl(u) {
  if (!u) return '';
  return String(u).trim()
    .replace(/[?&]shareId=[^&]*/g, '')
    .replace(/#.*$/, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

const csv = JSON.parse(fs.readFileSync(CSV_JSON, 'utf8'));
const hashes = JSON.parse(fs.readFileSync(HASHES, 'utf8'));
const oldRaw = JSON.parse(fs.readFileSync(OLD, 'utf8'));

const oldLatest = {};
oldRaw.forEach(r => {
  const k = r.work_key;
  if (!oldLatest[k] || (r.revision || 1) > (oldLatest[k].revision || 1)) oldLatest[k] = r;
});
const oldTrees = Object.values(oldLatest);

/* ── 匹配：队名 → 链接 ── */
const csvByTeam = {};
csv.forEach(c => { csvByTeam[c.team_name] = c; });
const csvByUrl = {};
csv.forEach(c => {
  ['work_url', 'video_url', 'pitch_url', 'doc_url', 'primary_url', 'demo_url'].forEach(k => {
    const n = normUrl(c[k]);
    if (n && !csvByUrl[n]) csvByUrl[n] = c;
  });
});

const usedCsv = new Set();
const matched = [];
const unmatchedOld = [];

oldTrees.forEach(t => {
  const p = t.payload || {};
  const urls = [p.url, p.demo, p.tryUrl].filter(Boolean).map(normUrl);
  let hit = null, how = '';
  if (csvByTeam[p.group] && !usedCsv.has(csvByTeam[p.group].work_no)) {
    hit = csvByTeam[p.group]; how = '队名';
  }
  if (!hit) {
    for (const u of urls) {
      if (csvByUrl[u] && !usedCsv.has(csvByUrl[u].work_no)) { hit = csvByUrl[u]; how = '链接'; break; }
    }
  }
  if (hit) { usedCsv.add(hit.work_no); matched.push({ old: t, csv: hit, how }); }
  else unmatchedOld.push(t);
});

/* ── 随机树种（固定种子，可复现）── */
function mulberry32(seed) {
  return function () {
    let t = seed += 0x6D2B79F5;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(20261213);
const randomSpecies = () => SPECIES[Math.floor(rnd() * SPECIES.length)];

function workKeyOf(workNo) {
  const h = crypto.createHash('sha256').update('abf-forest-' + workNo).digest('hex');
  return 'w-79' + h.slice(0, 12);
}

/* ── CSV 行 → payload ── */
function toPayload(c, species, old) {
  const s = k => (c[k] || '').trim();
  const p = {
    work_no: s('work_no'),
    group: s('team_name'),
    title: s('work_name'),
    desc: s('summary'),
    url: s('primary_url'),
    demo: s('demo_url'),
    tryUrl: s('pitch_url') || s('primary_url'),
    version: 'v1.0',
    species: species,
    tags: [s('track'), s('work_format')].filter(Boolean),
    note: s('institution') ? '合作机构：' + s('institution') : '',
    /* 成员：人数 + 匿名分工（CSV 不给姓名） */
    member_count: Number(s('member_count')) || 0,
    member_roles: s('member_roles'),
    /* 图片走文件路径，懒加载 —— 不塞 base64 */
    cover: s('poster_file') ? 'img/cover/' + path.basename(s('poster_file')) : '',
    shots: s('screenshot_files')
      ? s('screenshot_files').split(';').filter(Boolean).map(f => 'img/shot/' + path.basename(f.trim()))
      : [],
    qr: s('mini_qr_file') ? 'img/qr/' + path.basename(s('mini_qr_file')) : '',
    /* 迭代记录 */
    iteration_count: Number(s('iteration_count')) || 0,
    iterations: s('iteration_records')
      ? s('iteration_records').split('\n').filter(Boolean).map(l => l.trim())
      : [],
    updatedAt: Date.now()
  };
  /* 现有树带来的：成员姓名 / 头像 / 海报 / 树种 */
  if (old) {
    const op = old.payload || {};
    if (Array.isArray(op.members) && op.members.length) p.members = op.members;
    if (Array.isArray(op.photos) && op.photos.filter(Boolean).length) p.photos = op.photos.filter(Boolean);
    if (op.poster && op.poster.length > 100) p.poster = op.poster;
    if (op.demoImg && op.demoImg.length > 100) p.demoImg = op.demoImg;
    if (Array.isArray(op.versions) && op.versions.length) p.versions = op.versions;
    p.species = op.species || species;
  }
  return p;
}

const out = [];
const report = [];

matched.forEach(m => {
  const payload = toPayload(m.csv, null, m.old);
  out.push({
    work_key: m.old.work_key,
    client_token: m.old.client_token || '',
    revision: m.old.revision || 1,
    payload
  });
  report.push({
    work_no: payload.work_no, team: payload.group, title: payload.title,
    species: payload.species, from: '现有树（' + m.how + '）',
    members: (payload.members || []).length,
    roles: !!payload.member_roles,
    cover: payload.cover ? '文件' : (payload.poster ? 'base64' : '—'),
    shots: payload.shots.length,
    iterations: payload.iterations.length
  });
});

csv.forEach(c => {
  if (usedCsv.has(c.work_no)) return;
  const sp = randomSpecies();
  const payload = toPayload(c, sp, null);
  out.push({ work_key: workKeyOf(c.work_no), client_token: '', revision: 1, payload });
  report.push({
    work_no: payload.work_no, team: payload.group, title: payload.title,
    species: sp, from: '新建（随机树种）',
    members: 0, roles: !!payload.member_roles,
    cover: payload.cover ? '文件' : '—',
    shots: payload.shots.length,
    iterations: payload.iterations.length
  });
});

/* ── 校验 ── */
const errs = [];
const seenNo = new Set(), seenKey = new Set();
out.forEach(w => {
  const p = w.payload;
  if (!p.work_no) errs.push('缺 work_no');
  if (seenNo.has(p.work_no)) errs.push(p.work_no + ' 重复');
  seenNo.add(p.work_no);
  if (seenKey.has(w.work_key)) errs.push(w.work_key + ' 重复');
  seenKey.add(w.work_key);
  if (!SPECIES.includes(p.species)) errs.push(p.work_no + ' species 非法: ' + p.species);
});
if (errs.length) { console.error('❌ ' + errs.join('; ')); process.exit(1); }

/* ── 报告 ── */
console.log('=== 79 棵树数据（v2）===');
console.log('CSV 作品: ' + csv.length + '  现有树: ' + oldTrees.length);
console.log('  匹配上: ' + matched.length + '（队名 ' + matched.filter(m => m.how === '队名').length +
  ' / 链接 ' + matched.filter(m => m.how === '链接').length + '）');
console.log('  对不上: ' + unmatchedOld.length);
unmatchedOld.forEach(t => console.log('    ' + (t.payload.group || '?') + '「' + (t.payload.title || '') + '」'));
console.log('');
console.log('生成: ' + out.length + ' 棵');
const bySp = {};
out.forEach(w => { bySp[w.payload.species] = (bySp[w.payload.species] || 0) + 1; });
console.log('树种: ' + Object.keys(bySp).sort().map(k => k + ' ' + bySp[k]).join(' / '));
console.log('');
console.log('字段覆盖:');
const f = (name, fn) => console.log('  ' + name.padEnd(14) + String(out.filter(fn).length).padStart(3) + '/79');
f('有姓名', w => (w.payload.members || []).length);
f('有匿名分工', w => w.payload.member_roles);
f('有封面文件', w => w.payload.cover);
f('有 base64 海报', w => w.payload.poster);
f('有截图', w => w.payload.shots.length);
f('有迭代记录', w => w.payload.iterations.length);
f('有头像', w => (w.payload.photos || []).length);
f('有小程序码', w => w.payload.qr);
console.log('');

fs.writeFileSync(OUT, JSON.stringify(out), 'utf8');
fs.writeFileSync(REPORT, JSON.stringify(report, null, 1), 'utf8');
console.log('已写 ' + OUT + '（' + (fs.statSync(OUT).size / 1024).toFixed(0) + ' KB）');
console.log('已写 ' + REPORT);
console.log('');
console.log('哈希表: ' + hashes.length + ' 条（captain ' + hashes.filter(h => h.role === 'captain').length +
  ' / member ' + hashes.filter(h => h.role === 'member').length + '）');
