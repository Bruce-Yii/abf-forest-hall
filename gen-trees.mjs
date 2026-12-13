#!/usr/bin/env node
/**
 * gen-trees.mjs —— 用 @dgreenheck/ez-tree (MIT, dgreenheck) 生成 5 个带贴图的树种 GLB，
 * 替换 hall/models/{oak,maple,willow,pine,ginkgo}.glb。
 *
 *   node gen-trees.mjs                    # 生成到 hall/models/
 *   node gen-trees.mjs --out hall/models-new
 *   node gen-trees.mjs --only oak,pine
 *
 * 为什么需要垫片：ez-tree 在模块顶层就 new THREE.TextureLoader().load()（走
 * document.createElementNS('img')），GLTFExporter 又要 canvas / ImageData /
 * FileReader。Node 里都没有，所以下面第 1 段装了最小实现 —— 这些垫片只在本进程里，
 * 不碰页面。
 *
 * 贴图：全部用 sharp 压成 512px WebP（EXT_texture_webp，页面 vendored GLTFLoader
 * r160 自带这个扩展）。叶片 tint 烘进贴图（sRGB 增益），材质 color 保持白色 ——
 * 直接把 tint 写成 baseColorFactor 会在线性空间和贴图相乘，叶子会黑掉。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const ASSETS = path.join(ROOT, 'node_modules', '@dgreenheck', 'ez-tree', 'src', 'lib', 'assets');

const argv = process.argv.slice(2);
const argOf = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const OUT_DIR = path.resolve(ROOT, argOf('--out', 'hall/models'));
const ONLY = (argOf('--only', '') || '').split(',').map((s) => s.trim()).filter(Boolean);

const TEX_SIZE = 512;
const WEBP_Q = 82;        // 叶片/树皮颜色贴图质量
const WEBP_ALPHA_Q = 92;  // 叶片 alpha 质量（MASK 模式，alpha 糊了叶子就缺角）
const TRI_MIN = 3000;
const TRI_MAX = 15000;
const MAX_BYTES = 2 * 1024 * 1024;

/* ══════════════════════════════════════════════════════════════════════
   1. Node 里的最小 DOM 垫片（只在 import ez-tree 之前装好）
   ══════════════════════════════════════════════════════════════════════ */

/** ez-tree 模块顶层创建的 <img>：只占位不解码 —— 材质后面全部换成我们自己做的贴图 */
class ShimImage {
  constructor(tag) { this.tagName = tag; this._src = ''; this._l = {}; this.complete = false; }
  addEventListener(t, f) { (this._l[t] = this._l[t] || []).push(f); }
  removeEventListener(t, f) { const a = this._l[t]; if (!a) return; const i = a.indexOf(f); if (i >= 0) a.splice(i, 1); }
  set src(v) { this._src = v; }
  get src() { return this._src; }
}

/** GLTFExporter 用的 canvas：只需要 putImageData + toBlob（DataTexture 路径） */
class ShimCanvas {
  constructor() { this._w = 1; this._h = 1; this._rgba = null; }
  get width() { return this._w; } set width(v) { this._w = Math.max(1, v | 0); }
  get height() { return this._h; } set height(v) { this._h = Math.max(1, v | 0); }
  getContext(kind) {
    if (kind !== '2d') return null;
    const self = this;
    return {
      translate() {}, scale() {}, fillRect() {},
      putImageData(img) { self._w = img.width; self._h = img.height; self._rgba = img.data; },
      drawImage() { throw new Error('gen-trees: 垫片 canvas 不支持 drawImage（只用 DataTexture 路径）'); },
      getImageData() { throw new Error('gen-trees: 垫片 canvas 不支持 getImageData'); },
    };
  }
  toBlob(cb, mime) {
    const d = this._rgba;
    if (!d) { cb(null); return; }
    const raw = Buffer.from(d.buffer, d.byteOffset, d.byteLength);
    const s = sharp(raw, { raw: { width: this._w, height: this._h, channels: 4 } });
    const p = mime === 'image/webp'
      ? s.webp({ quality: WEBP_Q, alphaQuality: WEBP_ALPHA_Q, effort: 6 }).toBuffer()
      : s.png({ compressionLevel: 9 }).toBuffer();
    p.then((buf) => cb(new Blob([buf], { type: mime })), (e) => { console.error('gen-trees: 贴图编码失败', e); cb(null); });
  }
}

