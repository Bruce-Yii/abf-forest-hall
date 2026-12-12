#!/usr/bin/env node
/**
 * 把 JSON 里的 base64 图片（poster / demoImg / photos）抽成文件。
 * 目的：JSON 从 3.7MB 降到几百 KB，首屏快；图片改成懒加载。
 *
 * 跑完 JSON 里只剩路径：poster: 'img/legacy/xxx.jpg'
 */
const fs = require('fs');
const path = require('path');

const JSON_PATH = path.join(__dirname, 'hall', 'forest_works_79.json');
const OUT_DIR = path.join(__dirname, 'hall', 'img', 'legacy');

if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });

const rows = JSON.parse(fs.readFileSync(JSON_PATH, 'utf8'));
let nPoster = 0, nDemo = 0, nPhoto = 0;
const before = fs.statSync(JSON_PATH).size;

function extOf(dataUri) {
  const m = /^data:(image\/[a-z+]+);/i.exec(dataUri || '');
  if (!m) return 'jpg';
  const t = m[1].toLowerCase();
  return { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png',
           'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg' }[t] || 'jpg';
}

rows.forEach(w => {
  const p = w.payload;
  const key = (p.work_no || w.work_key).replace(/[^\w一-龥]/g, '');

  if (p.poster && /^data:/.test(p.poster)) {
    const ext = extOf(p.poster);
    const fn = key + '-poster.' + ext;
    fs.writeFileSync(path.join(OUT_DIR, fn), Buffer.from(p.poster.split(',')[1], 'base64'));
    p.poster = 'img/legacy/' + fn;
    nPoster++;
  }
  if (p.demoImg && /^data:/.test(p.demoImg)) {
    const ext = extOf(p.demoImg);
    const fn = key + '-demo.' + ext;
    fs.writeFileSync(path.join(OUT_DIR, fn), Buffer.from(p.demoImg.split(',')[1], 'base64'));
    p.demoImg = 'img/legacy/' + fn;
    nDemo++;
  }
  if (Array.isArray(p.photos)) {
    p.photos = p.photos.map((ph, i) => {
      if (!ph || !/^data:/.test(ph)) return ph;
      const ext = extOf(ph);
      const fn = key + '-photo' + (i + 1) + '.' + ext;
      fs.writeFileSync(path.join(OUT_DIR, fn), Buffer.from(ph.split(',')[1], 'base64'));
      nPhoto++;
      return 'img/legacy/' + fn;
    });
  }
});

fs.writeFileSync(JSON_PATH, JSON.stringify(rows), 'utf8');
const after = fs.statSync(JSON_PATH).size;

console.log('抽出文件：');
console.log('  poster  ' + nPoster + ' 张');
console.log('  demoImg ' + nDemo + ' 张');
console.log('  photos  ' + nPhoto + ' 张');
console.log('');
console.log('JSON: ' + (before / 1048576).toFixed(2) + ' MB → ' + (after / 1024).toFixed(0) + ' KB');
console.log('img/legacy: ' + fs.readdirSync(OUT_DIR).length + ' 个文件，' +
  (fs.readdirSync(OUT_DIR).reduce((s, f) => s + fs.statSync(path.join(OUT_DIR, f)).size, 0) / 1048576).toFixed(2) + ' MB');
