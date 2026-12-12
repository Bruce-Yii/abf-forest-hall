/* ================= 认领：输码 → 树牌变社区样式 ================= */
/* 数据落在 forest_events，kind='claim'，与现有 ring 事件同构，不新建表。
   body: {"code":"A003","name":"张三","ts":1796...}
   同一棵树可被多人认领（同组队员各用各的码），树上列所有认领人。 */

let CLAIMS={};   /* work_key -> [{code,name,at,id}] */

function claimParse(ev){
  let d=null;try{d=JSON.parse(ev.body||'')}catch(e){return null}
  if(!d||!d.code)return null;
  return {code:String(d.code).trim(),name:String(d.name||ev.author||'').trim(),
          at:new Date(ev.created_at||0).getTime()||0,id:String(ev.id||'')};
}
/* 从 ALL_EVENTS 重放；同一个码只算一次（DB 无唯一约束，靠这里去重） */
function claimsRebuild(){
  CLAIMS={};
  const seen={};
  (ALL_EVENTS||[]).forEach(function(ev){
    if(!ev||ev.kind!=='claim')return;
    const c=claimParse(ev);if(!c)return;
    const k=claimNormalize(c.code);
    if(seen[k])return;seen[k]=1;
    (CLAIMS[ev.work_key]=CLAIMS[ev.work_key]||[]).push(c);
  });
  Object.keys(CLAIMS).forEach(function(wk){
    CLAIMS[wk].sort(function(a,b){return a.at-b.at});
  });
}
function claimsOf(wk){return CLAIMS[wk]||[]}
function claimNames(wk){return claimsOf(wk).map(function(c){return c.name||'匿名'})}
/* 手输容错：大小写、空格、连字符差异都认 */
function claimNormalize(s){
  return String(s||'').trim().toUpperCase().replace(/[\s\-_]/g,'');
}
function claimUsed(code){
  const want=claimNormalize(code);
  if(!want)return false;
  for(const wk in CLAIMS){
    if(claimsOf(wk).some(function(c){return claimNormalize(c.code)===want}))return true;
  }
  return false;
}

async function claimSubmit(workKey,code,name){
  if(!cloud)return {ok:false,msg:'云服务还没连上，稍后再试'};
  const c=String(code||'').trim();
  if(!c)return {ok:false,msg:'请输入认领码'};
  if(c.length>32)return {ok:false,msg:'认领码格式不对'};
  if(claimUsed(c))return {ok:false,msg:'这个码已经被用过了'};
  const n=String(name||'').trim();
  if(!n)return {ok:false,msg:'请填写你的名字'};
  if(n.length>12)return {ok:false,msg:'名字太长了（最多 12 个字）'};
  const row={work_key:workKey,kind:'claim',author:n.slice(0,12),
             body:JSON.stringify({code:c,name:n,ts:Date.now()})};
  let out=null;
  try{out=await cloud.database.from('forest_events').insert(row)}
  catch(e){console.error('claim save failed',e)}
  if(!out||out.error){
    if(out&&out.error)console.error('claim save failed',out.error);
    return {ok:false,msg:'没认领上，请稍后再试'};
  }
  /* 本地先补一条，不必等全量刷新 */
  ALL_EVENTS.push({work_key:workKey,kind:'claim',author:n,body:row.body,
                   created_at:new Date().toISOString(),
                   id:(out.data&&out.data[0]&&out.data[0].id)||''});
  claimsRebuild();
  return {ok:true};
}

/* 树牌重画：牌面材质在 board.material[4] */
function redrawSign(w){
  if(!w||!w.signPivot)return;
  const board=w.signPivot.children[0];
  if(!board||!Array.isArray(board.material))return;
  const front=board.material[4];
  if(!front)return;
  if(front.map&&front.map.dispose)front.map.dispose();
  front.map=makeSignTexture(w);
  front.needsUpdate=true;
}
function refreshClaimSign(w){
  if(!w)return;
  const names=claimNames(w.id);
  const was=!!w.claimed;
  w.claimed=names.length>0;
  w.claimNames=names;
  if(was!==w.claimed)redrawSign(w);
}

/* ---------- 树详情页里的认领框 ---------- */
function claimBoxHTML(w){
  const names=claimNames(w.id);
  if(names.length){
    return '<section class="claimBox done">'
      +'<h4 class="secTitle">已认领<small>社区成员 · '+names.length+' 人</small></h4>'
      +'<div class="claimList">'+names.map(function(n){return '<span class="claimChip">'+esc(n)+'</span>'}).join('')+'</div>'
      +'</section>';
  }
  return '<section class="claimBox">'
    +'<h4 class="secTitle">认领这棵树<small>邀请函里的认领码</small></h4>'
    +'<div class="claimRow">'
    +'<input id="claimCode" maxlength="32" placeholder="认领码（如 A003）" autocomplete="off">'
    +'<input id="claimName" maxlength="12" placeholder="你的名字" autocomplete="off">'
    +'<button class="btn" data-act="claimDo">认领</button>'
    +'</div>'
    +'<p class="claimHint" id="claimHint">认领后树牌换成社区样式，你的名字刻在上面。同组队友可以用各自的码认领同一棵树。</p>'
    +'</section>';
}
function claimRerender(w){
  const box=document.querySelector('#sheet .claimBox');
  if(!box||!w)return;
  const tmp=document.createElement('div');
  tmp.innerHTML=claimBoxHTML(w);
  box.replaceWith(tmp.firstChild);
}
async function claimDo(){
  const w=WORKS.find(function(x){return x.id===curT});
  if(!w)return;
  const codeEl=$('claimCode'),nameEl=$('claimName'),hint=$('claimHint');
  const btn=document.querySelector('#sheet [data-act="claimDo"]');
  if(btn){btn.disabled=true;btn.textContent='认领中…'}
  const r=await claimSubmit(w.id,codeEl?codeEl.value:'',nameEl?nameEl.value:'');
  if(btn){btn.disabled=false;btn.textContent='认领'}
  if(!r.ok){
    if(hint){hint.textContent=r.msg;hint.className='claimHint err'}
    return;
  }
  refreshClaimSign(w);
  claimRerender(w);
  claimFx(w);
  toast('认领成功，这棵树是你的了');
}
/* 认领动效：树转一圈 + 闪一下光 */
function claimFx(w){
  if(!w||!w.root)return;
  const t0=performance.now(),dur=1500,from=w.root.rotation.y,turn=Math.PI*2;
  const flash=new THREE.PointLight(0xffe9a8,0,10);
  flash.position.set(w.wx,2.4,w.wz);
  scene.add(flash);
  (function frame(){
    const p=Math.min(1,(performance.now()-t0)/dur);
    const ease=1-Math.pow(1-p,3);
    w.root.rotation.y=from+turn*ease;
    flash.intensity=Math.sin(p*Math.PI)*3.5;
    if(p<1){requestAnimationFrame(frame);return}
    w.root.rotation.y=from;
    flash.intensity=0;
    scene.remove(flash);
    if(flash.dispose)flash.dispose();
  })();
}
/* 回车提交 */
document.addEventListener('keydown',function(e){
  if(e.key!=='Enter')return;
  if(!e.target||(e.target.id!=='claimCode'&&e.target.id!=='claimName'))return;
  e.preventDefault();
  claimDo();
});