globalThis.document = {
  createElement: (tag) => (tag === 'canvas' ? new ShimCanvas() : new ShimImage(tag)),
  createElementNS: (ns, tag) => new ShimImage(tag),
};
globalThis.ImageData = class ImageData {
  constructor(data, width, height) { this.data = data; this.width = width; this.height = height; }
};
/* exporter 里的写法是 readAsArrayBuffer(blob) 之后才赋 onloadend —— 必须异步回调 */
globalThis.FileReader = class FileReader {
  readAsArrayBuffer(blob) {
    blob.arrayBuffer().then((buf) => { this.result = buf; if (this.onloadend) this.onloadend(); },
      (e) => { this.error = e; if (this.onerror) this.onerror(e); });
  }
  readAsDataURL(blob) {
    blob.arrayBuffer().then((buf) => {
      this.result = 'data:application/octet-stream;base64,' + Buffer.from(buf).toString('base64');
      if (this.onloadend) this.onloadend();
    });
  }
};

/* ══════════════════════════════════════════════════════════════════════
   2. 贴图工具
   ══════════════════════════════════════════════════════════════════════ */

async function loadRGBA(file, size = TEX_SIZE) {
  const { data, info } = await sharp(file)
    .resize(size, size, { fit: 'fill' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height };
}

/** 上下翻转（等价于 GLTFExporter 对 flipY=true 贴图做的 ctx.scale(1,-1)） */
function flipRows(img) {
  const row = img.width * 4;
  const out = new Uint8Array(img.data.length);
  for (let y = 0; y < img.height; y++) out.set(img.data.subarray(y * row, (y + 1) * row), (img.height - 1 - y) * row);
  return { data: out, width: img.width, height: img.height };
}

function meanOpaque(img) {
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < img.data.length; i += 4) {
    if (img.data[i + 3] < 128) continue;
    r += img.data[i]; g += img.data[i + 1]; b += img.data[i + 2]; n++;
  }
  return n ? [r / n, g / n, b / n] : [128, 128, 128];
}

/**
 * 叶片 tint：按通道增益把贴图的平均色拉到目标色（sRGB 空间），保留贴图自带的明暗细节。
 * oak 贴图本身是绿的，所以「红枫」「银杏」不能只换材质色 —— 绿色 × 红色在线性空间是发黑的棕色。
 */
function tintTo(img, hex) {
  const target = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const mean = meanOpaque(img);
  const gain = target.map((v, i) => v / Math.max(8, mean[i]));
  const out = new Uint8Array(img.data);
  for (let i = 0; i < out.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const v = Math.round(img.data[i + c] * gain[c]);
      out[i + c] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }
  return { data: out, width: img.width, height: img.height, mean, target, gain };
}

/* ══════════════════════════════════════════════════════════════════════
   3. 5 个树种
   ══════════════════════════════════════════════════════════════════════ */

/* 三角面估算（实测见运行输出）：
   oak/maple  ≈ 140 根三级枝 × leaves.count × 4 + 枝干 ~2k  → leaves.count 14 → ~10k
   willow     ≈ 160 根三级枝（ash 预设 children 7/4/3）      → sections[3]=3 + count 11 → ~13k
   pine       ≈ 82 根一级枝 × (sections×6×2) + 82×count×4      → children 64 + sections 7 + count 20 → ~10.7k
   ez-tree 用 Uint16Array 存索引 → 单网格顶点数必须 < 65535，脚本里有硬检查。 */

/* 中心树（北京 ABF 青年社区的代表树）：比普通作品树高大浓密。
   用 oak_medium 改：分枝层级 3、叶片更多更大、树干更粗。
   页面里 createCenterTree 会把它缩放到约 7.4 高（普通树 4.2）。 */
