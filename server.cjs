#!/usr/bin/env node
/**
 * ABF 森林展厅 · 后端（PostgreSQL 版）
 *
 * 2026-12-12：PRD 要求「服务端记录为唯一事实」「换设备或清缓存后仍能查回」，
 * 所以认领/投票/留言必须落库，不能只存 localStorage。
 *
 * 数据库：PostgreSQL 17（本机 D:\12412\PostgreSQL\，5432）。
 * 迁到周昊服务器时只要改 DATABASE_URL，表结构不用动。
 *
 * 接口：
 *   GET  /api/trees            一次读全 79 棵（静态数据，可缓存）
 *   GET  /api/claims           读所有认领记录
 *   POST /api/claim            认领：哈希校验 + 并发去重 + 写库
 *   POST /api/event            投票 / 留言
 *   GET  /api/events           互动记录
 *   POST /api/track            埋点上报（pageview / load_fail / claim_ok / claim_fail / error）
 *   GET  /api/stats            埋点出数（pv / uv / 峰值 / 加载失败率 / 认领分布）
 *   GET  /api/health           健康检查
 *
 * ⚠️ 并发去重：同一个 code_hash 只能成功一次，靠 UNIQUE 索引兜住
 *    （两个请求同时到，只有一个 INSERT 成功，另一个撞唯一约束返回 409）。
 * ⚠️ 暗号只存哈希，不存明文。埋点的 IP 也只存哈希（ip_hash），不存原文。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { Pool } = require('pg');
const Busboy = require('busboy');
/* sharp：装了才用（重编码成 webp + 限边），装不上就存原图。 */
let sharp = null;
try { sharp = require('sharp'); } catch (e) { console.warn('[upload] sharp 不可用，存原图：' + e.message); }

const ROOT = path.join(__dirname, 'hall');
const PORT = Number(process.env.PORT || 8788);
const HASH_PREFIX = 'abf-island-claim-v1:';
const TREE_MAX = 6;   /* 一棵树最多几个人挂名 */

/* 连接串：优先环境变量，其次 .env 文件。
   ⚠️ 2026-12-13 16:00：原来最后 fallback 到硬编码的 `<用户>:<密码>` ——
   仓库转公开后任何人能看到这个密码。改成读不到就退出，必须显式配置。
   本机开发：在项目根建 .env 写 DATABASE_URL=postgresql://用户:密码@127.0.0.1:5432/库名
   （.env 已经在 .gitignore 里）。 */
function loadDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const envFile = path.join(__dirname, '.env');
  if (fs.existsSync(envFile)) {
    const m = /^DATABASE_URL\s*=\s*(.+)$/m.exec(fs.readFileSync(envFile, 'utf8'));
    if (m) return m[1].trim();
  }
  console.error('\n[FATAL] 没找到数据库连接串。\n' +
    '  方式一：环境变量  set DATABASE_URL=postgresql://用户:密码@主机:5432/库名\n' +
    '  方式二：项目根建 .env 文件，写一行 DATABASE_URL=postgresql://用户:密码@主机:5432/库名\n');
  process.exit(1);
}
const DATABASE_URL = loadDatabaseUrl();

/* 连接池：几百人并发，连接池上限 20（PG 默认 max_connections=100，留余量） */
const pool = new Pool({
  connectionString: DATABASE_URL,
  max: Number(process.env.PG_POOL_MAX || 20),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 8000
});
pool.on('error', e => console.error('[pg] 空闲连接出错', e.message));

