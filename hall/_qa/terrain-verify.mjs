// 地形 / 水面 / 石头 验证（terrain2）
// ⚠️ 结尾 b.close()，绝不按进程名杀 chrome（见 README-不要杀浏览器.md）
import puppeteer from 'puppeteer-core';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = [];
const ok = (n, c, x = '') => { log.push((c ? 'PASS' : 'FAIL') + '  ' + n + (x ? '  → ' + x : '')); return c; };

const OUT = 'D:\\12412\\ai-xiangshan-dev\\hall\\_qa';
const URL = 'http://127.0.0.1:8788/';

const b = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: 'new', protocolTimeout: 600000,
  args: ['--no-sandbox', '--window-size=1440,900', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
  defaultViewport: { width: 1440, height: 900 }
});
const p = await b.newPage();
const errs = [], cons = [];
p.on('pageerror', e => errs.push('pageerror: ' + e.message));
p.on('console', m => { if (m.type() === 'error') cons.push('console.error: ' + m.text()); });
p.on('requestfailed', r => cons.push('requestfailed: ' + r.url().slice(0, 120)));

await p.goto(URL, { waitUntil: 'domcontentloaded', timeout: 120000 });
await p.waitForFunction(() => document.getElementById('loading').className === 'off', { timeout: 90000 });
await sleep(3000);

ok('页面 0 pageerror', errs.length === 0, errs.join(' | '));
ok('页面 0 console.error', cons.length === 0, cons.join(' | '));

/* ── 场景自检：把相机推到能同时看到展区 + 坡 + 水面的位置 ── */
const shots = [];
const shoot = async (name) => {
  const f = OUT + '\\' + name + '.png';
  await p.screenshot({ path: f });
  shots.push(f);
  return f;
};

await shoot('terrain-1-panorama');

/* 拉远：看全岛（水面、坡、远景林带） */
await p.mouse.move(720, 450);
for (let i = 0; i < 14; i++) { await p.mouse.wheel({ deltaY: 240 }); await sleep(60); }
await sleep(900);
await shoot('terrain-2-island-wide');

/* 滚回去 */
for (let i = 0; i < 14; i++) { await p.mouse.wheel({ deltaY: -240 }); await sleep(60); }
await sleep(900);

/* 贴近地面看石头 + 噪声混色有没有方块感 */
await p.evaluate(() => { window.scrollTo(0, 0); });
await sleep(300);

/* ── 拾取回归：点树还能点中 ──
   在页面里直接投影每棵树的树冠中心，逐棵用真实鼠标事件点它，
   看打开的详情页是不是这棵树。 */
const targets = await p.evaluate(() => {
  // 页面没暴露 WORKS，只能靠屏幕上的树牌/树 —— 退而求其次：扫一圈点，看能不能点出详情页
  return { hasSheet: !!document.getElementById('sheet'), hasMask: !!document.getElementById('mask') };
});

/* 扫点：按网格在展区范围里点，记录每次是否打开 sheet，以及 sheet 标题 */
const hits = [];
for (let y = 200; y <= 700; y += 50) {
  for (let x = 300; x <= 1140; x += 60) {
    await p.mouse.click(x, y);
    await sleep(70);
    const st = await p.evaluate(() => {
      const s = document.getElementById('sheet');
      const open = s && !s.hidden;
      const t = open ? (s.querySelector('h3, .shTitle, [data-title]') || {}).textContent : '';
      return { open, title: (t || '').trim().slice(0, 24) };
    });
    if (st.open) hits.push({ x, y, title: st.title });
    if (st.open) {
      await p.evaluate(() => { const m = document.getElementById('mask'); if (m && !m.hidden) m.click(); });
      await sleep(60);
    }
  }
}
ok('点树能点中（扫点里至少点开 10 棵树）', hits.length >= 10, '点开 ' + hits.length + ' 次，例：' + hits.slice(0, 4).map(h => h.title).join(' / '));

/* 点一下中心水杉 */
await p.mouse.click(720, 430);
await sleep(400);
const centerOpen = await p.evaluate(() => { const c = document.getElementById('centerPanel'); return !!(c && !c.hidden); });
ok('中心水杉仍可点中', centerOpen);
if (centerOpen) { await p.mouse.click(720, 430); await sleep(200); }

await p.screenshot({ path: OUT + '\\terrain-3-after-pick.png' });
shots.push(OUT + '\\terrain-3-after-pick.png');

ok('收尾仍 0 错误', errs.length === 0 && cons.length === 0, errs.concat(cons).join(' | '));

console.log(log.join('\n'));
console.log('SHOTS:\n' + shots.join('\n'));
await b.close();