const CENTER_CFG = { preset: 'Oak Medium', tint: 0x3f7a4a, seed: 20261213, count: 30, size: 5.6, levels: 3 };

const SPECIES = {
  oak: {
    preset: 'Oak Medium', bark: 'oak', leaf: 'oak', tint: '#4a7a3f', alphaCutoff: 0.3,
    overrides: { seed: 35729, leaves: { count: 14 } },
  },
  maple: {
    /* 秋天的红枫：oak_medium 改分枝角度（更张开）+ 叶片 tint 红。
       叶片仍用 oak 贴图（裂叶，形状像枫叶），tint 烘进贴图 → 红色裂叶。 */
    preset: 'Oak Medium', bark: 'oak', leaf: 'oak', tint: '#b8452c', alphaCutoff: 0.3,
    overrides: {
      seed: 44117,
      branch: { angle: { 1: 62, 2: 66, 3: 40 } },
      leaves: { count: 13 },
    },
  },
  willow: {
    /* 垂柳：ash_medium + 负向生长力（ez-tree 里 force.direction 朝上、strength 为负
       就是「被重力往下拉」，预设是 -0.06），加到 -0.13 让二级/三级枝明显下垂；
       叶片换成细长的 ash 贴图，树皮用 willow 贴图。 */
    preset: 'Ash Medium', bark: 'willow', leaf: 'ash', tint: '#8fae4a', alphaCutoff: 0.3,
    overrides: {
      seed: 36330,
      branch: {
        force: { strength: -0.13 },
        angle: { 1: 52, 2: 82, 3: 96 },
        sections: { 3: 3 },
        children: { 2: 2 },   /* 预设 3 → 2：三角面 16,080 → ~13k，守住 15k 上限 */
      },
      leaves: { count: 12, size: 3.1 },
    },
  },
  pine: {
    preset: 'Pine Medium', bark: 'pine', leaf: 'pine', tint: '#2f5a3a', alphaCutoff: 0.3,
    overrides: { seed: 13977, branch: { children: { 0: 64 }, sections: { 1: 7 } }, leaves: { count: 20 } },
  },
  ginkgo: {
    /* 秋天的银杏：oak_medium 改叶片 tint 金黄。叶片换成 aspen 贴图 ——
       oak 贴图是绿的，增益到金黄只会得到橄榄绿；aspen 贴图本身就是黄叶，形状也接近扇形。 */
    preset: 'Oak Medium', bark: 'oak', leaf: 'aspen', tint: '#d9a82c', alphaCutoff: 0.3,
    overrides: {
      seed: 9042,
      branch: { angle: { 1: 50, 2: 52, 3: 30 } },
      leaves: { count: 14, size: 2.9 },
    },
  },
  /* 中心树（北京 ABF 青年社区的代表树）：比普通作品树高大浓密。
     页面 createCenterTree 会把它缩放到约 7.4 高（普通树 4.2）。
     ⚠️ 三角面可以比普通树多（只有 1 棵），但仍守 15k 上限。 */
  center: {
    preset: 'Oak Medium', bark: 'oak', leaf: 'oak', tint: '#3f7a4a', alphaCutoff: 0.3,
    overrides: {
      seed: 20261213,
      branch: {
        levels: 3,
        angle: { 1: 58, 2: 62, 3: 36 },
        length: { 0: 42, 1: 14, 2: 13, 3: 8 },
        radius: { 0: 1.9, 1: 1.0, 2: 0.72, 3: 1.15 },
      },
      leaves: { count: 18, size: 3.4 },
    },
  },
};

/* ══════════════════════════════════════════════════════════════════════
   4. 生成 + 导出 + 校验
   ══════════════════════════════════════════════════════════════════════ */

function deepSet(target, patch) {
  for (const k of Object.keys(patch)) {
    const v = patch[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if (!target[k] || typeof target[k] !== 'object') target[k] = {};
      deepSet(target[k], v);
    } else target[k] = v;
  }
}