/* ── 建表 ── */
async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS claims (
      id         BIGSERIAL PRIMARY KEY,
      work_key   TEXT NOT NULL,
      work_no    TEXT NOT NULL,
      code_hash  TEXT NOT NULL,
      role       TEXT NOT NULL DEFAULT 'member',
      nickname   TEXT NOT NULL,
      species    TEXT,
      created_at BIGINT NOT NULL,
      CONSTRAINT uq_claims_code_hash UNIQUE (code_hash)   /* 同一个暗号只能用一次 */
    );
    CREATE INDEX IF NOT EXISTS idx_claims_work ON claims(work_key);
    CREATE INDEX IF NOT EXISTS idx_claims_no   ON claims(work_no);

    CREATE TABLE IF NOT EXISTS events (
      id         BIGSERIAL PRIMARY KEY,
      work_key   TEXT NOT NULL,
      kind       TEXT NOT NULL,
      author     TEXT,
      body       TEXT,
      created_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_events_work ON events(work_key);
    CREATE INDEX IF NOT EXISTS idx_events_kind ON events(kind);

    /* 埋点：访问量 / 峰值 / 加载失败率（PRD F7「当晚就要能出数」）。
       ⚠️ ip_hash 存哈希不存原文 —— 脱敏。 */
    CREATE TABLE IF NOT EXISTS tracks (
      id         BIGSERIAL PRIMARY KEY,
      kind       TEXT NOT NULL,     /* pageview / load_fail / claim_ok / claim_fail / error */
      detail     TEXT,
      ua         TEXT,
      ip_hash    TEXT,
      created_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tracks_kind ON tracks(kind);
    CREATE INDEX IF NOT EXISTS idx_tracks_time ON tracks(created_at);
    CREATE INDEX IF NOT EXISTS idx_tracks_ip   ON tracks(ip_hash);

    /* ── 编辑能力（2026-12-13）：有树的人改自己的作品 ──
       认领成功时签发 256-bit opaque token，库里只存 SHA-256。
       ⚠️ 不用 JWT（无法真撤销）、不用 magic link（没有邮件/短信渠道）。 */
    ALTER TABLE claims ADD COLUMN IF NOT EXISTS edit_token_hash TEXT;
    CREATE INDEX IF NOT EXISTS idx_claims_token ON claims(edit_token_hash);

    /* 恢复码：换设备用。6 个一次性码，库里只存 SHA-256。
       ⚠️ claim_id 记「这套码是谁发的」—— 一棵树最多 6 个人挂名，
       没有它的话，A 用恢复码会把队友 B 的 token 顶掉。 */
    CREATE TABLE IF NOT EXISTS recovery_codes (
      id         BIGSERIAL PRIMARY KEY,
      work_key   TEXT NOT NULL,
      code_hash  TEXT NOT NULL UNIQUE,
      used_at    BIGINT,
      created_at BIGINT NOT NULL
    );
    ALTER TABLE recovery_codes ADD COLUMN IF NOT EXISTS claim_id BIGINT;
    CREATE INDEX IF NOT EXISTS idx_recovery_work ON recovery_codes(work_key);

    /* 编辑覆盖层：静态 JSON 不动，改动记在这里。
       读的时候「基线 + 覆盖层」merge —— 500 人并发读不用 N+1。 */
    CREATE TABLE IF NOT EXISTS tree_edits (
      id         BIGSERIAL PRIMARY KEY,
      work_key   TEXT NOT NULL,
      field      TEXT NOT NULL,
      value      JSONB NOT NULL,
      revision   INTEGER NOT NULL DEFAULT 1,
      author     TEXT,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      CONSTRAINT uq_tree_edit UNIQUE (work_key, field)
    );
    CREATE INDEX IF NOT EXISTS idx_edits_work ON tree_edits(work_key);

    /* 上传的图片：存 webroot 外，通过 /api/upload/:id 读 */
    CREATE TABLE IF NOT EXISTS uploads (
      id         BIGSERIAL PRIMARY KEY,
      work_key   TEXT NOT NULL,
      kind       TEXT NOT NULL,     /* poster / shot / photo */
      path       TEXT NOT NULL,
      size       INTEGER NOT NULL,
      mime       TEXT,
      author     TEXT,
      created_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_uploads_work ON uploads(work_key);
    /* 观众种子（2026-12-13）：没作品的人（观众/嘉宾/机构）种的种子。
       ⚠️ 落库，不落 localStorage —— 换设备要能找回，运营要能出数。

       device_key：设备标识（客户端生成的随机串，存 localStorage）。
         无账号体系下这是「同一台设备」的近似身份，和认领的 client_token 同一思路。
         UNIQUE 保证一台设备只种一粒。
       slot：第 4 圈里的位置号（0~32）。不建唯一索引 ——
         不同设备种到同一位置是有意的（各人只看得到自己的那颗），
         现场 500 人挤 24 个位置必然重叠，强制唯一会让后种的人失败。 */
    CREATE TABLE IF NOT EXISTS seeds (
      id          BIGSERIAL PRIMARY KEY,
      device_key  TEXT NOT NULL,
      slot        INTEGER NOT NULL,
      name        TEXT NOT NULL,
      sprouted    BOOLEAN NOT NULL DEFAULT FALSE,
      planted_at  BIGINT NOT NULL,
      sprouted_at BIGINT,
      CONSTRAINT uq_seeds_device UNIQUE (device_key)
    );
    CREATE INDEX IF NOT EXISTS idx_seeds_slot ON seeds(slot);

  `);
}

/* 第 4 圈里作品树占掉的位置（和前端 SEED_TAKEN 同一套算法）。
   ⚠️ 前后端必须一致：前端只在空闲位里挑，后端收到占用位要拒绝。 */
const SEED_RING = { R0: 4.3, DR: 4.6, ARC: 4.6, LV: 5, TREE_COUNT: 79 };   /* ⚠️ 2026-12-13 14:40：DR/ARC 跟 dev 的 RING_DR/RING_ARC 对齐（seed 分支写的 3.4 是旧值） */
function seedFreeSlots() {
  const { R0, DR, ARC, LV, TREE_COUNT } = SEED_RING;
  const taken = [];
  for (let i = 0; i < TREE_COUNT; i++) {
    let lv = 0, start = 0, r = R0, cap = 10;
    for (;;) {
      r = R0 + lv * DR;
      cap = Math.max(6, Math.round(2 * Math.PI * r / ARC));
      if (i < start + cap) break;
      start += cap; lv++;
    }
    if (lv === LV) taken.push(i - start);
  }
  const r = R0 + LV * DR;
  const cap = Math.max(6, Math.round(2 * Math.PI * r / ARC));
  const free = [];
  for (let j = 0; j < cap; j++) if (taken.indexOf(j) < 0) free.push(j);
  return free;
}
const SEED_FREE = seedFreeSlots();

/* ── 启动时载入 79 棵树 + 188 条哈希（静态数据，不进库）── */
const TREES = JSON.parse(fs.readFileSync(path.join(ROOT, 'forest_works_79.json'), 'utf8'));
const HASHES = JSON.parse(fs.readFileSync(path.join(__dirname, 'claim_code_hashes.json'), 'utf8'));

const HASH_TO_WORKNO = new Map();
HASHES.forEach(h => HASH_TO_WORKNO.set(h.code_hash, { work_no: h.work_no, role: h.role || 'member' }));

const WORKNO_TO_KEY = new Map();
TREES.forEach(t => WORKNO_TO_KEY.set(t.payload.work_no, t.work_key));

/* ── 限流（验收报告 P1 第 1 项）──────────────────────────────
   ⚠️⚠️ 2026-12-13 04:55 修正：原来按 IP 限流，会在会场打死 500 人。

   致命问题：会场 500-600 人**共用一个出口 IP**（公司 NAT / 会场 Wi-Fi）。
   - 写 120 次/分钟/IP → 500 人 1 分钟内认领，380 人收到 429 ❌
   - 读 600 次/分钟/IP → 500 人首屏 8 个请求集中在 10 秒 = 24000 次/分钟 ❌
   - /api/track 是 POST 也算写接口 → 500 人同时 pageview 也 429 ❌

   改法：
   1. 认领按**暗号哈希**限流（每个暗号本来只能用一次，天然防刷）
   2. 写接口按 **IP + User-Agent 组合**限流（同 IP 不同设备分开计）
   3. 埋点 /api/track 和读接口**不限流**（500 人同时逛是正常行为）
   4. 阈值放宽：写 300 次/分钟/设备组合

   真正的防刷靠：188 条哈希空间 + UNIQUE(code_hash) + TREE_MAX=6。 */
const RATE_BUCKETS = new Map();   /* key -> {count, resetAt} */
const RATE_RULES = {
  write: { max: 300, windowMs: 60000 }
};

/* 设备指纹 = IP 哈希 + UA 哈希。
   会场共用 IP 时，不同手机 UA 不同 → 分开计数。
   同一个人换浏览器会被算成两个设备，但 300 次/分钟的阈值够宽。 */
function rateKeyOf(req) {
  const peer = (req.socket && req.socket.remoteAddress) || '';
  const isLoopback = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
  let ip = '';
  if (isLoopback) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff) ip = xff.split(',')[0].trim();
  }
  if (!ip) ip = peer;
  const ua = String(req.headers['user-agent'] || '');
  return crypto.createHash('sha256')
    .update('abf-ratelimit:' + ip + '|' + ua)
    .digest('hex').slice(0, 24);
}

/* 返回 true = 放行；false = 超限（已经写过响应） */
function rateLimit(req, res, kind) {
  const rule = RATE_RULES[kind];
  if (!rule) return true;   /* 只限写接口 */
  const key = kind + ':' + rateKeyOf(req);
  const now = Date.now();
  let b = RATE_BUCKETS.get(key);
  if (!b || now >= b.resetAt) {
    b = { count: 0, resetAt: now + rule.windowMs };
    RATE_BUCKETS.set(key, b);
  }
  b.count++;
  if (b.count > rule.max) {
    const retryAfter = Math.max(1, Math.ceil((b.resetAt - now) / 1000));
    res.writeHead(429, {
      'Content-Type': 'application/json; charset=utf-8',
      'Retry-After': String(retryAfter),
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': process.env.CORS_ORIGIN || '*'
    });
    res.end(JSON.stringify({ ok: false, code: 'RATE_LIMITED', retry_after: retryAfter }));
    return false;
  }
  return true;
}

/* 定期清过期桶，避免内存涨（每 5 分钟） */
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of RATE_BUCKETS) { if (now >= v.resetAt) RATE_BUCKETS.delete(k); }
}, 300000).unref();

/* ── 工具 ── */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
  '.glb': 'model/gltf-binary', '.ico': 'image/x-icon'
};

function send(res, status, obj, headers) {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  const h = Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    /* ⚠️ CORS：现在 * 全开（本地开发要跨端口测）。
       部署到周昊服务器后改成白名单域名 —— 改这里一个值即可。 */
    'Access-Control-Allow-Origin': process.env.CORS_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    /* ⚠️ 2026-12-13：补安全响应头（验收报告 P1 第 3 项）。
       HSTS 只在 HTTPS 下发（部署后才有意义），这里判断协议。 */
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin'
  }, headers || {});
  /* ⚠️ 之前用 res.setHeader 写 Set-Cookie，第二次调用会直接抛
     ERR_HTTP_HEADERS_SENT，把一个已经成功的请求变成 500。
     改成合并进 writeHead，setEditCookie 的 token 不会丢。 */
  const sc = res.getHeader('Set-Cookie');
  if (sc) h['Set-Cookie'] = sc;
  res.writeHead(status, h);
  res.end(body);
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > (maxBytes || 65536)) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch (e) { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}

/* 暗号 → 哈希（跟前端同一个算法） */
function hashOfCode(raw) {
  const clean = String(raw || '').trim().replace(/[-\s]/g, '').toUpperCase();
  if (!/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{12}$/.test(clean)) return null;
  return crypto.createHash('sha256').update(HASH_PREFIX + clean).digest('hex');
}

/* ── 静态文件 ── */
function serveStatic(req, res, urlPath) {
  /* ⚠️ 2026-12-13：根路径必须指向 index.local.html（我们改造的版本）。
     原来指向 index.html —— 那是 15 号溯源组的线上原样（30 棵树、云端 402、
     「提交作品」报错全在里面），打开就是一堆问题。
     index.html / index.dbg.html 保留文件但不对外暴露。 */
  if (urlPath === '/' || urlPath === '/index.html') urlPath = '/index.local.html';
  const filePath = path.join(ROOT, path.normalize(urlPath));
  if (!filePath.startsWith(ROOT)) { send(res, 403, { error: 'forbidden' }); return; }
  /* 不对外暴露线上原样和调试版 */
  const base = path.basename(filePath);
  if (base === 'index.html' || base === 'index.dbg.html') { send(res, 404, { error: 'not found' }); return; }
  let st;
  try { st = fs.statSync(filePath); } catch (e) { send(res, 404, { error: 'not found' }); return; }
  if (!st.isFile()) { send(res, 404, { error: 'not found' }); return; }

  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const etag = '"' + crypto.createHash('sha1').update(st.size + ':' + st.mtimeMs).digest('hex').slice(0, 16) + '"';
  const longCache = /\.(png|jpg|jpeg|webp|woff2|glb|svg)$/i.test(ext);

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache, must-revalidate' });
    res.end();
    return;
  }

  /* ── 压缩：brotli 优先，其次 gzip ──
     ⚠️ 2026-12-13：原来完全没压缩，首屏 4.2 MB 原样传，用户本地打开很慢。

     实测（oak.glb 500 KB）：brotli 280 KB 降 44%，gzip 311 KB 降 38%。
     所以 GLB 也压 —— 我原来以为 GLB 压不动，实测是错的。
     图片（png/jpg/webp）本身已压缩，不压。 */
  const compressible = /^(text\/|application\/(javascript|json)|image\/svg)|\.glb$/i.test(type + ext);
  const accept = String(req.headers['accept-encoding'] || '');
  const wantBr = compressible && /\bbr\b/.test(accept);
  const wantGz = compressible && !wantBr && /\bgzip\b/.test(accept);

  const headers = {
    'Content-Type': type,
    ETag: etag,
    'Cache-Control': longCache ? 'public, max-age=86400' : 'no-cache, must-revalidate',
    'X-Served-By': 'abf-api',
    Vary: 'Accept-Encoding',
    /* 安全响应头（验收报告 P1 第 3 项）—— API 和静态文件都要有 */
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    /* CSP（验收报告 P1 第 3 项）。
       ⚠️ 页面用了内联 <style> 和内联 <script type="module">，还有 base64 图片
       （logo / 二维码 / 树种预览），所以 script-src / style-src / img-src 都要放行
       'unsafe-inline' 和 data:。
       ⚠️ frame-src 要放行作品外链（详情页 iframe 预览用 srcdoc，srcdoc 不受 frame-src 限制）。
       ⚠️ connect-src 要放行自己的 API **和 blob:** ——
       GLTFLoader 加载模型时会把 GLB 转成 blob: URL 再 fetch，
       不放行 blob: 的话模型加载直接被 CSP 拦掉（实测 72 条违规）。
       部署后如果加 CDN，connect-src / img-src 要补 CDN 域名。 */
    'Content-Security-Policy': [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "connect-src 'self' blob:",
      "frame-src 'self' https:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'"
    ].join('; ')
  };

  if (req.method === 'HEAD') { res.writeHead(200, headers); res.end(); return; }

  /* 小文件不压（压缩头开销 > 收益） */
  if ((wantBr || wantGz) && st.size > 1024) {
    const enc = wantBr ? 'br' : 'gzip';
    res.writeHead(200, Object.assign({}, headers, { 'Content-Encoding': enc }));
    const zs = zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } });
    const stream = wantBr ? zs : zlib.createGzip({ level: 6 });
    fs.createReadStream(filePath).pipe(stream).pipe(res);
    return;
  }

  res.writeHead(200, headers);
  fs.createReadStream(filePath).pipe(res);
}

/* ── 接口 ── */

/* ⚠️ /api/trees 是全场最热的接口（500 人同时刷）。
   一次 PG 往返几百行 + 79 棵树 merge + JSON.stringify ≈ 0.3ms，
   压测时这里会是单进程的 CPU 热点。所以加一个 2 秒的进程内缓存：
   写入（PATCH/DELETE）时主动失效，2 秒内最多重建一次。
   代价：别人改完自己的树，别人最多 2 秒后看到 —— 对展厅完全可接受。 */
let TREES_CACHE = null;        /* { at, body } */
const TREES_TTL = 2000;
function treesCacheDrop() { TREES_CACHE = null; }

async function loadEditsMap() {
  try {
    const r = await pool.query('SELECT work_key, field, value, revision, updated_at FROM tree_edits');
    const byKey = new Map();
    for (const e of r.rows) {
      let ov = byKey.get(e.work_key);
      if (!ov) { ov = {}; byKey.set(e.work_key, ov); }
      ov[e.field] = e.value;
    }
    return byKey;
  } catch (e) {
    console.error('[trees] 读编辑覆盖层失败，按基线返回', e.message);
    return new Map();   /* 降级：覆盖层读不到也绝不能让展厅 500 */
  }
}

function buildTrees(byKey) {
  return TREES.map(function (t) {
    const ov = byKey.get(t.work_key);
    if (!ov) return t;
    /* 覆盖层只改 payload 里的可编辑字段，work_no / 队名 / 赛道 / 机构 / 题目动不了 */
    return Object.assign({}, t, {
      payload: Object.assign({}, t.payload, ov),
      _edited: Object.keys(ov),
      _revision: t.revision
    });
  });
}

/* GET /api/trees —— 一次读全，前端自己缓存。
   ⚠️ 2026-12-13：读的时候要 merge 编辑覆盖层（tree_edits）。
   500 人并发读这个接口 —— 一次查全 tree_edits 在内存 merge，**绝对不要 N+1**。 */
async function apiTrees(res) {
  const now = Date.now();
  if (TREES_CACHE && now - TREES_CACHE.at < TREES_TTL) {
    send(res, 200, TREES_CACHE.body, { 'Cache-Control': 'public, max-age=60' });
    return;
  }
  const body = { trees: buildTrees(await loadEditsMap()) };
  TREES_CACHE = { at: now, body: body };
  send(res, 200, body, { 'Cache-Control': 'public, max-age=60' });
}

/* GET /api/claims —— 所有认领记录（前端据此画树牌和名单） */
async function apiClaims(res) {
  const r = await pool.query(
    'SELECT work_key, work_no, code_hash, role, nickname, species, created_at FROM claims ORDER BY created_at'
  );
  send(res, 200, { claims: r.rows, total: r.rowCount });
}

/* ── 编辑能力的认证（2026-12-13）──────────────────────────────
   认领成功时签发 256-bit opaque token，库里只存 SHA-256。
   cookie: HttpOnly + SameSite=Lax + 30 天。
   ⚠️ 不用 JWT（无法真撤销）、不用 magic link（没有邮件/短信渠道）。 */
const EDIT_COOKIE = 'abf_edit';
const EDIT_MAX_AGE = 2592000;   /* 30 天 */

function newToken() { return crypto.randomBytes(32).toString('base64url'); }
function sha256(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }

/* 从 cookie 读 token；Authorization: Bearer 兜底（给脚本/导出用） */
function tokenOf(req) {
  const ck = String(req.headers.cookie || '');
  const m = /(?:^|;\s*)abf_edit=([^;]+)/.exec(ck);
  if (m) { try { return decodeURIComponent(m[1]); } catch (e) { return null; } }
  const au = String(req.headers.authorization || '');
  const b = /^Bearer\s+(.+)$/i.exec(au);
  return b ? b[1].trim() : null;
}

/* 校验 token 是否能编辑这棵树。
   ⚠️ 失败一律 null —— 调用方统一 401，不区分「不存在」和「已撤销」，不泄露信息。
   ⚠️ 一棵树可能被几个人同时挂名（最多 TREE_MAX=6），每个人都有自己独立的 token，
   所以只按 edit_token_hash 匹配，绝不能按 work_key 把别人的 token 一起清掉。 */
async function authWorkKey(req, workKey) {
  const token = tokenOf(req);
  if (!token || !workKey) return null;
  const r = await pool.query(
    'SELECT id, work_key, work_no, nickname, role FROM claims WHERE work_key = $1 AND edit_token_hash = $2 LIMIT 1',
    [workKey, sha256(token)]
  );
  return r.rowCount ? r.rows[0] : null;
}

function unauthorized(res) {
  send(res, 401, { ok: false, code: 'UNAUTHORIZED' });
}

function setEditCookie(res, token) {
  res.setHeader('Set-Cookie',
    `${EDIT_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${EDIT_MAX_AGE}`);
}
function clearEditCookie(res) {
  res.setHeader('Set-Cookie', `${EDIT_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

/* 6 个恢复码：XXXX-XXXX 格式，库里只存 SHA-256 */
function newRecoveryCode() {
  const raw = crypto.randomBytes(4).toString('hex').toUpperCase();
  return raw.slice(0, 4) + '-' + raw.slice(4);
}
/* 用户可能粘贴成 xxxxxxxx / xxxx-xxxx / 带空格，大小写也不一定 —— 统一规范化 */
function normalizeRecoveryCode(raw) {
  const s = String(raw || '').toUpperCase().replace(/[^0-9A-F]/g, '');
  return /^[0-9A-F]{8}$/.test(s) ? s.slice(0, 4) + '-' + s.slice(4) : null;
}
/* 在事务里发（tx 可以是 pool 也可以是 client）。
   claimId：这套码属于哪条认领记录 —— 重发只作废**自己**那套，不碰队友的。
   claimId 为空（老数据）时退回按 work_key 全清。 */
async function issueRecoveryCodes(tx, workKey, claimId) {
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push(newRecoveryCode());
  const now = Date.now();
  if (claimId) {
    await tx.query('DELETE FROM recovery_codes WHERE work_key = $1 AND (claim_id = $2 OR claim_id IS NULL)', [workKey, claimId]);
  } else {
    await tx.query('DELETE FROM recovery_codes WHERE work_key = $1', [workKey]);
  }
  for (const c of codes) {
    await tx.query(
      'INSERT INTO recovery_codes (work_key, code_hash, claim_id, created_at) VALUES ($1,$2,$3,$4)',
      [workKey, sha256(c), claimId || null, now]
    );
  }
  return codes;
}

/* 可编辑字段白名单 —— 服务端强校验，不信前端。
   ⚠️ 不可改：work_no / 队名 / 赛道 / 机构 / 题目 —— 台账是唯一事实源。 */
const EDITABLE = new Set(['desc', 'url', 'demo', 'tryUrl', 'poster', 'species', 'version', 'members', 'shots']);
const SPECIES_OK = new Set(['oak', 'maple', 'willow', 'pine', 'ginkgo']);

function validateField(field, value) {
  if (!EDITABLE.has(field)) return 'FIELD_NOT_EDITABLE';
  switch (field) {
    case 'desc':
      if (typeof value !== 'string') return 'BAD_VALUE';
      if (value.length > 2000) return 'TOO_LONG';
      return null;
    case 'url': case 'demo': case 'tryUrl':
      if (typeof value !== 'string') return 'BAD_VALUE';
      if (value && !/^https?:\/\//i.test(value)) return 'BAD_URL';
      if (value.length > 500) return 'TOO_LONG';
      return null;
    case 'poster':
      if (typeof value !== 'string') return 'BAD_VALUE';
      /* 只允许站内路径：上传的图走 /api/upload/:id */
      if (value && !/^(\/api\/upload\/\d+|img\/)/.test(value)) return 'BAD_PATH';
      return null;
    case 'species':
      if (typeof value !== 'string' || !SPECIES_OK.has(value)) return 'BAD_SPECIES';
      return null;
    case 'version':
      if (typeof value !== 'string' || value.length > 20) return 'BAD_VALUE';
      return null;
    case 'members':
      if (!Array.isArray(value) || value.length > 20) return 'BAD_VALUE';
      for (const m of value) {
        if (!m || typeof m !== 'object' || Array.isArray(m)) return 'BAD_VALUE';
        if (typeof m.n !== 'string' || !m.n.trim() || m.n.length > 12) return 'BAD_MEMBER_NAME';
        if (m.bio != null && (typeof m.bio !== 'string' || m.bio.length > 200)) return 'TOO_LONG';
        if (m.duty != null && (typeof m.duty !== 'string' || m.duty.length > 60)) return 'TOO_LONG';
      }
      return null;
    case 'shots':
      if (!Array.isArray(value) || value.length > 12) return 'BAD_VALUE';
      for (const s of value) {
        if (typeof s !== 'string' || !/^(\/api\/upload\/\d+|img\/)/.test(s)) return 'BAD_PATH';
      }
      return null;
    default:
      return 'FIELD_NOT_EDITABLE';
  }
}

/* 存进库之前把值「洗」成固定形状 —— 库里不出现前端发来的多余字段，
   读的时候形状永远跟台账一致（前端不用兜底）。
   ⚠️ members：`duty` 是正名；前端有时发 `role`，这里当别名收下。 */
function normalizeValue(field, value) {
  if (field === 'members') {
    return value.map(m => ({
      n: String(m.n).trim().slice(0, 12),
      bio: typeof m.bio === 'string' ? m.bio.slice(0, 200) : '',
      duty: typeof m.duty === 'string' ? m.duty.slice(0, 60)
        : (typeof m.role === 'string' ? m.role.slice(0, 60) : ''),
      leader: m.leader === true
    }));
  }
  if (field === 'shots') return value.map(s => String(s));
  return value;
}

/* POST /api/claim —— 认领 */
async function apiClaim(req, res) {
  let body;
  try { body = await readBody(req); } catch (e) { send(res, 400, { ok: false, code: 'BAD_REQUEST' }); return; }

  const nickname = String(body.nickname || '').trim();
  const species = String(body.species || '').trim() || null;

  /* 暗号：可以直接传哈希（前端算好的），也可以传明文（后端算） */
  let codeHash = String(body.code_hash || '').trim().toLowerCase();
  if (!codeHash && body.code) codeHash = hashOfCode(body.code) || '';
  if (!/^[0-9a-f]{64}$/.test(codeHash)) {
    send(res, 400, { ok: false, code: 'INVALID_FORMAT' });
    return;
  }

  /* 哈希查表（内存，188 条） */
  const hit = HASH_TO_WORKNO.get(codeHash);
  if (!hit) { send(res, 404, { ok: false, code: 'CODE_NOT_FOUND' }); return; }
  const workKey = WORKNO_TO_KEY.get(hit.work_no);
  if (!workKey) { send(res, 404, { ok: false, code: 'TREE_NOT_FOUND' }); return; }

  if (!nickname) { send(res, 400, { ok: false, code: 'NO_NAME' }); return; }
  if (nickname.length > 12) { send(res, 400, { ok: false, code: 'NAME_TOO_LONG' }); return; }

  /* 事务 + 行锁：同一个暗号只能用一次，树上人数有上限。
     SELECT ... FOR UPDATE 锁住这棵树的认领行，防止两个人同时插满。 */
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const used = await client.query('SELECT id FROM claims WHERE code_hash = $1', [codeHash]);
    if (used.rowCount) {
      await client.query('ROLLBACK');
      send(res, 409, { ok: false, code: 'ALREADY_CLAIMED', work_no: hit.work_no });
      return;
    }

    const cnt = await client.query('SELECT COUNT(*)::int AS n FROM claims WHERE work_key = $1', [workKey]);
    if (cnt.rows[0].n >= TREE_MAX) {
      await client.query('ROLLBACK');
      send(res, 409, { ok: false, code: 'TREE_FULL', work_no: hit.work_no });
      return;
    }

    const now = Date.now();
    /* 签发编辑 token：认领成功 = 这个人以后能改这棵树 */
    const editToken = newToken();
    const ins = await client.query(
      'INSERT INTO claims (work_key, work_no, code_hash, role, nickname, species, created_at, edit_token_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
      [workKey, hit.work_no, codeHash, hit.role, nickname, species, now, sha256(editToken)]
    );
    /* 恢复码：换设备用。同一个事务里发，绑到这条认领记录上 */
    const claimId = Number(ins.rows[0].id);
    const codes = await issueRecoveryCodes(client, workKey, claimId);
    await client.query('COMMIT');

    setEditCookie(res, editToken);
    send(res, 200, {
      ok: true,
      claim_id: Number(ins.rows[0].id),
      work_key: workKey,
      work_no: hit.work_no,
      role: hit.role,
      nickname: nickname,
      species: species,
      created_at: now,
      claimed_count: cnt.rows[0].n + 1,
      /* ⚠️ 恢复码只在这个响应里出现一次，库里只存哈希，丢了只能重新生成 */
      recovery_codes: codes
    });
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (e2) { /* 已回滚 */ }
    /* 23505 = unique_violation：两个人同时用同一个暗号，后到的失败 */
    if (e.code === '23505') {
      send(res, 409, { ok: false, code: 'ALREADY_CLAIMED', work_no: hit.work_no });
      return;
    }
    console.error('claim failed', e);
    send(res, 500, { ok: false, code: 'SERVER_ERROR' });
  } finally {
    client.release();
  }
}

/* ══════════════════════════════════════════════════════════════
   观众种子接口（2026-12-13）
   ⚠️ 落库，不落 localStorage —— 换设备要能找回，运营要能出数。

   身份：device_key（客户端生成的随机串，存 localStorage）。
     无账号体系下的设备标识，和认领的 client_token 同一思路。
     UNIQUE(device_key) 保证一台设备只种一粒。

   三个接口：
     GET  /api/seed?device_key=xxx   读我这台设备的种子（换设备用同一串能找回）
     POST /api/seed                  种下去 {device_key, slot?, name}
     POST /api/seed/water            浇水让它发芽 {device_key}
   ══════════════════════════════════════════════════════════════ */

function seedRowToJson(row) {
  return {
    slot: row.slot,
    name: row.name,
    sprouted: row.sprouted === true,
    planted_at: Number(row.planted_at),
    sprouted_at: row.sprouted_at ? Number(row.sprouted_at) : 0
  };
}

/* device_key 校验：客户端生成的随机串，8~64 位字母数字。
   太短会被撞（等于没有隔离），太长不可信。 */
function seedDeviceKeyOk(k) {
  return typeof k === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(k);
}

/* GET /api/seed?device_key=xxx */
async function apiSeedGet(res, url) {
  const key = String(url.searchParams.get('device_key') || '');
  if (!seedDeviceKeyOk(key)) { send(res, 400, { ok: false, code: 'BAD_DEVICE_KEY' }); return; }
  const r = await pool.query(
    'SELECT slot, name, sprouted, planted_at, sprouted_at FROM seeds WHERE device_key = $1 LIMIT 1', [key]
  );
  if (!r.rowCount) { send(res, 200, { ok: true, seed: null }); return; }
  send(res, 200, { ok: true, seed: seedRowToJson(r.rows[0]) });
}

/* POST /api/seed —— 种下去。
   slot 可传可不传：传了必须是空闲位（前端算好的）；不传由后端随机挑。
   ⚠️ ON CONFLICT DO NOTHING：一台设备重复 POST 不会覆盖已有种子，
   直接把已有的那颗返回去（幂等）。 */
async function apiSeedPlant(req, res) {
  let body;
  try { body = await readBody(req); } catch (e) { send(res, 400, { ok: false, code: 'BAD_REQUEST' }); return; }

  const key = String(body.device_key || '');
  if (!seedDeviceKeyOk(key)) { send(res, 400, { ok: false, code: 'BAD_DEVICE_KEY' }); return; }

  let name = String(body.name || '').trim();
  if (!name) name = '你的种子';
  if (name.length > 6) name = name.slice(0, 6);

  let slot = Number.isInteger(body.slot) ? body.slot : null;
  if (slot !== null && SEED_FREE.indexOf(slot) < 0) {
    send(res, 400, { ok: false, code: 'BAD_SLOT' });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const exist = await client.query(
      'SELECT slot, name, sprouted, planted_at, sprouted_at FROM seeds WHERE device_key = $1', [key]
    );
    if (exist.rowCount) {
      await client.query('ROLLBACK');
      send(res, 200, { ok: true, seed: seedRowToJson(exist.rows[0]), existed: true });
      return;
    }
    if (slot === null) slot = SEED_FREE[Math.floor(Math.random() * SEED_FREE.length)];
    const now = Date.now();
    const ins = await client.query(
      'INSERT INTO seeds (device_key, slot, name, sprouted, planted_at) VALUES ($1,$2,$3,FALSE,$4) RETURNING slot, name, sprouted, planted_at, sprouted_at',
      [key, slot, name, now]
    );
    await client.query('COMMIT');
    send(res, 201, { ok: true, seed: seedRowToJson(ins.rows[0]) });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    /* 23505 = unique_violation：并发下同 device_key 重复插入，重读一次即可 */
    if (String(e.code || '').indexOf('23505') !== -1) {
      const again = await pool.query(
        'SELECT slot, name, sprouted, planted_at, sprouted_at FROM seeds WHERE device_key = $1', [key]
      );
      if (again.rowCount) { send(res, 200, { ok: true, seed: seedRowToJson(again.rows[0]), existed: true }); return; }
    }
    console.error('[seed] plant failed', e.message);
    send(res, 500, { ok: false, code: 'SERVER_ERROR' });
  } finally {
    client.release();
  }
}

/* POST /api/seed/water —— 浇水让它发芽。幂等：已发芽的再浇不报错。 */
async function apiSeedWater(req, res) {
  let body;
  try { body = await readBody(req); } catch (e) { send(res, 400, { ok: false, code: 'BAD_REQUEST' }); return; }

  const key = String(body.device_key || '');
  if (!seedDeviceKeyOk(key)) { send(res, 400, { ok: false, code: 'BAD_DEVICE_KEY' }); return; }

  const now = Date.now();
  /*  WHERE sprouted = FALSE：已发芽的不改 sprouted_at（保留第一次发芽的时间） */
  const r = await pool.query(
    `UPDATE seeds SET sprouted = TRUE, sprouted_at = $2
      WHERE device_key = $1 AND sprouted = FALSE
      RETURNING slot, name, sprouted, planted_at, sprouted_at`,
    [key, now]
  );
  if (r.rowCount) { send(res, 200, { ok: true, seed: seedRowToJson(r.rows[0]) }); return; }

  const cur = await pool.query(
    'SELECT slot, name, sprouted, planted_at, sprouted_at FROM seeds WHERE device_key = $1', [key]
  );
  if (!cur.rowCount) { send(res, 404, { ok: false, code: 'NO_SEED' }); return; }
  send(res, 200, { ok: true, seed: seedRowToJson(cur.rows[0]), existed: true });
}

/* POST /api/event —— 投票 / 留言 / 年轮刻写 / 反馈编辑
   ⚠️ kind 白名单必须跟前端实际会发的对齐：
   前端 logEvent 传 water/unwater/like/unlike，logFbEvent 传 visit，
   fbSync 传 feedback/fbEdit/fbDel/fbMark/fbReply，ringSubmit 传 ring/ringEdit。
   原来漏了 fb* 和 ring*，那些互动会被 400 拒掉。 */
const EVENT_KINDS = new Set([
  'water', 'unwater', 'like', 'unlike',
  'feedback', 'fbEdit', 'fbDel', 'fbMark', 'fbReply',
  'visit', 'ring', 'ringEdit'
]);

async function apiEvent(req, res) {
  let body;
  try { body = await readBody(req); } catch (e) { send(res, 400, { ok: false, code: 'BAD_REQUEST' }); return; }

  const workKey = String(body.work_key || '').trim();
  const kind = String(body.kind || '').trim();
  if (!workKey || !kind) { send(res, 400, { ok: false, code: 'BAD_REQUEST' }); return; }
  if (!EVENT_KINDS.has(kind)) {
    send(res, 400, { ok: false, code: 'BAD_KIND', detail: kind });
    return;
  }

  const author = String(body.author || '').slice(0, 12) || null;
  const bodyTxt = String(body.body || '').slice(0, 2000) || null;
  const now = Date.now();
  const r = await pool.query(
    'INSERT INTO events (work_key, kind, author, body, created_at) VALUES ($1,$2,$3,$4,$5) RETURNING id',
    [workKey, kind, author, bodyTxt, now]
  );
  send(res, 200, { ok: true, id: Number(r.rows[0].id), created_at: now });
}

/* GET /api/events?work_key=xxx —— 互动记录 */
async function apiEvents(res, url) {
  const workKey = url.searchParams.get('work_key');
  /* ⚠️ 2026-12-13：limit 参数校验。
     原来 Math.min(Number(limit||200), 1000) —— 传 -1 或 abc 会让 PG 报
     「LIMIT must not be negative」/ 语法错，返回 500（实测）。
     非法值应该 400，不该 500。 */
  const rawLimit = url.searchParams.get('limit');
  let limit = 200;
  if (rawLimit != null && rawLimit !== '') {
    const n = Number(rawLimit);
    if (!Number.isInteger(n) || n < 1 || n > 1000) {
      send(res, 400, { ok: false, code: 'BAD_LIMIT', detail: 'limit 必须是 1~1000 的整数' });
      return;
    }
    limit = n;
  }
  const r = workKey
    ? await pool.query('SELECT id, work_key, kind, author, body, created_at FROM events WHERE work_key = $1 ORDER BY created_at DESC LIMIT $2', [workKey, limit])
    : await pool.query('SELECT id, work_key, kind, author, body, created_at FROM events ORDER BY created_at DESC LIMIT $1', [limit]);
  send(res, 200, { events: r.rows, total: r.rowCount });
}

/* ── 埋点（PRD F7：访问量 / 峰值 / 加载失败率，当晚就要能出数）── */

/* ⚠️ 2026-12-13 09:35：白名单扩容 —— 颁奖礼方案（docs/颁奖礼方案-1213.md 第四节）要求
   6 个转化漏斗埋点。不加的话后端会 400 拦掉新事件，前端埋点等于白发。 */
const TRACK_KINDS = [
  'pageview', 'load_fail', 'claim_ok', 'claim_fail', 'error',
  /* 转化漏斗：看展 → 点树 → 认领 → 成功窗 → 进社区 → 我的 */
  'enter_seed', 'tree_open', 'claim_open', 'ok_view', 'community_open', 'my_open',
  /* 2026-12-13 21:30：认领后的旅程引导条展示（原来认领完旅程就断了） */
  'claim_guide'
];
const TRACK_PREFIX = 'abf-island-track-v1:';   /* 加盐，免得拿彩虹表反推 IP */

/* IP → 哈希。只存哈希，不存原文（脱敏）。
   挂在反代后面时取 X-Forwarded-For 的第一个地址；直连就走 socket。
   ⚠️ X-Forwarded-For 客户端能伪造，所以只在「对端是本机回环」（= 本机 nginx / 本机压测）时
   才信它；外网直连时一律用 socket 地址，免得有人刷 uv / 峰值。 */
function ipHashOf(req) {
  const peer = (req.socket && req.socket.remoteAddress) || '';
  const isLoopback = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
  let ip = '';
  if (isLoopback) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff) ip = xff.split(',')[0].trim();
    else if (typeof req.headers['x-real-ip'] === 'string') ip = req.headers['x-real-ip'].trim();
  }
  if (!ip) ip = peer;
  if (!ip) return null;
  return crypto.createHash('sha256').update(TRACK_PREFIX + ip).digest('hex').slice(0, 32);
}

/* POST /api/track —— 前端上报。sendBeacon / fetch keepalive 都会打到这里。
   前端是「发完就不管」，所以这里只保证：格式不对返回 400，正常的落库。 */
async function apiTrack(req, res) {
  let body;
  try { body = await readBody(req, 4096); } catch (e) { send(res, 400, { ok: false, code: 'BAD_REQUEST' }); return; }

  const kind = String(body.kind || '').trim();
  if (!TRACK_KINDS.includes(kind)) { send(res, 400, { ok: false, code: 'BAD_KIND' }); return; }

  const detail = body.detail == null ? null : (String(body.detail).slice(0, 200) || null);
  const ua = String(body.ua || req.headers['user-agent'] || '').slice(0, 300) || null;
  const now = Date.now();

  await pool.query(
    'INSERT INTO tracks (kind, detail, ua, ip_hash, created_at) VALUES ($1,$2,$3,$4,$5)',
    [kind, detail, ua, ipHashOf(req), now]
  );
  send(res, 200, { ok: true, kind: kind });
}

/* GET /api/stats —— 运营出数
   可选参数：?minutes=120 只统计最近 N 分钟（默认全部）；?timeline_limit=240

   peak_concurrent 的近似做法（「同时在线」没有精确解）：
     每分钟一个桶 → 数该分钟里不同的 ip_hash → 取最大值。
   uv 只数 pageview 的不同 ip_hash；claim_fail_by_code 按 detail 分组。 */
async function apiStats(res, url) {
  const minutes = Math.max(0, Math.floor(Number(url.searchParams.get('minutes') || 0) || 0));
  const since = minutes ? Date.now() - minutes * 60000 : 0;
  const args = since ? [since] : [];
  const base = since ? 'created_at >= $1' : 'TRUE';
  const tlLimit = Math.min(Math.max(Math.floor(Number(url.searchParams.get('timeline_limit') || 240) || 240), 1), 1440);

  const [byKind, uv, peak, failCodes, tl] = await Promise.all([
    pool.query(`SELECT kind, COUNT(*)::int AS n FROM tracks WHERE ${base} GROUP BY kind`, args),
    pool.query(`SELECT COUNT(DISTINCT ip_hash)::int AS n FROM tracks WHERE ${base} AND kind = 'pageview' AND ip_hash IS NOT NULL`, args),
    pool.query(`SELECT COALESCE(MAX(n), 0)::int AS peak FROM (
      SELECT COUNT(DISTINCT ip_hash) AS n FROM tracks WHERE ${base} AND ip_hash IS NOT NULL GROUP BY created_at / 60000
    ) t`, args),
    pool.query(`SELECT COALESCE(NULLIF(detail, ''), 'UNKNOWN') AS code, COUNT(*)::int AS n
      FROM tracks WHERE ${base} AND kind = 'claim_fail' GROUP BY 1 ORDER BY n DESC`, args),
    pool.query(`SELECT created_at / 60000 AS bucket,
        COUNT(*) FILTER (WHERE kind = 'pageview')::int AS pv,
        COUNT(*) FILTER (WHERE kind IN ('claim_ok', 'claim_fail'))::int AS claims
      FROM tracks WHERE ${base} GROUP BY 1 ORDER BY 1 DESC LIMIT ${tlLimit}`, args)
  ]);

  const n = {};
  byKind.rows.forEach(r => { n[r.kind] = r.n; });
  const pv = n.pageview || 0;
  const loadFail = n.load_fail || 0;
  const attempts = pv + loadFail;   /* 加载尝试 = 成功进到展厅 + 加载失败 */
  const pad = v => String(v).padStart(2, '0');

  send(res, 200, {
    pv: pv,
    uv: uv.rows[0].n,
    peak_concurrent: peak.rows[0].peak,
    load_fail: loadFail,
    /* 加载失败率 = 失败 / 尝试。分母不能只用 pv —— 加载失败的页面根本不会发 pageview */
    load_fail_rate: attempts ? Math.round(loadFail / attempts * 10000) / 10000 : 0,
    claim_ok: n.claim_ok || 0,
    claim_fail: n.claim_fail || 0,
    claim_fail_by_code: failCodes.rows.reduce((m, r) => { m[r.code] = r.n; return m; }, {}),
    error: n.error || 0,
    /* 时间正序（旧 → 新），minute 是本机时区的 HH:MM，ts 是该分钟的毫秒时间戳 */
    timeline: tl.rows.map(r => {
      const ts = Number(r.bucket) * 60000;
      const d = new Date(ts);
      return { minute: pad(d.getHours()) + ':' + pad(d.getMinutes()), pv: r.pv, claims: r.claims, ts: ts };
    }).reverse(),
    window_minutes: minutes || null,
    generated_at: Date.now()
  });
}

/* DELETE /api/event/:id —— 删一条互动记录（年轮刻写用：删自己刻的那句）
   ⚠️ 只允许删 events 表里的行，不碰 claims —— 认领记录不能删。 */
async function apiEventDelete(res, id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) { send(res, 400, { ok: false, code: 'BAD_ID' }); return; }
  const r = await pool.query('DELETE FROM events WHERE id = $1', [n]);
  send(res, 200, { ok: true, deleted: r.rowCount });
}

/* ── 「我的」编辑接口（2026-12-13）────────────────────────────── */

/* GET /api/me —— 我是谁 + 我能编辑的树 + 当前覆盖层 + 恢复码剩余数。
   ⚠️ 一个 token 对应一条认领记录（一个人用自己的暗号认领的树）。
   响应对前端做了三层兜底：trees[] / 顶层 maps / data，字段名以契约为准。 */
async function apiMe(req, res) {
  const token = tokenOf(req);
  if (!token) { unauthorized(res); return; }
  const r = await pool.query(
    'SELECT id, work_key, work_no, nickname, role, species, created_at FROM claims WHERE edit_token_hash = $1 LIMIT 1',
    [sha256(token)]
  );
  if (!r.rowCount) { clearEditCookie(res); unauthorized(res); return; }
  const me = r.rows[0];
  const base = TREES.find(t => t.work_key === me.work_key);
  const ed = await pool.query(
    'SELECT field, value, revision, updated_at FROM tree_edits WHERE work_key = $1',
    [me.work_key]
  );
  const edits = {};
  const revs = {};
  ed.rows.forEach(x => { edits[x.field] = x.value; revs[x.field] = x.revision; });
  const rc = await pool.query(
    'SELECT COUNT(*)::int AS n FROM recovery_codes WHERE work_key = $1 AND claim_id = $2 AND used_at IS NULL',
    [me.work_key, me.id]
  );
  const merged = base ? Object.assign({}, base.payload, edits) : null;
  const tree = {
    work_key: me.work_key,
    work_no: me.work_no,
    title: base ? base.payload.title : null,
    payload: base ? base.payload : null,      /* 台账基线（不含覆盖层） */
    tree: merged,                              /* 合并后的最终值 */
    edits: edits,                              /* {field: value} —— 纯值 */
    revisions: revs,                           /* {field: revision} —— 没编辑过的字段是 0 */
    members: merged ? merged.members : [],
    recovery_remaining: rc.rows[0].n,
    me: { nickname: me.nickname, role: me.role, species: me.species, claimed_at: Number(me.created_at) }
  };
  send(res, 200, {
    ok: true,
    trees: [tree],
    edits: { [me.work_key]: edits },
    revisions: { [me.work_key]: revs },
    recovery_remaining: { [me.work_key]: rc.rows[0].n },
    data: tree
  });
}

/* PATCH /api/tree/:key —— 改一个字段。乐观锁：revision 不匹配返回 409 + 当前值。

   ⚠️ 并发的关键：「先 SELECT 再 UPDATE」是错的 —— 两个人同时读到 revision=3，
   都通过校验，都写 revision=4，后写的把先写的覆盖了，乐观锁形同虚设。
   这里把「读 + 比 + 写」压进**一条 SQL**：
   - 已存在的字段：UPDATE ... WHERE revision = $client，只有一个人能命中；
   - 不存在的字段：INSERT ... ON CONFLICT DO NOTHING，撞 UNIQUE 的那个失败。
   两种情况都只有一条语句真正改到行，另一个 0 行 → 409。
   不同树 / 不同字段之间不共享任何锁，天然隔离。

   ⚠️ 跟 DELETE 的关系：DELETE 已经锁住 / 删掉那一行 tree_edits 时，
   这里的 UPDATE 会等它提交，然后重新求值 WHERE —— 行没了就 0 行 → 409，
   不会「写进已删的行」。反之 PATCH 先到，DELETE 等 PATCH 提交后再删。 */
async function apiTreePatch(req, res, workKey) {
  const auth = await authWorkKey(req, workKey);
  if (!auth) { unauthorized(res); return; }

  let body;
  try { body = await readBody(req); } catch (e) { send(res, 400, { ok: false, code: 'BAD_REQUEST' }); return; }

  const field = String(body.field || '').trim();
  const bad = validateField(field, body.value);
  if (bad) { send(res, 400, { ok: false, code: bad, detail: 'field=' + field }); return; }

  /* 客户端没带 revision 一律当 0（=「我认为这个字段还没人改过」）。
     ⚠️ body.revision 缺失 / null / '' / 非整数 才是 BAD_REVISION；
     只在「确实传了但不是非负整数」时拒。
     顺带说：revision=0 且字段已被删回基线（DELETE 后也是 0），语义一致。 */
  const rawRev = body.revision;
  const clientRev = (rawRev === undefined || rawRev === null || rawRev === '') ? 0 : Number(rawRev);
  if (!Number.isInteger(clientRev) || clientRev < 0) {
    send(res, 400, { ok: false, code: 'BAD_REVISION' }); return;
  }
  const value = normalizeValue(field, body.value);
  const json = JSON.stringify(value);
  const now = Date.now();

  let rev = null;
  if (clientRev === 0) {
    /* 这个字段还没有覆盖层：INSERT。UNIQUE(work_key, field) 兜住并发 */
    const ins = await pool.query(
      `INSERT INTO tree_edits (work_key, field, value, revision, author, created_at, updated_at)
       VALUES ($1,$2,$3::jsonb,1,$4,$5,$5)
       ON CONFLICT (work_key, field) DO NOTHING
       RETURNING revision`,
      [workKey, field, json, auth.nickname, now]
    );
    if (ins.rowCount) rev = ins.rows[0].revision;
  } else {
    const up = await pool.query(
      `UPDATE tree_edits SET value = $1::jsonb, revision = revision + 1, author = $2, updated_at = $3
       WHERE work_key = $4 AND field = $5 AND revision = $6
       RETURNING revision`,
      [json, auth.nickname, now, workKey, field, clientRev]
    );
    if (up.rowCount) rev = up.rows[0].revision;
  }

  if (rev === null) {
    /* 没改到 = revision 过期了。回读当前值给客户端，让它决定覆盖还是放弃 */
    const cur = await pool.query(
      'SELECT value, revision, author, updated_at FROM tree_edits WHERE work_key = $1 AND field = $2',
      [workKey, field]
    );
    const c = cur.rows[0];
    send(res, 409, {
      ok: false, code: 'REVISION_CONFLICT', work_key: workKey, field: field,
      current: {
        value: c ? c.value : null,
        revision: c ? c.revision : 0,
        author: c ? c.author : null,
        updated_at: c ? Number(c.updated_at) : null
      }
    });
    return;
  }

  treesCacheDrop();
  send(res, 200, {
    ok: true, work_key: workKey, field: field, value: value,
    revision: rev, updated_at: now, author: auth.nickname,
    data: { work_key: workKey, field: field, value: value, revision: rev, updated_at: now }
  });
}

/* DELETE /api/tree/:key/edit —— 撤销某字段的编辑，回到台账基线。
   ⚠️ 放事务里做，并锁住这棵树的认领行：跟上传配额、跟另一条撤销串行，
   不同树互不影响。撤销本身是幂等的，撞上并发 PATCH 时以「谁先提交」为准。 */
async function apiTreeEditDelete(req, res, workKey) {
  const auth = await authWorkKey(req, workKey);
  if (!auth) { unauthorized(res); return; }
  let body;
  try { body = await readBody(req); } catch (e) { send(res, 400, { ok: false, code: 'BAD_REQUEST' }); return; }
  const field = String(body.field || '').trim();
  if (!EDITABLE.has(field)) { send(res, 400, { ok: false, code: 'FIELD_NOT_EDITABLE' }); return; }

  const base = TREES.find(t => t.work_key === workKey);
  const baseline = base ? (base.payload[field] === undefined ? null : base.payload[field]) : null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    /* 锁这棵树的认领行：同一棵树的所有编辑/撤销串行，不同树互不影响 */
    await client.query('SELECT id FROM claims WHERE work_key = $1 FOR UPDATE', [workKey]);
    const r = await client.query('DELETE FROM tree_edits WHERE work_key = $1 AND field = $2', [workKey, field]);
    await client.query('COMMIT');
    treesCacheDrop();
    send(res, 200, {
      ok: true, work_key: workKey, field: field, deleted: r.rowCount,
      /* 回退到的台账基线值；revision 归 0，下一次写又从 0 开始 */
      value: baseline, revision: 0,
      data: { work_key: workKey, field: field, deleted: r.rowCount, value: baseline, revision: 0 }
    });
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (e2) { /* 已回滚 */ }
    console.error('edit delete failed', e);
    send(res, 500, { ok: false, code: 'SERVER_ERROR' });
  } finally { client.release(); }
}

/* POST /api/tree/:key/recovery —— 重新生成恢复码（旧的全作废） */
async function apiTreeRecovery(req, res, workKey) {
  const auth = await authWorkKey(req, workKey);
  if (!auth) { unauthorized(res); return; }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const codes = await issueRecoveryCodes(client, workKey, Number(auth.id));
    await client.query('COMMIT');
    send(res, 200, { ok: true, work_key: workKey, codes: codes, data: { codes: codes } });
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (e2) { /* 已回滚 */ }
    console.error('recovery failed', e);
    send(res, 500, { ok: false, code: 'SERVER_ERROR' });
  } finally { client.release(); }
}

