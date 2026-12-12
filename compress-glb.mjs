/* 压缩 GLB 里的贴图：PNG → WebP，缩到 512px。
   ez-tree 导出的贴图是原图 PNG（6.2-6.8 MB/个），要压到合理大小。

   跑：node compress-glb.mjs
   输入 hall/models-new/*.glb → 输出 hall/models/*.glb */

import fs from 'fs';
import path from 'path';
import sharp from 'sharp';

const IN_DIR = 'hall/models-new';
const OUT_DIR = 'hall/models';
const MAX_SIZE = 512;      /* 贴图长边上限 */
const QUALITY = 82;        /* WebP 质量 */

if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });

/* GLB = 12 字节头 + JSON chunk + BIN chunk */
function parseGLB(buf) {
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.slice(20, 20 + jsonLen).toString('utf8'));
  const binStart = 20 + jsonLen + 8;
  const binLen = buf.readUInt32LE(20 + jsonLen);
  const bin = buf.slice(binStart, binStart + binLen);
  return { json, bin };
}

function writeGLB(json, bin) {
  let jsonStr = JSON.stringify(json);
  /* JSON chunk 要 4 字节对齐 */
  const pad = (4 - (Buffer.byteLength(jsonStr, 'utf8') % 4)) % 4;
  jsonStr += ' '.repeat(pad);
  const jsonBuf = Buffer.from(jsonStr, 'utf8');

  const binPad = (4 - (bin.length % 4)) % 4;
  const binBuf = Buffer.concat([bin, Buffer.alloc(binPad, 0)]);

  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546C67, 0);       /* 'glTF' */
  head.writeUInt32LE(2, 4);                /* version */
  head.writeUInt32LE(12 + 8 + jsonBuf.length + 8 + binBuf.length, 8);

  const jsonChunk = Buffer.alloc(8);
  jsonChunk.writeUInt32LE(jsonBuf.length, 0);
  jsonChunk.writeUInt32LE(0x4E4F534A, 4);  /* 'JSON' */

  const binChunk = Buffer.alloc(8);
  binChunk.writeUInt32LE(binBuf.length, 0);
  binChunk.writeUInt32LE(0x004E4942, 4);   /* 'BIN\0' */

  return Buffer.concat([head, jsonChunk, jsonBuf, binChunk, binBuf]);
}

const results = [];
for (const f of fs.readdirSync(IN_DIR).filter(x => x.endsWith('.glb'))) {
  const src = path.join(IN_DIR, f);
  const { json, bin } = parseGLB(fs.readFileSync(src));

  /* 收集要保留的 bufferView：非贴图的原样保留，贴图的替换 */
  const imgViews = new Set((json.images || []).map(im => im.bufferView));
  const newChunks = [];     /* 新的 BIN 内容，按顺序 */
  let offset = 0;

  /* 按 bufferView 索引顺序重建 BIN */
  const viewMap = new Map();
  for (let i = 0; i < (json.bufferViews || []).length; i++) {
    const bv = json.bufferViews[i];
    const chunk = bin.slice(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
    viewMap.set(i, { bv, chunk });
  }

  let savedKB = 0;
  for (const [idx, { bv, chunk }] of viewMap) {
    const isImg = imgViews.has(idx);
    if (!isImg) {
      newChunks.push({ idx, data: chunk, origBv: bv });
      continue;
    }
    /* 压贴图 */
    try {
      const meta = await sharp(chunk).metadata();
      const scale = Math.min(1, MAX_SIZE / Math.max(meta.width || 1, meta.height || 1));
      const w = Math.max(1, Math.round((meta.width || MAX_SIZE) * scale));
      const h = Math.max(1, Math.round((meta.height || MAX_SIZE) * scale));
      const out = await sharp(chunk)
        .resize(w, h, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: QUALITY })
        .toBuffer();
      savedKB += Math.round((chunk.length - out.length) / 1024);
      newChunks.push({ idx, data: out, origBv: bv, isImg: true, w, h });
    } catch (e) {
      console.log('    ⚠️ 压不动 bufferView ' + idx + ': ' + String(e.message).slice(0, 80));
      newChunks.push({ idx, data: chunk, origBv: bv });
    }
  }

  /* 重排 BIN + 更新 bufferView 偏移 */
  const parts = [];
  let off = 0;
  for (const c of newChunks) {
    const pad = (4 - (c.data.length % 4)) % 4;
    const padded = Buffer.concat([c.data, Buffer.alloc(pad, 0)]);
    json.bufferViews[c.idx].byteOffset = off;
    json.bufferViews[c.idx].byteLength = c.data.length;
    parts.push(padded);
    off += padded.length;
  }
  const newBin = Buffer.concat(parts);

  /* 图片 mimeType 改成 webp */
  (json.images || []).forEach(im => { im.mimeType = 'image/webp'; });

  /* ⚠️ WebP 要显式声明扩展 */
  json.extensionsUsed = Array.from(new Set([...(json.extensionsUsed || []), 'EXT_texture_webp']));
  json.extensionsRequired = Array.from(new Set([...(json.extensionsRequired || []), 'EXT_texture_webp']));
  /* 每个 texture 的 source 要包一层 EXT_texture_webp */
  (json.textures || []).forEach((t, i) => {
    const src = t.source;
    if (src === undefined) return;
    json.textures[i] = { sampler: t.sampler, extensions: { EXT_texture_webp: { source: src } } };
  });

  const outBuf = writeGLB(json, newBin);
  const outPath = path.join(OUT_DIR, f);
  fs.writeFileSync(outPath, outBuf);

  const inKB = Math.round(fs.statSync(src).size / 1024);
  const outKB = Math.round(outBuf.length / 1024);
  results.push({ f, inKB, outKB, savedKB });
  console.log(`${f.padEnd(12)} ${String(inKB).padStart(6)}KB → ${String(outKB).padStart(5)}KB  省 ${savedKB}KB`);
}

const tIn = results.reduce((s, r) => s + r.inKB, 0);
const tOut = results.reduce((s, r) => s + r.outKB, 0);
console.log('');
console.log(`合计 ${(tIn / 1024).toFixed(2)} MB → ${(tOut / 1024).toFixed(2)} MB（降 ${Math.round((1 - tOut / tIn) * 100)}%）`);
console.log(`原来（纯色模型）1.95 MB`);
console.log('');
console.log('⚠️ 旧模型已备份？  cp hall/models/*.glb hall/models-old/');