function inspectGLB(buf) {
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  let tris = 0, verts = 0;
  for (const m of json.meshes || []) {
    for (const p of m.primitives) {
      tris += json.accessors[p.indices].count / 3;
      verts += json.accessors[p.attributes.POSITION].count;
    }
  }
  const images = (json.images || []).map((im) => ({
    mime: im.mimeType,
    bytes: im.bufferView != null ? json.bufferViews[im.bufferView].byteLength : 0,
  }));
  return {
    bytes: buf.length, tris, verts,
    meshes: (json.meshes || []).length,
    nodes: (json.nodes || []).map((n) => n.name),
    materials: (json.materials || []).map((m) => ({
      name: m.name, alphaMode: m.alphaMode || 'OPAQUE', cutoff: m.alphaCutoff,
      doubleSided: !!m.doubleSided,
      textured: !!(m.pbrMetallicRoughness && m.pbrMetallicRoughness.baseColorTexture),
      factor: m.pbrMetallicRoughness && m.pbrMetallicRoughness.baseColorFactor,
    })),
    images,
    extUsed: json.extensionsUsed || [], extRequired: json.extensionsRequired || [],
  };
}

function exportGLB(exporter, obj, opts) {
  if (typeof exporter.parseAsync === 'function') return exporter.parseAsync(obj, opts);
  return new Promise((res, rej) => exporter.parse(obj, res, rej, opts));
}

async function buildSpecies(key, cfg, THREE, Tree, TreePreset, GLTFExporter) {
  const tree = new Tree();
  const preset = TreePreset[cfg.preset];
  if (!preset) throw new Error(`未知预设 ${cfg.preset}`);
  tree.options.copy(preset);
  deepSet(tree.options, cfg.overrides || {});
  tree.generate();

  const barkGeo = tree.branchesMesh.geometry;
  const leafGeo = tree.leavesMesh.geometry;
  const barkVerts = barkGeo.attributes.position.count;
  const leafVerts = leafGeo.attributes.position.count;
  /* ez-tree 用 Uint16Array 建索引：顶点数超 65535 时索引会回绕成乱面，不是报错 */
  if (barkVerts > 65535 || leafVerts > 65535) {
    throw new Error(`${key}: 顶点数超 Uint16 索引上限 (bark ${barkVerts}, leaves ${leafVerts})`);
  }

  /* 树皮贴图 repeat 烘进 UV（不依赖 KHR_texture_transform） */
  const ts = tree.options.bark.textureScale || { x: 1, y: 1 };
  const rx = ts.x, ry = 1 / ts.y;
  const uv = barkGeo.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * rx, uv.getY(i) * ry);
  uv.needsUpdate = true;

  const mkTex = (img, repeat) => {
    const t = new THREE.DataTexture(img.data, img.width, img.height, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.colorSpace = THREE.SRGBColorSpace;
    t.flipY = false;   /* 已在像素层面翻转过 */
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    t.userData.mimeType = 'image/webp';
    t.needsUpdate = true;
    return t;
  };

  const barkImg = flipRows(await loadRGBA(path.join(ASSETS, 'bark', `${cfg.bark}_color_1k.jpg`)));
  const leafSrc = await loadRGBA(path.join(ASSETS, 'leaves', `${cfg.leaf}_color.png`));
  const tinted = tintTo(leafSrc, cfg.tint);
  const leafImg = flipRows(tinted);

  tree.branchesMesh.material.dispose();
  tree.branchesMesh.material = new THREE.MeshStandardMaterial({
    name: 'Bark',
    map: mkTex(barkImg, true),
    color: new THREE.Color(tree.options.bark.tint),
    roughness: 1, metalness: 0,
  });
  tree.leavesMesh.material.dispose();
  tree.leavesMesh.material = new THREE.MeshStandardMaterial({
    name: 'Leaves',
    map: mkTex(leafImg, false),
    color: 0xffffff,
    side: THREE.DoubleSide,
    alphaTest: cfg.alphaCutoff,
    roughness: 0.9, metalness: 0,
  });

  tree.name = key;
  tree.branchesMesh.name = 'Bark';
  tree.leavesMesh.name = 'Leaves';

  const exporter = new GLTFExporter();
  const glb = Buffer.from(await exportGLB(exporter, tree, { binary: true, onlyVisible: true, maxTextureSize: TEX_SIZE }));
  const info = inspectGLB(glb);
  info.tint = { from: tinted.mean.map((v) => Math.round(v)), to: tinted.target, gain: tinted.gain.map((v) => +v.toFixed(2)) };
  info.leafAlphaMean = (() => { let a = 0; for (let i = 3; i < leafSrc.data.length; i += 4) a += leafSrc.data[i]; return +(a / (leafSrc.data.length / 4) / 255).toFixed(3); })();
  return { glb, info };
}