/* POST /api/recover —— 用恢复码换设备：发新 token + cookie。

   ⚠️ 一棵树最多 6 个人挂名（各自一个暗号、各自一个 token、各自一套恢复码）。
   原来这里写 `UPDATE claims SET edit_token_hash = $1 WHERE work_key = $2`，
   把队友的 token 一起覆盖了 —— 队友当场掉线，还以为被踢了。
   现在恢复码属于「这条认领记录」：只换回它自己的 token。

   ⚠️ 一次性码的「只能用一次」也必须原子：两个人同时拿同一个码换设备，
   `UPDATE ... WHERE used_at IS NULL RETURNING id` 只有一个人能命中。 */
async function apiRecover(req, res) {
  let body;
  try { body = await readBody(req); } catch (e) { send(res, 400, { ok: false, code: 'BAD_REQUEST' }); return; }
  const code = normalizeRecoveryCode(body.code);
  const workKey = String(body.work_key || '').trim();
  if (!code || !workKey) { send(res, 400, { ok: false, code: 'BAD_REQUEST' }); return; }

  const now = Date.now();
  const token = newToken();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    /* 原子核销：只有 unused 的那一行能被改到 */
    const burnt = await client.query(
      `UPDATE recovery_codes SET used_at = $1
       WHERE work_key = $2 AND code_hash = $3 AND used_at IS NULL
       RETURNING id, claim_id`,
      [now, workKey, sha256(code)]
    );
    if (!burnt.rowCount) {
      await client.query('ROLLBACK');
      unauthorized(res);
      return;
    }
    /* 这套恢复码是给哪条认领记录的？只换回它自己的 token，队友的不动。
       claim_id 为空（老数据）才退回「这棵树最新的一条认领」。 */
    let claimId = burnt.rows[0].claim_id ? Number(burnt.rows[0].claim_id) : 0;
    if (!claimId) {
      const old = await client.query(
        'SELECT id FROM claims WHERE work_key = $1 ORDER BY created_at DESC LIMIT 1', [workKey]
      );
      claimId = old.rowCount ? Number(old.rows[0].id) : 0;
    }
    const cl = claimId
      ? await client.query('SELECT id, work_no, nickname, role FROM claims WHERE id = $1', [claimId])
      : { rowCount: 0 };
    if (!cl.rowCount) {
      await client.query('ROLLBACK');
      unauthorized(res);
      return;
    }
    await client.query('UPDATE claims SET edit_token_hash = $1 WHERE id = $2', [sha256(token), cl.rows[0].id]);
    await client.query('COMMIT');

    setEditCookie(res, token);
    send(res, 200, {
      ok: true, work_key: workKey, work_no: cl.rows[0].work_no,
      nickname: cl.rows[0].nickname, role: cl.rows[0].role,
      data: { work_key: workKey }
    });
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (e2) { /* 已回滚 */ }
    console.error('recover failed', e);
    send(res, 500, { ok: false, code: 'SERVER_ERROR' });
  } finally { client.release(); }
}

