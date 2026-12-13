#!/usr/bin/env python3
"""
一键视觉重塑脚本 v4（幂等，可重复运行）：
1. 彻底修复树牌刺眼白底 (#fbfdf6)：改为深墨绿木质铭牌底 + 象牙白/浅鼠尾草绿/暖金三层文字
2. 彻底消灭“硬邦邦的黄色圆点球”：
   - 隐藏牌边 4+4 灯泡，取消树干/树冠上的 SphereGeometry 黄球
   - 改用「径向羽化柔光光晕粒子 (Points + AdditiveBlending)」做中心树星光与已认领树的微光唤醒
3. 中心树放大 1.55x + 柔和流光微粒；风车放大 1.5x；79 棵树适度放大 0.78
4. 79 棵树脚下苔藓土丘 + 贴地草丛 + 草地去冷白霜点 + 码头小木船
"""
import os, re, shutil, subprocess, tempfile

TARGET = "hall/index.local.html"
BACKUP = "hall/index.local.pre_polish.bak.html"

def replace_once(text, old, new, label):
    c = text.count(old)
    if c != 1:
        raise RuntimeError(f"[{label}] expected 1 match, found {c}")
    return text.replace(old, new, 1)

def main():
    if not os.path.exists(TARGET):
        raise SystemExit(f"未找到 {TARGET}，请在仓库根目录运行本脚本。")
    if os.path.exists(BACKUP):
        shutil.copy2(BACKUP, TARGET)
        print(f"检测到备份，已从 {BACKUP} 还原底稿后重新应用 v4 补丁")
    else:
        shutil.copy2(TARGET, BACKUP)
        print(f"已备份原文件 -> {BACKUP}")

    with open(TARGET, "r", encoding="utf-8") as f:
        html = f.read()

    html = replace_once(
        html,
        "  uGrassA:{value:new THREE.Color('#1f4a3a')},            /* 深草 */\n  uGrassB:{value:new THREE.Color('#6fa888')},            /* 亮草 */",
        "  uGrassA:{value:new THREE.Color('#162e22')},            /* 深苔藓草 */\n  uGrassB:{value:new THREE.Color('#2a4e36')},            /* 暖橄榄草 */",
        "grass colors"
    )
    html = replace_once(
        html,
        "col+=vec3(0.12,0.17,0.24)*frost*(1.0-0.7*sandW);",
        "col+=vec3(0.02,0.04,0.03)*frost*(1.0-0.8*sandW);",
        "reduce frost"
    )

    if "baseScale:0.66," in html:
        html = replace_once(html, "baseScale:0.66,", "baseScale:0.78,", "scale up 79 trees")

    html = replace_once(html, "const signPostGeo=new THREE.CylinderGeometry(0.032,0.045,1,7);", "const signPostGeo=new THREE.CylinderGeometry(0.052,0.072,1,8);", "thicker sign post")
    html = replace_once(html, "const signBoardGeo=new THREE.BoxGeometry(1.12,0.5,0.05);", "const signBoardGeo=new THREE.BoxGeometry(1.16,0.54,0.10);", "thicker sign board")
    html = replace_once(html, "const signPivotY=1.55;", "const signPivotY=1.22;", "lower sign pivot")
    html = replace_once(html, "const signFrameMat=new THREE.MeshStandardMaterial({color:0xf4f8ec,roughness:0.75});", "const signFrameMat=new THREE.MeshStandardMaterial({color:0x36281c,roughness:0.88});", "dark wood sign frame")
    html = replace_once(
        html,
        "  pivot.add(bulbs);\n  w.signBulbs=bulbs;",
        "  bulbs.visible=false;\n  pivot.add(bulbs);\n  w.signBulbs=bulbs;",
        "hide sign edge bulbs"
    )

    html = replace_once(
        html,
        "  g.fillStyle='#fbfdf6';g.fillRect(0,0,SIGN_W,SIGN_H);\n  /* 边框固定绿色，不随认领变金 —— 牌面不随认领变化 */\n  g.strokeStyle=w.isMine?'#d9b25e':'#cfe0c4';g.lineWidth=7;g.strokeRect(4,4,SIGN_W-8,SIGN_H-8);",
        "  const sg=g.createLinearGradient(0,0,0,SIGN_H);sg.addColorStop(0,'#1a2d24');sg.addColorStop(1,'#111f18');g.fillStyle=sg;g.fillRect(0,0,SIGN_W,SIGN_H);\n  g.strokeStyle=w.isMine?'#e7b85a':(w.claimed?'rgba(231,184,90,0.68)':'rgba(164,196,174,0.34)');g.lineWidth=4;g.strokeRect(6,6,SIGN_W-12,SIGN_H-12);",
        "sign dark forest background"
    )
    html = replace_once(
        html,
        "    g.fillStyle='#173d29';\n    drawFitAt(g,team,170,58,46);",
        "    g.fillStyle='#f4f0e4';\n    drawFitAt(g,team,170,58,46);",
        "sign team text color"
    )
    html = replace_once(
        html,
        "  /* 第二层：题目 */\n  g.fillStyle='#3d6b52';",
        "  /* 第二层：题目 */\n  g.fillStyle='#a8cbb5';",
        "sign topic text color"
    )
    html = replace_once(
        html,
        "  /* 第三层：机构 */\n  if(org){\n    g.fillStyle='#7d937f';",
        "  /* 第三层：机构 */\n  if(org){\n    g.fillStyle='#cbb88c';",
        "sign org text color"
    )

    html = replace_once(
        html,
        "function setSignLit(w,lit,animate){",
        "function setSignLit(w,lit,animate){\n  if(w&&typeof syncTreeFairyLights==='function')syncTreeFairyLights(w,lit);",
        "hook soft glow particles on claim"
    )

    POLISH = r"""
/* ================= 视觉深度优化 v4（零硬黄点 · 柔光微粒 + 深色木牌）================= */
const SOFT_GLOW_TEX=(function(){
  const cv=document.createElement('canvas');cv.width=cv.height=64;
  const g=cv.getContext('2d'),grd=g.createRadialGradient(32,32,0,32,32,32);
  grd.addColorStop(0,'rgba(255,252,235,1)');
  grd.addColorStop(0.22,'rgba(255,226,158,0.65)');
  grd.addColorStop(0.55,'rgba(255,200,105,0.18)');
  grd.addColorStop(1,'rgba(255,200,105,0)');
  g.fillStyle=grd;g.fillRect(0,0,64,64);
  const t=new THREE.CanvasTexture(cv);t.colorSpace=THREE.SRGBColorSpace;return t;
})();

const TREE_FAIRY_MAP=new Map();
function syncTreeFairyLights(w,lit){
  if(!w)return;
  let obj=TREE_FAIRY_MAP.get(w.id);
  if(!obj){
    const count=10,geo=new THREE.BufferGeometry(),pos=new Float32Array(count*3);
    for(let k=0;k<count;k++){
      const ang=(k/count)*Math.PI*2+(w.wx*0.4),h=1.7+(k%3)*0.65,rr=0.65+(k%2)*0.32;
      pos[k*3]=w.wx+Math.cos(ang)*rr;pos[k*3+1]=h;pos[k*3+2]=w.wz+Math.sin(ang)*rr;
    }
    geo.setAttribute('position',new THREE.BufferAttribute(pos,3));
    obj=new THREE.Points(geo,new THREE.PointsMaterial({
      map:SOFT_GLOW_TEX,size:0.42,transparent:true,opacity:0.85,
      blending:THREE.AdditiveBlending,depthWrite:false,sizeAttenuation:true,toneMapped:false
    }));
    scene.add(obj);TREE_FAIRY_MAP.set(w.id,obj);
  }
  obj.visible=!!lit;
}

const CENTER_MOTE=(function(){
  if(typeof centerTree!=='undefined'&&centerTree){centerTree.scale.multiplyScalar(1.55);}
  const COUNT=80,geo=new THREE.BufferGeometry(),pos=new Float32Array(COUNT*3),base=[];
  for(let i=0;i<COUNT;i++){
    const t=i/COUNT,ang=i*2.39996,h=1.4+t*7.8,rr=0.9+2.3*(1-t*0.55)+Math.random()*0.4;
    base.push({ang:ang,h:h,rr:rr,sp:0.18+Math.random()*0.15,ph:Math.random()*Math.PI*2});
    pos[i*3]=Math.cos(ang)*rr;pos[i*3+1]=h;pos[i*3+2]=Math.sin(ang)*rr;
  }
  geo.setAttribute('position',new THREE.BufferAttribute(pos,3));
  const pts=new THREE.Points(geo,new THREE.PointsMaterial({
    map:SOFT_GLOW_TEX,size:0.52,color:0xffe9b3,transparent:true,opacity:0.78,
    blending:THREE.AdditiveBlending,depthWrite:false,sizeAttenuation:true,toneMapped:false
  }));
  pts.frustumCulled=false;scene.add(pts);
  return {
    update:function(elapsed){
      for(let i=0;i<COUNT;i++){
        const b=base[i],a=b.ang+elapsed*b.sp;
        pos[i*3]=Math.cos(a)*b.rr;
        pos[i*3+1]=b.h+Math.sin(elapsed*0.9+b.ph)*0.28;
        pos[i*3+2]=Math.sin(a)*b.rr;
      }
      geo.attributes.position.needsUpdate=true;
    }
  };
})();

(function groundTreesAndProps(){
  const moundGeo=new THREE.CylinderGeometry(0.42,0.78,0.16,10);
  const moundMat=new THREE.MeshStandardMaterial({color:0x223828,roughness:0.95,flatShading:true});
  const moundInst=new THREE.InstancedMesh(moundGeo,moundMat,79);
  const tuftGeo=new THREE.DodecahedronGeometry(0.22,0);
  const tuftMat=new THREE.MeshStandardMaterial({color:0xffffff,roughness:0.9,flatShading:true});
  const tuftInst=new THREE.InstancedMesh(tuftGeo,tuftMat,79*3);
  const m=new THREE.Matrix4(),q=new THREE.Quaternion(),e=new THREE.Euler(),p=new THREE.Vector3(),s=new THREE.Vector3(),col=new THREE.Color();
  const greens=[0x254d33,0x305e3e,0x1d3f2a];
  let ti=0;
  for(let i=0;i<79;i++){
    const slot=petalSlot(i);
    p.set(slot.wx,0.06,slot.wz);e.set(0,i*0.7,0);q.setFromEuler(e);s.set(1,1,1);m.compose(p,q,s);
    moundInst.setMatrixAt(i,m);
    for(let j=0;j<3;j++){
      const ang=i*1.3+j*2.1,rr=0.48+j*0.14;
      p.set(slot.wx+Math.cos(ang)*rr,0.10,slot.wz+Math.sin(ang)*rr);
      e.set(0.2,ang,0.1);q.setFromEuler(e);
      const sc=0.75+((i+j)%3)*0.22;s.set(sc*1.2,sc*0.7,sc);m.compose(p,q,s);
      tuftInst.setMatrixAt(ti,m);col.setHex(greens[(i+j)%greens.length]);tuftInst.setColorAt(ti,col);ti++;
    }
  }
  moundInst.receiveShadow=true;tuftInst.instanceMatrix.needsUpdate=true;
  if(tuftInst.instanceColor)tuftInst.instanceColor.needsUpdate=true;
  scene.add(moundInst);scene.add(tuftInst);

  const boat=new THREE.Group();boat.position.set(2.8,-1.12,30.5);boat.rotation.y=-0.32;
  const bWood=new THREE.MeshStandardMaterial({color:0x63422c,roughness:0.88});
  const hull=new THREE.Mesh(new THREE.BoxGeometry(1.1,0.34,2.8),bWood);hull.userData.waterKeep=true;boat.add(hull);
  const bow=new THREE.Mesh(new THREE.ConeGeometry(0.58,0.9,4),bWood);
  bow.rotation.x=-Math.PI/2;bow.rotation.z=Math.PI/4;bow.position.z=1.8;bow.scale.set(1,1,0.45);bow.userData.waterKeep=true;boat.add(bow);
  scene.add(boat);
})();

const WINDMILL=(function(){
  const g=new THREE.Group();g.position.set(-7.5,0,-6.8);g.rotation.y=0.38;g.scale.setScalar(1.5);
  const stoneMat=new THREE.MeshStandardMaterial({color:0x3e4c4a,roughness:0.9,flatShading:true});
  const wallMat=new THREE.MeshStandardMaterial({color:0xd8d3c4,roughness:0.85});
  const woodMat=new THREE.MeshStandardMaterial({color:0x5c3e2a,roughness:0.88});
  const roofMat=new THREE.MeshStandardMaterial({color:0x223847,roughness:0.78});
  const warmGlow=new THREE.MeshStandardMaterial({color:0xffdf9a,emissive:0xffb84d,emissiveIntensity:0.85,roughness:0.4});

  const base=new THREE.Mesh(new THREE.CylinderGeometry(1.75,2.05,0.45,8),stoneMat);base.position.y=0.22;base.castShadow=true;base.receiveShadow=true;g.add(base);
  const tower=new THREE.Mesh(new THREE.CylinderGeometry(1.05,1.48,3.9,8),wallMat);tower.position.y=2.35;tower.castShadow=true;tower.receiveShadow=true;g.add(tower);
  const roof=new THREE.Mesh(new THREE.ConeGeometry(1.38,1.45,8),roofMat);roof.position.y=5.02;roof.castShadow=true;g.add(roof);

  const doorFrame=new THREE.Mesh(new THREE.BoxGeometry(0.76,1.15,0.22),woodMat);doorFrame.position.set(0,0.95,1.34);g.add(doorFrame);
  const doorGlow=new THREE.Mesh(new THREE.BoxGeometry(0.54,0.95,0.24),warmGlow);doorGlow.position.set(0,0.92,1.35);g.add(doorGlow);
  [-0.95,0.95].forEach(function(wx){
    const win=new THREE.Mesh(new THREE.BoxGeometry(0.32,0.42,0.16),warmGlow);
    win.position.set(wx,2.2,0.98);win.rotation.y=wx<0?-0.45:0.45;g.add(win);
  });

  const lcv=document.createElement('canvas');lcv.width=lcv.height=512;const lg=lcv.getContext('2d');
  lg.beginPath();lg.arc(256,256,248,0,Math.PI*2);lg.fillStyle='#0d52ff';lg.fill();
  lg.lineWidth=10;lg.strokeStyle='rgba(255,215,130,0.85)';lg.stroke();
  lg.fillStyle='#ffffff';lg.textAlign='center';lg.textBaseline='middle';
  lg.font='900 176px "Arial Black","PingFang SC",sans-serif';lg.fillText('ABF',256,222);
  lg.beginPath();lg.moveTo(88,292);lg.quadraticCurveTo(155,235,232,222);lg.quadraticCurveTo(165,252,102,298);lg.closePath();
  lg.fillStyle='#f6be38';lg.fill();
  lg.fillStyle='#ffffff';lg.font='700 44px "PingFang SC","Helvetica Neue",sans-serif';lg.fillText('A better future',256,348);

  const ltex=new THREE.CanvasTexture(lcv);ltex.colorSpace=THREE.SRGBColorSpace;ltex.anisotropy=4;
  const badge=new THREE.Mesh(new THREE.CircleGeometry(0.72,32),new THREE.MeshBasicMaterial({map:ltex,toneMapped:false}));
  badge.position.set(0,3.15,1.22);badge.rotation.x=-0.1;g.add(badge);

  const hubGroup=new THREE.Group();hubGroup.position.set(0,4.28,1.16);
  const axle=new THREE.Mesh(new THREE.CylinderGeometry(0.14,0.14,0.55,10),woodMat);axle.rotation.x=Math.PI/2;hubGroup.add(axle);
  const sailMat=new THREE.MeshStandardMaterial({color:0xf6f0de,roughness:0.8,side:THREE.DoubleSide,emissive:0x3a2b14,emissiveIntensity:0.2});
  for(let i=0;i<4;i++){
    const arm=new THREE.Group();arm.rotation.z=i*(Math.PI/2);
    const spar=new THREE.Mesh(new THREE.BoxGeometry(0.09,2.25,0.08),woodMat);spar.position.y=1.12;arm.add(spar);
    const sail=new THREE.Mesh(new THREE.PlaneGeometry(0.56,1.72),sailMat);sail.position.set(0.32,1.28,0.02);sail.rotation.y=0.14;arm.add(sail);
    hubGroup.add(arm);
  }
  g.add(hubGroup);
  g.traverse(function(o){if(o.isMesh){o.userData.isCommunityBuilding=true;o.userData.waterKeep=true;}});
  scene.add(g);
  return {group:g,update:function(dt){hubGroup.rotation.z-=Math.min(dt,0.05)*0.38;}};
})();

const WARM_FLIES=(function(){
  const COUNT=180,geo=new THREE.BufferGeometry();
  const pos=new Float32Array(COUNT*3),col=new Float32Array(COUNT*3),base=[];
  for(let i=0;i<COUNT;i++){
    const r=3.0+Math.random()*24,a=Math.random()*Math.PI*2;
    const bx=Math.cos(a)*r,by=0.6+Math.random()*4.4,bz=Math.sin(a)*r;
    base.push({x:bx,y:by,z:bz,ph:Math.random()*Math.PI*2,sp:0.55+Math.random()*0.75,warm:Math.random()>0.3});
    pos[i*3]=bx;pos[i*3+1]=by;pos[i*3+2]=bz;
  }
  geo.setAttribute('position',new THREE.BufferAttribute(pos,3));geo.setAttribute('color',new THREE.BufferAttribute(col,3));
  const pts=new THREE.Points(geo,new THREE.PointsMaterial({map:SOFT_GLOW_TEX,size:0.32,vertexColors:true,transparent:true,opacity:0.85,blending:THREE.AdditiveBlending,depthWrite:false,sizeAttenuation:true,toneMapped:false}));
  pts.frustumCulled=false;pts.renderOrder=11;scene.add(pts);
  return {
    update:function(elapsed){
      for(let i=0;i<COUNT;i++){
        const b=base[i],t=elapsed*b.sp+b.ph;
        pos[i*3]=b.x+Math.sin(t)*0.75;pos[i*3+1]=b.y+Math.sin(t*1.3+0.5)*0.45;pos[i*3+2]=b.z+Math.cos(t*0.9)*0.75;
        const p=0.35+0.65*(0.5+0.5*Math.sin(elapsed*1.9+b.ph*2));
        if(b.warm){col[i*3]=p;col[i*3+1]=0.86*p;col[i*3+2]=0.52*p;}else{col[i*3]=0.62*p;col[i*3+1]=0.96*p;col[i*3+2]=0.76*p;}
      }
      geo.attributes.position.needsUpdate=true;geo.attributes.color.needsUpdate=true;
    }
  };
})();
"""

    html = replace_once(html, "const SNOW=(function(){", POLISH + "\nconst SNOW=(function(){", "insert polish")
    html = replace_once(html, "SNOW.update(dt,elapsed);", "SNOW.update(dt,elapsed);\n    if(typeof WINDMILL!=='undefined')WINDMILL.update(dt);\n    if(typeof CENTER_MOTE!=='undefined')CENTER_MOTE.update(elapsed);\n    if(typeof WARM_FLIES!=='undefined')WARM_FLIES.update(elapsed);", "animate")
    html = replace_once(html, "opacity:0.85,\n    blending:THREE.AdditiveBlending", "opacity:0.28,\n    blending:THREE.AdditiveBlending", "soften snow")

    with open(TARGET, "w", encoding="utf-8") as f:
        f.write(html)

    scripts = re.findall(r"<script(\s[^>]*)?>([\s\S]*?)</script>", html)
    for idx, (attrs, sc) in enumerate(scripts):
        if not sc.strip() or "importmap" in (attrs or ""):
            continue
        suf = ".mjs" if "module" in (attrs or "") else ".js"
        with tempfile.NamedTemporaryFile("w", suffix=suf, delete=False, encoding="utf-8") as tf:
            tf.write(sc); tp = tf.name
        res = subprocess.run(["node", "--check", tp], capture_output=True, text=True)
        os.unlink(tp)
        if res.returncode != 0:
            raise RuntimeError(f"JS syntax error in script #{idx}: {res.stderr}")
    print("Done! Patched hall/index.local.html (v4) successfully.")

if __name__ == "__main__":
    main()
