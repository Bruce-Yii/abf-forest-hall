const fs=require('fs');
const path=require('path');
const html=fs.readFileSync('hall/index.local.html','utf8');
const outDir='hall/models';
if(!fs.existsSync(outDir))fs.mkdirSync(outDir,{recursive:true});

// 1) 抽 SPECIES_SRC 里的 5 个 GLB
const m=/const SPECIES_SRC=\{([^}]*)\};/.exec(html);
if(!m){console.error('找不到 SPECIES_SRC');process.exit(1)}
const body=m[1];
const re=/(\w+):(?:TREE_GLB_B64|'(Z2xURgI[A-Za-z0-9+/=]*)')/g;
let mm, files=[], newBody=body;
const oak=/const TREE_GLB_B64 = '(Z2xURgI[A-Za-z0-9+/=]*)'/.exec(html);
if(!oak){console.error('找不到 TREE_GLB_B64');process.exit(1)}

while((mm=re.exec(body))){
  const key=mm[1];
  const b64 = mm[2] || oak[1];
  const buf=Buffer.from(b64,'base64');
  const fn=key+'.glb';
  fs.writeFileSync(path.join(outDir,fn),buf);
  files.push({key,fn,kb:Math.round(buf.length/1024)});
  newBody=newBody.replace(mm[0], key+":'"+fn+"'");
}
console.log('抽出 GLB:');
files.forEach(f=>console.log('  '+f.fn+'  '+f.kb+' KB'));

let out=html.replace(m[0],'const SPECIES_SRC={'+newBody+'};');
// 2) 删掉 TREE_GLB_B64 整行
out=out.replace(/const TREE_GLB_B64 = 'Z2xURgI[A-Za-z0-9+\/=]*';\n?/,'');

fs.writeFileSync('hall/index.local.html',out,'utf8');
console.log('');
console.log('HTML: '+(html.length/1048576).toFixed(2)+' MB → '+(out.length/1048576).toFixed(2)+' MB');