/* POST /api/me/revoke —— 退出这台设备（撤销**这个** token，队友的不动） */
async function apiMeRevoke(req, res) {
  const token = tokenOf(req);
  if (!token) { unauthorized(res); return; }
  const r = await pool.query(
    'UPDATE claims SET edit_token_hash = NULL WHERE edit_token_hash = $1', [sha256(token)]
  );
  clearEditCookie(res);
  send(res, 200, { ok: true, revoked: r.rowCount });
}

/* GET /api/upload/:id —— 读上传的图片（公开：详情页要显示）。
   ⚠️ 不做路径穿越：path 是库里存的绝对路径，id 必须是正整数，不接受任何文件名字符串。 */
async function apiUploadRead(req, res, idRaw) {
  const id = Number(idRaw);
  if (!Number.isInteger(id) || id <= 0 || String(id) !== String(idRaw).trim()) {
    send(res, 404, { error: 'not found' }); return;
  }
  const r = await pool.query('SELECT path, mime FROM uploads WHERE id = $1', [id]);
  if (!r.rowCount) { send(res, 404, { error: 'not found' }); return; }
  const row = r.rows[0];
  /* 双保险：只认 uploads 目录里的文件 */
  const full = path.resolve(row.path);
  if (full !== path.join(UPLOAD_DIR, path.basename(full))) { send(res, 404, { error: 'not found' }); return; }
  let st;
  try { st = fs.statSync(full); } catch (e) { send(res, 404, { error: 'file gone' }); return; }
  const etag = '"' + crypto.createHash('sha1').update(id + ':' + st.size + ':' + st.mtimeMs).digest('hex').slice(0, 16) + '"';
  const headers = {
    'Content-Type': row.mime || 'application/octet-stream',
    'Content-Length': st.size,
    ETag: etag,
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*'
  };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return; }
  res.writeHead(200, headers);
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(full).pipe(res);
}