const ok = (b) => (b ? 'OK ' : 'FAIL');

async function main() {
  const THREE = await import('three');
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
  const { Tree, TreePreset } = await import('@dgreenheck/ez-tree');

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const keys = Object.keys(SPECIES).filter((k) => !ONLY.length || ONLY.includes(k));
  const rows = [];
  let total = 0, failed = false;

  for (const key of keys) {
    const cfg = SPECIES[key];
    const t0 = Date.now();
    let rec;
    try {
      const { glb, info } = await buildSpecies(key, cfg, THREE, Tree, TreePreset, GLTFExporter);
      const problems = [];
      if (info.tris < TRI_MIN || info.tris > TRI_MAX) problems.push(`三角面 ${info.tris} 不在 ${TRI_MIN}~${TRI_MAX}`);
      if (!info.images.length) problems.push('没有贴图');
      if (info.bytes > MAX_BYTES) problems.push(`体积 ${(info.bytes / 1024).toFixed(0)}KB 超 2MB`);
      if (!info.materials.every((m) => m.textured)) problems.push('有材质没贴图');
      if (info.extRequired.includes('EXT_texture_webp') === false) problems.push('缺 EXT_texture_webp');
      if (problems.length) failed = true;
      /* 校验不过就不落盘 —— 旧模型还在 hall/models-old 里 */
      const file = path.join(OUT_DIR, `${key}.glb`);
      if (!problems.length) { fs.writeFileSync(file, glb); total += info.bytes; }
      rec = { key, cfg, info, problems, ms: Date.now() - t0, file };
    } catch (e) {
      failed = true;
      rec = { key, cfg, info: null, problems: [String(e && e.stack || e)], ms: Date.now() - t0 };
    }
    rows.push(rec);
    const i = rec.info;
    console.log(`\n=== ${key} (${cfg.preset} → bark:${cfg.bark} leaf:${cfg.leaf} tint:${cfg.tint}) ${rec.ms}ms`);
    if (i) {
      console.log(`  ${ok(!rec.problems.length)} 三角面 ${i.tris}  顶点 ${i.verts}  体积 ${(i.bytes / 1024).toFixed(0)} KB  网格 ${i.meshes}  节点 ${i.nodes.join('|')}`);
      console.log(`     材质 ${i.materials.map((m) => `${m.name}[${m.alphaMode}${m.cutoff ? ' ' + m.cutoff : ''}${m.doubleSided ? ' 2side' : ''} tex:${m.textured ? 'Y' : 'N'}]`).join(' ')}`);
      console.log(`     贴图 ${i.images.map((im) => `${im.mime} ${(im.bytes / 1024).toFixed(1)}KB`).join(', ')}  扩展 used=${JSON.stringify(i.extUsed)} required=${JSON.stringify(i.extRequired)}`);
      console.log(`     tint ${JSON.stringify(i.tint.from)} → ${JSON.stringify(i.tint.to)} gain=${JSON.stringify(i.tint.gain)}  叶片 alpha 均值 ${i.leafAlphaMean}`);
    }
    if (rec.problems.length) console.log(`  FAIL ${rec.problems.join(' ; ')}`);
  }

  console.log(`\n──── 合计 ${(total / 1024 / 1024).toFixed(2)} MB / ${keys.length} 个（上限 8 MB）→ ${OUT_DIR}`);
  console.log(failed ? '有失败项：没通过校验的模型没有写入。' : '全部通过。');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