/* POST /api/tree/:key/upload —— 上传图片（multipart/form-data，busboy 流式解析）。

   ⚠️ 为什么不用 base64+JSON：base64 让体积涨 1/3，5MB 的图要 7MB 的请求体，
   还要整块进内存再 JSON.parse，几十个人同时传大图就能把内存顶爆。
   流式：边收边计数，超限立刻断流（req.unpipe + destroy），不落盘。

   ⚠️ 配额（每棵树 15MB）也必须原子：两个人同时传，各自查到还剩 10MB，
   各传 8MB，合计 16MB 就超了。这里在事务里先锁住这棵树的 claims 行再查和写。

   ⚠️ 只收图片，且按**魔数**认类型，不信 Content-Type。
   sharp 装了：统一重编码成 webp、限边 1600 —— 详情页图片体积能降一个数量级；
   sharp 装不上（需要编译环境）就存原图，见 saveImage()。 */
const UPLOAD_DIR = path.join(__dirname, 'uploads');
const UPLOAD_MAX_ONE = 5 * 1024 * 1024;
const UPLOAD_MAX_TREE = 15 * 1024 * 1024;
const UPLOAD_KINDS = new Set(['poster', 'shot', 'photo']);
const UPLOAD_MIME = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

/* 按魔数认类型。返回 mime 或 null。 */
function sniffImage(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'image/jpeg';
  if (buf.slice(0, 3).toString('latin1') === 'GIF') return 'image/gif';
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

/* 落盘。返回 { full, mime, size, reencoded } */
async function saveImage(workKey, buf, mime) {
  if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const stamp = Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
  const safeKey = workKey.replace(/[^\w-]/g, '').slice(0, 40) || 'tree';
  if (sharp) {
    try {
      const out = await sharp(buf)
        .rotate()                                   /* 按 EXIF 摆正，手机拍歪的图不用手动转 */
        .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82, effort: 4 })
        .toBuffer();
      const full = path.join(UPLOAD_DIR, safeKey + '-' + stamp + '.webp');
      fs.writeFileSync(full, out);
      return { full: full, mime: 'image/webp', size: out.length, reencoded: true };
    } catch (e) {
      console.warn('[upload] sharp 处理失败，存原图：' + e.message);
    }
  }
  /* TODO(sharp)：装不上 sharp 时这里存原图。补上 sharp 后上面那段会自动生效，
     不需要再改调用方。 */
  const full = path.join(UPLOAD_DIR, safeKey + '-' + stamp + '.' + (UPLOAD_MIME[mime] || 'bin'));
  fs.writeFileSync(full, buf);
  return { full: full, mime: mime, size: buf.length, reencoded: false };
}

async function apiTreeUpload(req, res, workKey, kindFromQuery) {
  const auth = await authWorkKey(req, workKey);
  if (!auth) { unauthorized(res); return; }

  const ctype = String(req.headers['content-type'] || '');
  if (!/^multipart\/form-data/i.test(ctype)) {
    send(res, 400, { ok: false, code: 'NOT_MULTIPART' }); return;
  }

  let kind = UPLOAD_KINDS.has(kindFromQuery) ? kindFromQuery : 'poster';
  let buf = null;
  let tooBig = false, aborted = false;

  await new Promise(resolve => {
    let bb;
    try {
      bb = Busboy({
        headers: req.headers,
        limits: { files: 1, fileSize: UPLOAD_MAX_ONE, fields: 8, fieldSize: 4096 }
      });
    } catch (e) { resolve(); return; }

    bb.on('field', (name, val) => {
      if (name === 'kind' && UPLOAD_KINDS.has(String(val).trim())) kind = String(val).trim();
    });
    bb.on('file', (name, stream, info) => {
      if (name !== 'file' && name !== 'image' && name !== 'photo') { stream.resume(); return; }
      const chunks = [];
      let size = 0;
      stream.on('data', c => {
        size += c.length;
        if (size > UPLOAD_MAX_ONE) { tooBig = true; return; }   /* busboy 也会 limit，这里双保险 */
        chunks.push(c);
      });
      stream.on('limit', () => { tooBig = true; });
      stream.on('end', () => { if (!tooBig) buf = Buffer.concat(chunks); });
      stream.on('error', () => { aborted = true; });
    });
    bb.on('error', () => { aborted = true; resolve(); });
    bb.on('close', resolve);
    req.pipe(bb);
  });

  if (tooBig) { send(res, 413, { ok: false, code: 'FILE_TOO_LARGE', limit: UPLOAD_MAX_ONE }); return; }
  if (aborted || !buf || !buf.length) { send(res, 400, { ok: false, code: 'EMPTY' }); return; }
  /* 认领记录没了（运营撤销了这条认领）→ 跟鉴权失败一样回 401，不泄露细节 */
  if (!auth.id) { unauthorized(res); return; }

  /* 魔数为准，Content-Type 只做参考 —— 改扩展名上传的「图片」在这里被拦掉 */
  const sniffed = sniffImage(buf);
  if (!sniffed || !UPLOAD_MIME[sniffed]) { send(res, 400, { ok: false, code: 'BAD_MIME' }); return; }

  /* 先处理图（CPU 活，不占事务），再进事务做配额 */
  const saved = await saveImage(workKey, buf, sniffed);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    /* 锁住这棵树的认领行：同一棵树的上传串行，不同树互不影响 */
    await client.query('SELECT id FROM claims WHERE work_key = $1 FOR UPDATE', [workKey]);
    const tot = await client.query('SELECT COALESCE(SUM(size),0)::bigint AS n FROM uploads WHERE work_key = $1', [workKey]);
    const used = Number(tot.rows[0].n);
    if (used + saved.size > UPLOAD_MAX_TREE) {
      await client.query('ROLLBACK');
      try { fs.unlinkSync(saved.full); } catch (e) { /* 删不掉就算了 */ }
      send(res, 413, { ok: false, code: 'TREE_QUOTA', quota: { used: used, limit: UPLOAD_MAX_TREE } });
      return;
    }
    const now = Date.now();
    const ins = await client.query(
      'INSERT INTO uploads (work_key, kind, path, size, mime, author, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [workKey, kind, saved.full, saved.size, saved.mime, auth.nickname, now]
    );
    await client.query('COMMIT');
    const id = Number(ins.rows[0].id);
    send(res, 200, {
      ok: true, id: id, url: '/api/upload/' + id, kind: kind,
      size: saved.size, mime: saved.mime, reencoded: saved.reencoded,
      quota: { used: used + saved.size, limit: UPLOAD_MAX_TREE },
      data: { id: id, url: '/api/upload/' + id, size: saved.size }
    });
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (e2) { /* 已回滚 */ }
    try { fs.unlinkSync(saved.full); } catch (e2) { /* 删不掉就算了 */ }
    console.error('upload failed', e);
    send(res, 500, { ok: false, code: 'SERVER_ERROR' });
  } finally { client.release(); }
}

/* GET /api/health */
async function apiHealth(res) {
  const c = await pool.query('SELECT COUNT(*)::int AS n FROM claims');
  const e = await pool.query('SELECT COUNT(*)::int AS n FROM events');
  const t = await pool.query('SELECT COUNT(*)::int AS n FROM tracks');
  send(res, 200, {
    ok: true,
    db: 'postgresql',
    trees: TREES.length,
    hashes: HASHES.length,
    claims: c.rows[0].n,
    events: e.rows[0].n,
    tracks: t.rows[0].n,
    pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount },
    uptime: Math.round(process.uptime())
  });
}

/* ── 路由 ── */
/* ══════════════════════════════════════════════════════════════════════
   运营补录后台（PRD B7）
   ⚠️ 本段只服务 /api/admin/* 和 /admin.html，不碰认证 / 编辑那套
      （tokenOf / authWorkKey / setEditCookie / tree_edits / recovery_codes / uploads）。
   ══════════════════════════════════════════════════════════════════════ */

/* 一个 key 就够，不做账号体系：优先读环境变量 ADMIN_KEY；
   没设就随机生成一个（每次启动都会变），启动时打印出来给运营。 */
const ADMIN_KEY = String(process.env.ADMIN_KEY || '').trim() || crypto.randomBytes(12).toString('hex');
const ADMIN_KEY_IS_RANDOM = !String(process.env.ADMIN_KEY || '').trim();

console.log('');
console.log('运营后台 key: ' + ADMIN_KEY +
  (ADMIN_KEY_IS_RANDOM ? '   <- ADMIN_KEY 未设置，本次启动随机生成（重启会变）' : '   <- 来自环境变量 ADMIN_KEY'));
console.log('运营后台地址: http://127.0.0.1:' + PORT + '/admin.html?key=' + ADMIN_KEY);
console.log('');

/* 手动补录的 code_hash 前缀：一眼能认出是补录，也保证永远不会跟真暗号哈希撞上 */
const MANUAL_PREFIX = 'MANUAL-';

/* 79 棵树的展示信息（队名 / 作品名 / 应到人数），后台表格和 CSV 用 */
const ADMIN_TREES = TREES.map(t => ({
  work_key: t.work_key,
  work_no: t.payload.work_no,
  group: t.payload.group || '',
  title: t.payload.title || '',
  member_count: Number(t.payload.member_count) || 0
})).sort((a, b) => (a.work_no < b.work_no ? -1 : a.work_no > b.work_no ? 1 : 0));
const ADMIN_TREE_BY_NO = new Map(ADMIN_TREES.map(t => [t.work_no, t]));

function adminSend(res, status, obj, headers) {
  send(res, status, obj, Object.assign({
    'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS'
  }, headers || {}));
}

/* 鉴权：URL 带 ?key=...（也认 X-Admin-Key 头，方便脚本调用）。
   比较用 timingSafeEqual，避免逐字节比较被时序探测。 */
function adminAuthorized(url, req) {
  const got = String(url.searchParams.get('key') || req.headers['x-admin-key'] || '').trim();
  if (!got) return false;
  const a = crypto.createHash('sha256').update(got).digest();
  const b = crypto.createHash('sha256').update(ADMIN_KEY).digest();
  return crypto.timingSafeEqual(a, b);
}

function adminClaimRow(r) {
  const t = ADMIN_TREE_BY_NO.get(r.work_no);
  const manual = String(r.code_hash || '').indexOf(MANUAL_PREFIX) === 0;
  return {
    id: Number(r.id),
    work_key: r.work_key,
    work_no: r.work_no,
    group: t ? t.group : '',
    title: t ? t.title : '',
    role: r.role,
    nickname: r.nickname,
    species: r.species,
    created_at: Number(r.created_at),
    manual: manual
  };
}

/* GET /api/admin/stats —— 实时数：已认领 / 未认领作品 / 失败码 / 峰值 */
async function apiAdminStats(res) {
  const [byWork, byRole, kinds, failCodes, peak, uv] = await Promise.all([
    pool.query(`SELECT work_key,
        COUNT(*)::int AS n,
        COUNT(*) FILTER (WHERE code_hash LIKE 'MANUAL-%')::int AS manual,
        MAX(created_at) AS last_at
      FROM claims GROUP BY work_key`),
    pool.query('SELECT role, COUNT(*)::int AS n FROM claims GROUP BY role'),
    pool.query('SELECT kind, COUNT(*)::int AS n FROM tracks GROUP BY kind'),
    pool.query(`SELECT COALESCE(NULLIF(detail, ''), 'UNKNOWN') AS code, COUNT(*)::int AS n
      FROM tracks WHERE kind = 'claim_fail' GROUP BY 1 ORDER BY n DESC`),
    pool.query(`SELECT COALESCE(MAX(n), 0)::int AS peak FROM (
      SELECT COUNT(DISTINCT ip_hash) AS n FROM tracks WHERE ip_hash IS NOT NULL GROUP BY created_at / 60000
    ) t`),
    pool.query(`SELECT COUNT(DISTINCT ip_hash)::int AS n FROM tracks WHERE kind = 'pageview' AND ip_hash IS NOT NULL`)
  ]);

  const claimedMap = new Map();
  byWork.rows.forEach(r => claimedMap.set(r.work_key, r));

  /* 认领人次按库里真实行数算（含 work_key 不在 79 棵树里的历史行），跟 /api/admin/claims 的 total 对得上 */
  let claimRows = 0, manualRows = 0;
  byWork.rows.forEach(r => { claimRows += r.n; manualRows += r.manual; });
  const perWork = ADMIN_TREES.map(t => {
    const c = claimedMap.get(t.work_key);
    const n = c ? c.n : 0;
    return {
      work_key: t.work_key,
      work_no: t.work_no,
      group: t.group,
      title: t.title,
      member_count: t.member_count,
      claims: n,
      manual: c ? c.manual : 0,
      last_at: c && c.last_at ? Number(c.last_at) : null
    };
  });

  const unclaimed = perWork.filter(w => w.claims === 0).map(w => ({
    work_key: w.work_key, work_no: w.work_no, group: w.group, title: w.title, member_count: w.member_count
  }));

  const k = {};
  kinds.rows.forEach(r => { k[r.kind] = r.n; });
  const roleN = {};
  byRole.rows.forEach(r => { roleN[r.role] = r.n; });

  adminSend(res, 200, {
    ok: true,
    total_works: ADMIN_TREES.length,
    claimed_works: perWork.length - unclaimed.length,
    unclaimed_works: unclaimed.length,
    claim_rows: claimRows,
    manual_claims: manualRows,
    by_role: roleN,
    tree_max: TREE_MAX,
    unclaimed: unclaimed,
    per_work: perWork,
    fail: {
      total: k.claim_fail || 0,
      by_code: failCodes.rows.reduce((m, r) => { m[r.code] = r.n; return m; }, {})
    },
    peak_concurrent: peak.rows[0].peak,
    pv: k.pageview || 0,
    uv: uv.rows[0].n,
    load_fail: k.load_fail || 0,
    error: k.error || 0,
    generated_at: Date.now()
  });
}

/* GET /api/admin/claims —— 全部认领记录（分页）
   ?page=1&page_size=50&q=关键词&work_no=作品010
   ?filter=all|claimed|manual|code|unclaimed
     all/claimed 全部认领记录（默认）；manual 只看补录；code 只看扫码认领；
     unclaimed 没有认领的作品（此时 id 为 null，表格里认领人/时间显示 —） */
async function apiAdminClaims(res, url) {
  const filter = String(url.searchParams.get('filter') || 'all').toLowerCase();
  const q = String(url.searchParams.get('q') || '').trim();
  const workNo = String(url.searchParams.get('work_no') || '').trim();
  const pageSize = Math.min(Math.max(Math.floor(Number(url.searchParams.get('page_size') || 50) || 50), 1), 500);
  let page = Math.max(Math.floor(Number(url.searchParams.get('page') || 1) || 1), 1);

  if (filter === 'unclaimed') {
    const r = await pool.query('SELECT DISTINCT work_key FROM claims');
    const claimed = new Set(r.rows.map(x => x.work_key));
    let list = ADMIN_TREES.filter(t => !claimed.has(t.work_key));
    if (workNo) list = list.filter(t => t.work_no === workNo);
    if (q) {
      const needle = q.toLowerCase();
      list = list.filter(t => (t.work_no + ' ' + t.group + ' ' + t.title).toLowerCase().indexOf(needle) >= 0);
    }
    const total = list.length;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    if (page > pages) page = pages;
    const items = list.slice((page - 1) * pageSize, page * pageSize).map(t => ({
      id: null, work_key: t.work_key, work_no: t.work_no, group: t.group, title: t.title,
      role: null, nickname: null, species: null, created_at: null, manual: false
    }));
    adminSend(res, 200, { ok: true, filter: filter, page: page, page_size: pageSize, total: total, pages: pages, items: items });
    return;
  }

  const where = [];
  const args = [];
  if (filter === 'manual') where.push("code_hash LIKE 'MANUAL-%'");
  else if (filter === 'code') where.push("code_hash NOT LIKE 'MANUAL-%'");
  if (workNo) { args.push(workNo); where.push('work_no = $' + args.length); }
  if (q) {
    args.push('%' + q + '%');
    where.push('(work_no ILIKE $' + args.length + ' OR nickname ILIKE $' + args.length + ' OR work_key ILIKE $' + args.length + ')');
  }
  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';

  const totalR = await pool.query('SELECT COUNT(*)::int AS n FROM claims ' + whereSql, args);
  const total = totalR.rows[0].n;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (page > pages) page = pages;

  const r = await pool.query(
    'SELECT id, work_key, work_no, code_hash, role, nickname, species, created_at FROM claims ' + whereSql +
    ' ORDER BY created_at DESC, id DESC LIMIT $' + (args.length + 1) + ' OFFSET $' + (args.length + 2),
    args.concat([pageSize, (page - 1) * pageSize])
  );
  adminSend(res, 200, {
    ok: true, filter: filter, page: page, page_size: pageSize, total: total, pages: pages,
    items: r.rows.map(adminClaimRow)
  });
}

/* POST /api/admin/claim —— 手动补录 {work_no, nickname, role?, species?}
   不消耗暗号：直接往 claims 插一行，code_hash = 'MANUAL-' + 随机串。
   · 真暗号照旧能用（UNIQUE 约束在 code_hash 上，补录行的哈希跟真哈希不可能撞）
   · 补录行可识别（manual=true）、可撤销（DELETE /api/admin/claim/:id）
   ⚠️ 一样要查 TREE_MAX —— 补录不能把树挂爆。 */
async function apiAdminClaimCreate(req, res) {
  let body;
  try { body = await readBody(req, 8192); } catch (e) { adminSend(res, 400, { ok: false, code: 'BAD_REQUEST' }); return; }

  const workNo = String(body.work_no || '').trim();
  const nickname = String(body.nickname || '').trim();
  const species = String(body.species || '').trim() || null;
  const role = String(body.role || 'member').trim() === 'captain' ? 'captain' : 'member';

  const tree = ADMIN_TREE_BY_NO.get(workNo);
  if (!tree) { adminSend(res, 404, { ok: false, code: 'TREE_NOT_FOUND', detail: workNo }); return; }
  if (!nickname) { adminSend(res, 400, { ok: false, code: 'NO_NAME' }); return; }
  if (nickname.length > 12) { adminSend(res, 400, { ok: false, code: 'NAME_TOO_LONG' }); return; }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    /* /api/claim 只锁认领行（这棵树一条认领都没有时锁不住任何行），补录和扫码仍可能交错。
       所以补录事务里直接给 claims 表加 SHARE ROW EXCLUSIVE 锁：它跟 INSERT 互斥，
       几毫秒内保证「数完再插」是准的，TREE_MAX 不会被补录突破。
       （不影响纯查询；只在这几毫秒内挡一下并发插入） */
    await client.query('LOCK TABLE claims IN SHARE ROW EXCLUSIVE MODE');

    const cnt = await client.query('SELECT COUNT(*)::int AS n FROM claims WHERE work_key = $1', [tree.work_key]);
    if (cnt.rows[0].n >= TREE_MAX) {
      await client.query('ROLLBACK');
      adminSend(res, 409, { ok: false, code: 'TREE_FULL', work_no: workNo, claimed_count: cnt.rows[0].n, tree_max: TREE_MAX });
      return;
    }

    const codeHash = MANUAL_PREFIX + crypto.randomBytes(12).toString('hex');
    const now = Date.now();
    const ins = await client.query(
      'INSERT INTO claims (work_key, work_no, code_hash, role, nickname, species, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [tree.work_key, workNo, codeHash, role, nickname, species, now]
    );
    await client.query('COMMIT');

    console.log('[admin] 手动补录: ' + workNo + ' / ' + nickname + ' / ' + role + ' / claim#' + ins.rows[0].id);
    adminSend(res, 200, {
      ok: true,
      manual: true,
      claim_id: Number(ins.rows[0].id),
      work_key: tree.work_key,
      work_no: workNo,
      role: role,
      nickname: nickname,
      species: species,
      created_at: now,
      claimed_count: cnt.rows[0].n + 1,
      tree_max: TREE_MAX
    });
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (e2) { /* 已回滚 */ }
    if (e.code === '23505') { adminSend(res, 409, { ok: false, code: 'DUPLICATE' }); return; }
    console.error('[admin] 补录失败', e);
    adminSend(res, 500, { ok: false, code: 'SERVER_ERROR' });
  } finally {
    client.release();
  }
}

/* DELETE /api/admin/claim/:id —— 撤销一条认领记录（误操作补救）
   撤销补录：那一行直接没了。
   撤销扫码认领：code_hash 也一起释放，那个人重新扫码 / 输入暗号还能再认领。 */
async function apiAdminClaimDelete(res, idRaw) {
  const id = Number(idRaw);
  if (!Number.isInteger(id) || id <= 0) { adminSend(res, 400, { ok: false, code: 'BAD_ID' }); return; }
  const r = await pool.query(
    'DELETE FROM claims WHERE id = $1 RETURNING id, work_no, nickname, code_hash', [id]
  );
  if (!r.rowCount) { adminSend(res, 404, { ok: false, code: 'NOT_FOUND' }); return; }
  const manual = String(r.rows[0].code_hash || '').indexOf(MANUAL_PREFIX) === 0;
  console.log('[admin] 撤销认领: claim#' + id + ' / ' + r.rows[0].work_no + ' / ' + r.rows[0].nickname + (manual ? '（补录）' : '（扫码，暗号已释放）'));
  adminSend(res, 200, {
    ok: true,
    deleted: r.rowCount,
    id: Number(r.rows[0].id),
    work_no: r.rows[0].work_no,
    nickname: r.rows[0].nickname,
    manual: manual,
    freed_code: !manual
  });
}

/* CSV 单元格：转义引号 / 逗号 / 换行；开头是 = + - @ 的加撇号，防止 Excel 当公式执行 */
function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function fmtTime(ms) {
  if (!ms) return '';
  const d = new Date(Number(ms));
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
    p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

/* GET /api/admin/export —— 导出认领名单 CSV（带 BOM，Excel 直接双击不乱码） */
async function apiAdminExport(res) {
  const r = await pool.query(
    'SELECT id, work_key, work_no, code_hash, role, nickname, species, created_at FROM claims ORDER BY work_no, created_at, id'
  );
  const lines = [['记录ID', '作品编号', '队名', '作品名', '认领人', '身份', '方式', '认领时间', '作品KEY', '树种'].join(',')];
  r.rows.forEach(row => {
    const t = ADMIN_TREE_BY_NO.get(row.work_no);
    const manual = String(row.code_hash || '').indexOf(MANUAL_PREFIX) === 0;
    lines.push([
      row.id, row.work_no, t ? t.group : '', t ? t.title : '', row.nickname,
      row.role === 'captain' ? '队长' : '队员',
      manual ? '运营补录' : '扫码认领',
      fmtTime(row.created_at), row.work_key, row.species || ''
    ].map(csvCell).join(','));
  });
  const body = '\uFEFF' + lines.join('\r\n') + '\r\n';
  const name = 'abf-claims-' + fmtTime(Date.now()).replace(/[-: ]/g, '') + '.csv';
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="' + name + '"',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(body);
}

/* GET /admin.html —— 后台页面本身（纯静态壳，不含数据；数据都要 key） */
function serveAdminPage(req, res) {
  const file = path.join(__dirname, 'admin.html');
  let st;
  try { st = fs.statSync(file); } catch (e) { send(res, 404, { error: 'admin.html 不存在' }); return; }
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': st.size,
    'Cache-Control': 'no-store',
    'X-Served-By': 'abf-api'
  });
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(file).pipe(res);
}

/* /api/admin/* 统一入口：先鉴权，再分发 */
async function adminRoute(req, res, url, p) {
  if ((p === '/admin' || p === '/admin.html') && (req.method === 'GET' || req.method === 'HEAD')) {
    serveAdminPage(req, res);
    return;
  }

  if (!adminAuthorized(url, req)) {
    adminSend(res, 401, { ok: false, code: 'BAD_KEY', hint: 'URL 带 ?key=<ADMIN_KEY>，见服务端启动日志' });
    return;
  }

  if (p === '/api/admin/stats' && req.method === 'GET') { await apiAdminStats(res); return; }
  if (p === '/api/admin/claims' && req.method === 'GET') { await apiAdminClaims(res, url); return; }
  if (p === '/api/admin/export' && req.method === 'GET') { await apiAdminExport(res); return; }
  if (p === '/api/admin/claim' && req.method === 'POST') { await apiAdminClaimCreate(req, res); return; }
  if (p.indexOf('/api/admin/claim/') === 0 && req.method === 'DELETE') {
    await apiAdminClaimDelete(res, decodeURIComponent(p.slice('/api/admin/claim/'.length)));
    return;
  }
  adminSend(res, 404, { ok: false, code: 'ADMIN_NOT_FOUND' });
}

/* 运营后台入口（/api/admin/* 与 /admin.html 见上方 B7 段） */
const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type,Authorization'
      });
      res.end();
      return;
    }

    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    /* ── 限流 ──
       ⚠️⚠️ 只限「写接口里的真写操作」，读接口和埋点一律不限。

       现场 500-600 人共用会场 Wi-Fi 的一个 NAT 出口 IP：
       - 按 IP 限流 → 500 人同时认领/投票/浏览，全部被算成同一个人 → 集体 429
       - 读接口 500 人 × 首屏 8 个请求，集中在 10 秒 = 24000 次/分钟 → 远超任何合理阈值
       - /api/track 是 POST，500 人同时 pageview 是正常行为，不能限

       真正防刷靠：188 条哈希空间 + UNIQUE(code_hash) + TREE_MAX=6 + 昵称长度限制。
       限流只兜「单设备恶意刷」，阈值放到 300 次/分钟/（IP+UA）。
       admin 后台不限流（运营要能应急操作）。 */
    if (p.indexOf('/api/admin/') !== 0 && p !== '/admin' && p !== '/admin.html') {
      const isRealWrite = (req.method === 'POST' || req.method === 'PATCH' || req.method === 'DELETE')
        && p !== '/api/track';   /* 埋点不限 */
      if (p.indexOf('/api/') === 0 && isRealWrite && !rateLimit(req, res, 'write')) return;
    }

    /* 运营补录后台（PRD B7）：/api/admin/* 与 /admin.html 都走 adminRoute */
    if (p.indexOf('/api/admin/') === 0 || p === '/admin' || p === '/admin.html') {
      return await adminRoute(req, res, url, p);
    }

    if (p === '/api/health' && req.method === 'GET') return await apiHealth(res);
    if (p === '/api/trees' && req.method === 'GET') return apiTrees(res);
    if (p === '/api/claims' && req.method === 'GET') return await apiClaims(res);
    if (p === '/api/events' && req.method === 'GET') return await apiEvents(res, url);
    if (p === '/api/claim' && req.method === 'POST') return await apiClaim(req, res);
    if (p === '/api/event' && req.method === 'POST') return await apiEvent(req, res);
    if (p.startsWith('/api/event/') && req.method === 'DELETE') {
      return await apiEventDelete(res, decodeURIComponent(p.slice('/api/event/'.length)));
    }
    if (p === '/api/track' && req.method === 'POST') return await apiTrack(req, res);
    if (p === '/api/stats' && req.method === 'GET') return await apiStats(res, url);
    /* 观众种子（2026-12-13） */
    if (p === '/api/seed' && req.method === 'GET') return await apiSeedGet(res, url);
    if (p === '/api/seed' && req.method === 'POST') return await apiSeedPlant(req, res);
    if (p === '/api/seed/water' && req.method === 'POST') return await apiSeedWater(req, res);


    /* ── 「我的」编辑能力 ── */
    if (p === '/api/me' && req.method === 'GET') return await apiMe(req, res);
    if (p === '/api/me/revoke' && req.method === 'POST') return await apiMeRevoke(req, res);
    if (p === '/api/recover' && req.method === 'POST') return await apiRecover(req, res);
    if (p.startsWith('/api/upload/') && (req.method === 'GET' || req.method === 'HEAD')) {
      return await apiUploadRead(req, res, decodeURIComponent(p.slice('/api/upload/'.length)));
    }
    if (p.startsWith('/api/tree/')) {
      const rest = decodeURIComponent(p.slice('/api/tree/'.length));
      const slash = rest.indexOf('/');
      const key = slash < 0 ? rest : rest.slice(0, slash);
      const tail = slash < 0 ? '' : rest.slice(slash + 1);
      if (tail === '' && req.method === 'PATCH') return await apiTreePatch(req, res, key);
      if (tail === 'edit' && req.method === 'DELETE') return await apiTreeEditDelete(req, res, key);
      if (tail === 'recovery' && req.method === 'POST') return await apiTreeRecovery(req, res, key);
      if (tail === 'upload' && req.method === 'POST') {
        return await apiTreeUpload(req, res, key, String(url.searchParams.get('kind') || '').trim());
      }
      send(res, 404, { ok: false, code: 'NOT_FOUND' });
      return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, decodeURIComponent(p));

    send(res, 405, { error: 'method not allowed' });
  } catch (e) {
    console.error('request failed', e);
    if (!res.headersSent) send(res, 500, { error: 'internal', detail: String(e.message || e) });
  }
});

/* ── 启动 ── */
/* ⚠️ 未捕获的异常不能让进程直接死掉 —— 500 人同时访问时，
   一个请求抛错就把整个服务带走，现场没法补救。
   记日志 + 继续跑；真要退出的情况（比如端口被占）走下面的 catch。 */
process.on('uncaughtException', e => {
  console.error('[fatal] 未捕获异常（进程继续）：', e && e.stack || e);
});
process.on('unhandledRejection', e => {
  console.error('[fatal] 未处理的 Promise 拒绝（进程继续）：', e && e.stack || e);
});

initDb().then(() => {
  server.on('error', e => {
    console.error('[server] 监听出错：' + e.message);
    process.exit(1);
  });
  server.listen(PORT, '127.0.0.1', () => {
    console.log('');
    console.log('ABF 森林展厅后端已启动（PostgreSQL）');
    console.log('  地址: http://127.0.0.1:' + PORT + '/');
    console.log('  数据库: ' + DATABASE_URL.replace(/:[^:@]+@/, ':****@'));
    console.log('');
    console.log('已载入 ' + TREES.length + ' 棵树、' + HASHES.length + ' 条暗号哈希');
    console.log('  work_no 覆盖: ' + new Set(TREES.map(t => t.payload.work_no)).size + ' 个');
    console.log('');
    console.log('接口:');
    console.log('  GET  /api/health   GET  /api/trees   GET  /api/claims');
    console.log('  GET  /api/events   POST /api/claim   POST /api/event');
    console.log('  POST /api/track    GET  /api/stats   （埋点：访问量 / 峰值 / 加载失败率）');
    console.log('');
    console.log('编辑能力（有树的人改自己的作品）：');
    console.log('  GET    /api/me                 我能编辑的树 + 覆盖层 + 恢复码剩余数');
    console.log('  PATCH  /api/tree/:key          改字段 {field,value,revision}，乐观锁 409');
    console.log('  DELETE /api/tree/:key/edit     撤销某字段，回到台账基线');
    console.log('  POST   /api/tree/:key/upload   multipart 上传图片（5MB/张，15MB/树）');
    console.log('  POST   /api/tree/:key/recovery 重发 6 个恢复码');
    console.log('  POST   /api/recover            恢复码换设备 {code,work_key}');
    console.log('  POST   /api/me/revoke          退出这台设备');
    console.log('  GET    /api/upload/:id         读上传的图片（公开）');
    console.log('  图片处理: ' + (sharp ? 'sharp 已启用 → 统一转 webp、限边 1600' : 'sharp 不可用 → 存原图'));
    console.log('');
    console.log('运营补录后台（PRD B7），URL 都带 ?key=' + ADMIN_KEY);
    console.log('  GET    /api/admin/stats          实时数 / 未认领作品 / 失败码');
    console.log('  GET    /api/admin/claims         全部认领记录（分页）');
    console.log('  POST   /api/admin/claim          手动补录 {work_no, nickname}');
    console.log('  DELETE /api/admin/claim/:id      撤销一条认领');
    console.log('  GET    /api/admin/export         导出 CSV');
    console.log('  页面:  /admin.html?key=' + ADMIN_KEY);
  });
}).catch(e => {
  console.error('启动失败：' + e.message);
  process.exit(1);
});
