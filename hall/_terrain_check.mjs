
import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';

/* ================= 埋点上报（PRD F7：访问量 / 峰值 / 加载失败率）=================
   ⚠️ 只做「上报」这一件事，不参与任何业务逻辑。
   ⚠️ 绝不阻塞主流程：sendBeacon（页面关掉也能发出去），不行就 fetch keepalive，
      再不行就静默丢掉 —— 埋点挂了不能把展厅拖死。
   ⚠️ 用 text/plain 发，跨域时也不会触发 OPTIONS 预检。
   ⚠️ 一次页面加载只报一次 load_fail（第一次的原因算数），免得重试把失败率刷高。 */
const TRACK_URL=(typeof window!=='undefined'&&window.__ABF_TRACK_URL)||'/api/track';
const TRACK_MAX_ERRORS=20;          /* 一页最多报 20 条 JS 错误，防刷爆 */
let trackErrSent=0,trackLoadFailSent=false,trackPvSent=false;

function trackSend(kind,detail){
  try{
    const payload={kind:kind};
    if(detail!=null&&detail!=='')payload.detail=String(detail).slice(0,200);
    const body=JSON.stringify(payload);
    if(typeof navigator!=='undefined'&&navigator.sendBeacon){
      try{
        const blob=new Blob([body],{type:'text/plain;charset=UTF-8'});
        if(navigator.sendBeacon(TRACK_URL,blob))return;
      }catch(e){}
    }
    if(typeof fetch==='function'){
      fetch(TRACK_URL,{method:'POST',body:body,keepalive:true,
        headers:{'Content-Type':'text/plain;charset=UTF-8'}}).catch(function(){});
    }
  }catch(e){/* 静默：埋点失败不影响页面 */}
}
/* 加载失败：一次加载只报第一条原因 */
function trackLoadFail(reason){
  if(trackLoadFailSent)return;
  trackLoadFailSent=true;
  trackSend('load_fail',reason||'unknown');
}
/* JS 错误：window error + 没接住的 Promise 拒绝 */
window.addEventListener('error',function(e){
  if(trackErrSent>=TRACK_MAX_ERRORS)return;
  const msg=(e&&e.message)||(e&&e.error&&e.error.message)||'error';
  /* WebGL 不可用时页面会主动 throw 一次（消息形如「Uncaught Error: WebGL unavailable @…」）：
     那条已经按 load_fail 报过了，不重复算成 JS 错误 */
  if(String(msg).indexOf('WebGL unavailable')>=0)return;
  trackErrSent++;
  const where=e&&e.filename?(' @'+String(e.filename).split('/').pop()+':'+e.lineno):'';
  trackSend('error',String(msg).slice(0,160)+where);
});
window.addEventListener('unhandledrejection',function(e){
  if(trackErrSent>=TRACK_MAX_ERRORS)return;
  trackErrSent++;
  const r=e&&e.reason;
  const msg=(r&&(r.message||r))||'unhandledrejection';
  trackSend('error','promise: '+String(msg).slice(0,160));
});
/* 页面加载完成 → pageview。
   等加载遮罩退场（#loading.className==='off'，start() 里设的）再报，
   这样 pv 才是「真的看到展厅」的人数。
   ⚠️ 只看 DOM，不读模块里的变量：start() 正被别的任务改，
      而且模块变量在声明前访问会 TDZ 抛错。 */
function trackPageviewWhenReady(){
  let tries=0;
  (function wait(){
    /* 已经报过加载失败的，不算 pv（免得同一次访问既算失败又算成功） */
    if(trackLoadFailSent)return;
    if(!trackPvSent){
      const l=document.getElementById('loading');
      if(l&&l.className==='off'){trackPvSent=true;trackSend('pageview');return}
    }
    if(++tries>480)return;   /* 2 分钟还没起来：不算 pv，也不算失败 */
    setTimeout(wait,250);
  })();
}
trackPageviewWhenReady();

/* ---------------- 暗号认领开关（2026-12-12）----------------
   用户 12/12 定的：现在只要「打开能看到 79 棵树、树的效果跟 CSV 一致」。
   暗号 / 哈希表 / 认领流程先关掉，等哈希表到位再开。

   ⚠️ 代码都保留着，只是入口关掉。要重新开：改成 true
   （顶部条、认领框、扫码定位会一起回来）。
   ⚠️ 必须声明在文件前面：claimBoxHTML（3395 行左右）会用到。 */
const CLAIM_ENABLED=true;

/* ---------------- 首页分流的状态常量（PRD 表 7）----------------
   ⚠️ 必须在这里声明：claimBoxHTML / renderEntry 都要用，声明晚了会 TDZ。 */
const ENTRY_STATE={
  SEED:'seed',          /* 已种树、未认领 → 主按钮「认领我的树」 */
  MINE:'mine',          /* 已种树、已认领 → 主按钮「去逛逛」 */
  VISITOR:'visitor'     /* 无作品（观众） → 无按钮，只留一句引导文字；无认领入口 */
};
let entryState=null;

/* ---------------- 79 个作品的预设信息（来自 works_79.csv）----------------
   ⚠️ 2026-12-13：「现场种树」路径已删，这里现在没人用了（原来只喂种树弹窗）。
   79 棵树的数据在 forest_works_79.json 里，不需要这份预设。
   先留着不删 —— 确认没人要之后可以整块清掉（约 59KB）。
   字段：work_no / work_name / team_no / team_name / track / institution /
         topic_name / work_format / summary / work_url / video_url / pitch_url / doc_url
   ⚠️ summary 73/79 有，6 份原交卷未填；work_url 70/79 有（已剔除伪链接/内网地址）。 */
const WORKS79=[{"work_no":"作品001","work_name":"北京天予迦蓝:残联三级管理工作台","team_no":"ABF-9RDE","team_name":"春风编译社","track":"公益工作台","institution":"北京天予迦蓝","topic_name":"残联三级管理工作台","work_format":"网页","summary":"残疾人活动服务台账系统是一款面向残疾人服务机构的公益数字化管理平台,旨在解决基层服务活动记录分散,人员信息重复录入,数据统计汇总困难等问题。\n系统以服务中心为数据归属单位,以残疾人档案和活动台账为核心,提供人员档案管理,活动登记,数据查询,权限隔离及 Excel 数据导出等功能。基层工作人员可以维护本中心服务对象档案,在活动登记时复用已有人员信息并关联参与记录。管理人员则可以按服务中心和活动发生日期筛选数据,获取规范化的业务台账,为区级数据汇总与统计分析提供支持。\n聚焦镇街及基层服务单位的试点应用,通过规范化的数据管理和自动化的信息整理,减少重复填报与人工汇总工作,提升基层服务机构的管理效率,让工作人员将更多时间和精力投入到实际助残服务中。","work_url":"https://hack4good.pawmark.net/","pitch_url":"https://z08kflur5v4.doubao.link/app/app_17kknx899qq#1"},{"work_no":"作品002","work_name":"上海守语:手语翻译员查询与预约","team_no":"ABF-72UD","team_name":"智沐微光队","track":"公益小程序 / 官网","institution":"上海守语","topic_name":"手语翻译员查询与预约","work_format":"微信小程序","summary":"以手守声,以语通心。「守语预约」是一款专为听障朋友打造的手语翻译员查询与预约微信小程序,同时也陪伴着每一位手语翻译员与守语公益服务中心的工作人员。日常生活中,听障朋友在外出办事、参加活动或跨城出行时,找翻译往往要托熟人打听、请人代打电话或在微信群里层层转述,不仅信息不透明、容易碰壁,还要在反复沟通中消耗大量精力,预约进度也难以掌握。我们希望用科技传递温度,让每一位听障朋友都能拥有“不打电话、不求人”的安心与从容,靠自己的双手独立完成从寻人到沟通的全过程。为此,产品用心打磨了四项核心功能:一是真诚透明的多维查询,支持按城市、日期、时段与服务方式筛选翻译员,只展示经核验且信息及时的真实档案;二是清晰可感的预约闭环,从文字提交申请、翻译员本人确认,到预约前文字沟通、线下陪伴服务与暖心评价,每一步状态都明明白白,并贴心支持活动前48小时自助取消;三是三端专属工作台,为听障用户、翻译员与机构管理员提供各自顺手的首页,翻译员可随时在线接单、维护档期;四是一体化对话中心,把系统提醒、专属客服与双方会话收纳在一起,在守护隐私的同时,让每一次跨越无声的沟通都顺畅、温暖,陪伴听障群体更自信地走向广阔生活。","work_url":"https://a7741813b75978cbe.app.workbuddy.host/?sharecode=X3GF7MC3TS","pitch_url":"https://my.feishu.cn/slides/J7hPs8VF7l431ndBmKIc4QC6nXf?from=from_copylink"},{"work_no":"作品003","work_name":"镇江芦苇之家:志愿者激励卡生成","team_no":"ABF-XA33","team_name":"个人队-ABF-XA33","track":"公益工作台","institution":"镇江芦苇之家","topic_name":"志愿者激励卡生成","work_format":"网页","summary":"志愿者激励卡工作台 · 镇江芦苇之家","work_url":"https://volunteer-card.app.workbuddy.host/?sharecode=ZHUCCXFRLI"},{"work_no":"作品004","work_name":"杭州卓蔚宝贝:官网内容整理与多平台草稿生成","team_no":"ABF-ZBDX","team_name":"风筝","track":"公益工作台","institution":"杭州卓蔚宝贝","topic_name":"官网内容整理与多平台草稿生成","work_format":"网页","summary":"ForDravet 是为 Dravet 综合征等罕见病公益团队设计的一站式内容分发工作台。编辑可以导入带表格和配图的 Word 文档、纯文本(TXT)或 Markdown 文稿,也可以把长文和单独拍摄的照片一起上传。习惯用秀米的同事可以在工作台里排版并导入为新版母稿,也可以把在秀米网站排好的图文复制回来导入。\nAI 根据原稿提出标题和分段建议,由编辑选择采用。审核人可对照原文核对医学术语、数字和活动日期,直接修改有疑问的句子,再逐张确认照片允许在哪些渠道公开。\n一份确认过的母稿可适配官网、微信公众号、小红书、微博、抖音、X、Instagram 和 TikTok 八个渠道。编辑可在官网长文、图文笔记和英文短帖之间切换预览,逐版修改并审核,再按渠道导出文案、配图和可离线打开的预览网页。实际发布后,在一张表里登记各渠道的发布情况。这样,团队能少做重复排版,接手的志愿者也能查到定稿、可用图片和发布进度。","work_url":"https://contentflow-demo.app.workbuddy.host/?sharecode=RWFB7FL3BY","pitch_url":"https://fordravet-pitch.app.workbuddy.host/?sharecode=IVIW5D5AGJ"},{"work_no":"作品005","work_name":"天津绿邻居:出行碳足迹计算","team_no":"ABF-C2NP","team_name":"大水怪","track":"公益小程序 / 官网","institution":"天津绿邻居","topic_name":"出行碳足迹计算","work_format":"微信小程序","summary":"该小程序是一本不奖励你多记的碳账本:\n(1)说一句话记一笔,每一笔都算得清、看得见。AI 让记录变快:说“昨天从龙翔桥到西湖坐地铁”,DeepSeek 就把口语整理成可编辑草稿,缺项标红、逐项确认后才入账;补一句“里程改成8km”只改那一段;一句话里的多段出行会自动拆成多条,去程返程分开成条,说串了模块会带你换入口;英文原话也能识别;\n(2)重复的日子点“和昨天一样”。\n(3)包含中英双版UI,随时切换\n(4)可视化让碳量看得见:“我的森林”把累计碳排放按 0.33/1/3/9/27 kg 长成五级树,全屏可拖动、可缩放;树只增不减,树越多说明欠地球的越多——它是账单不是奖励,目标是让你少排、少记;五级树的碳量就是各树真实的年吸碳量,记账与实际同一口径;首页、历史占比条与森林三处互相呼应。\n(5)分类清楚:出行八种方式、纸张与塑料、用电与供暖各有必填项。每个数字都说得清怎么来的:记录保留因子版本、计算规则、字段来源与计算步骤,办公账单按账期均摊到每天;没说清的一律不猜。步行骑行记 0.00 而不是“未记录”。\n(6)109 项自动化测试与 38 条真实口语逐条跑通。","pitch_url":"https://lvlinju-carbon-pitch.app.workbuddy.host/?sharecode=QGJLFRIYFU"},{"work_no":"作品006","work_name":"上海守语:手语翻译员查询与预约","team_no":"ABF-XYXT","team_name":"衡一","track":"公益小程序 / 官网","institution":"上海守语","topic_name":"手语翻译员查询与预约","work_format":"微信小程序","summary":"手语翻译员查询与预约\n\n一款面向听障人士的微信原生小程序,把「找一位靠谱的真人手语翻译员」从线下打听变成打开就能查、按时间就能约。定位是**真人译员查询与预约平台**,不做 AI 手语翻译。\n\n**四类角色,各司其职。** 用户可按省市区、场景、性别筛选译员,在时间面板用「日历选日期+起止时间滚轮」自选精确到分钟的时间,看档案、手语视频与真实评价后提交预约;译员通过入驻审核后维护档案、每周填报精确到分钟的「空窗期」,处理预约并与用户双向互评;平台管理员负责审核译员与机构入驻、处理反馈投诉、管理账号与会话调取;合作机构须先提交登记资料经管理员核验,通过后才能发布活动、管理报名与扫码签到。\n\n**四个做得比较实的地方。** 一是**实时档期**:按「排班 − 不可约 − 已有预约」计算,没空的译员不出现;二是**双向互评与匿名保护**:单方评价对方不可见,双方提交后同时公开;三是**隐私与治理**:验证码注册、敏感信息单独授权可撤回、反馈 48 小时时限、封禁可申诉可注销、会话调取双人审批留痕;四是**无障碍**:状态用文字+颜色+圆点三重标注,暖橙暖蓝低刺激配色。\n\n演示版含 32 个页","work_url":"https://sign-demo-video.app.workbuddy.host/?sharecode=KHK326ENDA","video_url":"https://sign-demo-video.app.workbuddy.host/?sharecode=KHK326ENDA","pitch_url":"https://sign-language-pitch.app.workbuddy.host/?sharecode=YYQ7RBSDFB"},{"work_no":"作品007","work_name":"广州金丝带:儿童照片批量打码","team_no":"ABF-3MEK","team_name":"WorkPentad","track":"公益工作台","institution":"广州金丝带","topic_name":"儿童照片批量打码","work_format":"网页","summary":"金丝带·小金盾照片隐私工作台是一款面向公益机构活动照片整理与传播的隐私保护工作台,旨在解决儿童人脸手工打码耗时、遗漏及在线工具原图外传等问题。无需注册、联网或后端服务,照片识别、编辑、审核与导出均在浏览器本地完成,让公益传播既保护隐私,又保留温度。\n内置两套轻量化本地AI识别模型,支持全人脸遮挡及基于黄马甲识别保留志愿者面部,实现批量自动识别与单张复查。提供30款原创动物贴纸及矩形补遮,支持拖拽、旋转、缩放、替换、撤销重做,兼顾儿童五官遮挡与发型展示。\n建立强制审核机制,未确认、授权异常或修改后未重新审核的照片禁止导出。结合内容去重、收藏、双图对比、快捷键、用途及渠道命名,实现高效复核与传播追溯。\n支持微信、企业微信、本地文件拖入及复制粘贴,适配多种电脑与手机端,提供五类下载方式及便捷分享功能,支持原始尺寸PNG与ZIP导出,实时展示识别与下载进度。照片仅在会话内存中处理,刷新即清空,最终传播授权由工作人员确认,让每一份善意都能安心传递。","work_url":"https://goldenshield.app.workbuddy.host/?sharecode=H3WEWCUIQ7&shareId=cbe24ce6b178490c882241f6c8f25679","pitch_url":"https://hcnxqnwaxr9d.feishu.cn/wiki/RvtOwdVA1iBCSwkewLAc5EL4nPl?from=from_copylink","doc_url":"https://hcnxqnwaxr9d.feishu.cn/docx/LruOdVFb2odqNqxL5ywcnVMRnaf?from=from_copylink"},{"work_no":"作品008","work_name":"常州翼创:服务点查询与活动报名","team_no":"ABF-9JGJ","team_name":"奔波儿霸","track":"公益小程序 / 官网","institution":"常州翼创","topic_name":"服务点查询与活动报名","work_format":"微信小程序","summary":"翼站是一个面向外卖骑手、快递员、网约车司机等新就业群体的公益小程序,解决「服务点找不到、不敢去,活动报名靠群接龙」三个问题。\n\n打开小程序,首页直接给出离你最近的一个服务点:距离、营业状态、能提供什么、一键导航。服务点页用「地图 + 列表」双视图呈现 13 个点位,支持 9 类服务项多选叠加筛选和关键词搜索;右上角可把地图铺满整屏,底部仍保留搜索框,边打字边看标记。点进服务点能看到现场照片、开放时间、电话与现场提示;拿不到定位授权时,直接在地图上点一下自己的位置,也能按距离排序。\n\n活动页分「正在报名」和「往期活动」。详情页把名额、截止时间、费用与退费规则写在报名前,填姓名、手机号等三项即可提交,之后可在「我的报名」查看状态、撤销或复制报名信息。\n\n机构侧有一个公益工作台(非本期内容,额外做的):工作人员在手机上就能新增点位、地图选点、上传现场照片、发布活动、查看并导出报名名单、更换首页宣传图,不需要改代码。\n\n本期范围克制在「一个区域的服务点查询 + 一次活动报名」。数据层是唯一入口,后续接入云存储、云数据库、微信支付与订阅消息时,页面无需重写。","pitch_url":"https://yizhan-pitch-page.app.workbuddy.host/?sharecode=6KFAMDSSAF"},{"work_no":"作品009","work_name":"镇江芦苇之家:志愿者激励卡生成","team_no":"ABF-BRMT","team_name":"AI创生","track":"公益工作台","institution":"镇江芦苇之家","topic_name":"志愿者激励卡生成","work_format":"网页","summary":"“芦苇之家・拾光成卡” 是一款志愿者自主记录与分享工具,针对服务结束后经历难整理、表达有门槛、志愿价值难沉淀等问题,让每次真实到场都能被记录、珍藏,并在尊重与隐私边界内自主分享,帮助志愿者留下自己的故事。\n“拾光” 寓意拾起服务时光,“成卡” 是将照片与第一人称感受凝成可保存、可回看的卡片。设计以 “赋能生命韧性,共建包容社区” 为底色,按价值、功能、交互、信息导航、视觉五层展开,借鉴自我决定理论、峰终定律、宜家效应与默认效应,坚持 AI 可选、原话可保留、生成不自动公开、分享需二次确认。\n产品设 “拾光成卡”、“芦苇小站”、“我的卡册” 三大板块:制卡页支持活动信息、职能、时长、感想与照片录入,提供 AI 润色、多种模版、PNG 下载;小站页提供机构介绍、职能说明、服务边界和纯文字留言;卡册页支持按月回看、时长统计与 Excel 导出,形成 “理解 — 记录 — 复盘 — 分享” 的闭环。\n产品以低门槛、真实克制、隐私优先为特色,芦苇绿与暖白视觉延续机构温和专业的气质。未来计划开展试用,与机构、志愿者复盘使用体验和分享意愿,沉淀可复用模板,探索在校社实践基地及更多公益场景复制应用。","work_url":"https://volunteer-share-card-74740.app.workbuddy.host/?sharecode=BGICZYB7M4","pitch_url":"https://bcn6drtqu84s.doubao.link/app/app_17kkg29955u#p07","doc_url":"https://bcn6drtqu84s.feishu.cn/docx/FigKdNwwroPAFexCnzhceiclnuc?from=from_copylink"},{"work_no":"作品010","work_name":"天津零萌公益:机构官网及内容发布","team_no":"ABF-QPF9","team_name":"喵喵喵","track":"公益小程序 / 官网","institution":"天津零萌公益","topic_name":"机构官网及内容发布","work_format":"网页","summary":"1. 站点基本定位:\n零萌公益官网是为零废弃公益机构零萌公益搭建的官方网站。站点围绕机构的两条议题行动和两个影响平台组织内容,形成议题行动、影响平台、伙伴协同、关于我们四个母栏目与八个子栏目,并设置独立的最新动态板块承载全部公众号文章。\n\n2. 内容维护模式:\n此前机构内容分散在介绍材料与公众号中,官网改版需要依靠开发人员修改代码。本作品将全部内容维护操作移入浏览器环境,栏目页采用模块化编辑,支持对十三种排版模块进行增删,调整顺序,修改字段。首页的轮播,区块与页脚信息同样可在后台可视化修改,保存后即对所有访问者生效。\n\n3. 公众号文章同步功能:\n该功能是使用频率最高的功能。粘贴文章链接即可取回正文,系统自动按统一风格重排,将图片与视频全部转存到本站媒体库,避免外链图片日后失效。发布前的体检环节会逐项检查分类,封面,图注,图片转存,空段落与外链,存在缺项时直接拦截并列出具体缺项内容。文章支持草稿,发布,一键下线,置顶和三十天回收站功能,并提供桌面与手机两种预览模式。\n\n4. 当前上线情况:\n目前首页六个区块,三张实拍轮播,八个栏目页均已上线,栏目内容与关键数据均可追溯到机构提供的原始材","work_url":"https://lingmeng-zerowaste.app.workbuddy.host/?sharecode=HXV2JYQE7W","video_url":"https://lingmeng-zerowaste.app.workbuddy.host/admin.html?sharecode=HXV2JYQE7W","pitch_url":"https://lingmeng-zerowaste.app.workbuddy.host/?sharecode=HXV2JYQE7W","doc_url":"https://lingmeng-zerowaste.app.workbuddy.host/?sharecode=HXV2JYQE7W"},{"work_no":"作品011","work_name":"广州金丝带:儿童照片批量打码","team_no":"ABF-928J","team_name":"与微光同行","track":"公益工作台","institution":"广州金丝带","topic_name":"儿童照片批量打码","work_format":"网页","summary":"Netlify","work_url":"https://child-photo-mask.app.workbuddy.host/?sharecode=N2OBNENCQR&shareId=a64079fe72a84acaabc4d52af542ddbc"},{"work_no":"作品012","work_name":"杭州卓蔚宝贝:官网内容整理与多平台草稿生成","team_no":"ABF-73TU","team_name":"弘毅","track":"公益工作台","institution":"杭州卓蔚宝贝","topic_name":"官网内容整理与多平台草稿生成","work_format":"网页","work_url":"https://fordravet-workbench-422a.surge.sh"},{"work_no":"作品013","work_name":"镇江芦苇之家:志愿者激励卡生成","team_no":"ABF-GR6X","team_name":"达","track":"公益工作台","institution":"镇江芦苇之家","topic_name":"志愿者激励卡生成","work_format":"网页","summary":"「志愿印记·芦苇之家」是为镇江芦苇之家义工服务社设计制作的公益网页应用,微信、浏览器打开即用,无需安装。项目旨在激发志愿者的成就感与分享欲:志愿活动结束后,写下60字以内的一句话记录(支持语音输入),可选一张现场照片,一分钟即生成一张专属志愿纪念卡——每张卡印有随机生成的八位专属编号、志愿者原话与可选手写署名,以及芦苇之家Logo与机构使命「赋能生命韧性共建包容社区」。系统提供温暖、酷飒、有趣、简约、CUTE、圣诞(限时)六大主题共30张模板,稀有卡以20%概率抽取,每天另有三次「换一换」机会。生成后卡片可继续编辑:文字与署名可修改、拖动、新增,十余款免费商用字体与字号滑杆自由调整,照片支持缩放、拖动与裁剪。项目集成多项AI能力:小芦苇文案助手基于原话推荐三句优化文案,AI全自动审核出卡即审,小芦苇AI客服与语音识别降低使用门槛;生成一张卡不产生任何自动AI调用。注册登录为可选项,登录后卡册云端同步,系统仅收集账号名、密码与卡册数据。卡册支持保存合成图与四类筛选,可将卡片赠与同行志愿者而不占用自身卡册;16枚公益勋章随志愿足迹逐步点亮,志愿回顾一键生成长图,并依据志愿经历判定志愿者类型","work_url":"https://caiwu.xiaoluban.xyz/volunteer/","pitch_url":"https://my.feishu.cn/page/CKgSmfbcbdrA7Kat3YfcaInXnff?from=from_copylink"},{"work_no":"作品014","work_name":"天津零萌公益:机构官网及内容发布","team_no":"ABF-2ZKL","team_name":"皮牙子队","track":"公益小程序 / 官网","institution":"天津零萌公益","topic_name":"机构官网及内容发布","work_format":"网页","summary":"本作品针对天津市西青区零萌公益发展中心“无官网、无域名、无现成 CMS、公众号排版耗时”的痛点,交付了一套**零外部依赖、彻底独立可迁移的机构官网与本地内容管理后台**。\n> 前台严格对齐双品牌口径(2017 年前后零萌与零盟定性区分)与资助方/行业伙伴/公众/政府四层读者结构,采用现代克制的呼吸感动效;动态中心支持六大板块横向切换与公示按年置顶。\n> 后台创新实现**“微信公众号链接一键导入”**:支持单篇及批量粘贴链接,自动下载防盗链图片至本地静态目录,1:1 保留公众号原样排版,内置草稿预览链接、发布前 5 项自动体检与 30 天回收站,并配套《收货方使用与交接教程》,让非技术传播人员 3 分钟即可完成发布。","work_url":"https://lingmeng-gongyi.app.workbuddy.host/?sharecode=XCKJX2IO3L"},{"work_no":"作品015","work_name":"成都心能源:预约确认与状态回传","team_no":"ABF-V6WZ","team_name":"每日一善","track":"公益工作台","institution":"成都心能源","topic_name":"预约确认与状态回传","work_format":"网页","summary":"让公益咨询预约流程更清晰,让每一次服务协调都有迹可循。\n\n心能源预约协同平台是面向成都高新区心能源青少年发展中心公益咨询预约场景设计的轻量化数字协同工具。\n\n项目针对现有预约流程中信息分散、人工协调成本较高、家庭难以了解预约进度,以及服务完成状态缺乏记录等问题,构建了连接家庭与机构工作人员的双端预约协同平台。\n\n家庭可以通过网页提交预约意向,获取专属预约编号,并随时查询预约处理进度。机构工作人员则可以在统一工作台中管理预约记录、登记电话沟通、审核脱敏招募信息、汇总咨询师微信群响应、协调服务时间,并在电话确认后向家庭回传最终安排。\n\n平台保留机构原有的微信群招募机制:咨询师自主响应并提供可承接时间,由工作人员综合判断和人工确认,不进行自动分配。\n\n同时,平台将「预约已确认」与「服务已完成」分开管理,支持取消与重新预约的关联记录、历史预约导入及检索,形成从预约申请到服务完成的完整记录链条。\n\n核心价值:\n- 对家庭:提高预约流程透明度,减少等待过程中的信息不确定性。\n- 对工作人员:集中管理预约、沟通记录和协调进度,降低重复登记与信息遗漏。\n- 对机构:保留人工专业判断,形成可追踪、可检索","work_url":"https://xinyuan-demo.vercel.app/","pitch_url":"https://xinyuan-appointment.app.workbuddy.host/?sharecode=OG2YE2LVOR"},{"work_no":"作品016","work_name":"杭州青螺公益:食堂物资登记与对账","team_no":"ABF-NFZC","team_name":"landy的小作坊","track":"公益工作台","institution":"杭州青螺公益","topic_name":"食堂物资登记与对账","work_format":"网页","summary":"「青螺·善收」是一款公益物资捐赠流转平台,把传统靠人工对账、微信群接龙、快递截图拼凑的捐赠管理,变成一套清晰、透明、可追溯的流程,让每一份物资都「看得见、查得到、数得清」。 \n  \n平台围绕三类角色,各自都能直接上手: \n  \n一、捐赠者:无需注册登录,扫码即可查快递、登记「我要认捐」或「我已经购买」,随时查到物资的流转状态、面单照片和清点数量;看到「不是我的包裹」可一键发起异议交由机构核实;认捐时自动拦截超额,避免捐重。 \n二、志愿者:拍照录入面单,系统自动识别运单号,识别不准可手动改正;跟着提示完成取件、清点、拍照留档,面单破损、识别失败也有兜底方式,不会卡住。 \n三、机构:一站式管理地区、食堂、志愿者和募集批次,一键导入接龙,按食堂查看募集进度、包裹数和实收数量,集中处理归属争议和认领审核。\n \n平台的核心价值是「公开透明、可追溯、不重复」——三方看到同一套数据,每一笔物资从捐赠到实收都有迹可循,归属明确,捐赠人也更安心。 \n \n考虑到不少志愿者是社区里的年长长辈,平台在界面设计上格外留意可读性与易用性:字号与按钮更大、更清晰,操作步骤简单直接,尽量让大家不必费神学习就能轻松完成","work_url":"https://qingluo-shanshou-demo-17397.app.workbuddy.host/?sharecode=X32HWF4NTZ"},{"work_no":"作品017","work_name":"杭州青螺公益:食堂物资登记与对账","team_no":"ABF-L7ZE","team_name":"从容应队","track":"公益工作台","institution":"杭州青螺公益","topic_name":"食堂物资登记与对账","work_format":"网页","summary":"青箩接力是一套面向长辈食堂的物资接力工作台,用一部手机把捐赠者、老年志愿者和食堂机构连在一起。\n\n捐赠者登记心意、复制公开收货地址、填写快递单号;志愿者到站后拍照上传面单,系统先自动遮挡姓名、电话和详细地址,再引导完成实收清点、候选核对与人工确认;机构在到货汇总里看到认捐数与实收数并列、差异自动标出,未取包裹、待认领包裹、差异追溯三张清单各自留痕,打印即可签字归档。\n\n项目守住四条底线:数量必须现场人工清点,不从照片或识别结果读取;匹配只给候选,人点确认才写关联,绝不自动合并、不覆盖认捐数;面单先打码再存,私人信息不外露;差异不抹平,每笔都留痕。识别接口按云端 OCR 的形状预留,候选为空可手填或手选公开地址,不替人做决定。\n\n原型是单个 HTML 文件,零安装、零后端、不引外部密钥,打开即用,数据留在本机浏览器。原有「先选志愿者或捐赠者,再进入各自操作页」的布局与视觉完整保留,新增能力收进底部工具条,不给老人增加操作负担。目前已通过 47 项自动验证,并配有一页志愿者图示与机构操作说明。","pitch_url":"https://wdnme.github.io/pitch-welfare-website/","doc_url":"https://wdnme.github.io/zhangbeishitang-QLwelfare/#/"},{"work_no":"作品018","work_name":"广州金丝带:儿童照片批量打码","team_no":"ABF-NAM2","team_name":"益光小队","track":"公益工作台","institution":"广州金丝带","topic_name":"儿童照片批量打码","work_format":"网页","summary":"金丝带儿童照片打码工作台\n面向广州金丝带一线工作人员的活动照片打码工具。照片在浏览器本机处理,不上传、不联网;AI 自动初遮后,由工作人员逐张核对保护与授权再导出。\n四步走完:导入支持批量 JPG、PNG、WebP,可一键载入示例;自动初遮定位儿童、家属及可识别的姓名卡、床头卡,黄马甲志愿者与医护按规则建议保留;人工补改可双图对照、逐处判断紫色待定框、手动补遮、更换动物贴纸、撤销重做;核对导出须逐张点「已核对保护与授权」(同时确认遮挡与授权),点下即代表人工认为可以通过;点确认即自动入列下载;下载只有一个按钮并显示数量,单张直接下 JPG、多张打包 ZIP,默认只出打码图,要一起下载原图需单独勾选。\n实测:20 张授权公益现场照片一键载入,检出 91 张人脸、自动初遮 67 处,人工逐张核对保护与授权后导出 20 张成品,全程 0 条报错。同批 20 张,手工 Photoshop 处理 13 分钟,工作台含人工核对共用 2 分钟,节省 11 分钟(约 85%)。自动结果仅作初筛,姓名、床位等个人信息以人工逐张核对为最终准绳。\n工作台完全离线运行,模型与素材来源、第三方许可随作品附上。","work_url":"https://photo-redact-workbench.app.workbuddy.host/?sharecode=CXBRWNAO3U","pitch_url":"https://yiguang-pitch.app.workbuddy.host/?sharecode=2CQR3TCJ7D","doc_url":"https://photo-redact-doc.app.workbuddy.host/?sharecode=WUUDHKT6LM"},{"work_no":"作品019","work_name":"杭州青螺公益:食堂物资登记与对账","team_no":"ABF-EP8X","team_name":"橙光三人组","track":"公益工作台","institution":"杭州青螺公益","topic_name":"食堂物资登记与对账","work_format":"网页","summary":"螺迹是一套面向公益食堂的捐赠物资登记与对账工作台。它把分散的认捐、到件、清点和签收串到同一笔记录。捐赠人可查看收货进度,志愿者按实物逐项清点,厨房签收留证,公益中心通过未取、待认领和差异清单跟进异常。评委可用合成数据体验四个角色,查看认捐与实收差异如何追溯到单件记录。","work_url":"https://luoji-full-review.app.workbuddy.host/?sharecode=IHBWY4UHBY","pitch_url":"https://luoj-pitch-review.app.workbuddy.host/?sharecode=A5YO5P24OF"},{"work_no":"作品020","work_name":"常州翼创:服务点查询与活动报名","team_no":"ABF-VQSF","team_name":"静蓝小队","track":"公益小程序 / 官网","institution":"常州翼创","topic_name":"服务点查询与活动报名","work_format":"微信小程序","summary":"「翼创公益驿站」是新就业群体守护计划的服务查询与活动报名工具,面向外卖员、快递员、保洁员等户外劳动者,提供“找得到、看得懂、报得上”的一站式服务。\n小程序整合天宁区 7 个龙城红色驿站,通过地图与距离列表展示点位,支持按热水、充电宝、休息、应急药箱快捷筛选。驿站详情提供地址导航、大字查看、服务时间和医疗物资标识,并用“示例时间”明确数据状态,避免误导。\n活动模块覆盖快递车检修、关爱体检与寒假托管班,清晰展示适合年龄、费用、每日日程、名额和参与条件,支持受助者与服务者双角色报名、二维码入群及“我的报名”查询。\n工作人员可通过“我的”进入后台,二次验证后维护驿站与活动。当前测试版采用本地数据,修改即时生效;正式版将接入云数据库与服务端鉴权。\n产品以暖红色品牌、大字卡片和短路径操作为原则,降低户外场景下的阅读与操作成本,让公益服务真正可达、可用、可维护。","pitch_url":"https://yichuang-gongyi-pitch.app.workbuddy.host/?sharecode=QIPI7SMERA&shareId=a1eb8cdddbd047cb8aeaec5a008ffd16"},{"work_no":"作品021","work_name":"成都约未来:百科更新与冲突审核","team_no":"ABF-VC7J","team_name":"清蒸鱼队","track":"公益工作台","institution":"成都约未来","topic_name":"百科更新与冲突审核","work_format":"网页","summary":"熊猫万象(Panda Atlas)是一个以大熊猫为核心、以AI信息检索与知识构建为支撑,融合百科科普、生态探索、知识共建与公众参与的公益社区平台,致力于连接生命、自然与人文,促进人与自然和谐共生。\n项目源于成都市成华区约未来社会工作服务中心的真实需求。通过持续的客户沟通,我们主动提出独立网页管理平台,并逐步将信息审核工具拓展为融合熊猫百科、家族溯源、生态保护与公众参与的公益知识平台。\n考虑到公益机构的资金与运营成本限制,我们采用多程序与多Agent协同架构,在信息搜集和冲突核验过程中尽可能减少不必要的模型调用。真实对照实验中,Token消耗降低56.2%,模型调用费用降低52.6%。同时引入Human-in-the-loop机制,通过人工反馈、经验沉淀与主动复用,使系统具备持续优化检索与核验策略的能力。\n面向公众,平台以904只熊猫档案为基础,设计可交互的熊猫星图,连接家族谱系、园所基地、自然家园与公益守护者,并通过评论、点赞、资料投稿等机制,探索人人参与的公益知识共建模式。\n开发过程中,我们还主动恢复原有小程序,追踪华为云OBS历史资源,额外找回5.57GB珍贵历史影像,并将部分资源","work_url":"https://pw-3tkk63jh4n-panda-workbench-d1fqx1t48c1d2b9b.webapps.tcloudbase.com/#/","video_url":"https://panda-workbench-d1fqx1t48c1d2b9b-1551901801.tcloudbaseapp.com/video/","pitch_url":"https://panda-workbench-d1fqx1t48c1d2b9b-1551901801.tcloudbaseapp.com/pitch/","doc_url":"https://panda-workbench-d1fqx1t48c1d2b9b-1551901801.tcloudbaseapp.com/pitch/docs/panda-atlas-official-6109d1f7.pdf"},{"work_no":"作品022","work_name":"广州金丝带:儿童照片批量打码","team_no":"ABF-482S","team_name":"秃头小海豹","track":"公益工作台","institution":"广州金丝带","topic_name":"儿童照片批量打码","work_format":"网页","summary":"金丝带 · 公益影像工作台|记录温暖,守护隐私。\n这是一款为公益机构定制的 AI 照片批量隐私保护工具,服务对象是广州市金丝带特殊儿童家长互助中心的医院游戏服务、病区探访与公益传播场景。\n机构每天产生大量活动照片,此前靠企业微信收集、人工逐张打码,耗时且容易漏遮。产品把流程收敛为导入、编辑、导出三步:批量拖入后,浏览器本地运行的 AI 自动为每张人脸贴上动物贴纸,尺寸随人脸大小自适应,并提供轻量、紧凑、标准、加强四档,默认紧凑——盖住五官的同时保留头发、姿态与画面细节。\n针对医院场景,产品补齐了专项隐私保护:医疗手环、纸质床头卡、电子病历屏上的信息自动贴纸遮挡,尺寸由载体本身决定,不随人脸档位变化;金丝带三类制服与花帽志愿者经服装特征识别后自动免遮,避免误遮工作人员;低头、侧脸、口罩与多人合影通过整图、人框、旋转、并框下半四路补检提升召回,完全背对镜头的头部主动跳过。\n全部推理在浏览器内完成,照片不上传、不接第三方 AI 服务,普通办公电脑即可使用。视觉上采用暖金品牌色与柔和自然色,用童趣贴纸替代冰冷色块,让隐私保护不牺牲公益影像的温度。\n我们希望把公益人员从重复劳动中解放出来,把时间","work_url":"https://photoguardian.app.workbuddy.host/?sharecode=YN3U2IOVBV#/import","video_url":"https://photoguardian.app.workbuddy.host/?sharecode=YN3U2IOVBV&shareId=5469bcab6e4044e2a8f53696d5222f21#/","pitch_url":"https://golden-ribbon-pitch-36761.app.workbuddy.host/?sharecode=DNX4IQSMJW","doc_url":"https://my.feishu.cn/wiki/Yrn6wSYmsi8nIdkgpypcJcjWngb?from=space_home_recent&pre_pathname=/drive/home/&previous_navigation_time=1796745518385"},{"work_no":"作品023","work_name":"成都心能源:预约确认与状态回传","team_no":"ABF-F64E","team_name":"星星果","track":"公益工作台","institution":"成都心能源","topic_name":"预约确认与状态回传","work_format":"网页","summary":"本工作台是为成都心能源设计的心理咨询预约辅助平台。原需求方的预约只有一张简单的问卷,来访者填写问卷表单后,所有后续工作由工作人员手工完成,导致效率偏低、个案预约流转慢。为解决这些问题,本工作台设置了求助人、工作人员、咨询师三类用户,把信息填写、审核脱敏、匹配确认、取消与重新提交集中到一个界面中完成,可以实现一体化管理个案流转。\n和原来的工作流程相比,本工作台可以降低工作人员工作量:实现只用打勾确认即可对来访者信息进行脱敏,操作便捷;预约结果与变更可以通过站内信息推送,同时添加一键通知来访者和咨询师的功能,并且个案脱敏信息和咨询师名片可供转发和重复使用,可以有效提高信息管理效率;设置日历,可以满足集中化咨询日程管理需求。对求助人而言,本工作台可以直观呈现预约情况和处理进度,可以在网页里看到自己的求助受处理状态,随时查询就诊时间和就诊方式,假如出现需要取消预约,可以直接在网站内通知工作人员和咨询师(接入服务器后可以改为发送短信),同样可以提高对预约的管理效率。","work_url":"https://xinnengyuan-workbench.app.workbuddy.host/?sharecode=VTDW44ICX2","pitch_url":"https://brucewangwww.github.io/xin1/"},{"work_no":"作品024","work_name":"常州翼创:服务点查询与活动报名","team_no":"ABF-4DQY","team_name":"呼叫奶家军大队","track":"公益小程序 / 官网","institution":"常州翼创","topic_name":"服务点查询与活动报名","work_format":"微信小程序","summary":"「翼路同行」是一款服务外卖骑手、快递员、网约车司机等新就业群体及社区家庭的公益小程序,致力于将城市驿站、公益活动、志愿者与受助者连接成一张可查询、可参与、可管理的服务网络。\n  用户可以通过真实地图查找附近驿站,按热水、充电、休息、热饭、领包子等服务进行筛选,并一键导航或拨打电话;也可以浏览公益活动,按志愿者或受助者身份报名。针对社区家庭的托管需求,小程序提供托管班详情展示、孩子年龄校验、差异化报名表单和专项审核流程,审核状态可在个人中心查看。送包子活动还支持选择领取站点,并实时展示、扣减库存。\n  机构工作人员通过管理码进入独立管理端,可维护驿站与活动,处理托管班审核,并通过“分类—活动—名单”三级台账管理报名记录。系统支持志愿者与受助者多对多配对、配对名单复制、缴费状态切换和名单导出,提升线下公益活动的协同效率。\n  「翼路同行」不仅帮助劳动者更方便地找到城市中的歇脚点,也让社区公益资源得到更精准的分配。它以轻量、温暖、可持续的方式,让善意被看见、被记录,并真正抵达需要帮助的人。","pitch_url":"https://yilu-tongxing-pitch.app.workbuddy.host/?sharecode=XIKAY5ZWJP"},{"work_no":"作品025","work_name":"天津零萌公益:机构官网及内容发布","team_no":"ABF-QBMD","team_name":"翊","track":"公益小程序 / 官网","institution":"天津零萌公益","topic_name":"机构官网及内容发布","work_format":"网页","summary":"《零萌公益官网》是面向机构传播团队的官网与内容发布演示站,作品形态为网页。按需求访谈交底,本期只做三件事:能打开的官网、栏目的列表页与详情页、传播同事自己能用的后台;验收标准是传播主任能独立发一篇内容,且前后台一致。\n前台分四组导航——议题行动、影响平台、伙伴协同、关于我们,覆盖塑料减量、垃圾分类、零废弃论坛、零废弃日、公示动态、关于零萌六个板块;列表按时间倒序,支持 tab 与搜索,详情页保留来源与分享。首页为六页整屏轮播,每页一个主题与可点入口,支持箭头、圆点、键盘、滑动切换;左文右图,背景取自零萌公益公众号真实活动实拍并标注来源,未用 AI 生成图。\n后台按「粘贴即发布」设计:新建、粘贴、补齐、预览、发布五步;状态只有草稿与已发布,无审核流;带发布前体检、一键下线、30 天回收站、手机预览与「输入链接→获取」自动填表,失败可粘贴正文降级。技术为原生前端加 Python 标准库服务,抓取接口限定微信域名。\n如实说明:后台数据存于浏览器 localStorage,属演示级实现,不跨设备同步;文案只用资料中对得上号的表述,未提供正文的材料留为草稿。","work_url":"https://zero-meng-website.app.workbuddy.host/?sharecode=TEPNM6XAFW","pitch_url":"https://zero-meng-website.app.workbuddy.host/pitch.html?sharecode=TEPNM6XAFW"},{"work_no":"作品026","work_name":"天津零萌公益:机构官网及内容发布","team_no":"ABF-GCVF","team_name":"林间造物队","track":"公益小程序 / 官网","institution":"天津零萌公益","topic_name":"机构官网及内容发布","work_format":"网页","summary":"天津零萌公益长期通过微信公众号记录垃圾减量、分类和塑料治理的一线实践。公益传播团队人手本就紧张,把发过的推文再重新排版搬到官网,往往耗时费力;而关注机构的资助方、伙伴和公众,也希望在电脑和手机上都能清爽地读懂零萌在做什么,按议题和年份快速找到公开资料。\n\n为此,我们为零萌公益打造了「田野档案」风格的响应式官网和自研轻量化内容工作台。官网像一本认真排版的机构年报,用纪实照片、宋体阅读栏和年度公示台账呈现一线行动,电脑与手机端都能清晰、舒适地阅读。\n\n在后台工作台里,传播同事只需贴入公众号链接,就能一键拉取图文并自动把图片转存本地;内置的专属 AI 助手可以从机构过往的优质文章中提炼排版模板,帮原始草稿一键对齐官网版式,还能直接在编辑区里对比排版前后效果、不满意随时撤回。写稿时不用反复保存,就能一键切换桌面和手机实时预览,右侧同步给出发布前检查提醒,改坏了也能从编辑历史里找回近期版本。\n\n我们希望让每一篇用心写出的公益报道,少做一次重复搬运,多留一个长期可查、随时可读的窗口,把团队宝贵的时间还给一线行动。","work_url":"https://cn.linlina.asia/lingmeng","pitch_url":"https://my.feishu.cn/wiki/Lrm2wLCB3igMJckR9Jecc9EQncd?from=from_copylink"},{"work_no":"作品027","work_name":"广州金丝带:儿童照片批量打码","team_no":"ABF-G6MX","team_name":"微光像素","track":"公益工作台","institution":"广州金丝带","topic_name":"儿童照片批量打码","work_format":"网页","summary":"金丝带照片隐私工作台是面向广州市金丝带特殊儿童家长互助中心打造的零门槛、纯本地儿童照片批量隐私保护工具。机构单次探访或互助常产生数十至上百张合影,以往要靠志愿者逐张手动贴表情,耗时费力,还可能漏遮儿童人脸或床头姓名牌。\n\n工具基于浏览器纯本地推理(ONNX Runtime Web 与多线程 WASM),毫秒级启动,照片全程不离开设备,零上传风险。导入后仅 227 KB 的 YuNet 模型配合 4 窗分块补检,约 2.5 秒完成 23 张活动照自动遮挡。并针对医疗公益场景深度定制:大中小三档遮挡(默认小档精准遮口鼻、保留孩子眼神);按「黄马甲红领、白马甲黄领」邻接特征识别志愿者并留贴纸虚位,儿童误判为 0;按局部文字纹理自动马赛克床头姓名牌,住院手环也可快速遮挡。\n\n界面照顾到部分年纪稍长的志愿者:全站 16px 以上大字与暖金高对比,17 枚常用加 45 枚趣味贴纸随选,边审边打星、选画质一键打包;移动端独立重构为一屏零滚动,电脑手机同样顺手。\n\n依托架构优势,制作出便携的单文件HTML工具,完全离线可用,可以十分灵活地部署作为在线服务,也可以本地离线运行,完全自持,无网络依赖。","work_url":"https://golden-ribbon-mask.app.workbuddy.host/?sharecode=73ZQVANODW","pitch_url":"https://golden-ribbon-pitch.app.workbuddy.host/6?sharecode=WWFMTLHRXP"},{"work_no":"作品028","work_name":"上海守语:手语翻译员查询与预约","team_no":"ABF-9APL","team_name":"红阳","track":"公益小程序 / 官网","institution":"上海守语","topic_name":"手语翻译员查询与预约","work_format":"网页","summary":"守语公益是面向聋人朋友的手语翻译无障碍对接平台,坚持「纯文字无障碍」理念,无需拨打电话,全流程线上文字即可完成。\n平台采用「聋人用户 / 手语翻译员」双身份设计:聋人用户可按城市、性别、服务形式、可服务日期筛选认证翻译员并一键预约,同时内置随身沟通卡与紧急求助 SOS,随时向他人展示「我是听障人士,请用文字与我沟通」;翻译员通过服务者工作台接单、预沟通、管理服务安排;新翻译员可在线提交入驻申请,经机构人工核验后上线。\n平台还汇聚周末手语角、医疗场景手语培训等公益互助活动,让就医、办事、会议等场景不再因沟通障碍受阻。目前平台已有 50+ 认证翻译员、帮助解决 300+ 次就医困难,支持桌面端与移动端多端访问。","work_url":"https://a93b6072e44733d7b.app.workbuddy.host/?sharecode=LUI5K2LDWJ","pitch_url":"https://a93b6072e44733d7b.app.workbuddy.host/?sharecode=LUI5K2LDWJ"},{"work_no":"作品029","work_name":"镇江芦苇之家:志愿者激励卡生成","team_no":"ABF-9MTB","team_name":"搞钱大队","track":"公益工作台","institution":"镇江芦苇之家","topic_name":"志愿者激励卡生成","work_format":"网页","summary":"1. 团队与作品背景\n我们是搞钱大队。和镇江芦苇之家义工服务社一起聊过几次活动怎么收尾之后,我们为他们做了这款「志愿者激励工作台」。\n2. 开发初衷\n访谈时我们了解到,活动刚结束,大家往往最有话想说。可照片散在群里,一时也想不好怎么写,回家一忙,那条原本想发的朋友圈就搁下了。社工也想好好谢谢每个人,只是同一场活动里,有人备餐,有人引导,要把每个人做过的事都写进卡片,很花心思。\n3. 核心功能与使用流程\n社工建好活动,发出专属二维码。志愿者在现场扫一扫,写下今天做过的一件事,也可以添一张照片。哪怕只写“我和伙伴一起洗菜、分装”,工作台也能根据这段记录生成温暖、酷飒、幽默三种感悟。志愿者挑一句最像自己说的话,改一改,再从12套版式里选一套,就有了自己的纪念卡。\n4. 作品设计理念\n署名还是匿名,发给朋友还是留在相册,都由志愿者自己决定。我们希望,过些日子翻到这张卡,大家还能想起那天站在身边的人,也记得那顿饭里,有一份菜是自己亲手准备的。","work_url":"https://charity-inspire-desk-27522.app.workbuddy.host/?sharecode=XEGS3ZTJRK","pitch_url":"https://gongyi-shunjian.app.workbuddy.host/?sharecode=XCBPBZYSJK&shareId=83a2353fa0ea487f9250f42f9baf6bc6"},{"work_no":"作品030","work_name":"山西侯马新田:货运司机服务归档","team_no":"ABF-FESE","team_name":"1+1=2","track":"公益工作台","institution":"山西侯马新田","topic_name":"货运司机服务归档","work_format":"网页","summary":"《公益组织智慧档案工作台》是一款面向公益组织、社工机构与志愿服务团队的数字化档案管理工具,聚焦项目资料分散、分类口径不一、检索困难和服务过程难以追溯等问题。作品以“项目—活动—档案类别—材料类型”为组织主线,将项目资料、人员信息、词条规则和操作记录整合在同一工作台中。\n用户可批量拖入办公文档、图片、视频等文件,系统依据可维护的词条与文件名规则,自动建议归档位置;信息不足或识别置信度较低的文件进入“待确认归档”,由管理员最终判断,避免错分、漏分。归档后可按项目、类别和材料类型逐级浏览,并支持搜索筛选、详情预览、清单导出和操作留痕。人物资料库进一步关联专职社工、志愿者与服务对象,帮助还原完整的服务脉络。\n作品强调“规则辅助、人工把关、本地安全”。当前本地预览版将文件保存在浏览器本机数据库,不上传外部服务器,原始文件不会被改名或覆盖。它不仅是一个文件存储工具,更是一套可沉淀、可继承的公益档案管理方法,让机构经验转化为组织能力,为项目复盘、评估检查和长期知识积累提供支撑。","work_url":"https://gongyi-archive-api-v1.rapi.pw/app","pitch_url":"https://gongyi-archive-pitch.app.workbuddy.host/?sharecode=Z7IFB2HAFO#product"},{"work_no":"作品031","work_name":"上海守语:手语翻译员查询与预约","team_no":"ABF-5TK9","team_name":"希望得报","track":"公益小程序 / 官网","institution":"上海守语","topic_name":"手语翻译员查询与预约","work_format":"网页","summary":"「上海守语」是一款面向聋人群体与手语翻译员的无障碍预约平台(北京试点)。\n长期以来,聋人找手语翻译往往要在多个微信群里反复询问、比对时间,信息零散、真假难辨,医疗、法律等高沟通风险场景更缺乏可靠保障。为此,我们打造了一个像「大众点评」一样易用的平台:聋人可按区域、线上/线下形式、场景、日期等多维度筛选翻译员,查看带机构核验徽章的完整档案(照片、手语自我介绍视频、资质与案例),并在线提交预约。\n平台的核心创新是独创的「视频预沟通」机制——预约须经「提交申请 → 翻译员同意 → 视频预沟通 → 本人确认」的严密状态机流转后,才会交换真实联系方式。任何一环未确认,都不会暴露联系方式,从机制上杜绝虚假可用信息,降低高风险场景的沟通风险。同时,平台开放翻译员入驻,新人员自动进入待核验区,由机构人工把关,形成供需生态闭环。\n在无障碍设计上,关键文案采用可被读屏软件识别的文本层,配合蓝白高对比配色与克制的文字动画,让信息对每一位用户都清晰可达。\n整个复杂的多角色原型由团队在几天内快速构建完成,全程借助 WorkBuddy 的算力护航,让技术与善意汇聚,流向社会更需要的地方。","work_url":"https://a28f3d3317db7585e.app.workbuddy.host/?sharecode=A2TPBPOXRM","pitch_url":"https://a28f3d3317db7585e.app.workbuddy.host/pitch/?sharecode=A2TPBPOXRM"},{"work_no":"作品032","work_name":"成都约未来:百科更新与冲突审核","team_no":"ABF-V27U","team_name":"发际线和我作队","track":"公益工作台","institution":"成都约未来","topic_name":"百科更新与冲突审核","work_format":"网页","summary":"熊猫百科与核验工作台面向公众和机构工作人员,连接熊猫档案展示与资料维护。公众可浏览熊猫的基础信息、成长故事及关联地点;工作人员可集中查看登记差异,人工补充文字与图片,并完成资料更新。项目以减少重复劳动为目标,对重复内容进行整理,将需要判断的差异突出呈现,同时保留原始记录与修订痕迹。AI检索用于提供候选信息和来源线索,最终由工作人员核对确认。祖先溯源与家乡探索按现有资料展示,未获证据支持的关联保留待确认状态。","work_url":"https://panda-wiki-workbench-27359.app.workbuddy.host/wiki?sharecode=H64VVUA4KR","pitch_url":"https://panda-wiki-pitch.app.workbuddy.host/?sharecode=5JPPR2NUA7"},{"work_no":"作品033","work_name":"北京天予迦蓝:残联三级管理工作台","team_no":"ABF-5PAB","team_name":"新鑫燎原","track":"公益工作台","institution":"北京天予迦蓝","topic_name":"残联三级管理工作台","work_format":"网页","summary":"门头沟区残联「温馨家园托管服务」涉及机构总台、15 家温馨家园与区级监管三级。过去活动记录散落在表格里,点位重复登记、手工汇总、区级看不到底数,场次、人数、人次缺少统一口径。本作品把这条链路收进一个网页工作台:上传台账即自动识别活动分类、汇总全区与分家园数据,一份底表管到底。\n一键体验:打开链接后无需账号密码,点登录页「一键体验」按钮,直接以总台视角进入完整功能;正式使用由总台分配账号。\n系统启用机构总台、区残联监管(只读)与 15 个家园账号,按角色隔离数据域——家园只看本家园,总台与区残联看全区。总览页集成上传台账、15 家园卡片(点击按日期与活动类型筛选查看明细)与全中文翠绿科技风看板;台账管理页支持 Excel 导入、筛选统计、下拉就地改分类、生成报送包。\n统计口径固定:场次=家园+日期+活动去重,人数=证号去重,人次=有效记录数。活动大类为文体活动/讲座/小组活动/手工制作/接待活动五类,节日节点只抓 14 项残联纪念日。配备按角色分版的可打印图文手册与演示数据一键清除入口。\n纯静态前端,数据保存在本机浏览器,无需服务器即可运行。","work_url":"https://disability-workbench.app.workbuddy.host/?sharecode=U4WWB23536","pitch_url":"https://warmhome-pitch.app.workbuddy.host/?sharecode=43EWZUHQRI"},{"work_no":"作品034","work_name":"天津绿邻居:出行碳足迹计算","team_no":"ABF-EVB9","team_name":"对对队","track":"公益小程序 / 官网","institution":"天津绿邻居","topic_name":"出行碳足迹计算","work_format":"网页","summary":"本项目是一款专为公益机构设计的“出行碳足迹计算器”网页工具。用户只需在极简的界面中输入公交、地铁、步行的公里数,系统便会依据官方标准排放因子自动、实时地计算出个人减少的碳排放总量。产品不仅提供精确的数据核算,还附带保姆级的操作图解,降低了用户的学习成本。同时前瞻性地设计了社交排行榜视觉原型。整体产品具备零门槛、易传播的特点,助力公益机构有效开展环保倡导。","work_url":"https://a35a3c980697da796.app.workbuddy.host/?sharecode=EINX5RGF2W","pitch_url":"https://my.feishu.cn/wiki/MUVHwXaPIiZZjCkbL2vctrdEnTc","doc_url":"https://my.feishu.cn/wiki/MUVHwXaPIiZZjCkbL2vctrdEnTc"},{"work_no":"作品035","work_name":"镇江芦苇之家:志愿者激励卡生成","team_no":"ABF-ZGJY","team_name":"学富五车队","track":"公益工作台","institution":"镇江芦苇之家","topic_name":"志愿者激励卡生成","work_format":"网页","summary":"江畔微光卡片工坊」是镇江芦苇之家义工服务社的一件公益传播工具,形态是手机端 H5 网页——免安装、免注册,微信里点开链接就能用。志愿者在助盲出行、社区厨房、敬老探访等活动现场拍一张照片,写下两句大白话感受,30 秒内就能拿到一张3:4 的公益明信片:AI 先把真实人物转成护隐私的插画形象,再把感受提炼成两行克制的书法金句并自动挑出高亮词,最后由浏览器用四款真实中文字体把字「印」在画面上,一键复制朋友圈配文、长按即可保存。它的关键不在于「会画画」,而在于把最难控的部分交给最可控的技术:生图模型只被允许画一张绝对无字的底图,所有文字由 Canvas 用真实字体拼装——因此出图成功率接近 100%,永远不会出现 AI 乱码。提示词 v1.1 进一步约束「主题忠实」:画面里有人才画人,没人就只画景,杜绝凭空捏造人物。对带队老师,手机后台 10 秒生成限时限额的群发链接、5 秒一键审核整场上墙;对机构,所有卡片汇入「江畔漂流瓶」成为自有素材墙。","work_url":"https://reed-card-studio.app.workbuddy.host/?sharecode=KSSNWCDVLI","pitch_url":"https://a3230038469.github.io/reed-card-studio-pitch/"},{"work_no":"作品036","work_name":"镇江芦苇之家:志愿者激励卡生成","team_no":"ABF-8SEZ","team_name":"海柔尔is working","track":"公益工作台","institution":"镇江芦苇之家","topic_name":"志愿者激励卡生成","work_format":"网页","summary":"善迹·镇江芦苇之家公益工作台\n这是为镇江芦苇之家打造的网页工作台,聚焦志愿活动结束后的三十分钟:喜悦还在,却常常不知道如何分享,最后什么也没留下。\n志愿者写下一句活动感受、上传一张现场照片,4—8秒即可生成三张1080×1440竖版纪念卡供选择。卡片采用手绘芦苇纸船、夜航票根、伞心圆窗三种底图,呈现活动身份、原话、署名、日期和「公益纪念」印章,并配有温暖、酷飒、幽默三种风格的分享文案,排版由程序自动完成。\n带队老师可使用活动模式批量录入姓名和对应话语,统一生成卡片并逐张审核;不满意可单独重做,通过后批量下载。\n工作台坚持三条原则:文案只依据本人提供的事实,不编造时长与贡献;拦截取笑服务对象或泄露个人隐私的内容;图鉴只记录个人参与次数,不排名、不计分、不催促分享。\n纯前端实现,卡片在本机浏览器绘制,照片与姓名不上传服务器。打开链接即可使用,无需注册。","work_url":"https://shanji-reed-family.app.workbuddy.host/?sharecode=YMZVKHUGKL","pitch_url":"https://shanji-reed-family.app.workbuddy.host/pitch.html?sharecode=YMZVKHUGKL"},{"work_no":"作品037","work_name":"山西侯马新田:货运司机服务归档","team_no":"ABF-WQR7","team_name":"ZJU果宝特攻队","track":"公益工作台","institution":"山西侯马新田","topic_name":"货运司机服务归档","work_format":"网页","summary":"新田智档工作台是面向公益社会工作项目开发的多项目数字化管理工具,由侯马市新田社会工作发展中心使用,用于在同一套系统内完成服务对象、个案、活动、满意度、党建、人员、资金、志愿、宣传、研究、文档卷宗、归档核对与报告生成等业务的日常登记、台账管理、举证归档与成果输出。工作台以项目为单位独立建账,不同年度、不同周期的项目之间数据互不串用;各项目共用同一套栏目结构、监测指标、归档基准与评分表模板。系统内初始记录为示例占位内容,正式使用前须由项目人员据实录入并逐项核对,示例数据不得直接用于对外汇报取数。","work_url":"https://xintian-workbench.app.workbuddy.host/?sharecode=5G5LL245Q5","pitch_url":"https://xintian-workbench.app.workbuddy.host/roadshow.html?sharecode=5G5LL245Q5"},{"work_no":"作品038","work_name":"天津零萌公益:机构官网及内容发布","team_no":"ABF-T4LE","team_name":"叶子队","track":"公益小程序 / 官网","institution":"天津零萌公益","topic_name":"机构官网及内容发布","work_format":"网页","summary":"一个做了很多年零废弃工作、却始终没有官网的公益机构,应该怎么被看见。\n\n零萌公益(天津市西青区零萌公益发展中心)是中国零废弃领域的行业枢纽机构。团队人少、钱都压在项目上,官网一直「没有人力也没有资金」做起来,多年积累的历史资产散落在公众号里,资助方、伙伴和政府想找它,找不到一个固定的官方出处。\n\n所以这次交的不是一张宣传页,而是一个机构自己就能更新的网站:公众号文章整段粘进正文框就自动排好版;11 种富文本都在工具栏上,但字号只有四档、颜色只有四个品牌色,为的是守住版式统一;内容按板块归档,公示按年份分组、当年置顶;首页上的文字和数字在后台一格一格改,版式不会乱;发布前自动做五项体检,板块、封面、图注缺一样就不让发;发错了点一下下线,删掉的进回收站,能捞回来,也能彻底删除。\n\n上线前用真内容跑过一遍:一次批量导入 41 篇公众号历史文章,站内 60 篇已发布内容;23 篇核心文章核过出处,12 篇没有依据的表述被改写;验收 11 项 P0、100 条判据全部通过。\n\n验收标准只有一句:传播主任能不能一个人把一篇文章发出去,前台和后台是不是一模一样。","work_url":"https://lingmeng-charity.app.workbuddy.host/?sharecode=5RSA7IQ7IN","pitch_url":"https://lingmeng-charity.app.workbuddy.host/static/pitch.html?sharecode=5RSA7IQ7IN"},{"work_no":"作品039","work_name":"镇江芦苇之家:志愿者激励卡生成","team_no":"ABF-PYJL","team_name":"珊瑚队","track":"公益工作台","institution":"镇江芦苇之家","topic_name":"志愿者激励卡生成","work_format":"网页","summary":"「志愿者激励卡」是芦苇之家面向志愿服务场景的一款轻量 H5 工具。社工在活动前通过后台一键发布活动与志愿者名单,志愿者现场扫码或点开链接、输入姓名,即可读取已核实的服务事实(时长、角色、活动内容),从六种风格中挑选版式,即时生成一张只含真实信息、不含虚构贡献的精致激励卡,并附正向寄语。本人确认后即可保存图片、生成分享链接。\n项目以「被看见、被尊重、被记住」为核心,把颁奖流程压缩到几秒内完成:同一场活动里,系统通过风格变体、配色、称号与寄语的自动差异化,保证十几二十位志愿者拿到的卡片各不相同。卡片统一采用 9:16 竖版,内含机构小 Logo 与口号「赋能生命韧性,共建包容社区」,既是纪念,也是机构品牌的持续传播。\n产品配套社工工作台,覆盖活动管理、名单管理(支持 Excel/CSV 批量导入)、生成记录查看与抽查、风格样卡预览等功能,并内置违禁词拦截与「本人确认」合规门槛。数据本地留存、到期自动标记失效,兼顾隐私与追溯。\n本作品为可运行原型,已完整实现从发布活动、名单维护、扫码出卡、本人确认到分享留存的全链路闭环,并已部署为公网可访问的应用,供评审直接体验。","work_url":"https://reed-volunteer-card.app.workbuddy.host/?sharecode=YTXKNFFN4V","pitch_url":"https://reed-hub.app.workbuddy.host/?sharecode=GJLTOMNDNJ","doc_url":"https://reed-guide.app.workbuddy.host/?sharecode=P23I7J2XWV"},{"work_no":"作品040","work_name":"上海剪爱:认知症家属互助官网平台「提问分类→人工认领→回应留痕」","team_no":"ABF-ZH45","team_name":"紫京港","track":"公益小程序 / 官网","institution":"上海剪爱","topic_name":"认知症家属互助官网平台「提问分类→人工认领→回应留痕」","work_format":"网页","summary":"爱米粒——认知症家属提问认领平台与互助社区\n\n\"爱米粒\"是国内较早的认知症家属互助会的线上服务平台,面向两千余万认知症家庭背后的照护者,把碎片化的照护经验,转化为可认领、可追踪、有回应的系统化支持。平台以\"提问认领\"为核心机制:家属发布照护难题后,由资深家属、受训同伴与医生、护理长、社工、康复师、营养师、心理咨询师等多学科团队共同认领应答,问题经历\"待认领—处理中—待确认—已解决\"的完整闭环流转,确保每一个问题都有人接住、件件有回音。针对涉及诊断、用药、病情突变与照护者情绪危机的高风险提问,平台设有人工接手通道,优先转介专业人员,并坚守\"引导就医、不下结论\"的安全底线。平台还配备语音输入、积分激励与暖心礼兑换、记忆地图、认知症科普与指南中心等功能,降低使用门槛,让不便打字的老年照护者也能顺畅求助。所有展示案例均由 AI 生成并脱敏处理,严格保护家属隐私。目前互助会已汇聚一千多个家庭,服务经验持续沉淀,并正于全国七地筹建新会。\"爱米粒\"相信:为照护的人撑一把伞,让照护的人也被照护。","work_url":"https://ami-dementia-support.app.workbuddy.host/?sharecode=ATUSLS3NHH","pitch_url":"https://aimili-pitch.app.workbuddy.host/?sharecode=MOCQRWLNVZ","doc_url":"https://ami-dementia-support.app.workbuddy.host/?sharecode=ATUSLS3NHH"},{"work_no":"作品041","work_name":"北京天予迦蓝:残联三级管理工作台","team_no":"ABF-CK4P","team_name":"秋水","track":"公益工作台","institution":"北京天予迦蓝","topic_name":"残联三级管理工作台","work_format":"网页","summary":"温馨家园系统是面向区、镇、村三级的残疾人员服务管理平台,把助残台账\"记录散、核对难、汇总慢、责任不清\"的问题收进统一入口。\n系统按\"区级统筹、镇级管理、村级填报\"组织数据:区级查看全区并审核打回,镇村仅可在本范围内填报,退回记录由镇村改写后重新提交,区残联账号全区只读;打回、改写、提交全程留痕,审核与填报职责分离。\n业务覆盖人员档案、服务帮扶、补贴发放和家园台账。一人一档,点击展开基本资料、帮扶与补贴详情;演示姓名已虚拟化,配合权限隔离保护个人信息。台账支持 Excel/CSV/TSV/TXT 上传,先预览再入库,同步完成 20 位证号校验、必填检查、重复识别与质量标记,把错误挡在录入时。\n看板写清三个易混口径:人数按证号去重、人次按已提交记录计、场次按家园与日期去重。固定展示 15 个温馨家园,点击即联动该家园数据;并按年度统计重要残疾人节日的文化、体育、健康、综合四类服务,支持导出报送表、汇总表与异常清单。\n单页应用与云端数据库,脚本全内联、零外部依赖;账号密码登录,桌面、平板、手机自适应无重叠,基层与演示现场都能稳定打开。\n让台账不再是月底的负担,而成为服务决策的依据——让每一次","work_url":"https://project-reserve-platform.app.workbuddy.host/?sharecode=FD7ANCOCAY","pitch_url":"https://project-reserve-platform.app.workbuddy.host/?sharecode=FD7ANCOCAY"},{"work_no":"作品042","work_name":"成都约未来:百科更新与冲突审核","team_no":"ABF-8EGD","team_name":"焚风","track":"公益工作台","institution":"成都约未来","topic_name":"百科更新与冲突审核","work_format":"网页","summary":"1. 作品基本背景:\n熊猫百科工作台是为成都市成华区约未来社会工作服务中心「熊猫村」打造的公益工作台,将「自动检索—候选编写—人工审核—定期发布」流程中最耗费人力的前三步开发为可用原型。该机构现有 1400 余条熊猫百科,相关资料分散在官方通报、媒体与地方资料中,同一事实常存在多个版本,过往还出现过同一谱系号对应不同名称的问题,且编写与审核工作仅由一个两人小团队负责。\n\n2. 工作台核心功能:\n(1)工作台每日按预设时间联网核对信息,按照机构确认的 7 家可信来源与境外正规公开来源分级,逐字段给出「没变化/有新消息/说法不一样/没查到」四色判定,每条候选修订均附带来源链接、日期和证据说明。\n(2)当不同来源说法不一致时,系统将两版内容并列展示,不自动裁决,由业务人员逐字段决定保留版本并留存审核意见。\n(3)系统可按谱系号发现库内未收录的新熊猫线索,交由人工核对。\n(4)支持百科与家谱同页查询 904 条已核对条目、故事、配图与血缘山系线索,审核结果可导出为清单与完整百科。\n(5)判断权和发布权始终由人员掌握,工作台不回写生产库,不自动发布。","work_url":"https://panda-encyclopedia-workbench.app.workbuddy.host/?sharecode=5Y7VLCZP4M&amp;f=1208final","pitch_url":"https://panda-encyclopedia-pitch.app.workbuddy.host/?sharecode=GFK4N4HYES&f=1208final"},{"work_no":"作品043","work_name":"上海守语:手语翻译员查询与预约","team_no":"ABF-FNUP","team_name":"太阳花小队","track":"公益小程序 / 官网","institution":"上海守语","topic_name":"手语翻译员查询与预约","work_format":"网页","summary":"“守语”是一款为上海守语公益服务中心开发的面向聋人及有手语服务需求的个人、活动主办方与手语翻译员的查询预约平台,提供网页端和微信小程序端,让寻找译员、沟通需求和确认预约更加便捷。\n针对传统熟人介绍、微信群询问中信息分散、反复沟通、预约进度不清晰等问题,守语将译员档案展示、条件筛选、服务申请、文字留言和预约状态查询整合为清晰的服务流程。用户可按地区、时间和服务需求查找译员,了解其擅长领域与服务经验;译员可通过工作台处理申请、维护资料及可服务时段。预约经双方确认后成立,帮助使用者清楚掌握每一步进展。\n网页端便于浏览与流程体验,微信小程序端便于随时发起和跟进预约。核心流程支持全文字操作,降低对语音沟通的依赖,让手语服务更易寻找、沟通更顺畅,为无障碍交流提供实用支持。","work_url":"https://shouyu-booking-demo.app.workbuddy.host/?sharecode=74YMBMF23Z&shareId=54c21fa4d9204130abeec0c5ae4d08db","pitch_url":"https://shouyu-project-pitch.netlify.app/"},{"work_no":"作品044","work_name":"天津绿邻居:出行碳足迹计算","team_no":"ABF-4M3H","team_name":"异色炫彩飞翔小蜂队","track":"公益小程序 / 官网","institution":"天津绿邻居","topic_name":"出行碳足迹计算","work_format":"微信小程序","summary":"“小蜂往哪飞”是一款面向个人与社区的绿色出行与生活碳足迹记录小程序。产品以“小蜂”为品牌叙事:蜜蜂是城市生态的守护者,每一次低碳出行都像替城市采蜜,最终汇入蜂巢、酿成绿色生活。\n用户首次进入填写基本资料后,即可记录日常出行。步行、骑行、电动自行车、燃油车、纯电动汽车可按公里或时长录入,公交、地铁、高铁、动车、普速火车和飞机按时长记录;上班、接送等常用路线可保存复用,多段行程可拆分记录。程序按“每次—每日—每月”三个维度组织数据:单次出行给出排放估算、与示例基准的差值及低碳替代建议,每日自动汇总,每月独立填写用电、纸张、塑料、供暖等生活消耗。\n核算采用“活动数据 × 排放因子”的基本方法,参考 GB/T 32151.27—2024、天津 DB12/T 3043—2024 与共享单车方法学 TJCER0101V01,示例电力因子 0.5306 kg CO2/kWh、共享单车基准线因子 0.0742 kg CO2/人公里。界面明确标注对比差值仅供科普,蜂蜜与称号不作为经核证减排量。\n完成记录可获得蜂蜜奖励与九级称号装扮,并进入蜂巢榜单与社区形成轻量互动。当前版本已具备完整的本地体验流程,后续","pitch_url":"https://www.kdocs.cn/l/cpae862E8stO"},{"work_no":"作品045","work_name":"杭州卓蔚宝贝:官网内容整理与多平台草稿生成","team_no":"ABF-CNYT","team_name":"RIPPLE","track":"公益工作台","institution":"杭州卓蔚宝贝","topic_name":"官网内容整理与多平台草稿生成","work_format":"网页","summary":"RIPPLE 内容分发工作台\n\nRIPPLE 是一款面向医疗健康公益组织的 AI 内容多平台分发工具,核心理念是:写一次,AI 帮你分发到多个平台。\n\n公益组织的一份内容往往需要同步发布至官网、公众号、小红书、微博、X、Instagram、抖音、TikTok 八个平台。不同平台的格式、文风和视觉规范各异,人工重复编辑不仅耗时,也容易造成信息偏差。RIPPLE 通过 AI 将繁琐的内容分发流程整合为一站式工作流:工作人员只需粘贴长文或上传 Word/PDF,系统即可完成素材整理、规范化母版生成、关键事实提取、来源核实与风险提示,并根据八个平台的特点,一键生成适配草稿。经人工审核确认后,即可导出发布包或推送至草稿箱。\n\n平台针对医疗公益场景建立合规防线,通过专业术语库统一患者相关表述,自动标记未经授权的素材,海外平台分发需显式授权,所有对外发布均保留人工审核与确认环节。同时支持小红书多版封面生成、微博九宫格配图设计、抖音及 TikTok 视频分镜合成等功能,图片与视频渲染均在浏览器本地完成。\n\nRIPPLE 支持登录版与免登录游客体验双模式,兼容桌面端与移动端,让公益内容创作与传播更加高效","work_url":"https://ripple-workspace-31139.app.workbuddy.host/?sharecode=VX54F5EDFG","pitch_url":"https://ripple-pitch.app.workbuddy.host/?sharecode=RUTPB26KNG"},{"work_no":"作品046","work_name":"杭州青螺公益:食堂物资登记与对账","team_no":"ABF-8B94","team_name":"公益向善","track":"公益工作台","institution":"杭州青螺公益","topic_name":"食堂物资登记与对账","work_format":"网页","summary":"长辈食堂物资工作台是给公益机构用的物资收发系统:社会捐赠的米面粮油寄到多家「长辈食堂」,从下单、到站、取件到签收全程留痕可查。不用注册、不用装应用——机构发一串口令,机构、志愿者、食堂、捐赠人四类角色各进各的门,只看与自己相关的部分。\n\n过去靠微信群接力:地址靠转发、包裹靠问、凭证散在相册、人一换就断档。现在捐赠人下单拍照识别面单,填上公示的取件志愿者,系统比对姓名与手机号后直接派单;志愿者确认到站、拍面单与实物取件;食堂拍实物照即完成签收,四段状态每步都有时间与操作人。\n\n亮点在边界清楚:一位志愿者可管多家食堂,一家食堂也可有多位志愿者;群接龙粘贴即导入并逐行校验;待核实归属、数量差异、缺少凭证等五类异常各有口径;面单照片按角色最小可见,捐赠人看不到原件,越权取图直接被拒;关键操作写入只增不改的审计表,可作为结项与评审证据。\n\n技术上是一个单文件网页加云端数据库,读写都经服务端函数校验;口令只存摘要、可设有效期、可随时停用,交付时可整体换成机构自己的账号与模型。正式云端库已跑通全链路:24 项业务流程、30 项口令入口、15 项多食堂配置、8 项面单识别全部通过。","work_url":"https://canteen-receive-cloud.app.workbuddy.host/?sharecode=CKUS6BD7NF","pitch_url":"https://www.workbuddy.cn/space/d/RMdddfXa3NzdHqUrH5DciC?shareId=13b30efe-b4c1-44a8-8f4e-644824d97280&activity_share_code=2fdde46b1690ba68f36b41675b3c6d3b&ext2=copy_link","doc_url":"https://www.workbuddy.cn/space/d/RLSak4nKTzFAe9PaOOu9HR?source=2&activity_share_code=fee9cf4eaf3076eb294cd397eccdcb2d"},{"work_no":"作品047","work_name":"上海守语:手语翻译员查询与预约","team_no":"ABF-Q4Z5","team_name":"比奇堡奇怪居民","track":"公益小程序 / 官网","institution":"上海守语","topic_name":"手语翻译员查询与预约","work_format":"网页","summary":"手语桥是上海守语公益服务中心推出的手语翻译员查询与预约平台,目前在北京试点运行。它连接起聋人需求方、专业手语翻译员和公益管理机构三方,让每一次就医、上课、办事与交流都能被看见、被理解,真正打破沟通中无声的边界。\n平台的核心是一套「可翻阅、可核验」的翻译员画廊档案。它用油画唱片室式的策展方式,把每位翻译员的照片、手语自我介绍视频、从业经历、资质核验、服务领域和可约档期都清晰呈现出来,并诚实标注哪些信息已经核验、哪些仍待补充,绝不伪造成已经接通。\n在使用流程上,需求方可以通过「跟着选项填写」或「先沟通再填写」两条路径,把活动场景、翻译方式、翻译员偏好和沟通方式说清楚,系统会据此形成一份「需求项目」,让用户随时查看匹配情况和确认进度。更重要的是,正式预约之前可以先与翻译员进行文字咨询或手语视频沟通,双方确认合适之后再发起预约,避免误配。\n手语桥同时支持需求方、翻译员、机构三种身份在同一套业务数据上协作:翻译员本人负责确认预约,机构负责核验档案真实性和协调拒单,权责清晰、互不越界。平台还特别注重隐私与授权边界,私人联系方式默认隐藏,照片、视频和案例都需本人授权才能公开,核验通过也不等于自动公开","work_url":"https://a482fb87723268356.app.workbuddy.host/?sharecode=ZJRH6NAZGM","video_url":"https://a482fb87723268356.app.workbuddy.host/v54/?sharecode=ZJRH6NAZGM","pitch_url":"https://a482fb87723268356.app.workbuddy.host/?sharecode=ZJRH6NAZGM","doc_url":"https://a482fb87723268356.app.workbuddy.host/?sharecode=ZJRH6NAZGM"},{"work_no":"作品048","work_name":"北京ABF青年社区:方案迭代展厅及人气投票","team_no":"ABF-S3QE","team_name":"干饭2.0","track":"公益小程序 / 官网","institution":"北京ABF青年社区","topic_name":"方案迭代展厅及人气投票","work_format":"网页","summary":"ABF——青年公益创新赛事数字化协作平台\n\n本项目立足北京ABF青年社区的真实赛事运营需求,面向约200名参赛人员,针对传统赛事中作品展示分散、开发进展难以追踪、跨团队互动不足及运营反馈渠道不完善等问题,打造集作品展示、版本迭代、团队协作、人气评选与赛事管理于一体的数字化平台。\n\n平台以“让创意相遇,让善意进化”为核心理念,构建作品发布、产品试用、反馈回应、建议采纳及持续迭代的协作机制。通过版本进度点赞、人气排行榜、创意表情互动和动态数据统计,增强青年参赛者的参与感与创作积极性;通过私密赛事反馈台、团队成员展示、多身份权限管理及运营后台,为赛事组织方提供便捷的管理支持。\n\n项目采用生成式AI协同开发模式,完成从需求分析、产品设计、全栈开发到公网部署的完整实践。经过多个版本的持续迭代,进一步完善移动端体验、数据持久化、权限隔离、图片交互及消息提醒,并开展针对性功能与安全测试。\n\nABF不仅是一个公益作品展示窗口,更致力于成为青年创新者相互看见、相互启发、共同成长的数字化协作空间,让每一份公益创意在真实反馈中不断进化。","work_url":"https://abf-expo-hall.app.workbuddy.host/?sharecode=F2DLT62GNT","video_url":"https://abf-expo-hall.app.workbuddy.host/?sharecode=F2DLT62GNT","pitch_url":"https://abf-pitch.app.workbuddy.host/?sharecode=Z3LA5XYU5P&utm_source=chatgpt.com"},{"work_no":"作品049","work_name":"上海守语:手语翻译员查询与预约","team_no":"ABF-RHXG","team_name":"菲比啾比","track":"公益小程序 / 官网","institution":"上海守语","topic_name":"手语翻译员查询与预约","work_format":"网页","summary":"「掌心桥」是面向聋人用户与兼职手语翻译员的公益预约平台,服务城市北京。我们从真实痛点出发:聋人找翻译员常靠熟人介绍,在微信里反复问时间、地点、线上还是线下,临时改期是常态,申请发出去也不知对方能否到场。掌心桥把零散沟通变成一条清楚、可追溯的线上流程。\n\n用户可按日期和场景查找翻译员,查看照片、个人介绍、手语自我介绍视频、擅长领域、资质、服务案例与荣誉成果;就医、陪同等隐私场景还可按需参考性别、常驻区与地方手语习惯——这些字段由翻译员自愿填写,不作评分。选定后用文字提交预约申请,状态显示「待确认」而非「预约成功」。是否接单,由翻译员本人在工作台确认或拒绝并附回复;用户随时看到状态变化,双方还可通过文字和视频沟通补足细节。\n\n平台接入手机号、邮箱验证码与微信登录,注册时自选身份,翻译员与机构身份需人工核验。核验状态、公开展关与预约状态由服务端强制执行,前端无法绕过;联系方式默认隐藏,住址不公开。全程文字可完成,提供大字号、高对比度、键盘可操作等无障碍支持。我们不做 AI 手语识别、翻译或评分,不自动派单——把判断权交还给翻译员和聋人用户。目前云端已有材料提供的 3 位经授权录入并核验的脱敏","work_url":"https://sign-interpreter-bridge.app.workbuddy.host/?sharecode=WI7PSFQBTT","pitch_url":"https://sign-interpreter-bridge.app.workbuddy.host/pitch.html?sharecode=WI7PSFQBTT"},{"work_no":"作品050","work_name":"杭州卓蔚宝贝:官网内容整理与多平台草稿生成","team_no":"ABF-54CW","team_name":"队","track":"公益工作台","institution":"杭州卓蔚宝贝","topic_name":"官网内容整理与多平台草稿生成","work_format":"网页","work_url":"https://modelscope.cn/studios/doubanifw/zhuowei_moda"},{"work_no":"作品051","work_name":"北京ABF青年社区:方案迭代展厅及人气投票","team_no":"ABF-GQZ5","team_name":"溯源队","track":"公益小程序 / 官网","institution":"北京ABF青年社区","topic_name":"方案迭代展厅及人气投票","work_format":"网页","summary":"ABF 森林展厅是北京 ABF 青年社区 \"AI 向善提案挑战赛\" 的配套线上展厅,以移动端网页为主要形态,归入 \"公益小程序/官网\" 赛道。\n产品把参赛各组的方案展位、试用反馈、版本迭代与人气投票,收敛到一个可持续更新的共享空间。每组选手随时更新自己的方案展位,其他选手可以走进作品、留下具体反馈并投票支持,团队回应反馈后发布新版本,让方案的改进过程在比赛期间持续可见,而不是等到最终路演才集中展示。\n展厅以 \"森林\" 为视觉隐喻:每个小组的展位是一棵树,树的长势随获得的投票数变化,人气越高长得越茂盛。完整互动分为三步:团队更新展位;其他选手跨队试用并留下反馈;团队回应反馈、标记采纳后再迭代,反馈与改动记录保留在展位中。\n核心功能包括 3D 森林漫游、展位提交与所有权管理、试用反馈、浇水投票与施肥点赞、人气小组榜、云端数据同步。排行榜先按浇水票、并列再按施肥票;最终评选浇水票数最高的 2 队为人气提案,每队奖励 1,000 WorkBuddy 积分。","work_url":"https://abf-forest-hall.app.workbuddy.host/?sharecode=T3GXZEJCO5&v=2","pitch_url":"https://acn07pke96ug.doubao.link/app/app_17kkhs46mjk"},{"work_no":"作品052","work_name":"成都约未来:百科更新与冲突审核","team_no":"ABF-DT2Y","team_name":"向善看浙队","track":"公益工作台","institution":"成都约未来","topic_name":"百科更新与冲突审核","work_format":"网页","summary":"「熊猫百科核查与协同审核台」面向成都市成华区约未来社会工作服务中心「熊猫村」小程序,解决两位志愿者维护 904 条大熊猫百科、29 个熊猫县和 66 个熊猫村信息时人工检索耗时、多源说法冲突难辨及历史谱系号重复错标等痛点。工具不替人写百科,也不直接修改机构生产库,而是把全网取证、交叉比对与原文校验过程摆到志愿者面前。系统从近 30 天公开新闻识别有更新的大熊猫并整理新出生与野生条目草稿,优先检索国家林草局及五大繁育基地等官方一手来源,再由程序逐字核对候选事实确实存在于页面快照,拦截无依据编造。审核台按重大事件、谱系号撞号、多版本冲突与其余待审四档排序:两家以上非转载媒体印证的常规字段自动写入并支持随时撤回,遇到去世命名、隐私位置或版本分歧时并列展示原文交人裁决,同时支持库内 10 组同号不同名条目并排核查,网页一键扫码绑定机构 WorkBuddy 公益账号联网查证,最终导出后台修改清单,并同步提供支持三代家族互跳与熊猫村溯源的全量百科预览。","work_url":"https://panda.crystalsay.top/","pitch_url":"https://panda.crystalsay.top/pitch.html","doc_url":"https://panda.crystalsay.top/guide.html"},{"work_no":"作品053","work_name":"杭州青螺公益:食堂物资登记与对账","team_no":"ABF-FZFY","team_name":"NextKind","track":"公益工作台","institution":"杭州青螺公益","topic_name":"食堂物资登记与对账","work_format":"网页","summary":"「长辈食堂」物资登记与对账工作台,面向浙江省青螺公益服务中心 54 家长辈食堂,解决捐赠物资\"寄到了没、是谁捐的、食堂实收多少\"三本账对不上的问题。工作台按身份分流:捐赠人在募捐广场挑一样还差的物资一键认捐,寄出后传订单或物流截图即可登记包裹,不用打字,进度从「在路上」到「核对过」全程可查;志愿者多在五六十岁、视力不一,首页只放「去驿站取件」「在食堂清点」两个大按钮,传取件短信截图自动识别取件码,到食堂拍面单自动核对运单号、拆开清点拍下实物,再由食堂负责人当面确认收到;公益中心在宽屏看板集中处理「到站没人取、对不上、无主包裹、已清点待核对」,粘贴微信群接龙即可导入认捐,核对后累计公示自动更新,筹物通知与回执由系统起草、中心确认后发出。设计上坚持三条原则:信息不全不拦人、数量以人工清点为准、回复由中心确认后发出——宁可事后补录,也不让填表劝退捐赠人、为难老人。线上演示版已可体验三种身份的完整流程。","work_url":"https://canteen-demo.duckdns.org/try","pitch_url":"https://canteen-pitch-page.app.workbuddy.host/?sharecode=PHVMDBNHMJ"},{"work_no":"作品054","work_name":"杭州青螺公益:食堂物资登记与对账","team_no":"ABF-MNSX","team_name":"firstone","track":"公益工作台","institution":"杭州青螺公益","topic_name":"食堂物资登记与对账","work_format":"网页","summary":"暖粮物资管家作品简介\n\n长辈食堂收到一批批捐赠物资,认捐多少、实收多少、发给谁,常分散在微信群接龙、快递面单和志愿者记忆里。暖粮物资管家把这三笔账放到一起,让每一份心意都有据可查。\n\n打开作品,先看到一句话:到了多少,现场点过才算数。跟着三步就能用起来。第一步贴接龙原文,系统圈出物资、数量、单号候选,字段标着 AI 待确认、人工已确认、人工录入三态,数量由人逐条核对。第二步现场清点,实到框留空,志愿者点完自己填;对不上就写清差异原因、清点人,留好面单、物资、食堂三张照片。第三步查去向,认捐、到货、发放分开记,捐赠人报个单号就能看到货和照片回执,缺件可以催一下,中心看得见。\n\n认捐独立成筹集意向台,满额就停,直接购买自动认领,接龙去重,无主件先给没筹满的食堂。到货匹配输后 6 位可凭尾号认领,查不到一键登记待认领。催件分待跟进和已催办,志愿者点标记已取件,中心同步销项。按钮加大触控区,另有语音提示。合规扫描器发布前查一遍,评测驾驶舱摆出 8 项指标对比。\n\n作品用离线样例运行,零后端零积分,数据存本机,刷新还在。点徽标加 ?noenh=1 切回原版,改前改后当场看清。页面上写着一句最要紧","work_url":"https://warm-meal-ledger-87171.app.workbuddy.host/?sharecode=F7VELP5J6P","pitch_url":"https://warm-meal-pitch.app.workbuddy.host/?sharecode=EPHZOILXVJ"},{"work_no":"作品055","work_name":"杭州卓蔚宝贝:官网内容整理与多平台草稿生成","team_no":"ABF-9XN5","team_name":"向光Agent","track":"公益工作台","institution":"杭州卓蔚宝贝","topic_name":"官网内容整理与多平台草稿生成","work_format":"网页","summary":"卓蔚宝贝支持中心是一家服务 Dravet 综合征(罕见病癫痫)家庭的公益机构。它的官网像一座档案柜,内容却几乎只更新在公众号;一篇活动回顾要在七个平台反复改写、逐个后台粘贴。本项目不是给网站换皮肤,而是修复这条内容链路——让内容在官网诞生一次,各平台拿到各自成品。\n产品由两部分组成:\n一、卓蔚宝贝官网:工作人员在后台写一篇带六张图的长文,点发布后前台直接可读,标题、正文、图注、分享卡片、相关文章齐备,手机上打开是一篇文章而非轮播图;首页首屏轻量加载,7 个一级导航容纳约 59 个页面。\n二、七后台发布工作台:读取同一篇原文,一键生成七个平台草稿——公众号进草稿箱,微博/小红书/抖音给出配好图的文案包,X/TikTok/Instagram 给出图文视频与话题;每处都停在「等你点发送」,不接管账号、不代发。工作台内置合规扫描(疗效承诺、免责声明、患者脱敏、英文授权)与发布演练计时。\n从「写一次」到「改一次」到「发一次」,没有技术背景的工作人员即可完成全流程。项目把最难的平台规则沉淀为《7 个平台发布能力对照表》和一页操作说明,可被机构直接带走使用:内容分发不再靠重复劳动,而成为可复用的流程","work_url":"https://zhuwei-content-hub.app.workbuddy.host/?sharecode=AJF4RKRHFQ","pitch_url":"https://dcng99uo1p1f.doubao.link/app/app_17kkdvad3fu"},{"work_no":"作品056","work_name":"成都心能源:预约确认与状态回传","team_no":"ABF-VWPB","team_name":"深藏blue队","track":"公益工作台","institution":"成都心能源","topic_name":"预约确认与状态回传","work_format":"网页","summary":"成都心能源心理健康服务平台 · 作品简介\n心能源是一套面向青少年心理健康的公益服务平台,把\"预约—派发—回传—闭环\"做成一条温暖可靠的数字通路。它不替代咨询,而是把咨询之外的登记、分流、跟进与留痕做到可靠又省心。\n\n平台以 “一个链接、两种身份” 为内核:来访者免注册在线登记,可匿名提交,真实信息仅工作人员可见;工作人员经服务端令牌鉴权进入管理端,完成校验定性、拦截去重、批量派发、接案回传与闭环复盘。\n\n工作台一屏掌握六项指标、预约趋势、超时与风险提醒、待跟进列表,支持按状态分类、搜索、批量处理与脱敏导出;配套预约管理、CSV/Excel 导入导出、操作日志、角色权限与系统设置,闭环率、爽约率口径统一、实时计算。\n\n平台轻量、低成本、可私有化部署,能一定程度上缓解机构的派发——回环周期长的问题。","work_url":"https://xinnengyuan-platform-52796.app.workbuddy.host/?sharecode=4HGAHZMBNE","pitch_url":"https://xinnengyuan-pitch.app.workbuddy.host/?sharecode=5ZNXVWGL3P","doc_url":"https://xinnengyuan-manual.app.workbuddy.host/?sharecode=SRUDAM4YV2"},{"work_no":"作品057","work_name":"成都心能源:预约确认与状态回传","team_no":"ABF-L7FB","team_name":"我说的都队","track":"公益工作台","institution":"成都心能源","topic_name":"预约确认与状态回传","work_format":"网页","summary":"本项目为成都心能源推出的免费公益心理支持服务,由持证社工与专业心理咨询师提供服务,坚守保密原则,为有情绪困扰的人群搭建安全倾诉渠道。\n \n用户无需注册账号,仅需填写简单表单,提交称呼、手机号、咨询议题、期望时间与服务方式,一分钟即可完成申请。提交后生成专属查询链接,可随时查看申请处理进度。工作人员将在24小时内完成人工核实,沟通确认咨询时间、对接人员,支持线上、线下、电话多种服务形式,也可提出如咨询师性别、可接待时段等个性化需求,时间不便时可协商调整。\n \n服务过程不开展心理测评,不做诊断,咨询记录仅工作人员可见,个人联系方式做脱敏处理,来访者可随时取消服务。项目仅提供心理陪伴疏导,若遭遇心理危机紧急状况,建议直接拨打当地心理援助热线寻求干预。依托线上申请系统,降低求助门槛,让更多普通人便捷获得公益心理关怀,守护大众心理健康。","work_url":"https://appointment-status-hub.app.workbuddy.host/staff?sharecode=TFDP77JMCN","doc_url":"https://appointment-status-hub.app.workbuddy.host/?sharecode=TFDP77JMCN"},{"work_no":"作品058","work_name":"昆明春翼:服务团队任务交接","team_no":"ABF-MYFN","team_name":"SeekFor","track":"公益工作台","institution":"昆明春翼","topic_name":"服务团队任务交接","work_format":"网页","summary":"春翼·善导协作工作台是一款面向公益服务机构的 AI 协同工作台,以昆明市盘龙区春翼青少年发展研究中心的真实服务需求为切入点,聚焦跨团队服务衔接、业务资料管理、研究分析与经验沉淀等问题。\n平台以活动空间为业务组织单元,以儿童档案为持续服务载体,整合课程与活动资料、观察记录、量表测评、数据分析及阶段性成果,构建贯穿服务准备、实践、评估、研究与团队接续的业务闭环。\n区别于单纯接入大模型的管理平台,本作品采用场景驱动的 Agent 设计,将智能资料迁移、档案协同维护、问卷创建、定量与定性研究等专业工具融入自然语言交互,并通过个人 IMA 知识库连接业务实践与外部专业知识。平台结合主动资料授权、确定性程序计算、工具调用可视化、证据追溯及人工确认机制,降低 AI 使用门槛,明确其能力边界。同时,针对未成年人资料设计差异化隐私处理与统一模型出站检查机制,兼顾服务伦理与研究伦理。\n作品旨在让 AI 成为公益工作者的专业协同工具,减少重复性工作负担,促进服务实践与研究相互赋能,让每一次服务有所积累,让每一次接续有所依据,为公益机构的长期自主运营与持续发展提供支持。","work_url":"https://chunyi-workbench-98797.app.workbuddy.host/?sharecode=IBN6M7ZF7J","pitch_url":"https://chunyi-pitch-deck.app.workbuddy.host/?sharecode=UGWZGX6CUL"},{"work_no":"作品059","work_name":"杭州卓蔚宝贝:官网内容整理与多平台草稿生成","team_no":"ABF-BJSB","team_name":"热风予明","track":"公益工作台","institution":"杭州卓蔚宝贝","topic_name":"官网内容整理与多平台草稿生成","work_format":"网页","work_url":"https://zhuowei-content-hub.app.workbuddy.host/?sharecode=63TAQM4FCE"},{"work_no":"作品060","work_name":"北京天予迦蓝:残联三级管理工作台","team_no":"ABF-PXTP","team_name":"一轮游","track":"公益工作台","institution":"北京天予迦蓝","topic_name":"残联三级管理工作台","work_format":"网页","summary":"1. 项目背景:\n由北京天予迦蓝运营的门头沟区温馨家园体系,下辖 15 个家园,此前服务活动台账依靠表格和微信传递,存在统计口径不统一的问题,全区服务人数、人次数据难以汇总。本作品搭建了从台账填报到区级看板的完整可运行工作流,实现台账可上传、可下钻、可导出,填报即生效,支持自助编辑删除。\n\n2. 核心能力:\n(1)支持台账批量导入,可通过粘贴 CSV 内容或上传文件的方式一次录入多条数据。\n(2)支持 20 位残疾证号自动解析,其中 18 位身份证号可按照国标校验位算法完成验证,第 19 位可识别视力、听力、言语、肢体、智力、精神、多重残疾类别,第 20 位可识别一至四级残疾等级。\n(3)区级看板可实时显示全区服务总人数、总人次。\n(4)15 个家园信息平铺展示,点击任意家园即可下钻查看该家园的服务人数、人次与明细,支持按月份、分类、家园维度筛选。\n(5)可完成全年重要残疾人节日,以及文化、体育、康复、技能、综合类别的数据统计。\n(6)取消审核卡点,每条台账可即时编辑或删除,系统会对疑似重复数据与人次异常情况自动提示。\n\n3. 实测情况与作品形态:\n本作品首先明确统一了字段口径与脱敏样","work_url":"https://adcd4be9d03472f8e.app.workbuddy.host/?sharecode=NY7TIVNGYY","video_url":"https://adcd4be9d03472f8e.app.workbuddy.host/demo.html?sharecode=NY7TIVNGYY","pitch_url":"https://workbuddy.link/p/aeI31TTcJP05EewhRM1H4y","doc_url":"https://workbuddy.link/p/LEq3HLBl5wMZ8EtCQUT61U"},{"work_no":"作品061","work_name":"昆明春翼:服务团队任务交接","team_no":"ABF-SJL4","team_name":"春禾队","track":"公益工作台","institution":"昆明春翼","topic_name":"服务团队任务交接","work_format":"网页","summary":"春翼儿童成长档案工作台——让每一个孩子都被看见、被记住\n在城中村小学陪伴流动儿童,最难的不是办好一次活动,而是让陪伴接续下去。志愿者团队每学期都会更替,通识课志愿者和社工是两支队伍,先后陪伴同一批孩子,孩子的点滴散落在聊天记录、纸面表格和志愿者心头。谁来接住\"课堂上被留意到的孩子\"?新来的社工,又怎样知道他走过的路?孩子的小心愿,能否从\"被看见\"到\"被认领\",再到\"被完成\"?\n春翼儿童成长档案工作台,是为昆明市盘龙区春翼青少年发展研究中心打造的、以儿童为中心的长期成长档案平台,用飞书多维表格零代码搭建。通识课志愿者课后用手机记下被留意的孩子;社工据此认识孩子、做测评、带小组和个案,把需求整理成心愿卡;负责人老师确认后公开,并在首页看清陪伴了多少孩子;爱心志愿者同意儿童保护政策后认领。课程、测评、作品和服务成果,都回到孩子的档案。19 张数据表、19 个手机表单和一个负责人首页,按四种身份分好入口,关键功能已真机实测。\n它让交接有据可查,让社工的助人过程沉淀为研究素材,让爱心人士安全参与。内部实名、对外化名,长期零成本,机构自己就能维护。每一条记录,都是一次认真的陪伴;每一个孩子,都值得","work_url":"https://chunyi-showcase.app.workbuddy.host/?sharecode=JGDQGS3WYV","pitch_url":"https://chunyi-showcase.app.workbuddy.host/?sharecode=JGDQGS3WYV"},{"work_no":"作品062","work_name":"常州翼创:服务点查询与活动报名","team_no":"ABF-EQTG","team_name":"城市漫游局","track":"公益小程序 / 官网","institution":"常州翼创","topic_name":"服务点查询与活动报名","work_format":"微信小程序","summary":"翼创服务驿站是一款面向户外劳动者(骑手、环卫工、快递员等新就业群体)的公益服务小程序,旨在把散落在城市各处的党群服务驿站、暖新驿站等线下服务点,搬到线上、连成一张可查询、可预约、可互动的暖心服务网。\n\n用户端(居民端)围绕「找得到、用得上、享得到」设计,提供四大核心能力:首页聚合展示驿站品牌与服务入口;服务点支持按地图定位查找附近驿站,查看饮水、热饭、充电、休憩、如厕、维修等设施,并一键导航前往;活动板块让劳动者在线浏览并报名驿站组织的义诊、送清凉、技能培训等公益活动;我的则集中管理报名记录、个人信息与账号。整套界面以深靛蓝紫为主色调,配合橙色屋顶、蓝色门窗的驿站小屋图标,传递温暖、可信赖的公益气质。\n\n管理端(机构端 / 服务点端双角色)面向运营方,提供登录鉴权、数据概览、服务点管理、活动发布、报名审核、团队协作等能力。超级管理员可维护全城驿站与服务点账号,服务点工作人员登录后可发布本点活动、核销报名。系统区分「机构端」与「服务点端」,在登录页即可切换身份,权责清晰。\n\n技术上采用「前端小程序 + 后端服务」双方案架构:方案 A 为自建后端(Node.js 内置 SQLite,零第三","pitch_url":"https://acn8ketqct7p.feishu.cn/docx/LR0nd1WYlohc0GxwNlucFQy7nsh?from=from_copylink"},{"work_no":"作品063","work_name":"北京天予迦蓝:残联三级管理工作台","team_no":"ABF-NT42","team_name":"专业团队","track":"公益工作台","institution":"北京天予迦蓝","topic_name":"残联三级管理工作台","work_format":"网页","summary":"残联活动台账工作台 · 作品简介\n《残联活动台账工作台》是北京天予迦蓝面向残联活动台账管理打造的「区级—镇街」两级协同工作台,覆盖 15 个温馨家园(1 区级 + 14 镇街)。\n【解决问题】残疾人服务活动台账长期靠人工逐条统计,场次、人数、人次汇总易错、耗时、难追溯;活动类型与残疾人重要节日缺少结构化归类,难以按需查看。\n【核心功能】\n1. 统计与导出:按家园、日期、活动类型、残疾类别/等级统计「场次(活动去重)、人数(证号去重)、人次(明细累加)」,台账按机构模板导出 Excel,数据面板可一键导出含 4 个工作表的分析报告(跟随筛选条件);\n2. 台账录入:20 位残疾证号自动验算(自动带出身份证号、残疾类别与等级)、手动填写、从历史名单搜索添加、Excel 批量导入,并支持标记活动类型(文化 / 体育 / 其他)与关联残疾人重要节日;\n3. 数据面板:全区总览(服务总人数、总人次、场次、家园数)→ 节日分类 → 各温馨家园三层下钻,点击任意节日或家园即可在行内展开活动明细与看板;\n4. 自定义模板:机构可自行维护 13 列表头、必填项与列顺序,随实际业务情况灵活调整;\n5. 权","work_url":"https://lcnqht57yk3s.doubao.link/app/app_17kk27zy386","pitch_url":"https://meeting.tencent.com/crm/NX3G0DE8bd"},{"work_no":"作品064","work_name":"上海守语:手语翻译员查询与预约","team_no":"ABF-8QKH","team_name":"小鸡毛队","track":"公益小程序 / 官网","institution":"上海守语","topic_name":"手语翻译员查询与预约","work_format":"微信小程序","summary":"作品名称: 上海守语——听障人群手语翻译极简预约小程序\n项目背景: 听障人士在就医、报案或办理政务时,常因沟通障碍陷入困境。找靠谱的手语翻译难、流程繁琐且隐私缺乏保障。本项目旨在通过轻量级工具,让公益服务被更多听障人群“看见”并轻松使用。\n核心功能:\n精准查询:展示经授权的 5-10 位上海本地译员档案,包含擅长领域(医疗/政务)、常驻行政区、通勤费说明,并提供译员自我介绍视频,供用户提前确认风格。\n极简预约与隐私保护:用户全程文字填表发起需求,表单强制包含“档案授权”勾选框,切实保护听障用户隐私。\n状态双向回传:用户可实时查看“待确认/已确认/已拒绝”状态,预约以译员本人确认为准,不依赖复杂的自动派单。\n译员自主维护:赋予译员专属维护入口,本人可随时更新空闲时间与个人档案。","pitch_url":"https://my.feishu.cn/slides/SkXjssq0tlmX3od3GxUcnvg6nYe","doc_url":"https://my.feishu.cn/docx/FG1XdzoDgo203exoOEwcEUXyn8D"},{"work_no":"作品065","work_name":"成都心能源:预约确认与状态回传","team_no":"ABF-C9N6","team_name":"心自在","track":"公益工作台","institution":"成都心能源","topic_name":"预约确认与状态回传","work_format":"网页","summary":"心自在预约管理系统,服务心能源青少年发展中心,作品目标:降低用户使用门槛、爽约率,由单点切片改成全流程管理,加强用户隐私保护、数据安全管理,提升机构工作效率。\n      作品使用双形态交付:公益工作台(管理后台与静态页)已部署公网;小程序三端(用户/咨询师/管理员)已发体验版,添加体验资格即可在微信用;\n      本次作品仅呈现第一期,后续拟排期用户预约网页端、管理员APP端、数据加密管理桌面端、医案管理系统桌面端。\n      一、静态展示页介绍:\n      免登录预览页,浏览器直接看。页面包含管理后台网站的图片超链接、小程序体验版二维码,演示预约到匹配的全流程。包括以下板块:项目 Pitch 简介、、家庭端与花园、预约登记、管理端、咨询师端。\n      二、小程序预约系统介绍:\n      新做三端小程序(体验版),补上\"预约记录—人工确认—状态回传\"这段断点:家庭端三层登记,工作人员电话核实后勾选生成结构化脱敏信息,复核发布公开匹配卡,咨询师凭能力、意愿、时间认领;坚持\"最小暴露\"与人工兜底。\n      三、公益工作台(管理后台)介绍\n      面向中心工作人员的网页","work_url":"https://worthy-bear-d6gzd2jhgfdcb4fc7-1553188864.tcloudbaseapp.com/index.html","video_url":"https://worthy-bear-d6gzd2jhgfdcb4fc7-1553188864.tcloudbaseapp.com/index.html","pitch_url":"https://worthy-bear-d6gzd2jhgfdcb4fc7-1553188864.tcloudbaseapp.com/index.html","doc_url":"https://pan.quark.cn/s/86a1f2458dc3"},{"work_no":"作品066","work_name":"天津绿邻居:出行碳足迹计算","team_no":"ABF-GDJE","team_name":"千言万语感谢折达","track":"公益小程序 / 官网","institution":"天津绿邻居","topic_name":"出行碳足迹计算","work_format":"网页","summary":"青迹是面向公益组织的碳足迹管理平台,帮助团队集中记录出行、办公用纸和用电。成员可登记汽车、火车和飞机行程,查看核算进度和参考排放,也可按日期记录 A4 纸张数和用电量。系统按电力排放因子估算办公用电对应的二氧化碳排放,并展示计算依据。管理员审核成员加入,组织成员在同一平台协作填报。统计页支持按日期查看个人或团队数据,便于追踪日常消耗、核对排放结果,为后续制定减碳行动提供依据。","work_url":"https://mingshi.pythonanywhere.com/","pitch_url":"https://mingshi.pythonanywhere.com/assets/qingji-pitch.html"},{"work_no":"作品067","work_name":"北京天予迦蓝:残联三级管理工作台","team_no":"ABF-AQD6","team_name":"而我只是一个QQ肠","track":"公益工作台","institution":"北京天予迦蓝","topic_name":"残联三级管理工作台","work_format":"网页","summary":"1. 系统基本定位:\n「温馨家园智慧运营管理系统」面向门头沟区残联与 15 家温馨家园(区级 1 家、镇街级 14 家),将家园档案、残疾人档案、服务活动与月度报送整合至同一套系统中。\n2. 系统架构与数据逻辑:\n前端为可直接访问的网页,后端数据真实存储于飞书多维表格的 8 张业务表中。人数、人次、场次、最近服务日期均由表内公式计算,页面仅展示只读结果,因此面板与台账使用同一套数据。\n3. 系统核心特点:\n(1)一人一档,残疾证号按 20 位规则自动解析性别、类别、等级并校验,批量导入时逐行核验,任一行不合格则整批数据不入库。\n(2)活动仅需登记一次,明细、家园指标、全区面板、月度台账即可同步更新,人数按人去重,人次按明细累加,场次仅统计已开展的活动。\n(3)设置三级授权,分别为区级管理员、镇街操作员、区残联只读权限,镇街数据按家园隔离,全区与单家园维度都支持按日期区间查询和下钻。\n4. 配套功能:\n系统配备年度重要节日日历,收录 39 条节日,且可将已举办活动叠加到日期格,便于提前排期,减少空档月。\n5. 解决的实际问题:\n该系统解决了过去台账分散在 Excel、统计口径不统一、证号","work_url":"https://ucnef7xiw8me.doubaoapps.com/app/app_17kgdn4wtv5","pitch_url":"https://my.feishu.cn/slides/OyC8sQPZWlPOdwdzc2wcAyeZ6Lg?from=from_copylink","doc_url":"https://hv6att0isgv.feishu.cn/wiki/WwwSwCEyTi6nwekKsbkcKXuOnzb?from=from_copylink"},{"work_no":"作品068","work_name":"昆明春翼:服务团队任务交接","team_no":"ABF-97GS","team_name":"星巡智序🚀","track":"公益工作台","institution":"昆明春翼","topic_name":"服务团队任务交接","work_format":"网页","summary":"本作品是昆明春翼 AI 服务工作台首页,服务于一线教师、社工与项目志愿者,是机构落地AI课程和青少年抗逆力陪伴服务的数字化枢纽。\n\n设计紧扣机构四大核心内核:\n公益初心、教育支持、志愿连接、长期陪伴,以「接住每一份心声,接续每一段成长」为价值主线,把 AI 定位为人文陪伴的赋能载体,让技术服务于人。\n\n视觉采用公益手绘底图,重塑春城本土人文意象;画面左侧布设半透明蝴蝶作为精神符号,左侧点缀春城特色花卉,右侧演绎人与人之间托举守望的陪伴叙事。画面暗含 “双翼同启” 的项目隐喻:春翼承载公益善意,智翼依托 AI 数字化能力赋能实务工作。\n\n平台承载着双重价值使命:守护青少年真挚心声,完整留存少年成长印记;为教育、社工一线从业者接续引路微光,沉淀全流程陪伴档案,实现个案服务有序接续、成长历程有据可查。借助工作台将线下抗逆力陪伴延伸至数字空间,构筑起「从一次相遇,到长久相伴」的完整服务闭环。本平台仅限项目授权人员访问,首次使用请联系项目负责人。","work_url":"https://37objaep2ummlx6d8el.traesite.cn","pitch_url":"https://my.feishu.cn/slides/XlHpswmXjlZC2Hd2IEhclyZM61e?from=from_copylink","doc_url":"https://37objaep2ummlx6d8el.traesite.cn"},{"work_no":"作品069","work_name":"天津绿邻居:出行碳足迹计算","team_no":"ABF-DTBX","team_name":"春日鱼鱼","track":"公益小程序 / 官网","institution":"天津绿邻居","topic_name":"出行碳足迹计算","work_format":"微信小程序","summary":"1.项目背景:环保公益机构高度重视环境保护工作,气候变化是近年来环境保护领域的核心关注重点。\n\n2.项目需求:公益机构开展低碳倡导工作时,缺少轻量化、统计口径可信的记录工具。客户希望优先落地核心功能,实现将两个地点加一种出行方式的出行行为,换算为可追溯的碳排放记录,先供机构内部人员使用,再逐步向社区推广。\n\n3.落地方案:开发绿邻居小程序,用户输入起始地点与终点,选择对应出行工具后,即可生成该行程的碳足迹手账,同时可在简易数据看板中查看碳排放总量、周期变化等相关数据。\n\n4.UI设计:采用浅色系手账风格,契合客户偏好的轻松活泼的定位。首页设计为小人行走在转动的地球上的样式,碳排放记录的入口设置在该“地球”区域,个人信息画像填写的入口设置在该小人区域!","pitch_url":"https://37oia67mrt2dzjs8jd5.traesite.cn/","doc_url":"https://dcna1tea0e11.feishu.cn/docx/NhX1dG68JoxoFYxxE88couECnFf?from=from_copylink"},{"work_no":"作品070","work_name":"广州金丝带:儿童照片批量打码","team_no":"ABF-8H9L","team_name":"五环","track":"公益工作台","institution":"广州金丝带","topic_name":"儿童照片批量打码","work_format":"网页","summary":"儿童照片打码工作台是为广州金丝带做的批量打码工具。机器自动找出照片里的人脸和名字贴,贴上不透明的动物贴纸;拿不准的排好队问人,人只回答“是”或“不是”。授权表是闸门,授权不满足的照片导不出去。照片只在本机处理,不上传。","work_url":"https://ooooo-420.github.io/kids-photo-mask/","pitch_url":"https://ooooo-420.github.io/kids-photo-mask/pitch/","doc_url":"https://my.feishu.cn/wiki/LQLZwsojmibjlVkS3q5cdB8Ynnh?from=from_copylink"},{"work_no":"作品071","work_name":"成都心能源:预约确认与状态回传","team_no":"ABF-56N9","team_name":"造物社","track":"公益工作台","institution":"成都心能源","topic_name":"预约确认与状态回传","work_format":"网页","summary":"【成都心能源|预约确认与状态回传工作台】面向成都高新区心能源青少年发展中心未成年人公益心理支持项目,专注补齐现有第三方“快预约”小程序之后约3天的人工确认、来访改期与状态回传断点。\n\n核心能力紧扣一线访谈与伦理红线:\n1. 轻量双端免下载:纯前端单文件网页,包含PC工作台与可嵌公众号的纯净H5查询端(?mode=applicant),支持脱敏CSV映射导入、快捷登记及按编号去重防覆盖。\n2. 五态流转与多轮改期:默认线下面对面,严禁爽约惩罚与自动候补;已确认预约须经“受理来访改期”撤回旧时段、开启新一轮,H5即时隐藏失效安排。\n3. 零AI改写与防错发:对外通知100%由T2.0确定性模板只读生成并经人工核对,区分首次未通知与状态变更待重发,锁定版本防误复制与旧回执覆盖,实时预警超24h/48h与回传漏单。\n4. 最小暴露脱敏隔离:硬拦截手机号、身份证、邮箱及隐私表头,疑似学校/门牌须人工复核;H5白名单只读投影,严守内外隔离。\n\n已通过独立审计、99项回归与实机验证(演示号:XNY-[code_redacted]-005 / 0642)。","work_url":"https://chengdu-xinnengyuan.app.workbuddy.host?sharecode=KVLM5KEEBQ","pitch_url":"https://chengdu-xinnengyuan.app.workbuddy.host/pitch.html?sharecode=KVLM5KEEBQ"},{"work_no":"作品072","work_name":"山西侯马新田:货运司机服务归档","team_no":"ABF-L5LM","team_name":"好多人队","track":"公益工作台","institution":"山西侯马新田","topic_name":"货运司机服务归档","work_format":"网页","summary":"“红轮晋运:晋南货运司机‘行路·安家·共治’三位一体社会工作服务赋能项目”是2026年度社会工作服务重点项目,由侯马市新田社会工作发展中心承接实施,服务范围涵盖山西省侯马市、曲沃县及闻喜县,实施周期为2026年9月1日至2027年7月31日。项目立足晋南地区货运行业高强度、高风险、高流动性的职业特点,聚焦货运司机及其家庭在职业保障、家庭支持、社会融入等方面的现实需求,坚持以党建引领为核心,以生态系统理论和增能理论为专业框架,构建“职业守护—家庭赋能—基层治理参与”三位一体的社会工作服务体系。","work_url":"https://honglun-jinyun-demo.3419415397.workers.dev","video_url":"https://honglun-jinyun-workbench.wintryartichoke6.chatgpt.site/","pitch_url":"https://honglun-jinyun-workbench.wintryartichoke6.chatgpt.site/","doc_url":"https://honglun-jinyun-workbench.wintryartichoke6.chatgpt.site/"},{"work_no":"作品073","work_name":"广州金丝带:儿童照片批量打码","team_no":"ABF-8X7E","team_name":"泥嚎","track":"公益工作台","institution":"广州金丝带","topic_name":"儿童照片批量打码","work_format":"网页","summary":"病房里的照片,是最有感染力的素材,也是最容易出事的素材。\n\n广州金丝带的志愿者每周都会拍下大量活动照片,但发出去之前必须给每个孩子的脸打码。这件事靠人眼一张张找:一场活动几十张照片、几十张脸,看到第三十张时眼睛已经花了——漏掉一张,可能就是某个家庭的噩梦。\n\n**儿童照片批量打码工作台**把这件事变成一条五步流水线:导入照片与授权清单 → 星级初筛与调色 → 自动粗遮 → 复核与调校 → 选择导出。\n\n它不做\"一键全自动\",而是把复核成本从\"找脸\"降到\"看一眼\":第 4 步直接给你**打好贴纸的成品**,把最可能漏的照片排到最前面,漏了把贴纸拖过去,多遮了删掉那个框。\n\n最关键的选择,是把它做成一台**本机工具**而不是一个网站。机构需要决定的不是\"要不要相信一家公司\",而是\"要不要在办公室这台电脑上装个工具\"。检测、贴纸、导出全部离线完成,一张照片都不上传;七层后端防线配合 31 项回归测试,把\"照片不出本机\"从一句承诺变成可验证的事实。\n\n用机构在群里发的 20 张真实活动照片实测:自动生成 138 个遮挡框,全部处理完只用 142 秒(约 7 秒/张);导出闸门要求\"人工已逐张确","work_url":"https://jinsidai-mask-demo.app.workbuddy.host/?sharecode=A7AL5Q46FX#step3","video_url":"https://gold-ribbon-masking.app.workbuddy.host/?sharecode=62BBTYGN6N","pitch_url":"https://gold-ribbon-masking.app.workbuddy.host/?sharecode=62BBTYGN6N"},{"work_no":"作品074","work_name":"天津绿邻居:出行碳足迹计算","team_no":"ABF-W7S8","team_name":"光与爱","track":"公益小程序 / 官网","institution":"天津绿邻居","topic_name":"出行碳足迹计算","work_format":"网页","summary":"面向天津市西青区绿邻居社区服务中心的公益工作台,服务机构项目经理和办公室人员的日常出行记录与公众倡导展示。用户按顺序填写一天中的若干段出行:选择公交、地铁、私家车或其他方式,填写距离与单位,私家车再填同车人数。页面实时生成一张「今日出行小票」,列出每段排放、当日总量、逐段算式以及所用因子的数值、来源和版本,任何人都能用计算器逐项复算。\n结果只用于自我记录和公众倡导,明确不是碳排放认证、核证或碳中和结论。输入缺失、单位疑似错误、超出支持范围时,只提示需修正的问题,不给无法核对的确定结果。私家车按同车人数分摊,计算边界只含交通工具运行阶段。\n本页不收集姓名、位置等个人信息,因子设置仅保存在本机浏览器。当前公交 0.08、地铁 0.04、私家车 0.20 均为明确标注的演示因子,待机构按真实来源和版本替换后使用;只要来源仍含「演示」字样,小票会持续显示提醒。\n原型为单文件网页,无需安装,在线链接可直接打开、不设访问密码;已附 20 条样例测试记录,全部通过。","work_url":"https://carbon-trip-calculator.app.workbuddy.host/?sharecode=HDCLQEDVNB","pitch_url":"https://carbon-trip-pitch.app.workbuddy.host/?sharecode=VWKZFM274I"},{"work_no":"作品075","work_name":"广州金丝带:儿童照片批量打码","team_no":"ABF-QH5X","team_name":"个人队-ABF-QH5X","track":"公益工作台","institution":"广州金丝带","topic_name":"儿童照片批量打码","work_format":"网页","summary":"点击开始界面上传照片即可开始使用。会将头用卡通动物贴纸遮挡,但区分小孩和大人的头不太理想;将铭牌等含有个人隐私信息的马赛克处理。接下来等待照片导入并自动贴图,AI生成后需要人工复查,单机鼠标右键在点击位置生成卡通图片;左键框选需要马赛克的位置,生成好后再点击确认进入最终图片制作,会将图层合并,使得卡通头像不可拆解,并导出图片。目前仅支持电脑版,手机端适配程度较低。","work_url":"https://a5bc553bd4b7670c7.app.workbuddy.host/?sharecode=JLD2LO7OL5","doc_url":"https://a5bc553bd4b7670c7.app.workbuddy.host/?sharecode=JLD2LO7OL5"},{"work_no":"作品076","work_name":"杭州卓蔚宝贝:官网内容整理与多平台草稿生成","team_no":"ABF-SRHC","team_name":"好名字","track":"公益工作台","institution":"杭州卓蔚宝贝","topic_name":"官网内容整理与多平台草稿生成","work_format":"网页","work_url":"https://zhuowei-workbench.pages.dev/","pitch_url":"https://zhuowei-workbench.pages.dev/pitch.html"},{"work_no":"作品077","work_name":"南京雨花睿泽:“暖心伴”数字人陪伴","team_no":"ABF-FPFC","team_name":"深润","track":"公益小程序 / 官网","institution":"南京雨花睿泽","topic_name":"“暖心伴”数字人陪伴","work_format":"网页","summary":"暖心伴是一款面向成年心智障碍者的AI辅助陪伴与机构协同系统。针对「学员情绪爆发时家长无法随叫随到、老师一人难顾多人」的一线痛点,学员在零按钮、零输入框的平板全屏画面中,与「妈妈」或机构专属形象进行实时视频通话。\n        团队对机构真实录音实测发现,通用语音识别在学员回答上命中率仅29%。因此产品重定义了交互契约——不强求听懂每句话,而是做到「温和陪着、风险判别、及时叫人」:针对构音障碍与孤独症互不叠加地装配策略,采用三层语义回复(接住延续、温和确认、听不清不乱猜);异常求助只依据风险而非沉默或重复,通过语音模型主调用、后台3秒窗口兜底、SenseVoice声学旁路三层通路保障叫得到人,且一次异常只通知一次。\n        架构上由前台全双工实时环与后台Super Agent异步编排环协同:支持随时打断闭口复位、声纹锁人抗串扰、弱网静态底片不黑屏;老师工作台对话即导航,飞书群无需@即可双向协同;家属端可看日报与回执,写偏好立即调度、下次通话生效。全栈采用国内模型,支持切换固定2D/机构IP降低成本,并可扩展承接机构日常流转,坚持AI辅助、绝不替代真人照料。","work_url":"https://larkcommunity.feishu.cn/minutes/obcno2w72f9lq4er2suf7d3s?from=from_copylink","video_url":"https://larkcommunity.feishu.cn/minutes/obcno2w72f9lq4er2suf7d3s?from=from_copylink","pitch_url":"https://larkcommunity.feishu.cn/minutes/obcno2w72f9lq4er2suf7d3s?from=from_copylink"},{"work_no":"作品078","work_name":"天津零萌公益:机构官网及内容发布","team_no":"ABF-LRA6","team_name":"歪比巴卜","track":"公益小程序 / 官网","institution":"天津零萌公益","topic_name":"机构官网及内容发布","work_format":"网页","work_url":"https://lingmeng-public-welfare.app.workbuddy.host/?sharecode=YBUUL76YII"},{"work_no":"作品079","work_name":"镇江芦苇之家:志愿者激励卡生成","team_no":"ABF-3XEN","team_name":"小小多","track":"公益工作台","institution":"镇江芦苇之家","topic_name":"志愿者激励卡生成","work_format":"网页","work_url":"https://www.workbuddy.cn/space/d/dp8s032Ib1F03P6e4ealqP?shareId=87b8c8e0-b4cf-4b4f-9d37-51926bec0bcc&ext2=copy_link"}];
/* ---------------- 云服务：所有访客共享的公开展厅 ----------------
   ⚠️ 2026-12-12 起，作品数据以本地 forest_works_79.json 为准（79 棵树）。
   云端那个网址只是 15 号溯源组作品的托管位置，是参照，不是我们的数据源。
   云端只保留一个用途：读互动记录（投票/留言），拿不到就空着，不影响逛展。 */
const CLOUD_CONFIG={
  endpoint:'https://abf-forest-hall.app.workbuddy.host',
  oauthRelayBaseUrl:'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
  publishableKey:'wbpk_8ni7WkOhZZmcBfC05z43HT_sm3UTNY5A3JwZA29G67elZFNK8C6XRKL'
};
let cloud=null;
try{
  if(typeof WorkBuddyCloud!=='undefined'&&WorkBuddyCloud.createWorkBuddyCloud){
    cloud=WorkBuddyCloud.createWorkBuddyCloud(CLOUD_CONFIG);
  }
}catch(e){console.error('cloud init failed',e)}

const TOKEN_KEY='abfl8-client-token',TOKENS_KEY='abfl8-client-tokens',KEYS_KEY='abfl8-work-keys';
let myTokens=[];
try{myTokens=JSON.parse(localStorage.getItem(TOKENS_KEY)||'[]')||[]}catch(e){}
if(!Array.isArray(myTokens))myTokens=[];
if(!myTokens.length){let old='';try{old=localStorage.getItem(TOKEN_KEY)||''}catch(e){}if(old)myTokens=[old]}
if(!myTokens.length)myTokens.push('c'+Date.now().toString(36)+Math.random().toString(36).slice(2,10));
function saveTokens(){try{localStorage.setItem(TOKENS_KEY,JSON.stringify(myTokens.slice(-20)));localStorage.setItem(TOKEN_KEY,myTokens[0])}catch(e){}}
saveTokens();
let myToken=myTokens[0]||'';
let myKeys=[];try{myKeys=JSON.parse(localStorage.getItem(KEYS_KEY)||'[]')||[]}catch(e){myKeys=[]}
function saveMyKeys(){try{localStorage.setItem(KEYS_KEY,JSON.stringify(myKeys.slice(-50)))}catch(e){}}
function newWorkKey(){return 'w-'+Date.now().toString(36)+Math.random().toString(36).slice(2,8)}
/* 本机种下的树（按提交记录判断，仅自己种的） */
function myPlantedWork(){return WORKS.find(function(w){return w.isCloud&&myKeys.indexOf(w.id)>=0})||null}
/* 同组是否已有人种树：只按“组名”判断，与哪台设备无关 */
function groupPlanted(groupName){
  const g=(groupName||'').trim().toLowerCase();
  if(!g)return null;
  return WORKS.find(function(w){
    if(!w.isCloud||w.isPlaceholder)return false;
    if(cloudEditKey&&w.id===cloudEditKey)return false;
    return (w.group||'').trim().toLowerCase()===g;
  })||null;
}



const ABF_LOGO='data:image/png;base64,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';
const WECHAT_QR='data:image/jpeg;base64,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';

/* 线上征集版：不预置空牌子；每提交一件作品，才为它挖一个展位 */
const STAGE=["种子","幼苗","小树","青年树","大树","参天大树"];
const VOTE_END=new Date('2026-12-10T23:59:59+08:00').getTime();
const SUBMIT_END=new Date('2026-12-10T23:59:59+08:00').getTime();
function pad2(n){return (n<10?'0':'')+n}
function voteLeftText(){
  const ms=VOTE_END-Date.now();
  if(ms<=0)return '';
  const s=Math.floor(ms/1000),d=Math.floor(s/86400),h=Math.floor(s%86400/3600),m=Math.floor(s%3600/60),ss=s%60;
  return (d>0?d+'天 ':'')+pad2(h)+':'+pad2(m)+':'+pad2(ss);
}
function updateVoteTimer(){
  /* 已取消倒计时：清空并隐藏三处倒计时文字，投票与提交均不再受截止时间限制 */
  ['leadTimer','cvTimer','voteDeadline'].forEach(function(id){
    const el=document.getElementById(id);
    if(el){el.textContent='';el.style.display='none'}
  });
}
const WORLD_K=95, WORLD_Z0=720, WORLD_X0=1000;

const WORKS=[];
let ALL_EVENTS=[];  // 云端全量互动记录（需在 updateVoiceCard/applyRanking 之前声明，避免 TDZ）
/* work_key → 用户认领时选的树种。
   ⚠️ 必须在这里声明：refreshCloud → syncCloudIntoWorks 在模块顶层就会被调用
   （见 2498 行的 ensureCloud()），声明晚了会 TDZ 报错。 */
const CLAIM_SPECIES={};
const MY_SLOT={x:180,y:1200};
/* 公开作品展位：以中心水杉为核心，一圈一圈环绕成完整的圆。
   相邻圈错开半格，让后排树落在前排两树之间的缝隙里。

   ⚠️ 2026-12-12 用户要求「不要做得那么密」：
     原来 ZFLAT=0.6，同圈树间距只有 1.52（热区半径 0.8，树冠宽约 1.2），
     前排挡住后排，点哪棵经常开到旁边那棵（实测 79 棵里 21 棵点错）。

   扫参数结果（1440×900，79 棵，间距 ≥ 2.2 的组合里 dist 最小的）：
     R0   DR   ARC   ZF   圈数  最小间距  X跨度  Z跨度  需要dist
     4.3  2.6  2.6   0.9   4     2.28    24.2  21.7   31.9   ← 选这个
     5.2  3.2  3.2   0.75  5     2.37    36    22.2   32.5
     4.3  2.6  2.6   1.0   4     2.54    24.2  24.2   35.1
   选 ZFLAT=0.9：间距 2.28（比原来宽 50%），4 圈不变，dist 31.9。

   ⚠️ dist 31.9 超过了原来的上限 24 和雾起点 24 —— 所以 clampCam 的 maxD
     和 scene.fog 都要跟着放宽（见那两处的注释）。 */
/* ⚠️ 2026-12-13 06:10 放宽：原来 ARC=DR=2.6，最近邻只有 2.28，
   而树冠直径约 2.0 —— 几乎贴着，俯视角下后排被前排完全挡住。
   改成 3.4：树冠之间留 1.4 的空隙，79 棵排 5 圈（8/14/21/27/9），最外半径 17.9。
   ⚠️ 相机上限 maxD 和雾 FOG_NEAR 要跟着放宽（见 clampCam 的注释）。 */
const RING_R0=4.3;     // 第一圈半径
const RING_DR=3.4;     // 圈与圈的间距
const RING_ARC=3.4;    // 每棵树占的弧长：加大 → 每圈装更少 → 圈数变多 → 反而更宽
const RING_ZFLAT=0.9;  // z 方向压扁系数
function petalSlot(i){
  let lv=0,start=0,r=RING_R0,cap=10;
  for(;;){
    r=RING_R0+lv*RING_DR;
    cap=Math.max(6,Math.round(2*Math.PI*r/RING_ARC));
    if(i<start+cap)break;
    start+=cap;lv++;
  }
  const j=i-start;
  // 相邻圈错开半格：后排落在前排两棵树的缝隙里，每棵树都能露出来
  const half=(lv%2)?Math.PI/cap:0;
  const ang=(j/cap)*Math.PI*2+half;
  return {
    wx:r*Math.cos(ang),
    wz:r*Math.sin(ang)*RING_ZFLAT,
    layer:lv,petal:j,angle:ang
  };
}
let S=null;
try{S=JSON.parse(localStorage.getItem('abfl8')||'null')}catch(e){}
if(!S){
  let old=null;
  try{old=JSON.parse(localStorage.getItem('abfl7')||'null')}catch(e){}
  S=old?{votes:old.water||{},likes:{},myV:Array.isArray(old.votes)?old.votes.slice():[],myL:[]}
        :{votes:{},likes:{},myV:[],myL:[]};
}
if(!S.votes)S.votes={};if(!S.likes)S.likes={};
if(!Array.isArray(S.myV))S.myV=[];if(!Array.isArray(S.myL))S.myL=[];
/* 每人每天额度：浇水 3 次、施肥 5 次。跨天自动清空本机已投记录，云端累计票数不受影响。 */
function todayKey(){const d=new Date();return d.getFullYear()+'-'+(d.getMonth()+1)+'-'+d.getDate();}
function ensureDailyQuota(){
  const k=todayKey();
  if(S.voteDay!==k){S.voteDay=k;S.myV=[];S.myL=[];S.lastVoteAt=0;S.lastLikeAt=0;try{localStorage.setItem('abfl8',JSON.stringify(S))}catch(e){}}
}
ensureDailyQuota();
WORKS.forEach(function(w){
  if(S.votes[w.id]!=null)w.water=S.votes[w.id];
  if(S.likes[w.id]!=null)w.likes=S.likes[w.id];
});
function groupRank(){
  const map={};
  WORKS.forEach(function(w){
    /* 只统计云端真实作品：本机预览展位排除，但自己已提交的云端作品照常参与排名 */
    if(!w.isCloud||w.isPlaceholder)return;
    if(!map[w.group])map[w.group]={group:w.group,works:[],votes:0,likes:0,best:w};
    const g=map[w.group];
    g.works.push(w);g.votes+=w.water;g.likes+=w.likes;
    if(w.rank<g.best.rank)g.best=w;
  });
  return Object.keys(map).map(function(k){return map[k]}).sort(function(a,b){
    return (b.votes-a.votes)||(b.likes-a.likes)||a.group.localeCompare(b.group);
  });
}
/* ---------------- 留声卡：只看和自己有关的三类互动增量 ----------------
   基准时间存本机 abflSeen：点开卡片看过一次后记为“已读”，之后只统计这之后发生的事。 */
const VOICE_SEEN_KEY='abflSeen';
function voiceSeen(){let t=0;try{t=+(localStorage.getItem(VOICE_SEEN_KEY)||0)}catch(e){}return t}
function markVoiceSeen(){try{localStorage.setItem(VOICE_SEEN_KEY,String(Date.now()))}catch(e){}}
function updateVoiceCard(){
  const box=document.getElementById('vcNotes');
  if(!box)return;
  const logo=document.getElementById('leadLogo');
  if(logo&&logo.dataset.ready!=='1'){logo.src=ABF_LOGO;logo.dataset.ready='1'}
  const seen=voiceSeen();
  const mineIds={};
  WORKS.forEach(function(w){if(w.isCloud&&(w.isMine||myKeys.indexOf(w.id)>=0))mineIds[w.id]=1});
  const fbTk={};
  (ALL_EVENTS||[]).forEach(function(ev){
    if(ev.kind!=='feedback')return;
    let d=null;try{d=JSON.parse(ev.body||'')}catch(e){}
    if(d&&d.id)fbTk[d.id]=d.tk||'';
  });
  let newFb=0,newRp=0;
  const visitors={};
  (ALL_EVENTS||[]).forEach(function(ev){
    const t=new Date(ev.created_at).getTime();
    if(!(t>seen))return;
    if(ev.kind==='feedback'&&mineIds[ev.work_key]){
      let d=null;try{d=JSON.parse(ev.body||'')}catch(e){}
      const tk=d&&d.v===2?(d.tk||''):'';
      if(tk!==myToken)newFb++;
    }else if(ev.kind==='fbReply'){
      let d=null;try{d=JSON.parse(ev.body||'')}catch(e){}
      if(d&&d.id&&fbTk[d.id]&&fbTk[d.id]===myToken)newRp++;
    }else if(ev.kind==='visit'&&mineIds[ev.work_key]){
      let d=null;try{d=JSON.parse(ev.body||'')}catch(e){}
      visitors[(d&&d.tk)||ev.author||'匿名观众']=1;
    }
  });
  const visits=Object.keys(visitors).length;
  box.innerHTML=
    '<div class="vcNote'+(newFb?' hot':'')+'" title="我的树收到的新留言"><span class="tx">留言</span><span class="nu">'+newFb+'</span></div>'
   +'<div class="vcNote'+(newRp?' hot':'')+'" title="我的留言收到的新回应"><span class="tx">回应</span><span class="nu">'+newRp+'</span></div>'
   +'<div class="vcNote'+(visits?' hot':'')+'" title="我离开后来过的人数"><span class="tx">来访</span><span class="nu">'+visits+'</span></div>';
}
function applyRanking(instant){
  let ci=0;
  WORKS.forEach(function(w){
    if(!w.isMine&&!w.isCloud)return;
    const s=petalSlot(ci++);
    w.rank=ci;
    w.x=1000+s.wx*95;w.y=720+s.wz/0.72*95;
    w.wx=s.wx;
    w.wz=s.wz;
    w.baseScale=Math.max(0.44,0.66-(s.layer||0)*0.045);
    w.signOffX=(Math.cos(s.angle)>=0?0.86:-0.86);
    w.slotRow=-1;/* 花瓣布局无需旧的网格抬升 */
    if(w.root){
      if(instant){w.root.position.x=w.wx;w.root.position.z=w.wz}
      refresh(w,true);
    }
  });
  updateVoiceCard();
}
applyRanking(true);

/* ---------------- 海报 / 照片 / 作品网页 ---------------- */
const MEDIA_KEY='abfl7-media';
const NAMES_KEY='abfl7-names';
let MEDIA={};
let NAMES_DB={};
try{MEDIA=JSON.parse(localStorage.getItem(MEDIA_KEY)||'{}')||{}}catch(e){MEDIA={}}
try{NAMES_DB=JSON.parse(localStorage.getItem(NAMES_KEY)||'{}')||{}}catch(e){NAMES_DB={}}

function mediaOf(id){return MEDIA[id]||{}}
function saveMedia(){
  try{localStorage.setItem(MEDIA_KEY,JSON.stringify(MEDIA))}
  catch(e){toast('图片较多，浏览器存储空间不足')}
}
function memberName(w,j){
  const arr=NAMES_DB[w.id];
  if(arr&&arr[j])return arr[j];
  const m=w.members&&w.members[j];
  /* ⚠️ 2026-12-13：51 棵新树没有 members 数组，调用方（头像循环）可能越界。
     返回空串而不是抛错 —— 调用方拿不到名字就不渲染头像。 */
  return m?m.n:'';
}
function saveNames(){
  try{localStorage.setItem(NAMES_KEY,JSON.stringify(NAMES_DB))}catch(e){}
}
function posterSrc(w){return mediaOf(w.id).poster||posterArt(w)}
function photoSrc(w,j){
  const m=mediaOf(w.id);
  const nm=memberName(w,j);
  const mem=w.members&&w.members[j];
  /* ⚠️ 2026-12-13：51 棵新树没有 members 数组，w.members[j] 会是 undefined。
     没成员就不取 role，直接用名字（空串）生成占位头像。 */
  const seedName=(mem&&(/^成员/.test(nm)||/队长$/.test(nm)))?mem.role:nm;
  return (m.photos&&m.photos[j])||avatarArt(seedName,w.idx*3+j);
}

/* ---------------- 我的展位：本地提交 ---------------- */
const MINE_KEY='abfl8-mine';
let mineData=null;
try{mineData=JSON.parse(localStorage.getItem(MINE_KEY)||'null')}catch(e){}
function makeMineWork(d){
  const name=d.title||'我的作品';
  /* ⚠️ 2026-12-13：members 兜底改了两次。
     最初没 members 就造「成员 A / 成员 B」三个假人 —— 51 棵新树全是这种假数据。
     中间改成用台账的 member_roles（官方模板标签），用户否掉：「别他妈塞一堆恶心的东西」。
     现在：没有 members 就不造数组（保持空数组，认领后才有真名），
     详情页按 member_count 渲染「队长 / 队员 A / 队员 B…」占位，见 openSheet。 */
  const hasReal=Array.isArray(d.members)&&d.members.length>0;
  const members=hasReal?d.members.map(function(m,j){
    return {n:m.n||('成员 '+(j+1)),role:m.duty||m.role||'队员',leader:!!m.leader,
      bio:m.bio||'',duty:m.duty||'',chips:Array.isArray(m.chips)?m.chips:[]};
  }):[];
  if(members.length&&!members.some(function(m){return m.leader}))members[0].leader=true;
  return {
    id:'mine',idx:100,isMine:true,name:name,group:d.group||'我的小组',
    unit:'我的作品',award:'新展位',desc:d.desc||'我的作品正在等待试用反馈。',
    /* ⚠️ 2026-12-13：tags 原来硬编码 ['新展位','待反馈']，台账的赛道/形态丢了。
       现在优先用台账给的（['公益工作台','网页'] 这种），没有才回退。 */
    tags:(Array.isArray(d.tags)&&d.tags.length)?d.tags:['新展位','待反馈'],
    winner:'',
    x:MY_SLOT.x,y:MY_SLOT.y,
    wx:(MY_SLOT.x-WORLD_X0)/WORLD_K,
    wz:(MY_SLOT.y-WORLD_Z0)/WORLD_K,
    baseScale:0.66,species:d.species||'oak',water:0,likes:0,
    tagline:(d.version||'v1.0')+' · 我的展位',
    members:members,
    /* 台账字段（79/79 有）：人数 + 匿名分工。详情页成员栏用 */
    memberCount:Number(d.member_count)||(hasReal?d.members.length:0),
    memberRoles:d.member_roles||'',
    url:d.url||'',
    version:d.version||'v1.0',
    demo:d.demo||'',
    demoImg:d.demoImg||'',
    tryUrl:d.tryUrl||d.url||''
  };
}
if(mineData){
  if(mineData.poster){MEDIA['mine']=MEDIA['mine']||{};MEDIA['mine'].poster=mineData.poster;}
  const mw=makeMineWork(mineData);
  if(S.votes['mine']!=null)mw.water=S.votes['mine'];
  if(S.likes['mine']!=null)mw.likes=S.likes['mine'];
  WORKS.push(mw);
  applyRanking(true);
}

/* ---------------- 云端公开作品 ---------------- */
let appStarted=false,cloudReady=null;
/* 列表页字段集：PostgREST 的 JSON 路径裁剪（payload->>xxx）实测有效，
   服务端只回文本/JSON 值、不回整列 jsonb。35 行整表 select=* 是 4,718,032 字节，
   其中 poster 3,374,584 + demoImg 995,726 + photos 315,061 ≈ 99% 是图片。
   列表页只取「树牌 / 搜索 / 排行 / 物种 / 详情页文字」要用的非图片字段：
   实测 33,291 字节（比 select=* 小 141 倍），功能零损失。
   图片三件套（poster / photos / demoImg）改成点开单棵树时按需拉，见 fetchWorkMedia。
   注意：裁剪后的行是「平铺」的（title/group/species… 直接在行上，没有 payload 键），
   `->>` 取文本、`->` 取 JSON（members/tags/versions 保持数组）。 */
const WORKS_LIST_COLS='work_key,revision,client_token,created_at'
  +',payload->>title,payload->>group,payload->>species,payload->>desc'
  +',payload->>tagline,payload->>url,payload->>demo,payload->>tryUrl,payload->>version,payload->>note'
  +',payload->>leader'
  +',payload->members,payload->tags,payload->versions'
  +',payload->>work_no'
  +',payload->updatedAt,payload->createdAt';
const WORKS_MEDIA_COLS='payload->poster,payload->photos,payload->demoImg';
/* 列表页回来的行是「平铺」的（title/group/species… 直接在行上，没有 payload 键）。
   makeMineWork/applyPayload 期望的是 payload 形状，所以这里统一还原成 payload。
   两种来源都要兼容：整行（含 payload）和裁剪行（平铺）。 */
function rowToPayload(r){
  if(!r)return {};
  if(r.payload&&typeof r.payload==='object')return r.payload;
  const d={};
  ['title','group','species','desc','tagline','url','demo','tryUrl','version','note','leader','updatedAt','createdAt','work_no'].forEach(function(k){
    if(r[k]!=null)d[k]=r[k];
  });
  if(r.members!=null)d.members=r.members;
  if(r.tags!=null)d.tags=r.tags;
  if(r.versions!=null)d.versions=r.versions;
  /* v2 新增字段（2026-12-13）：台账给的人数 / 分工 / 封面 / 截图 / 小程序码 / 迭代 */
  if(r.member_count!=null)d.member_count=r.member_count;
  if(r.member_roles!=null)d.member_roles=r.member_roles;
  if(r.cover!=null)d.cover=r.cover;
  if(r.shots!=null)d.shots=r.shots;
  if(r.qr!=null)d.qr=r.qr;
  if(r.iterations!=null)d.iterations=r.iterations;
  if(r.iteration_count!=null)d.iteration_count=r.iteration_count;
  /* 图片三件套：只有整行 / 按需拉回来时才有 */
  if(r.poster!=null)d.poster=r.poster;
  if(r.photos!=null)d.photos=r.photos;
  if(r.demoImg!=null)d.demoImg=r.demoImg;
  return d;
}
/* work_no：认领码查表用（code_hash → work_no → 树）。
   批量种树时写进 payload；裁剪行里是顶层字段。 */
function rowWorkNo(r){
  if(!r)return null;
  if(r.payload&&typeof r.payload==='object')return r.payload.work_no||null;
  return r.work_no||null;
}
function applyPayload(w,r){
  const d=rowToPayload(r);
  const fresh=makeMineWork(d);
  ['name','group','desc','tagline','url','demo','tryUrl','version','species','members','tags','memberCount','memberRoles'].forEach(function(k){w[k]=fresh[k]});
  /* work_no 单独存：makeMineWork 不认识这个字段 */
  const wno=rowWorkNo(r);
  if(wno)w.workNo=wno;
  /* v2 新增字段（2026-12-13）：封面 / 截图 / 小程序码 / 迭代记录。
     ⚠️ 图片是文件路径（img/cover/、img/shot/、img/qr/），不是 base64，
     所以不塞 MEDIA —— 详情页直接用 <img src> 引用，浏览器自己懒加载。 */
  w.cover=d.cover||'';
  w.shots=Array.isArray(d.shots)?d.shots:[];
  w.qr=d.qr||'';
  w.iterations=Array.isArray(d.iterations)?d.iterations:[];
  w.iterationCount=Number(d.iteration_count)||0;
  /* demoImg 不在列表页字段集里（它是图片）。整行/按需拉回来才覆盖；
     否则保留已按需拉到的值，否则 refreshCloud 一跑就把「Demo 预览」按钮冲掉。 */
  if(d.demoImg!=null)w.demoImg=d.demoImg;
  else if(!mediaCache.has(w.id))w.demoImg='';
  /* ⚠️ 2026-12-13：award 从写死的「公开作品」改成台账的赛道。
     原来 79 棵全是「公开作品」—— 毫无信息量，搜索结果和详情页都显示它。
     换成赛道（公益工作台 / 公益小程序·官网），台账 tags 里就有。 */
  w.unit='公开展位';
  w.award=(Array.isArray(w.tags)&&w.tags[0])?w.tags[0]:'';
  w.cloudRevision=r.revision||1;
  w.clientToken=r.client_token||'';
  w.versions=Array.isArray(d.versions)?d.versions:[];
  w.note=d.note||'';
  w.updatedAt=d.updatedAt||0;
  w.createdAt=d.createdAt||(r.created_at?Date.parse(r.created_at):0)||0;
  /* MEDIA 里的海报/头像同理：列表页不带图，已有缓存就不覆盖。 */
  if(d.poster){MEDIA[w.id]=MEDIA[w.id]||{};MEDIA[w.id].poster=d.poster}
  if(d.photos&&d.photos.length){MEDIA[w.id]=MEDIA[w.id]||{};MEDIA[w.id].photos=d.photos}
}
function makeCloudWork(row){
  const w=makeMineWork(rowToPayload(row));
  w.id=row.work_key;
  w.cloudKey=row.work_key;
  w.isCloud=true;
  const ti=myTokens.indexOf(row.client_token||'');
  w.isMine=ti>=0||myKeys.indexOf(row.work_key)>=0;
  w.myToken=ti>=0?myTokens[ti]:'';
  w.idx=100+WORKS.filter(function(x){return x.isCloud}).length;
  w.water=0;w.likes=0;
  /* 云端已有的树 = 预种，直接成树（认领只是挂牌）。 */
  w.planted=true;
  applyPayload(w,row);
  return w;
}
function syncCloudIntoWorks(rows,events){
  const latest={};
  (rows||[]).forEach(function(r){
    if(!r||!r.work_key)return;
    const p=latest[r.work_key];
    if(!p||(r.revision||1)>(p.revision||1))latest[r.work_key]=r;
  });
  WORKS.forEach(function(w){
    if(!w.isCloud)return;
    const r=latest[w.id];
    if(r){applyPayload(w,r);delete latest[w.id]}
  });
  Object.keys(latest).forEach(function(k){
    const w=makeCloudWork(latest[k]);
    WORKS.push(w);
    if(appStarted&&PROTO[w.species]){createTree(w);refresh(w,false)}
  });
  /* 云端事件 + 本机写入的事件（云端不可用时认领/投票/留言落在这里） */
  ALL_EVENTS=(events||[]).slice();
  if(typeof localEventsMergeInto==='function')localEventsMergeInto(ALL_EVENTS);
  const evAll=ALL_EVENTS;
  WORKS.forEach(function(w){if(w.isCloud){w.water=0;w.likes=0;FEEDBACK[w.id]=[]}});
  /* 反馈重放分两遍：先按 feedback 事件建桶，再应用删除/修改/标记/回应。
     这样操作事件不再依赖写入先后顺序；旧格式反馈的 id 由数据库主键推导，
     刷新前后完全一致，团队回应和删除才不会“刷新就没了”。 */
  const fbMap={};
  function fbBucket(wid){return fbMap[wid]||(fbMap[wid]={})}
  evAll.forEach(function(ev){
    if(ev.kind!=='feedback')return;
    const w=WORKS.find(function(x){return x.isCloud&&x.id===ev.work_key});
    if(!w)return;
    let d=null;try{d=JSON.parse(ev.body||'')}catch(e){}
    const bucket=fbBucket(w.id);
    if(d&&d.v===2&&d.id){
      bucket[d.id]={id:d.id,n:d.n||ev.author||'匿名观众',t:d.t||'',tk:d.tk||'',at:d.at||new Date(ev.created_at).getTime(),st:'',rp:'',rt:0,ed:0,del:false};
    }else{
      /* 旧格式（body 是纯文本）：id 必须稳定，用数据库主键 */
      const id='ev'+String(ev.id!=null?ev.id:new Date(ev.created_at).getTime());
      if(bucket[id])return;
      bucket[id]={id:id,n:ev.author||'匿名观众',t:ev.body||'',tk:'',at:new Date(ev.created_at).getTime(),st:'',rp:'',rt:0,ed:0,del:false};
    }
  });
  evAll.forEach(function(ev){
    const w=WORKS.find(function(x){return x.isCloud&&x.id===ev.work_key});
    if(!w)return;
    if(ev.kind==='water')w.water++;
    else if(ev.kind==='unwater')w.water=Math.max(0,w.water-1);
    else if(ev.kind==='like')w.likes++;
    else if(ev.kind==='unlike')w.likes=Math.max(0,w.likes-1);
    else if(ev.kind==='fbEdit'||ev.kind==='fbDel'||ev.kind==='fbMark'||ev.kind==='fbReply'){
      let d=null;try{d=JSON.parse(ev.body||'')}catch(e){}
      if(!d||!d.id)return;
      const it=fbBucket(w.id)[d.id];if(!it)return;
      if(ev.kind==='fbEdit'){it.t=d.t||'';it.ed=1}
      else if(ev.kind==='fbDel'){it.del=true}
      else if(ev.kind==='fbMark'){it.st=d.st||''}
      else if(ev.kind==='fbReply'){it.rp=d.rp||'';it.rt=d.at||new Date(ev.created_at).getTime()}
    }
  });
  Object.keys(fbMap).forEach(function(wid){
    const arr=[];
    for(const id in fbMap[wid]){const it=fbMap[wid][id];if(!it.del)arr.push(it)}
    arr.sort(function(a,b){return b.at-a.at});
    if(arr.length>200)arr.length=200;
    FEEDBACK[wid]=arr;
  });
  applyRanking(true);
  claimsRebuild();
  /* 云端拉回来的 events 里可能缺本机刚写入、还没同步的认领（刷新页面后尤其明显） */
  if(typeof restoreLocalClaims==='function'&&restoreLocalClaims())claimsRebuild();
  WORKS.forEach(function(w){
    if(!w.isCloud)return;
    /* 按认领时选的树种还原树模型（换设备重进靠这个） */
    const sp=claimSpeciesOf(w.id);
    if(sp&&w.tree&&PROTO[sp])swapSpecies(w,sp);
    refreshClaimSign(w);
  });
  const btn=document.getElementById('cloudBtn');
  if(btn)btn.textContent='公开展厅 '+WORKS.filter(function(w){return w.isCloud}).length;
  const sb=document.getElementById('submitBtn');
  if(sb){
    const own=WORKS.find(function(w){return w.isCloud&&w.isMine});
    sb.textContent=own?'我的树':'＋ 提交作品';
  }
}
/* 拉互动记录（投票 / 留言 / 访问）。
   ⚠️ 2026-12-12：原来走 WorkBuddy Cloud 的 PostgREST（分页 + 投机第 2 页）。
   现在换成自建后端 GET /api/events —— 后端一次返回全量（limit 默认 200，上限 1000），
   前端不用分页了。 */
async function fetchAllEvents(){
  const r=await fetch('/api/events?limit=1000',{cache:'no-store'});
  if(!r.ok)throw new Error('互动记录读取失败（HTTP '+r.status+'）');
  const j=await r.json();
  return dedupeEvents(Array.isArray(j.events)?j.events:[]);
}
/* 按主键去重：并发/翻页期间新插入的事件可能让同一行落进两页。
   旧格式反馈的 id 是由数据库主键推导的（见 syncCloudIntoWorks），去重后不影响它。 */
function dedupeEvents(all){
  const seen={},out=[];
  for(let i=0;i<all.length;i++){
    const row=all[i];
    if(!row)continue;
    const k=row.id!=null?('id'+row.id):('i'+i);
    if(seen[k])continue;
    seen[k]=1;out.push(row);
  }
  return out;
}
/* ───────── 数据源：本地 79 棵树 ─────────
   作品数据从同目录的 forest_works_79.json 读（build79.cjs 生成：
   现有 30 棵里能对上 CSV 的 28 棵保留树种/成员/海报，其余随机树种 + CSV 数据）。

   云端（那个托管网址）只在能连上时补充互动记录（投票/留言）；
   连不上就空着，逛展、认领、选树种全都不受影响。 */
async function refreshCloud(){
  /* 1) 作品：本地文件 */
  const local=await loadLocal79();
  if(!local||!local.length)throw new Error('读不到 forest_works_79.json');
  const rows=local.map(function(w){
    return {work_key:w.work_key,revision:w.revision||1,client_token:w.client_token||'',
            created_at:w.created_at||new Date().toISOString(),payload:w.payload};
  });
  /* 2) 暗号哈希表：188 条，code_hash → work_no。
        ⚠️ 必须跟树一起载入：认领全靠它查表。
        只存哈希不存明文 —— 这个文件里本来就没有明文。 */
  try{
    const r=await fetch('./claim_code_hashes.json',{cache:'no-store'});
    if(r.ok){
      const list=await r.json();
      const n=claimLoadMap(Array.isArray(list)?list:(list.hashes||[]));
      if(n)console.log('[claim] 暗号哈希表已载入 '+n+' 条');
      else console.warn('[claim] 暗号哈希表是空的，认领会全部失败');
    }else{
      console.warn('[claim] 读不到 claim_code_hashes.json（HTTP '+r.status+'）');
    }
  }catch(e){console.warn('[claim] 暗号哈希表载入失败：'+(e&&e.message||e))}
  /* 3) 互动记录 + 认领记录：后端有就拿，没有就空 —— 不 throw。
        ⚠️ 认领记录必须单独从 /api/claims 读 —— 认领写在 claims 表，
        不在 events 里（events 里 0 条 claim）。 */
  let evs=[];
  if(cloud){
    try{evs=await fetchAllEvents()}catch(e){console.warn('[cloud] 互动记录拿不到，按空处理：'+(e&&e.message||e))}
  }
  try{await fetchClaims()}catch(e){console.warn('[claim] 认领记录读不到：'+(e&&e.message||e))}
  syncCloudIntoWorks(rows,evs);
  return true;
}
/* 从同目录的 forest_works_79.json 读 79 棵树 */
async function loadLocal79(){
  try{
    const r=await fetch('./forest_works_79.json',{cache:'no-store'});
    if(!r.ok)return null;
    const j=await r.json();
    return Array.isArray(j)?j:null;
  }catch(e){return null}
}
/* ---------------- 图片按需拉取 + 缓存 ----------------
   ⚠️ 2026-12-12：79 棵树的数据已经全在本地 forest_works_79.json 里，
   图片是文件路径（img/cover/、img/shot/、img/legacy/），不再需要按需去云端拉。
   这里改成从内存里的树对象直接取，不发请求。

   缓存三态保留：undefined=没拉过 / null=拉过但没有 / 对象=已拉到。 */
const mediaCache=new Map();
const mediaInflight=new Map();
function mediaState(id){return mediaCache.get(id)}
function fetchWorkMedia(id){
  if(mediaCache.has(id))return Promise.resolve(mediaCache.get(id));
  const w=WORKS.find(function(x){return x.id===id});
  if(!w){mediaCache.set(id,null);return Promise.resolve(null)}
  /* 图片路径都已经在 payload 里了 */
  const media={
    poster:w.cover||w.poster||'',
    photos:Array.isArray(w.photos)?w.photos:[],
    demoImg:w.demoImg||'',
    shots:Array.isArray(w.shots)?w.shots:[],
    qr:w.qr||''
  };
  mediaCache.set(id,media);
  return Promise.resolve(media);
}
/* 拉到图片后补进 MEDIA，并重画树牌 / 详情页里已经显示的占位图 */
function applyWorkMedia(w,media){
  if(!w||!media)return;
  if(media.poster){MEDIA[w.id]=MEDIA[w.id]||{};MEDIA[w.id].poster=media.poster}
  if(media.photos&&media.photos.length){MEDIA[w.id]=MEDIA[w.id]||{};MEDIA[w.id].photos=media.photos}
  if(media.demoImg)w.demoImg=media.demoImg;
}
/* 给 <img> 用：先把 base64 解成 Blob URL，再赋 src（不把巨型字符串塞进 DOM）。
   缓存 blob URL，避免同一棵树反复创建；失败时退回原 data URI。 */
const blobUrlCache=new Map();
function b64ToBytes(b64){
  if(Uint8Array.fromBase64)return Uint8Array.fromBase64(b64);   // Chrome 140+
  const bin=atob(b64),len=bin.length,out=new Uint8Array(len);
  for(let i=0;i<len;i++)out[i]=bin.charCodeAt(i);
  return out;
}
function dataUriToBlobUrl(uri){
  if(!uri||typeof uri!=='string')return '';
  if(blobUrlCache.has(uri))return blobUrlCache.get(uri);
  let url='';
  try{
    const m=/^data:([^;,]+)(;base64)?,(.*)$/s.exec(uri);
    if(m){
      const mime=m[1];
      const bytes=m[2]?b64ToBytes(m[3]):new TextEncoder().encode(decodeURIComponent(m[3]));
      url=URL.createObjectURL(new Blob([bytes],{type:mime}));
    }else{
      url=uri;  /* 非 data URI（本地已上传的 blob: / http:）原样用 */
    }
  }catch(e){url=uri}
  /* 缓存只留最近 240 张，避免 500 人同时在场时 blob 无限增长 */
  if(blobUrlCache.size>240)blobUrlCache.clear();
  blobUrlCache.set(uri,url);
  return url;
}
/* 异步解码：createImageBitmap 在工作线程解图，不阻塞主线程。
   成功返回 {bitmap, url}；不支持时返回 null，调用方退回 <img src>。 */
async function decodePoster(w){
  const src=posterSrc(w);
  if(!src)return null;
  const m=/^data:([^;,]+);base64,(.*)$/s.exec(src);
  if(!m||typeof createImageBitmap!=='function')return null;
  try{
    const blob=new Blob([b64ToBytes(m[2])],{type:m[1]});
    const bitmap=await createImageBitmap(blob);
    return {bitmap:bitmap,url:dataUriToBlobUrl(src)};
  }catch(e){return null}
}
function ensureCloud(){
  if(!cloudReady){
    cloudReady=refreshCloud().then(function(){flushFbPending();return true}).catch(function(e){
      console.error('cloud load failed',e);
      try{trackLoadFail('data_load: '+String(e&&e.message||e).slice(0,80))}catch(e2){}
      cloudReady=null;  /* 允许下次点击时重试，避免“放置久了就没反应” */
      setTimeout(function(){toast('公开展厅连接失败：'+((e&&e.message)||'未知错误'))},1200);
      return false;
    });
  }
  return cloudReady;
}
/* ───────── 写库：自建后端优先，本地兜底 ─────────
   2026-12-12：作品数据已经改成本地文件，认领记录也得能在本地跑。
   做法：写 /api/event；后端不可用（没连上 / 5xx）就只写本地。
   本地记录在 localStorage，刷新不丢；等库恢复或周昊接手时再同步。

   ⚠️ 这不是「假装成功」：本地写进去的记录在本机能正常显示（树牌、名单、弹窗），
   换设备查不到 —— 跟「无账号体系」的现状一致。 */
const LOCAL_EVENTS_KEY='abfl9-localEvents';
function localEventsRead(){try{return JSON.parse(localStorage.getItem(LOCAL_EVENTS_KEY)||'[]')||[]}catch(e){return []}}
function localEventsSave(list){try{localStorage.setItem(LOCAL_EVENTS_KEY,JSON.stringify(list.slice(-2000)))}catch(e){}}
/* 往本地事件表加一条，返回模拟的 out（跟后端返回形状一致） */
function localEventInsert(row){
  const list=localEventsRead();
  const rec=Object.assign({},row,{id:'L'+Date.now().toString(36)+Math.random().toString(36).slice(2,6),
                                  created_at:new Date().toISOString()});
  list.push(rec);
  localEventsSave(list);
  return {data:[rec],error:null,local:true};
}
/* 统一的 insert：先试后端，不行就本地 */
async function eventInsert(row){
  try{
    const r=await fetch('/api/event',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify(row),
      keepalive:true
    });
    if(r.ok){
      const j=await r.json().catch(function(){return {}});
      if(j&&j.ok!==false)return {data:[Object.assign({},row,{id:j.id,created_at:new Date(j.created_at||Date.now()).toISOString()})],error:null};
    }
    console.warn('[api] 写入被拒（HTTP '+r.status+'），落本地');
    return localEventInsert(row);
  }catch(e){
    console.warn('[api] 写入异常，落本地：'+(e&&e.message||e));
    return localEventInsert(row);
  }
}
/* 页面启动时把本地事件并回 ALL_EVENTS（刷新后认领/投票/留言还在） */
function localEventsMergeInto(list){
  const have=new Set((list||[]).map(function(ev){return ev&&ev.id!=null?('id'+ev.id):''}));
  localEventsRead().forEach(function(ev){
    if(!ev||ev.id==null)return;
    if(have.has('id'+ev.id))return;
    list.push(ev);
  });
  return list;
}

async function logEvent(kind,w,extra){
  if(!w||!w.isCloud)return;
  const row={work_key:w.id,kind:kind};
  if(extra){row.author=((extra.n||'匿名观众')+'').slice(0,12);row.body=((extra.t||'')+'').slice(0,120)}
  const out=await eventInsert(row);
  if(out.error){console.error('event sync failed',out.error);toast('互动没能保存，请稍后再试')}
  else if(typeof markDirty==='function')markDirty();
}
/* 反馈增强事件：body 写完整 JSON（含反馈ID/作者凭证/状态/回应），不走 120 字截断 */
async function logFbEvent(kind,w,obj){
  if(!w||!w.isCloud)return false;
  const row={work_key:w.id,kind:kind,body:JSON.stringify(obj||{})};
  if(obj&&obj.n)row.author=(String(obj.n)+'').slice(0,12);
  const out=await eventInsert(row);
  if(out.error){console.error('feedback event sync failed',out.error);toast('操作没能保存，请稍后再试');return false}
  if(typeof markDirty==='function')markDirty();
  return true;
}
/* 统一写入口（留言/回应等）：走 eventInsert —— 云端优先，本地兜底。
   原来这里失败会进「待发队列」，现在直接落本地，刷新也在。 */
const FB_PENDING_KEY='abfl9-fbPending';
function fbPendingRead(){try{return JSON.parse(localStorage.getItem(FB_PENDING_KEY)||'[]')||[]}catch(e){return []}}
function fbPendingSave(q){try{localStorage.setItem(FB_PENDING_KEY,JSON.stringify(q.slice(-200)))}catch(e){}}
async function fbSync(kind,w,obj){
  if(!w||!w.isCloud)return false;
  const row={work_key:w.id,kind:kind,body:JSON.stringify(obj||{})};
  if(obj&&obj.n)row.author=(String(obj.n)+'').slice(0,12);
  const out=await eventInsert(row);
  if(out&&!out.error){if(typeof markDirty==='function')markDirty();return true}
  return false;
}
/* 旧的待发队列：后端恢复后补写（现在写入已经自动落本地，这里只是把历史欠的补上） */
async function flushFbPending(){
  const q=fbPendingRead();
  if(!q.length)return;
  const rest=[];
  for(let i=0;i<q.length;i++){
    let bad=true;
    try{
      const r=await fetch('/api/event',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(q[i])});
      bad=!r.ok;
    }catch(e){bad=true}
    if(bad)rest.push(q[i]);
  }
  fbPendingSave(rest);
  if(rest.length<q.length)setTimeout(function(){refreshCloud().catch(function(){})},260);
}
/* 来访留痕：打开别人的树时记一条 visit，本机同一棵树 10 分钟内只记一次，避免刷屏 */
const VISIT_KEY='abflVisit';
function logVisit(w){
  if(!w||!w.isCloud||w.isMine)return;
  let seen={};try{seen=JSON.parse(localStorage.getItem(VISIT_KEY)||'{}')||{}}catch(e){}
  const now=Date.now();
  if(seen[w.id]&&(now-seen[w.id])<10*60*1000)return;
  seen[w.id]=now;try{localStorage.setItem(VISIT_KEY,JSON.stringify(seen))}catch(e){}
  logFbEvent('visit',w,{tk:myToken,at:now});
}

/* ---------------- 作品反馈 / 版本迭代 ---------------- */
const FB_KEY='abfl8-feedback';
let FEEDBACK={};
try{FEEDBACK=JSON.parse(localStorage.getItem(FB_KEY)||'{}')||{}}catch(e){}
function saveFeedback(){
  try{localStorage.setItem(FB_KEY,JSON.stringify(FEEDBACK))}catch(e){}
}
function esc(s){
  return String(s==null?'':s).replace(/[&<>"']/g,function(c){
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
  });
}
function fbTime(ts){
  if(!ts)return '';
  const d=new Date(ts),p=function(n){return (n<10?'0':'')+n};
  return (d.getMonth()+1)+'/'+d.getDate()+' '+p(d.getHours())+':'+p(d.getMinutes());
}
function fbItemHTML(w,f){
  const mine=!!(f.tk&&f.tk===myToken);
  const team=!!w.isMine;
  let badges='';
  if(f.st==='adopt')badges+='<span class="fbBadge adopt">已采纳</span>';
  else if(f.st==='discuss')badges+='<span class="fbBadge discuss">待讨论</span>';
  if(mine)badges+='<span class="fbBadge mine">我的评论</span>';
  const badgeHTML=badges?'<span class="fbBadges">'+badges+'</span>':'';
  const reply=f.rp?'<div class="fbReplyBox"><b>团队回应 · '+fbTime(f.rt||f.at)+'</b><br>'+esc(f.rp)+'</div>':'';
  let ops='';
  if(mine||team){
    ops='<div class="fbOps">';
    if(mine)ops+='<button data-act="fbEditAsk" data-fid="'+f.id+'">修改</button>';
    if(mine||team)ops+='<button class="danger" data-act="fbDel" data-fid="'+f.id+'">删除</button>';
    if(team){
      ops+='<button class="team" data-act="fbMark" data-fid="'+f.id+'" data-st="'+(f.st==='adopt'?'':'adopt')+'">'+(f.st==='adopt'?'取消采纳':'标记已采纳')+'</button>';
      ops+='<button class="team" data-act="fbMark" data-fid="'+f.id+'" data-st="'+(f.st==='discuss'?'':'discuss')+'">'+(f.st==='discuss'?'取消待讨论':'待讨论')+'</button>';
      ops+='<button class="team" data-act="fbReplyAsk" data-fid="'+f.id+'">'+(f.rp?'改回应':'团队回应')+'</button>';
      if(f.rp)ops+='<button class="team" data-act="fbReplyDel" data-fid="'+f.id+'">撤销回应</button>';
    }
    ops+='</div>';
  }
  return '<div class="fbItem" data-fid="'+f.id+'"><div class="fbHead"><b>'+esc(f.n||'匿名观众')+'</b>'+badgeHTML+'<span>'+fbTime(f.at)+(f.ed?' · 已改':'')+'</span></div>'
    +'<p class="fbText">'+esc(f.t)+'</p>'+reply+ops+'</div>';
}
function feedbackHTML(w){
  const list=FEEDBACK[w.id]||[];
  const body=list.length?list.map(function(f){return fbItemHTML(w,f)}).join(''):'<div class="fbEmpty">还没有反馈，来留第一条改进建议。</div>';
  return '<section class="sec fbSec"><h4 class="secTitle">试用反馈<small id="fbCount">'+list.length+' 条</small></h4>'
    +'<div class="fbList" id="fbList">'+body+'</div>'
    +'<div class="fbForm"><input id="fbName" maxlength="12" placeholder="你的名字（可选）">'
    +'<div class="fbRow"><textarea id="fbText" maxlength="120" placeholder="用一句话说说哪里好用、哪里想改进"></textarea>'
    +'<button class="fbSend" data-act="fbSend">发送</button></div></div></section>';
}
function rerenderFb(w){
  if(!w||curT!==w.id)return;
  const box=$('fbList');
  if(!box)return;
  const list=FEEDBACK[w.id]||[];
  box.innerHTML=list.length?list.map(function(f){return fbItemHTML(w,f)}).join(''):'<div class="fbEmpty">还没有反馈，来留第一条改进建议。</div>';
  const c=$('fbCount');if(c)c.textContent=list.length+' 条';
}
function findFb(w,fid){return (FEEDBACK[w.id]||[]).find(function(f){return f.id===fid})}
function editFbAsk(fid){
  const w=WORKS.find(function(x){return x.id===curT});if(!w)return;
  const f=findFb(w,fid);if(!f)return;
  if(!(w.isMine||(f.tk&&f.tk===myToken)))return toast('只能修改自己发布的评论');
  const item=$('fbList').querySelector('[data-fid="'+fid+'"]');if(!item)return;
  const p=item.querySelector('.fbText');if(!p)return;
  const box=document.createElement('div');box.className='fbEditBox';
  box.innerHTML='<input maxlength="120" value="'+esc(f.t).replace(/"/g,'&quot;')+'"><button data-act="fbEditSave" data-fid="'+fid+'">保存</button><button class="cancel" data-act="fbCancelEdit">取消</button>';
  p.style.display='none';p.parentNode.insertBefore(box,p.nextSibling);
  box.querySelector('input').focus();
}
async function saveFbEdit(fid){
  const w=WORKS.find(function(x){return x.id===curT});if(!w)return;
  const f=findFb(w,fid);if(!f)return;
  const item=$('fbList').querySelector('[data-fid="'+fid+'"]');
  const val=item&&item.querySelector('.fbEditBox input');
  const nv=val?val.value.trim():'';
  if(!nv)return toast('评论内容不能为空');
  f.t=nv.slice(0,120);f.ed=1;f.at=Date.now();
  saveFeedback();rerenderFb(w);
  const ok=await fbSync('fbEdit',w,{id:fid,t:f.t,at:f.at});
  toast(ok?'评论已修改':'已在本机修改，联网后自动同步');
}
async function delFb(fid){
  const w=WORKS.find(function(x){return x.id===curT});if(!w)return;
  const list=FEEDBACK[w.id]||[];
  const i=list.findIndex(function(f){return f.id===fid});
  if(i<0)return;
  const f=list[i],team=!!w.isMine,mine=!!(f.tk&&f.tk===myToken);
  if(!mine&&!team)return toast('只能删除自己发布的评论');
  if(!confirm('确定删除这条评论吗？删除后不可恢复。'))return;
  list.splice(i,1);saveFeedback();rerenderFb(w);
  const ok=await fbSync('fbDel',w,{id:fid,at:Date.now()});
  toast(ok?'评论已删除':'已在本机删除，联网后自动同步');
}
async function markFb(fid,st){
  const w=WORKS.find(function(x){return x.id===curT});if(!w||!w.isMine)return toast('只有本展位团队可以标记');
  const f=findFb(w,fid);if(!f)return;
  f.st=(f.st===st?'':st);
  saveFeedback();rerenderFb(w);
  const ok=await fbSync('fbMark',w,{id:fid,st:f.st});
  toast(!ok?'标记已改，但没同步上，稍后再试':(f.st==='adopt'?'已标记为已采纳':(f.st==='discuss'?'已标记为待讨论':'已取消标记')));
}
const FB_REPLY_MAX=600;
let FB_REPLY_EDIT=null;
function replyFbAsk(fid){
  const w=WORKS.find(function(x){return x.id===curT});if(!w||!w.isMine)return toast('只有本展位团队可以回应');
  const f=findFb(w,fid);if(!f)return;
  const item=$('fbList').querySelector('[data-fid="'+fid+'"]');if(!item)return;
  const old=item.querySelector('.fbEditBox');if(old&&old.parentNode)old.parentNode.removeChild(old);
  const box=document.createElement('div');box.className='fbEditBox fbReplyEdit';
  box.innerHTML='<textarea maxlength="'+FB_REPLY_MAX+'" rows="3" placeholder="输入团队回应">'+esc(f.rp||'')+'</textarea>'
    +'<div class="fbEditBtns"><button data-act="fbReplySave" data-fid="'+fid+'">发送</button><button class="cancel" data-act="fbCancelEdit">取消</button></div>'
    +'<div class="fbEditTip" hidden></div>';
  item.appendChild(box);
  const ta=box.querySelector('textarea');
  FB_REPLY_EDIT={fid:fid,ta:ta,box:box};
  ta.focus();
  try{ta.setSelectionRange(ta.value.length,ta.value.length)}catch(e){}
}
async function saveFbReply(fid){
  const w=WORKS.find(function(x){return x.id===curT});if(!w||!w.isMine)return toast('只有本展位团队可以回应');
  const f=findFb(w,fid);if(!f)return;
  const ed=(FB_REPLY_EDIT&&FB_REPLY_EDIT.fid===fid)?FB_REPLY_EDIT:null;
  let ta=ed?ed.ta:null;
  if(!ta){
    const it=$('fbList')&&$('fbList').querySelector('[data-fid="'+fid+'"]');
    ta=it?it.querySelector('.fbEditBox textarea'):null;
  }
  const nv=ta?ta.value.trim():'';
  if(!nv)return toast('回应内容不能为空');
  const txt=nv.slice(0,FB_REPLY_MAX),at=Date.now();
  const box=ed?ed.box:null;
  const tip=box?box.querySelector('.fbEditTip'):null;
  const btn=box?box.querySelector('[data-act="fbReplySave"]'):null;
  if(btn){btn.disabled=true;btn.textContent='发送中…'}
  if(tip){tip.hidden=false;tip.textContent='正在保存…'}
  const ok=await fbSync('fbReply',w,{id:fid,rp:txt,at:at});
  if(btn){btn.disabled=false;btn.textContent='发送'}
  if(!ok){
    /* 内容留在输入框，不做重渲染，用户不需要重新输入 */
    if(tip){tip.textContent='没同步上（网络或云端未连），内容还在，稍后再点发送'}
    else toast('没同步上，内容还在，稍后再点发送');
    return;
  }
  f.rp=txt;f.rt=at;
  FB_REPLY_EDIT=null;
  saveFeedback();rerenderFb(w);
  toast('团队回应已发布');
}
async function delFbReply(fid){
  const w=WORKS.find(function(x){return x.id===curT});if(!w||!w.isMine)return toast('只有本展位团队可以撤销回应');
  const f=findFb(w,fid);if(!f||!f.rp)return;
  if(!confirm('确定撤销这条团队回应吗？'))return;
  const ok=await fbSync('fbReply',w,{id:fid,rp:'',at:Date.now()});
  f.rp='';f.rt=0;
  saveFeedback();rerenderFb(w);
  toast(ok?'团队回应已撤销':'已在本机撤销，联网后自动同步');
}

/* ---------------- 数据导出 ---------------- */
function csvCell(v){const s=(v==null?'':String(v));return '"'+s.replace(/"/g,'""')+'"'}
function csvRows(rows){return '\ufeff'+rows.map(function(r){return r.map(csvCell).join(',')}).join('\r\n')}
function downloadCSV(name,rows){
  try{
    const blob=new Blob([csvRows(rows)],{type:'text/csv;charset=utf-8'});
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();
    setTimeout(function(){document.body.removeChild(a);URL.revokeObjectURL(url)},500);
    toast('已导出 '+name);
  }catch(e){console.error('export failed',e);toast('导出失败，请稍后再试')}
}
function ts2str(v){if(!v)return '';try{return new Date(v).toLocaleString('zh-CN',{hour12:false})}catch(e){return ''}}
/* 单个展位：团队导出本展位的作品信息、反馈、投票明细 */
function exportBoothRecords(w){
  if(!w||!w.isMine)return toast('只有本展位团队可以导出');
  const rows=[];
  rows.push(['=== 展位信息 ===']);
  rows.push(['小组','作品名','类别','队长','浇水票','施肥票','版本','网址','更新时间']);
  rows.push([w.group,w.name,w.award||'',memberName(w,0),w.water,w.likes,workVersion(w),w.url||'',ts2str(w.updatedAt)]);
  rows.push([]);
  rows.push(['=== 反馈记录 ===']);
  rows.push(['反馈人','内容','状态','团队回应','时间']);
  (FEEDBACK[w.id]||[]).forEach(function(f){
    rows.push([f.n||'匿名观众',f.t,f.st==='adopt'?'已采纳':(f.st==='discuss'?'待讨论':''),f.rp||'',ts2str(f.at)]);
  });
  rows.push([]);
  rows.push(['=== 投票明细 ===']);
  rows.push(['类型','时间']);
  (ALL_EVENTS||[]).forEach(function(ev){
    if(ev.work_key!==w.id)return;
    if(ev.kind==='water')rows.push(['浇水',ts2str(new Date(ev.created_at).getTime())]);
    else if(ev.kind==='unwater')rows.push(['撤回浇水',ts2str(new Date(ev.created_at).getTime())]);
    else if(ev.kind==='like')rows.push(['施肥/点赞',ts2str(new Date(ev.created_at).getTime())]);
    else if(ev.kind==='unlike')rows.push(['撤回点赞',ts2str(new Date(ev.created_at).getTime())]);
  });
  downloadCSV('展位记录-'+String(w.group||w.name).replace(/[\\/:*?"<>|]/g,'_')+'.csv',rows);
}
/* 管理者导出：全部展位 / 全部反馈 / 全部投票 */
function exportAllBooths(){
  const rows=[['小组','作品名','类别','队长','成员','浇水票','施肥票','版本','网址','更新时间']];
  WORKS.filter(function(w){return w.isCloud&&!w.isPlaceholder}).forEach(function(w){
    rows.push([w.group,w.name,w.award||'',memberName(w,0),w.members.map(function(m,j){return memberName(w,j)}).join(' / '),w.water,w.likes,workVersion(w),w.url||'',ts2str(w.updatedAt)]);
  });
  downloadCSV('全部展位.csv',rows);
}
function exportAllFeedback(){
  const byId={};WORKS.forEach(function(w){byId[w.id]=w});
  const rows=[['作品','小组','反馈人','内容','状态','团队回应','时间']];
  (ALL_EVENTS||[]).forEach(function(ev){
    if(ev.kind!=='feedback')return;
    const w=byId[ev.work_key];
    let d=null;try{d=JSON.parse(ev.body||'')}catch(e){}
    const nm=(d&&d.n)||ev.author||'匿名观众';
    const txt=(d&&d.v===2)?(d.t||''):(ev.body||'');
    rows.push([w?w.name:'',w?w.group:'',nm,txt,'','',ts2str(new Date(ev.created_at).getTime())]);
  });
  downloadCSV('全部反馈.csv',rows);
}
function exportAllVotes(){
  const byId={};WORKS.forEach(function(w){byId[w.id]=w});
  const rows=[['作品','小组','类型','时间']];
  const label={water:'浇水',unwater:'撤回浇水',like:'施肥/点赞',unlike:'撤回点赞'};
  (ALL_EVENTS||[]).forEach(function(ev){
    if(!label[ev.kind])return;
    const w=byId[ev.work_key];
    rows.push([w?w.name:'',w?w.group:'',label[ev.kind],ts2str(new Date(ev.created_at).getTime())]);
  });
  downloadCSV('全部投票记录.csv',rows);
}
function boothData(w){
  if(w.isCloud)return w;
  return (w.isMine&&mineData)?mineData:null;
}
/* 「迭代版本」区块的条目。
   ⚠️ 2026-12-13：原来第一条写死 `d.version || 'v1.0'`（台账恒为 v1.0），
   于是详情页出现「v6.0」的统计条 + 「v1.0 当前」的迭代版本 —— 自相矛盾。
   改成用 workVersion()（从 iterations 解析出的真实版本号）。 */
function versionEntries(w){
  const d=boothData(w);
  if(!d)return [];
  const cur=workVersion(w);
  const out=[{version:cur,note:d.note||'当前展出内容',at:d.updatedAt||0,cur:true}];
  (d.versions||[]).forEach(function(v){
    out.push({version:v.version||'v1.0',note:v.note||'',at:v.at||0,cur:false});
  });
  return out;
}
function workVersion(w){
  const d=boothData(w);
  const cur=d?(d.version||'v1.0'):(w.version||'v1.0');
  /* ⚠️ 2026-12-13：payload.version 台账里恒为 "v1.0"（79/79），但 iterations 已经到 v6、
     详情页迭代记录也显示到 v6 —— 版本号必须跟迭代记录一致，否则自相矛盾。
     所以：版本号从 iterations 的方括号标签里解析，取最大版本号。
     只认行首标签 `[vN 日期]` 里的 vN，不扫正文 —— 正文里会出现「v6…v11 AI 只走 DeepSeek」
     这种描述性文字（作品005：iteration_count=1，正文写到 v11），扫正文会得到错误的 11。
     只认标签时，79/79 棵的 tagMax 都等于台账的 iteration_count（已逐棵核对）。 */
  const list=Array.isArray(w.iterations)?w.iterations:[];
  let max=0;
  for(let i=0;i<list.length;i++){
    const m=/^\[([^\]]+)\]/.exec(String(list[i]||''));
    if(!m)continue;
    const v=/\bv(\d+)\b/.exec(m[1]);
    if(!v)continue;
    const n=parseInt(v[1],10);
    if(n>max)max=n;
  }
  return max>0?'v'+max+'.0':cur;
}
/* 迭代记录。
   ⚠️ 2026-12-13：台账的 w.iterations（74/79 有，206 条）比旧树的 w.versions（3 棵）完整，
   冲突时用台账的。每条形如 `[v1 2026-12-05 22:42] 提交版本更新`。 */
function iterationEntries(w){
  const list=Array.isArray(w.iterations)?w.iterations:[];
  return list.map(function(line){
    const m=/^\[([^\]]+)\]\s*([\s\S]*)$/.exec(String(line||''));
    return m?{tag:m[1].trim(),note:(m[2]||'').trim()}:{tag:'',note:String(line||'').trim()};
  }).filter(function(x){return x.tag||x.note});
}
function iterationHTML(w){
  const list=iterationEntries(w);
  if(!list.length)return '';
  const rows=list.map(function(v){
    return '<div class="verItem"><span class="verDot"></span><div class="verBody">'
      +(v.tag?'<b>'+esc(v.tag)+'</b>':'')
      +(v.note?'<span class="verNote">'+esc(v.note.length>160?v.note.slice(0,160)+'…':v.note)+'</span>':'')
      +'</div></div>';
  }).join('');
  return '<section class="sec verSec"><h4 class="secTitle">迭代记录<small>'+list.length+' 条</small></h4>'
    +'<div class="verList">'+rows+'</div></section>';
}
/* Demo 截图（台账给的 1-5 张作品内页截图）。
   ⚠️ 必须 loading="lazy" —— 文档明确要求「绝不要开页预加载」。 */
function shotsHTML(w){
  const shots=Array.isArray(w.shots)?w.shots:[];
  if(!shots.length)return '';
  const imgs=shots.map(function(src,i){
    return '<img class="shotImg" loading="lazy" decoding="async" src="'+esc(src)+'" alt="作品截图 '+(i+1)+'" data-act="shotView" data-src="'+esc(src)+'" data-i="'+i+'">';
  }).join('');
  return '<section class="sec"><h4 class="secTitle">作品截图<small>'+shots.length+' 张</small></h4>'
    +'<div class="shotRow">'+imgs+'</div>'
    +'<p class="ghint" style="margin-top:6px">点开看大图 · 左右箭头 / 键盘 ←→ / 手指滑动切换</p></section>';
}
/* 小程序码（3/79 有） */
function qrHTML(w){
  if(!w.qr)return '';
  return '<section class="sec"><h4 class="secTitle">小程序码</h4>'
    +'<div class="qrRow"><img class="qrImg" loading="lazy" decoding="async" src="'+esc(w.qr)+'" alt="小程序码"></div>'
    +'<p class="ghint" style="margin-top:6px">微信扫码打开小程序</p></section>';
}
function versionHTML(w){
  const list=versionEntries(w);
  if(!list.length)return '';
  const rows=list.map(function(v){
    return '<div class="verItem'+(v.cur?' cur':'')+'"><span class="verDot"></span><div class="verBody"><b>'+esc(v.version)+(v.cur?'<em>当前</em>':'')+'</b>'
      +(v.note?'<span class="verNote">'+esc(v.note)+'</span>':'')
      +(v.at?'<span class="verDate">'+fbTime(v.at)+' 更新</span>':'')+'</div></div>';
  }).join('');
  return '<section class="sec verSec"><h4 class="secTitle">迭代版本<small>'+list.length+' 版</small></h4>'
    +'<div class="verList">'+rows+'</div>'
    +((!w.isCloud||w.isMine)?'<button class="verAdd" data-act="verNew">＋ 上传新版本</button>':'')
    +'<p class="verHint">新版本会保留更新说明，展位的浇水和点赞不会清零。</p></section>';
}
async function sendFeedback(){
  const id=curT;
  if(!id)return;
  const t=($('fbText').value||'').trim();
  if(!t)return toast('先写一句反馈吧');
  const n=($('fbName').value||'').trim()||'匿名观众';
  const item={id:'f'+Date.now().toString(36)+Math.random().toString(36).slice(2,7),n:n,t:t.slice(0,120),tk:myToken,at:Date.now(),st:'',rp:'',rt:0,ed:0,del:false};
  const list=FEEDBACK[id]||(FEEDBACK[id]=[]);
  list.unshift(item);
  if(list.length>200)list.length=200;
  saveFeedback();
  const w=WORKS.find(function(x){return x.id===id});
  rerenderFb(w);
  $('fbText').value='';
  const ok=await fbSync('feedback',w,{v:2,id:item.id,n:n,t:item.t,tk:item.tk,at:item.at});
  toast(ok?'反馈已记录，感谢你的建议':'反馈已记在本机，联网后自动同步');
}

function avatarArt(name,i){
  const h1=112+(i*31)%90;
  const h2=(h1+42)%360;
  const s='<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160">'
   +'<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">'
   +'<stop offset="0" stop-color="hsl('+h1+',42%,78%)"/>'
   +'<stop offset="1" stop-color="hsl('+h2+',40%,52%)"/></linearGradient></defs>'
   +'<rect width="160" height="160" fill="url(#g)"/>'
   +'<circle cx="130" cy="26" r="38" fill="#ffffff" opacity="0.18"/>'
   +'<circle cx="26" cy="138" r="30" fill="#ffffff" opacity="0.12"/>'
   +'<text x="80" y="104" text-anchor="middle" font-family="Georgia,serif" font-size="70" fill="#ffffff" opacity="0.94">'+name.charAt(0)+'</text>'
   +'</svg>';
  return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(s);
}

function posterArt(w){
  const i=w.idx||0;
  const gold=/卓越/.test(w.award);
  const blue=/优秀/.test(w.award);
  const h1=gold?38:(blue?206:136);
  const h2=gold?16:(blue?226:158);
  const s='<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">'
   +'<defs>'
   +'<linearGradient id="b" x1="0" y1="0" x2="1" y2="1">'
   +'<stop offset="0" stop-color="hsl('+h1+',40%,74%)"/>'
   +'<stop offset="0.52" stop-color="hsl('+((h1+18)%360)+',42%,52%)"/>'
   +'<stop offset="1" stop-color="hsl('+h2+',44%,32%)"/></linearGradient>'
   +'<radialGradient id="l" cx="0.72" cy="0.24" r="0.7">'
   +'<stop offset="0" stop-color="#ffffff" stop-opacity="0.55"/>'
   +'<stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>'
   +'</defs>'
   +'<rect width="960" height="540" fill="url(#b)"/>'
   +'<rect width="960" height="540" fill="url(#l)"/>'
   +'<g fill="none" stroke="#ffffff" stroke-width="2" opacity="0.15">'
   +'<circle cx="810" cy="80" r="110"/><circle cx="810" cy="80" r="172"/><circle cx="810" cy="80" r="236"/>'
   +'</g>'
   +'<g fill="#ffffff" opacity="0.16">'
   +'<circle cx="110" cy="452" r="74"/><circle cx="196" cy="486" r="48"/><circle cx="52" cy="492" r="38"/>'
   +'</g>'
   +'<g fill="#f6fbe9" opacity="0.5">'
   +'<path d="M756 356c38-62 118-74 152-46-18 62-94 100-152 46z"/>'
   +'<path d="M748 398c-52-40-126-28-148 8 36 44 112 52 148-8z" opacity="0.75"/>'
   +'</g>'
   +'<text x="54" y="74" font-family="Georgia,serif" font-size="17" letter-spacing="6" fill="#ffffff" opacity="0.72">SKILL AWARDS · COHORT IV</text>'
   +'<text x="902" y="506" text-anchor="end" font-family="Georgia,serif" font-size="168" fill="#ffffff" opacity="0.14">'+esc(String(w.group||'').replace(' 小组',''))+'</text>'
   +'</svg>';
  return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(s);
}

/* 「作品网页」预览框的内容（写进 iframe.srcdoc）。
   ⚠️ 2026-12-13：这是 openSheet 之外的另一条注入路径 ——
   w.name / w.group / w.award / w.desc / w.tagline / w.tags[] / 成员姓名
   全是用户可控（编辑功能开放后），原来裸拼进 srcdoc。
   iframe 有 sandbox="allow-scripts allow-same-origin"，脚本能跑，所以必须转义。 */
function webPage(w){
  const mem=(w.members||[]).map(function(m,j){
    return '<span class="'+(m.leader?'lead':'')+'">'+(m.leader?esc(m.role)+' · ':'')+esc(memberName(w,j))+'</span>';
  }).join('');
  const tags=(w.tags||[]).map(function(t){return '<span>'+esc(t)+'</span>'}).join('');
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>'
   +'*{box-sizing:border-box}body{margin:0;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#f6f9f2;color:#20302a}'
   +'header{display:flex;align-items:center;justify-content:space-between;padding:9px 16px;background:#fff;border-bottom:1px solid #e8efe2}'
   +'.lg{display:flex;align-items:center;gap:6px;font-weight:600;font-size:12px}'
   +'.lg i{width:15px;height:15px;border-radius:5px;background:linear-gradient(135deg,#6db577,#2f7d4f);display:block}'
   +'nav{display:flex;gap:10px;font-size:9px;color:#7e9384}'
   +'.hero{padding:16px 16px 14px;background:linear-gradient(135deg,#eaf5e2,#d5ebc8 60%,#c6e1b7)}'
   +'.tag{display:inline-block;font-size:9px;color:#2f7d4f;background:rgba(255,255,255,.72);padding:2px 8px;border-radius:999px}'
   +'h1{margin:6px 0 3px;font:600 21px/1.2 Georgia,"Songti SC",serif;letter-spacing:1px}'
   +'.lead{margin:0;font-size:9.5px;line-height:1.55;color:#4f6a59}'
   +'.cards{display:grid;grid-template-columns:1.6fr 1fr;gap:8px;padding:10px 16px}'
   +'.card{background:#fff;border:1px solid #e6eee0;border-radius:10px;padding:10px}'
   +'.card b{font-size:10px;color:#33503f}'
   +'.desc{margin:5px 0 0;font-size:9px;line-height:1.6;color:#5c7465}'
   +'.tags{display:flex;gap:4px;flex-wrap:wrap;margin-top:6px}'
   +'.tags span{font-size:8px;color:#5c7465;background:#f6faf2;border:1px solid #e2ecdb;border-radius:999px;padding:2px 6px}'
   +'.mem{display:flex;gap:6px;padding:0 16px 14px;flex-wrap:wrap}'
   +'.mem span{font-size:8px;background:#fff;border:1px solid #e6eee0;border-radius:999px;padding:2px 7px;color:#5c7465}'
   +'.mem span.lead{background:#FFF4D6;border-color:#E8D5A6;color:#8A6118;font-weight:700}'
   +'</style></head><body>'
   +'<header><div class="lg"><i></i>'+esc(w.name)+' · 作品主页</div><nav><span>作品介绍</span><span>团队</span><span>联系</span></nav></header>'
   +'<div class="hero" id="demo"><span class="tag">'+esc(w.group)+' · '+esc(w.award)+'</span><h1>'+esc(w.name)+'</h1><p class="lead">'+esc(w.desc)+'</p></div>'
   +'<div class="cards" id="try"><div class="card"><b>所属单元</b><p class="desc">'+esc(w.tagline)+'</p><b style="display:block;margin-top:8px">交付要点</b><p class="desc">可执行 · 可验收 · 可交接，关键判断保留给人。</p></div>'
   +'<div class="card"><b>能力标签</b><div class="tags">'+tags+'</div></div></div>'
   +'<div class="mem">'+mem+'</div></body></html>';
}

const $=function(id){return document.getElementById(id)};
let vw=innerWidth,vh=innerHeight;

/* ---------------- three.js 场景 ---------------- */
const stage=$('stage');
let renderer;
try{
  renderer=new THREE.WebGLRenderer({antialias:true,alpha:true,powerPreference:'high-performance'});
}catch(err){
  $('loadTxt').textContent='当前浏览器不支持 WebGL，无法加载 3D 展厅';
}
if(!renderer){
  $('loadTxt').textContent='当前浏览器不支持 WebGL，无法加载 3D 展厅';
  try{trackLoadFail('webgl_unavailable')}catch(e){}
  throw new Error('WebGL unavailable');
}
renderer.setPixelRatio(Math.min(devicePixelRatio||1,2));
renderer.setSize(vw,vh);
renderer.shadowMap.enabled=true;
renderer.shadowMap.type=THREE.PCFSoftShadowMap;
/* 阴影贴图不每帧重算：只有场景几何变化时才更新（见 tick 里的 shadowDirty） */
renderer.shadowMap.autoUpdate=false;
renderer.shadowMap.needsUpdate=true;
renderer.toneMapping=THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure=1.06;
renderer.outputColorSpace=THREE.SRGBColorSpace;
stage.appendChild(renderer.domElement);

const scene=new THREE.Scene();
/* 雾：起点 34、终点 96。
   ⚠️ 2026-12-12：间距放宽后 79 棵需要相机 dist 31.9，原来雾从 24 起，
   全景时整片林子都在雾里。推到 34（比 31.9 远一点），全景清晰。
   clampCam 的 maxD 跟着 FOG_NEAR 走，两处必须一致。 */
/* ══════════════════════════════════════════════════════════════
   夜景冷色调（2026-12-13）
   颁奖礼是 12/13 20:00，晚上。原来的白天暖绿配色在晚上看很假。
   参考 SahilK-027/Elemental-Serenity（282★，MIT）的 winter.night 配色思路：
   天光压暗偏蓝、主光转冷白、地面转深青绿 —— 但保留树的饱和度，别把树染灰。
   ⚠️ 牌面是 MeshBasicMaterial（不受光照影响），夜景下依然清晰可读。
   ══════════════════════════════════════════════════════════════ */
const NIGHT={
  /* 天空：深蓝但不到黑 —— 晚上 20:00 的观感，地平线留一点余晖 */
  skyTop:'#16294a', skyMid:'#24426a', skyLow:'#3a5f85',
  fog:0x2f4d6b,
  /* ⚠️ 2026-12-13 05:50 调亮：第一版（hemi 0.62 / sun 1.55）树被压成黑块。
     夜景要「暗但看得清」—— 树本身有饱和度，不是剪影。 */
  hemiSky:0xb8d4f5, hemiGround:0x3d6b52, hemiInt:1.25,
  sunColor:0xdfeaff, sunInt:2.1,
  fillColor:0x9fc0ee, fillInt:0.9,
  ground:0x4a7a62, groundDark:'rgba(24,52,40,.3)', groundLight:'rgba(110,170,140,.18)',
  farTree:0x2f5a48
};
/* ⚠️ 2026-12-13 06:10：FOG_NEAR 从 34 推到 48 ——
   间距放宽到 3.4 后最外圈半径 17.9，全景需要 dist 约 43，
   雾起点必须大于它，否则全景整屏泡在雾里。
   FOG_FAR 96 → 130（雾的过渡段保持原来的比例）。 */
const FOG_NEAR=48,FOG_FAR=130;
scene.fog=new THREE.Fog(NIGHT.fog,FOG_NEAR,FOG_FAR);
(function makeSky(){
  const c=document.createElement('canvas');c.width=32;c.height=512;
  const g=c.getContext('2d');
  const grd=g.createLinearGradient(0,0,0,512);
  grd.addColorStop(0,NIGHT.skyTop);
  grd.addColorStop(0.5,NIGHT.skyMid);
  grd.addColorStop(1,NIGHT.skyLow);
  g.fillStyle=grd;g.fillRect(0,0,32,512);
  /* 星星：夜空的点缀，只画在上半部分，远处会被雾吃掉 */
  for(let i=0;i<90;i++){
    const y=Math.random()*300;
    const a=0.25+Math.random()*0.55;
    g.fillStyle='rgba(255,255,255,'+a.toFixed(2)+')';
    g.fillRect(Math.random()*32,y,1,1);
  }
  const tex=new THREE.CanvasTexture(c);
  tex.colorSpace=THREE.SRGBColorSpace;
  scene.background=tex;
})();

const camera=new THREE.PerspectiveCamera(42,vw/vh,0.1,220);
/* 俯角系数：全景偏正面（约45°），靠 z 方向拉开的空隙让后排树透出来；单树近景恢复低角度保留立体感
   tilt 再低水杉会挡住身后第一圈；再高就变成俯视平面、看不到树的正面 */
const TILT_WIDE=1.0, TILT_NEAR=0.58;
const cam={tx:0,ty:2.4,dist:16,tz:0,tilt:TILT_WIDE};
/* 展位数量可变：根据全部作品位置自动取景，避免小组多于 16 个时看不到后排 */
const isPhone=function(){return innerWidth<=760};
function panoramaTarget(){
  const t={tx:0,ty:3.4,dist:20,tz:0,tilt:TILT_WIDE};
  /* 中心水杉（高约 7.4）始终纳入取景 */
  let minX=-3,maxX=3,minZ=-3,maxZ=3;
  WORKS.forEach(function(w){
    if(!w.isMine&&!w.isCloud)return;
    if(!isFinite(w.wx)||!isFinite(w.wz))return;
    minX=Math.min(minX,w.wx-1);maxX=Math.max(maxX,w.wx+1);
    minZ=Math.min(minZ,w.wz-1);maxZ=Math.max(maxZ,w.wz+1);
  });
  const spanX=Math.max(6,maxX-minX),spanZ=Math.max(6,maxZ-minZ);
  const phone=isPhone();
  const aspect=Math.max(0.42,vw/vh);
  const vfov=(phone?60:46)*Math.PI/180;
  const hfov=2*Math.atan(Math.tan(vfov/2)*aspect);
  const needX=(spanX*0.5+1.2)/Math.tan(hfov/2);
  const needZ=(spanZ*0.78+2.2)/Math.tan(vfov/2);
  /* needX/needZ 是沿视线的距离需求；俯角变陡后，水平距离要除以 sqrt(1+tilt²)，
     否则相机被抬得太高、树显得又远又小 */
  const viewDist=Math.max(needX,needZ);
  t.tx=(minX+maxX)/2;
  t.ty=phone?4.4:3.4;
  /* ⚠️ 2026-12-13 06:10：上限从 40/52 放宽到 50/60 ——
     间距 3.4 后最外半径 17.9，全景需要 dist 约 43，原来的 40 装不下。 */
  t.dist=Math.max(9,Math.min(phone?60:50,viewDist/Math.sqrt(1+TILT_WIDE*TILT_WIDE)));
  return t;
}
function fitCameraToWorks(){
  camera.fov=isPhone()?60:46;
  camera.updateProjectionMatrix();
  const t=panoramaTarget();
  cam.tx=t.tx;cam.ty=t.ty;cam.dist=t.dist;cam.tz=0;cam.tilt=t.tilt;
  applyCamera();
}

const hemi=new THREE.HemisphereLight(NIGHT.hemiSky,NIGHT.hemiGround,NIGHT.hemiInt);
scene.add(hemi);

const sun=new THREE.DirectionalLight(NIGHT.sunColor,NIGHT.sunInt);
sun.position.set(9,17,9);
sun.castShadow=true;
sun.shadow.mapSize.set(2048,2048);
sun.shadow.camera.left=-16;sun.shadow.camera.right=16;
sun.shadow.camera.top=16;sun.shadow.camera.bottom=-16;
sun.shadow.camera.near=1;sun.shadow.camera.far=70;
sun.shadow.bias=-0.0009;
sun.shadow.normalBias=0.02;
scene.add(sun);
scene.add(sun.target);

const fill=new THREE.DirectionalLight(NIGHT.fillColor,NIGHT.fillInt);
fill.position.set(-11,7,-7);
scene.add(fill);

/* ══════════════════════════════════════════════════════════════
   小岛地形（2026-12-13）
   地面从「512px 贴图 repeat 9 次」改成 shader 噪声混色：贴图平铺能看出一个个
   小方块；按世界坐标算 value noise 天然无缝。材质仍是 MeshStandardMaterial
   + onBeforeCompile（光照 / 阴影 / 雾全部保留）。做法参考 cgr-ai/terrain_world_fable。

   ⚠️ 高度场：r<26 是展区，79 棵树 / 树牌 / 热区全部站在 y=0 —— 这一圈必须绝对平整。
   ══════════════════════════════════════════════════════════════ */
const ISLAND_R0=26, ISLAND_R1=52, ISLAND_DEPTH=-3, WATER_Y=-1.2;
function islandHash(ix,iz){const h=Math.sin(ix*127.1+iz*311.7)*43758.5453;return h-Math.floor(h)}
function islandNoise(x,z){
  const ix=Math.floor(x),iz=Math.floor(z);
  let fx=x-ix,fz=z-iz;fx=fx*fx*(3-2*fx);fz=fz*fz*(3-2*fz);
  const a=islandHash(ix,iz),b=islandHash(ix+1,iz),c=islandHash(ix,iz+1),d=islandHash(ix+1,iz+1);
  return (a+(b-a)*fx)*(1-fz)+(c+(d-c)*fx)*fz;          /* 0..1 */
}
function islandFbm(x,z){                                /* -1..1 */
  let s=0,amp=0.5,f=0.22;
  for(let i=0;i<3;i++){s+=(islandNoise(x*f+11.3,z*f+5.7)*2-1)*amp;amp*=0.5;f*=2.1}
  return s/0.875;
}
/* 地形高度：远景林带 / 灌木 / 石头都靠它落位，必须和网格用同一个函数 */
function groundH(x,z){
  const r=Math.hypot(x,z);
  if(r<=ISLAND_R0)return 0;                            /* 展区：平整，h 恒等于 0 */
  let t=(r-ISLAND_R0)/(ISLAND_R1-ISLAND_R0);
  t=t<1?t*t*(3-2*t):1;                                 /* 26..52 平滑下降到水下 */
  const fade=Math.min(1,(r-ISLAND_R0)/5);              /* 噪声只在坡上出现，展区边缘不起皱 */
  return ISLAND_DEPTH*t+islandFbm(x,z)*0.15*fade*fade;
}
const GLSL_VNOISE=`
float tHash21(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float tVnoise(vec2 p){
  vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  float a=tHash21(i), b=tHash21(i+vec2(1.0,0.0)), c=tHash21(i+vec2(0.0,1.0)), d=tHash21(i+vec2(1.0,1.0));
  return mix(mix(a,b,f.x), mix(c,d,f.x), f.y);
}`;
const terrainU={
  uGrassA:{value:new THREE.Color('#2f5a48')},
  uGrassB:{value:new THREE.Color('#4f8068')},
  uSandC:{value:new THREE.Color('#6b7f8a')},           /* 夜色沙滩，不是白天的黄 */
  uRockC:{value:new THREE.Color('#4a5560')}
};
const terrainMat=new THREE.MeshStandardMaterial({roughness:0.94,metalness:0});
terrainMat.onBeforeCompile=function(sh){
  Object.assign(sh.uniforms,terrainU);
  sh.vertexShader=sh.vertexShader
    .replace('#include <common>','#include <common>\nvarying vec3 vWPos;')
    .replace('#include <begin_vertex>','#include <begin_vertex>\nvWPos=(modelMatrix*vec4(transformed,1.0)).xyz;');
  sh.fragmentShader=sh.fragmentShader
    .replace('#include <common>','#include <common>\nuniform vec3 uGrassA,uGrassB,uSandC,uRockC;\nvarying vec3 vWPos;\n'+GLSL_VNOISE)
    .replace('#include <color_fragment>',`#include <color_fragment>
    {
      float tr=length(vWPos.xz);
      float th=vWPos.y;
      float n1=tVnoise(vWPos.xz*0.14);
      float n2=tVnoise(vWPos.xz*0.45);
      float n3=tVnoise(vWPos.xz*0.8);
      /* 沙滩：水线附近 + 水下（注意别写反 smoothstep 的两个边界） */
      float sandW=1.0-smoothstep(-1.12,-0.42,th+(n2-0.5)*0.2);
      /* 坡上零星岩块 */
      float rockW=smoothstep(0.58,0.76,tVnoise(vWPos.xz*0.21+7.3))*smoothstep(26.5,33.0,tr)*(1.0-sandW);
      float grassW=max(0.0,1.0-sandW-rockW);
      vec3 gc=mix(uGrassA,uGrassB,clamp(n1*0.8+n3*0.35,0.0,1.0));
      vec3 rc=uRockC*(0.82+0.4*n2);
      vec3 sc=uSandC*(0.94+0.1*n3);
      vec3 col=sandW*sc+grassW*gc+rockW*rc;
      /* 霜点：高频噪声 + step，格内抖动一下免得看出网格 */
      vec2 fc=vWPos.xz*2.4, fi=floor(fc), ff=fract(fc)-0.5;
      float fh=tHash21(fi);
      vec2 fo=(vec2(tHash21(fi+3.1),tHash21(fi+9.7))-0.5)*0.5;
      float frost=step(0.93,fh)*smoothstep(0.36,0.10,length(ff-fo))*(0.3+0.7*fract(fh*57.3));
      col+=vec3(0.16,0.22,0.30)*frost*(1.0-0.7*sandW);
      diffuseColor.rgb=col;
    }`);
};
const groundGeo=new THREE.PlaneGeometry(180,180,120,120);
groundGeo.rotateX(-Math.PI/2);                         /* 旋转烘进几何：之后 position.y 就是世界高度 */
{
  const p=groundGeo.attributes.position;
  for(let i=0;i<p.count;i++)p.setY(i,groundH(p.getX(i),p.getZ(i)));
  p.needsUpdate=true;
  groundGeo.computeVertexNormals();
  groundGeo.computeBoundingSphere();
}
const ground=new THREE.Mesh(groundGeo,terrainMat);
ground.receiveShadow=true;
scene.add(ground);

/* 远景林带 */
(function backgroundForest(){
  const n=64;
  const crownGeo=new THREE.IcosahedronGeometry(1,1);
  const crownMat=new THREE.MeshStandardMaterial({color:NIGHT.farTree,roughness:1,flatShading:true});
  const trunkGeo=new THREE.CylinderGeometry(0.14,0.22,1,5);
  const trunkMat=new THREE.MeshStandardMaterial({color:0x6d5741,roughness:1});
  const crowns=new THREE.InstancedMesh(crownGeo,crownMat,n);
  const trunks=new THREE.InstancedMesh(trunkGeo,trunkMat,n);
  const m=new THREE.Matrix4();
  const q=new THREE.Quaternion();
  const p=new THREE.Vector3();
  const s=new THREE.Vector3();
  for(let i=0;i<n;i++){
    let a,r;
    do{
      a=Math.random()*Math.PI*2;
      r=30+Math.random()*16;                // 30..46：站在缓坡上（原 36..58 落在水面以下看不见）
    }while(Math.sin(a)*r>-10);
    const x=Math.cos(a)*r,z=Math.sin(a)*r;
    const gy=groundH(x,z);                  // 跟着地形高度落位
    const h=1.4+Math.random()*1.8;
    const wd=0.45+Math.random()*0.55;
    p.set(x,gy+h,z);
    s.set(wd,wd*1.15,wd);
    m.compose(p,q,s);
    crowns.setMatrixAt(i,m);
    p.set(x,gy+h*0.3,z);
    s.set(1,h*0.62,1);
    m.compose(p,q,s);
    trunks.setMatrixAt(i,m);
  }
  crowns.instanceMatrix.needsUpdate=true;
  trunks.instanceMatrix.needsUpdate=true;
  crowns.castShadow=false;crowns.receiveShadow=false;
  trunks.castShadow=false;trunks.receiveShadow=false;
  scene.add(crowns);scene.add(trunks);
})();

/* 少量外围灌木：只放在展区外圈，避开作品树群，不遮挡树 */
(function bushes(){
  const n=22;
  const geo=new THREE.IcosahedronGeometry(1,1);
  const mat=new THREE.MeshStandardMaterial({color:0x6f9a60,roughness:1,flatShading:true});
  const inst=new THREE.InstancedMesh(geo,mat,n);
  const m=new THREE.Matrix4();
  const q=new THREE.Quaternion();
  const p=new THREE.Vector3();
  const s=new THREE.Vector3();
  for(let i=0;i<n;i++){
    const a=Math.random()*Math.PI*2;
    const r=20+Math.random()*5;         // 20..25：最外圈作品树（17.9）之外、展区边缘（26）之内
    const x=Math.cos(a)*r,z=Math.sin(a)*r;
    const wd=0.22+Math.random()*0.3;
    p.set(x,wd*0.55,z);
    s.set(wd,wd*0.7,wd);
    q.setFromAxisAngle(new THREE.Vector3(0,1,0),Math.random()*Math.PI*2);
    m.compose(p,q,s);
    inst.setMatrixAt(i,m);
  }
  inst.instanceMatrix.needsUpdate=true;
  inst.castShadow=false;
  inst.receiveShadow=true;
  scene.add(inst);
})();

/* ── 水面：半透明平面躺在 y=-1.2，岸线由地形自然切出来 ──
   波动用 vertex shader 里的正弦叠加（不依赖阴影贴图，也不占 CPU）。
   ⚠️ 水面只在 tick 的 animating 期间才看得到变化 —— 静止 1.2s 后场景冻结重绘，
   这时波纹停在最后一帧上，不影响画面正确性。 */
const waterU={uTime:{value:0}};
/* ⚠️ 变量名不能叫 water —— 模块里已经有 function water()（浇水动作），会撞名报
   SyntaxError: Identifier 'water' has already been declared。 */
const waterMesh=new THREE.Mesh(
  new THREE.PlaneGeometry(260,260,60,60).rotateX(-Math.PI/2),
  new THREE.MeshStandardMaterial({color:0x2c5d86,roughness:0.16,metalness:0.55,transparent:true,opacity:0.72,depthWrite:false})
);
waterMesh.position.y=WATER_Y;
waterMesh.receiveShadow=false;
waterMesh.onBeforeRender=function(){waterU.uTime.value=clock.getElapsedTime()};
waterMesh.material.onBeforeCompile=function(sh){
  Object.assign(sh.uniforms,waterU);
  sh.vertexShader=sh.vertexShader
    .replace('#include <common>','#include <common>\nuniform float uTime;\nvarying vec3 vWPos;')
    .replace('#include <begin_vertex>',`#include <begin_vertex>
      {
        vec4 wp=(modelMatrix*vec4(transformed,1.0));
        transformed.y+=sin(wp.x*0.16+uTime*0.9)*0.045+sin(wp.z*0.21-uTime*0.7)*0.04+sin((wp.x+wp.z)*0.07+uTime*0.5)*0.05;
        vWPos=(modelMatrix*vec4(transformed,1.0)).xyz;
      }`);
  sh.fragmentShader=sh.fragmentShader
    .replace('#include <common>','#include <common>\nuniform float uTime;\nvarying vec3 vWPos;\n'+GLSL_VNOISE)
    .replace('#include <color_fragment>',`#include <color_fragment>
    {
      float wn=tVnoise(vWPos.xz*0.5+vec2(uTime*0.25,-uTime*0.18));
      float glint=smoothstep(0.80,0.97,tVnoise(vWPos.xz*1.9+vec2(uTime*0.5,uTime*0.3)));
      diffuseColor.rgb=mix(diffuseColor.rgb,vec3(0.55,0.74,0.92),(wn-0.5)*0.35)+vec3(0.30,0.40,0.52)*glint;
    }`);
};
waterMesh.renderOrder=1;
scene.add(waterMesh);

/* ── 石头：30~40 块低多边形石头，撒在展区里树与树之间的空地上 ──
   位置用 petalSlot(i) 推出来（和树同一套布局函数，但只读不改），
   离最近一棵树 > 1.2，且离其他石头 > 0.9 —— 树牌不会被埋。
   ⚠️ 展区 r<26 是平的，所以石头 y=0。 */
(function rocks(){
  const N=36;
  /* 候选点：圈与圈之间（r 取两圈的中线）+ 角度随机 */
  const treePts=[];
  for(let i=0;i<79;i++){                          /* 79 = 5 圈（8/14/21/27/9），和 applyRanking 同一套位置 */
    const s=petalSlot(i);
    treePts.push([s.wx,s.wz]);
    /* 树牌也占位：牌在树旁 0.86/0.36，石头不能把牌埋掉（位置公式同 applyRanking） */
    treePts.push([s.wx+(Math.cos(s.angle)>=0?0.86:-0.86),s.wz+0.36]);
  }
  const farFromTrees=function(x,z){
    for(let i=0;i<treePts.length;i++){
      const dx=x-treePts[i][0],dz=z-treePts[i][1];
      if(dx*dx+dz*dz<1.2*1.2)return false;
    }
    return true;
  };
  const placed=[];
  const geo=new THREE.IcosahedronGeometry(1,0);       /* detail 0 = 20 面，够「石头」 */
  const m=new THREE.Matrix4();
  const q=new THREE.Quaternion();
  const e=new THREE.Euler();
  const p=new THREE.Vector3();
  const s=new THREE.Vector3();
  const inst=new THREE.InstancedMesh(geo,new THREE.MeshStandardMaterial({color:0xffffff,roughness:0.95,metalness:0,flatShading:true}),N);
  const col=new THREE.Color();
  let n=0,guard=0;
  while(n<N&&guard++<4000){
    const r=5+Math.random()*19;                       // r = 5..24
    const a=Math.random()*Math.PI*2;
    const x=Math.cos(a)*r,z=Math.sin(a)*r*0.92;
    if(!farFromTrees(x,z))continue;
    let ok=true;
    for(let i=0;i<placed.length;i++){
      const dx=x-placed[i][0],dz=z-placed[i][1];
      if(dx*dx+dz*dz<0.9*0.9){ok=false;break}
    }
    if(!ok)continue;
    placed.push([x,z]);
    /* 大小：多数小、少数大；压扁一点更像卧在地上的石头 */
    const big=Math.random()<0.22;
    const wd=big?0.5+Math.random()*0.32:0.2+Math.random()*0.26;
    const hy=wd*(0.5+Math.random()*0.3);
    p.set(x,hy*0.42,z);                               // 埋进地里一点，不悬空
    e.set((Math.random()-0.5)*0.5,(Math.random()-0.5)*0.7,(Math.random()-0.5)*0.5);
    q.setFromEuler(e);
    s.set(wd*(0.85+Math.random()*0.4),hy,wd*(0.85+Math.random()*0.4));
    m.compose(p,q,s);
    inst.setMatrixAt(n,m);
    /* 冷灰 #5a6875 附近，随机明暗。setRGB 默认按线性空间解释，
       所以要先转成线性 —— 否则 setColorAt 写进去的 sRGB 数值会被当成线性值再转一次，
       石头会明显发白。 */
    const lum=0.72+Math.random()*0.5;
    col.setHex(0x5a6875).convertSRGBToLinear();
    col.multiplyScalar(lum);
    inst.setColorAt(n,col);
    n++;
  }
  inst.count=n;
  inst.instanceMatrix.needsUpdate=true;
  if(inst.instanceColor)inst.instanceColor.needsUpdate=true;
  inst.castShadow=true;
  inst.receiveShadow=true;
  inst.computeBoundingSphere();
  scene.add(inst);
})();

/* ══════════════════════════════════════════════════════════════
   飘雪（2026-12-13）
   移植自 SahilK-027/Elemental-Serenity（282★，MIT）的 SnowSystem，
   按我们的场景尺寸调整：粒子数 600 → 900，下落范围覆盖整个展区。

   做法：THREE.Points + BufferGeometry，雪花形状用 canvas 径向渐变，
   AdditiveBlending + depthWrite:false。落到 y<-2 重生到顶部。
   ⚠️ CPU 更新位置（900 个粒子每帧算一次），中低端机也能跑。
   ⚠️ 雪一直在动 → tick() 里只要 SNOW.on 就强制重绘（见 tick 的注释）。
   ══════════════════════════════════════════════════════════════ */
const SNOW=(function(){
  const COUNT=900;
  const BOUNDS={yMin:-2,yMax:26,xRange:60,zRange:60};
  const geo=new THREE.BufferGeometry();
  const pos=new Float32Array(COUNT*3);
  const col=new Float32Array(COUNT*3);
  geo.setAttribute('position',new THREE.BufferAttribute(pos,3));
  geo.setAttribute('color',new THREE.BufferAttribute(col,3));

  /* 雪花贴图：径向渐变，中心亮边缘透明 */
  const cv=document.createElement('canvas');cv.width=cv.height=16;
  const g2=cv.getContext('2d');
  const grd=g2.createRadialGradient(8,8,0,8,8,8);
  grd.addColorStop(0,'rgba(255,255,255,1)');
  grd.addColorStop(0.45,'rgba(235,244,255,0.75)');
  grd.addColorStop(1,'rgba(255,255,255,0)');
  g2.fillStyle=grd;g2.fillRect(0,0,16,16);
  const tex=new THREE.CanvasTexture(cv);
  tex.colorSpace=THREE.SRGBColorSpace;

  const mat=new THREE.PointsMaterial({
    map:tex, size:0.16, sizeAttenuation:true,
    vertexColors:true, transparent:true, opacity:0.85,
    blending:THREE.AdditiveBlending, depthWrite:false, toneMapped:false
  });
  const points=new THREE.Points(geo,mat);
  points.frustumCulled=false;   /* 粒子位置每帧变，包围盒不可靠 */
  points.renderOrder=10;
  scene.add(points);

  const ps=[];
  for(let i=0;i<COUNT;i++){
    const p={
      x:(Math.random()-0.5)*BOUNDS.xRange,
      y:BOUNDS.yMin+Math.random()*(BOUNDS.yMax-BOUNDS.yMin),
      z:(Math.random()-0.5)*BOUNDS.zRange,
      vx:(Math.random()-0.5)*0.35,
      vy:-(0.9+Math.random()*1.3),
      vz:(Math.random()-0.5)*0.35,
      ph:Math.random()*Math.PI*2,
      br:0.75+Math.random()*0.25
    };
    ps.push(p);
    const b=p.br;
    col[i*3]=b*0.92;col[i*3+1]=b*0.96;col[i*3+2]=b;
  }
  geo.attributes.color.needsUpdate=true;

  function respawn(p){
    p.x=(Math.random()-0.5)*BOUNDS.xRange;
    p.y=BOUNDS.yMax+Math.random()*4;
    p.z=(Math.random()-0.5)*BOUNDS.zRange;
  }
  function update(dt,elapsed){
    const cap=Math.min(dt,0.05);
    for(let i=0;i<COUNT;i++){
      const p=ps[i];
      p.x+=p.vx*cap;p.y+=p.vy*cap;p.z+=p.vz*cap;
      /* 飘摆：横向正弦 + 上下轻微起伏 */
      p.x+=Math.sin(elapsed*0.8+p.ph)*0.28*cap;
      p.z+=Math.cos(elapsed*0.6+p.ph)*0.28*cap;
      if(p.y<BOUNDS.yMin)respawn(p);
      const i3=i*3;
      pos[i3]=p.x;pos[i3+1]=p.y;pos[i3+2]=p.z;
    }
    geo.attributes.position.needsUpdate=true;
  }
  /* 初始摆一遍，避免第一帧全堆在顶上 */
  update(0.016,0);
  return {on:true, update:update, points:points, setOn:function(v){this.on=!!v;points.visible=!!v}};
})();

/* 萤火虫 */
const flyCount=54;
const flyPos=new Float32Array(flyCount*3);
for(let i=0;i<flyCount;i++){
  flyPos[i*3]=(Math.random()-0.5)*22;
  flyPos[i*3+1]=0.6+Math.random()*4.2;
  flyPos[i*3+2]=(Math.random()-0.5)*10;
}
const flyGeo=new THREE.BufferGeometry();
flyGeo.setAttribute('position',new THREE.BufferAttribute(flyPos,3));
const flies=new THREE.Points(flyGeo,new THREE.PointsMaterial({
  color:0xfff8c0,size:0.075,transparent:true,opacity:0.75,depthWrite:false,sizeAttenuation:true
}));
scene.add(flies);

/* ---------------- 树：种子 / 幼苗 / GLB ---------------- */
const moundMat=new THREE.MeshStandardMaterial({color:0x7b5a3b,roughness:1});
const seedMat=new THREE.MeshStandardMaterial({color:0x4a3120,roughness:.85});
const stemMat=new THREE.MeshStandardMaterial({color:0x5c8f4e,roughness:.9});
const sproutLeafMat=new THREE.MeshStandardMaterial({color:0x74b268,roughness:.8,side:THREE.DoubleSide});
const moundGeo=new THREE.SphereGeometry(0.62,18,12);
const seedGeo=new THREE.SphereGeometry(0.16,14,10);
const stemGeo=new THREE.CylinderGeometry(0.032,0.058,0.66,7);
const sproutLeafGeo=new THREE.SphereGeometry(0.2,10,7);
/* 点击热区几何体共享（原每棵树各自 new 一个 SphereGeometry）。
   ⚠️ 半径不能超过「同圈树间距的一半」，否则热区互相重叠，
   射线先碰到哪棵算哪棵，跟你看到的不一致。

   实测（79 棵，ZFLAT=0.9 时间距 2.28）：
     半径 1.1 → 真实点击对 56/79（热区又重叠，反而更差）
     半径 0.8 → 真实点击对 67/79
   所以取 0.8。间距 2.28 的一半是 1.14，0.8 留了余量。 */
const HIT_RADIUS=0.8;
const hitGeo=new THREE.SphereGeometry(HIT_RADIUS,10,8);
/* 热区材质也共享（原每棵树一个） */
const hitMat=new THREE.MeshBasicMaterial({transparent:true,opacity:0,depthWrite:false,colorWrite:false});

/* ---------- 中心主树：程序化水杉（细直干 + 轮生细枝 + 羽状针叶） ---------- */
const CENTER_ID='__center_tree__';
const CENTER_HITS=[];
function buildMetasequoia(){
  const g=new THREE.Group();
  const bark=new THREE.MeshStandardMaterial({color:0x5b4432,roughness:1});
  const leafDark=new THREE.MeshStandardMaterial({color:0x276b2c,roughness:.92,side:THREE.DoubleSide});
  const leafLight=new THREE.MeshStandardMaterial({color:0x3f8f3a,roughness:.92,side:THREE.DoubleSide});
  const H=7.4;
  // 树干：下粗上细，基部略膨大
  const trunk=new THREE.Mesh(new THREE.CylinderGeometry(0.07,0.46,H,12),bark);
  trunk.position.y=H/2;
  trunk.castShadow=true;trunk.userData.workId=CENTER_ID;
  g.add(trunk);CENTER_HITS.push(trunk);
  // 基部膨大
  const flare=new THREE.Mesh(new THREE.CylinderGeometry(0.46,0.72,0.5,12),bark);
  flare.position.y=0.25;flare.castShadow=true;flare.userData.workId=CENTER_ID;
  g.add(flare);CENTER_HITS.push(flare);

  // 枝条 + 针叶实例
  const LEV=13,PER=6;
  const leafGeo=new THREE.PlaneGeometry(0.34,0.12);
  const leafMat=leafDark;
  const needles=new THREE.InstancedMesh(leafGeo,leafMat,LEV*PER*7*2);
  needles.castShadow=true;needles.userData.workId=CENTER_ID;
  const dummy=new THREE.Object3D();
  let ni=0;
  /* 细枝：13 层 × 6 根 = 78 根，原来每根一个独立 Mesh（78 次 draw call）。
     改成单位高度几何体 + InstancedMesh 按长度缩放，合成 1 次调用。 */
  const branchGeo=new THREE.CylinderGeometry(0.012,0.03,1,5);
  const branches=new THREE.InstancedMesh(branchGeo,bark,LEV*PER);
  branches.userData.workId=CENTER_ID;
  branches.castShadow=true;
  let bi=0;
  for(let L=0;L<LEV;L++){
    const t=0.16+0.78*(L/(LEV-1));       // 从 16% 高度起，下部裸干
    const z0=H*t;
    const maxLen=2.55*Math.pow(1-(t-0.16)/0.78,0.85)+0.30;
    for(let b=0;b<PER;b++){
      const ang=(b*2*Math.PI/PER)+L*0.42;
      const dx=Math.cos(ang),dz=Math.sin(ang);
      // 细枝：近水平，末端微垂
      const len=maxLen;
      dummy.position.set(dx*len/2,z0-0.06*len,dz*len/2);
      dummy.rotation.set(Math.PI/2*dz,0,-Math.PI/2*dx);
      dummy.scale.set(1,len,1);
      dummy.updateMatrix();
      branches.setMatrixAt(bi++,dummy.matrix);
      // 沿枝分布羽状针叶（两列对生），用小平面实例
      for(let k=1;k<=7;k++){
        const u=k/7;
        const px=dx*len*u, pz=dz*len*u, py=z0-0.10*len*u*u;
        const sub=0.42*(1-0.3*u)+0.12;
        for(const sgn of [-1,1]){
          const sx=-dz*sgn, sz=dx*sgn;
          dummy.position.set(px+sx*sub*0.5,py-0.05,dz*0+pz+sz*sub*0.5);
          dummy.rotation.set(0,ang+sgn*0.9,0.15*sgn);
          dummy.scale.set(1,1,1);
          dummy.updateMatrix();
          if(ni<needles.count)needles.setMatrixAt(ni++,dummy.matrix);
        }
      }
    }
  }
  needles.count=ni;
  needles.instanceMatrix.needsUpdate=true;
  branches.count=bi;
  branches.instanceMatrix.needsUpdate=true;
  branches.computeBoundingSphere();
  g.add(branches);CENTER_HITS.push(branches);
  g.add(needles);CENTER_HITS.push(needles);
  // 顶端收尖的小叶簇
  const tip=new THREE.Mesh(new THREE.ConeGeometry(0.34,1.0,8),leafLight);
  tip.position.y=H+0.2;tip.castShadow=true;tip.userData.workId=CENTER_ID;
  g.add(tip);CENTER_HITS.push(tip);
  return g;
}
let centerTree=null, centerSign=null;
function createCenterTree(){
  if(centerTree)return;
  centerTree=buildMetasequoia();
  centerTree.position.set(0,0,0);
  /* 水杉约为普通作品树的两倍高（约 5.3 vs 2.7），明显但不至于挡住身后一圈 */
  centerTree.scale.setScalar(0.72);
  scene.add(centerTree);
  // 中心水杉代表北京 ABF 青年社区
  const fake={id:CENTER_ID,name:'北京 ABF 青年社区',group:'ABF',award:'中心树 · 水杉',isMine:false,wx:0,wz:0,signOffX:1.5};
  makeSign(fake);
  centerSign=fake.sign;
}
let proto=null;
let curT=null;

/* 3D 树牌：木桩 + 朝向相机的牌面 */
const signPostMat=new THREE.MeshStandardMaterial({color:0x6b4a32,roughness:0.9});
const signFrameMat=new THREE.MeshStandardMaterial({color:0xf4f8ec,roughness:0.75});
const signPostGeo=new THREE.CylinderGeometry(0.032,0.045,1,7);
signPostGeo.translate(0,0.5,0);
const signBoardGeo=new THREE.BoxGeometry(1.12,0.5,0.05);
const signPivotY=1.55;

/* 树牌灯串（2026-12-13）：暖黄为主，偶尔红绿。emissive 小球，不带 PointLight。
   ⚠️ 5 个材质循环用（暖黄 ×3 + 红 + 绿），79 块牌子共用，不重复创建。 */
const signBulbGeo=new THREE.SphereGeometry(0.032,8,6);
const signBulbMats=[
  new THREE.MeshBasicMaterial({color:0xffd98a,toneMapped:false}),
  new THREE.MeshBasicMaterial({color:0xffe7b0,toneMapped:false}),
  new THREE.MeshBasicMaterial({color:0xff7a6b,toneMapped:false}),
  new THREE.MeshBasicMaterial({color:0xffd98a,toneMapped:false}),
  new THREE.MeshBasicMaterial({color:0x7fe0a0,toneMapped:false})
];

/* 拆台账的 work_name。
   台账格式是「机构:题目」，例如「天津零萌公益:机构官网及内容发布」。
   牌面要把机构和题目分开显示（题目大字、机构小字），所以这里拆开。
   没有冒号就整体当题目，机构走 note 字段。 */
function splitWorkName(w){
  const t=String(w.name||'');
  const k=t.indexOf(':');
  if(k>0&&k<t.length-1){
    return {topic:t.slice(k+1).trim(),org:t.slice(0,k).trim()};
  }
  /* 没有冒号：题目就是全名，机构从 note 里取（「合作机构：XXX」） */
  const note=String(w.note||'').replace(/^合作机构[：:]/,'').trim();
  return {topic:t,org:note};
}
function splitTitle(t){
  if(t.length<=8)return [t];
  const seps=[' + ',' / ','·','，','、',' '];
  for(let i=0;i<seps.length;i++){
    const k=t.indexOf(seps[i]);
    if(k>0&&k<t.length-seps[i].length)return [t.slice(0,k),t.slice(k+seps[i].length)];
  }
  const mid=Math.ceil(t.length/2);
  return [t.slice(0,mid),t.slice(mid)];
}
function drawFit(g,text,x,y,size){
  let s=size;
  while(s>20){
    g.font='600 '+s+'px "PingFang SC","Microsoft YaHei",sans-serif';
    if(g.measureText(text).width<=304)break;
    s-=2;
  }
  g.fillText(text,x,y);
}
/* 跟 drawFit 一样会缩字号，但字号下限更小（机构名/队名可能很长）。
   ⚠️ drawFit 的下限是 20，队名用 20px 会超出牌面。 */
function drawFitAt(g,text,x,y,size){
  let s=size;
  while(s>13){
    g.font='600 '+s+'px "PingFang SC","Microsoft YaHei",sans-serif';
    if(g.measureText(text).width<=300)break;
    s-=1;
  }
  g.fillText(text,x,y);
}

/* ---------- 牌面三档排版（文档 UC86dYQNwoF30XxvixCcdxQEn2c 第 5 节）----------
   牌面固定 96×64，三档都不改尺寸，只改文字排法：
     1 人    姓名 12px 单行，最多 6 字（超出省略号）
     2–3 人  11px 单行顿号分隔；满 3 人降 10px 排两行，上 2 下 1
     4 人+   不排姓名，第二行写「N 人共同的树」；全名单进详情页，按认领时间列，不排名次

   ⚠️ 2026-12-13 改回 1.0（原 0.5）：
   牌面在屏幕上实测 42~107 CSS px 宽（全景 42~53，放大到极限 107），
   但 renderer.setPixelRatio(min(devicePixelRatio,2)) —— 高分屏上 107 CSS px = 214 设备像素，
   170 px 的贴图在高分屏拉近时必然被放大采样，字就糊了。
   1.0 时贴图 340×150，拉到极限也只用到 214/340，不存在放大采样。

   代价：340×150×4 = 204 KB/张（带 mipmap 约 272 KB），79 棵全驻 ≈ 16~21 MB。
   但 ensureSignTexture 是按需生成 + cullSignTextures 视锥外回收（见下方），
   实测只有视锥内的牌面驻留，常驻远小于全量。

   画的时候用 ctx.scale 缩放，下面所有硬编码的字号/坐标都不用改。 */
const SIGN_W=340,SIGN_H=150;          /* 逻辑坐标（画的时候按这个算） */
const SIGN_TEX_SCALE=1;               /* 贴图实际分辨率 = 逻辑 × 1（340×150） */
const SIGN_NAME_MAX=6;              /* 牌面姓名最多 6 字，超出省略号 */
function signTrimName(n){
  const s=String(n||'匿名');
  return s.length>SIGN_NAME_MAX?s.slice(0,SIGN_NAME_MAX-1)+'…':s;
}
/* 返回 {mode, lines, size, label}：
   mode = 'none' 未认领 / 'one' / 'few' / 'many' */
function signNamesLayout(names){
  const n=(names||[]).length;
  if(!n)return {mode:'none',lines:[],size:0,label:''};
  if(n===1)return {mode:'one',lines:[signTrimName(names[0])],size:43,label:'社区成员'};
  if(n===2)return {mode:'few',lines:[signTrimName(names[0])+'、'+signTrimName(names[1])],size:39,label:'社区成员 · 2 人'};
  if(n===3)return {mode:'few',lines:[signTrimName(names[0])+'、'+signTrimName(names[1]),signTrimName(names[2])],size:35,label:'社区成员 · 3 人'};
  return {mode:'many',lines:[],size:0,label:n+' 人共同的树'};
}

/* 树种中文名。声明要在 makeSeedTagTexture 之前（它在建树时就会被调）。 */
const SPECIES_NAME={oak:'橡树',maple:'枫树',willow:'柳树',pine:'松树',ginkgo:'银杏'};
function speciesName(sp){return SPECIES_NAME[sp]||'橡树'}

/* 种子态的牌面 = 木签：只写树种名（土里插的木签，认领后才换成官方牌）。
   文档第 5 节「标识」列：种子态「土里插木签 40×56，写树种名」；
   成树态「树冠下挂官方牌 96×64」。
   木签用同一个 Canvas 贴图但画成窄条，方便复用现有的牌面网格。 */
function makeSeedTagTexture(w){
  const c=document.createElement('canvas');
  c.width=120;c.height=168;      /* 40×56 的 3 倍 */
  const g=c.getContext('2d');
  /* 木色底 */
  g.fillStyle='#c9a877';g.fillRect(0,0,120,168);
  g.fillStyle='#b08f5e';g.fillRect(0,0,120,10);g.fillRect(0,158,120,10);
  g.strokeStyle='#8a6b3f';g.lineWidth=4;g.strokeRect(3,3,114,162);
  g.textAlign='center';
  g.fillStyle='#3d2a14';
  const nm=speciesName(w.species||'oak');
  g.font='700 44px "PingFang SC","Microsoft YaHei",sans-serif';
  g.fillText(nm,60,96);
  g.font='600 20px "PingFang SC","Microsoft YaHei",sans-serif';
  g.fillStyle='#6b5234';
  g.fillText('种子',60,134);
  const t=new THREE.CanvasTexture(c);
  t.colorSpace=THREE.SRGBColorSpace;
  t.anisotropy=4;
  return t;
}

function makeSignTexture(w){
  const c=document.createElement('canvas');
  /* 贴图实际分辨率 = 逻辑尺寸 × SIGN_TEX_SCALE（1.0 → 340×150）。
     下面所有坐标/字号都按逻辑尺寸写，靠 g.scale 缩放，不用逐个改。 */
  c.width=SIGN_W*SIGN_TEX_SCALE;c.height=SIGN_H*SIGN_TEX_SCALE;
  const g=c.getContext('2d');
  g.scale(SIGN_TEX_SCALE,SIGN_TEX_SCALE);
  g.fillStyle='#fbfdf6';g.fillRect(0,0,SIGN_W,SIGN_H);
  /* 边框固定绿色，不随认领变金 —— 牌面不随认领变化 */
  g.strokeStyle=w.isMine?'#d9b25e':'#cfe0c4';g.lineWidth=7;g.strokeRect(4,4,SIGN_W-8,SIGN_H-8);
  g.textAlign='center';
  const FONT='"PingFang SC","Microsoft YaHei",sans-serif';
  /* ⚠️ 2026-12-13 用户纠正：树牌内容不随认领变化。
     原来认领后牌面会换（把队名挤掉、换成认领人姓名）——那是文档里没有的设计，
     队名被顶掉之后，现场反而认不出哪棵是哪个队的。

     牌面固定三层：队名（最大）/ 题目 / 机构。认领不改牌面，
     认领只是详情页里的一个过程（输暗号 → 确认 → 记录）。

     为什么队名最大：队名 79 个唯一（每队一个），机构名只有 16 个、最多重复 8 次 ——
     500 人现场找自己的树，只能靠队名定位。 */
  const {topic,org}=splitWorkName(w);
  const team=String(w.group||'').replace(' 小组','').trim();
  const tl=splitTitle(topic);

  /* 第一层：队名（最大） */
  if(team){
    g.fillStyle='#173d29';
    drawFitAt(g,team,170,58,46);
  }
  /* 第二层：题目 */
  g.fillStyle='#3d6b52';
  if(tl.length===1){
    drawFitAt(g,tl[0],170,team?96:58,30);
  }else{
    drawFitAt(g,tl[0],170,team?88:46,27);
    drawFitAt(g,tl[1],170,team?114:80,27);
  }
  /* 第三层：机构 */
  if(org){
    g.fillStyle='#7d937f';
    drawFitAt(g,org,170,tl.length===1?(team?128:92):(team?138:112),22);
  }
  const t=new THREE.CanvasTexture(c);
  t.colorSpace=THREE.SRGBColorSpace;
  /* 各向异性：three.js 官方文档 Texture#anisotropy —— 默认 1，「设高一点比普通 mipmap
     更清晰，代价是更多纹理采样」；上限用 renderer.capabilities.getMaxAnisotropy() 查。
     牌面常被斜着看（低俯角 + 远景），所以取设备上限和 8 的较小值。
     mipmap 保持默认（generateMipmaps=true / minFilter=LinearMipmapLinearFilter）：
     340×150 不是 2 的幂，但 three r160 走 WebGL2，NPOT 也支持 mipmap
     （WebGLTextures.js: supportsMips = isPowerOfTwo(image) || isWebGL2）。 */
  t.anisotropy=(typeof renderer!=='undefined'&&renderer.capabilities)
    ?Math.min(8,renderer.capabilities.getMaxAnisotropy()||1):4;
  return t;
}

/* 树牌贴图：按需生成 + 视锥外回收。
   79 棵时每张 340×150×4 = 204 KB，全量常驻 ≈ 16 MB 显存。
   所以：只在牌面进入视锥（或被聚焦）时才生成贴图，离开后 dispose。
   常驻量 = 视锥内牌面数 × 204 KB，而不是 79 × 204 KB。 */
const signTexState=new Map();   /* work id -> true 已生成 */
function ensureSignTexture(w){
  if(!w||!w.signPivot)return;
  const board=w.signPivot.children[0];
  if(!board||!Array.isArray(board.material))return;
  const front=board.material[4];
  if(!front)return;
  if(front.map&&signTexState.get(w.id))return;   /* 已经有了 */
  if(front.map&&front.map.dispose)front.map.dispose();
  front.map=makeSignTexture(w);
  front.needsUpdate=true;
  signTexState.set(w.id,true);
}
function dropSignTexture(w){
  if(!w||!w.signPivot)return;
  const board=w.signPivot.children[0];
  if(!board||!Array.isArray(board.material))return;
  const front=board.material[4];
  if(!front||!front.map)return;
  if(front.map.dispose)front.map.dispose();
  front.map=null;
  front.needsUpdate=true;
  signTexState.delete(w.id);
}
/* 视锥外的牌面不生成贴图（远处的牌子看不清，先不占显存） */
function cullSignTextures(){
  if(typeof camera==='undefined')return;
  let live=0;
  for(let i=0;i<WORKS.length;i++){
    const w=WORKS[i];
    if(!w.signPivot)continue;
    /* 聚焦的树永远保留 */
    if(w.focused||cvOpen){ensureSignTexture(w);live++;continue}
    /* 牌面中心在 NDC 里；留 1.15 的余量（牌面本身有宽度），
       超过就当看不见，不生成贴图。
       ⚠️ 不能留太宽：实测 1.15 时放大到 dist=9 仍然 30/30 全生成，
       远处出画的牌面也占显存。 */
    tmpV.set(w.wx,1.8,w.wz).project(camera);
    const inView=tmpV.z<1&&tmpV.x>-1.05&&tmpV.x<1.05&&tmpV.y>-1.05&&tmpV.y<1.05;
    if(inView){ensureSignTexture(w);live++}
    else dropSignTexture(w);
  }
  return live;
}

function makeSign(w){
  const sign=new THREE.Group();
  sign.position.set(w.wx+(w.signOffX==null?0.72:w.signOffX),0,w.wz+0.36);
  sign.userData.workId=w.id;

  const post=new THREE.Mesh(signPostGeo,signPostMat);
  post.castShadow=true;
  post.userData.workId=w.id;
  post.scale.y=1.3;
  sign.add(post);
  w.signPost=post;

  /* 牌面贴图按需生成（cullSignTextures 控制），这里先给空材质 */
  const front=new THREE.MeshBasicMaterial({map:null,toneMapped:false});
  const board=new THREE.Mesh(signBoardGeo,[signFrameMat,signFrameMat,signFrameMat,signFrameMat,front,signFrameMat]);
  board.castShadow=true;
  board.userData.workId=w.id;

  const pivot=new THREE.Group();
  pivot.position.y=signPivotY;
  pivot.add(board);
  sign.add(pivot);

  /* 树牌暖光（2026-12-13）：夜景下每块牌子上方挂一串小灯，
     暖黄为主、偶尔红绿 —— 像灯串，不是圣诞树。
     ⚠️ 灯是 emissive 小球，不参与光照计算（没有 PointLight，79 棵会炸性能）。
     亮度靠 material.emissiveIntensity，不受场景主光影响。 */
  const bulbs=new THREE.Group();
  const bulbGeo=signBulbGeo, nBulb=5;
  for(let j=0;j<nBulb;j++){
    const t=j/(nBulb-1);
    const m=signBulbMats[j%signBulbMats.length];
    const b=new THREE.Mesh(bulbGeo,m);
    /* 沿牌子上沿排开，两端下垂成弧线 */
    b.position.set((t-0.5)*1.0, 0.27+Math.sin(t*Math.PI)*0.05, 0.035);
    b.userData.bulbIndex=j;
    bulbs.add(b);
  }
  pivot.add(bulbs);
  w.signBulbs=bulbs;

  /* 种子态的木签：插在土里，写树种名。认领后淡出、换成官方牌。 */
  const tagMat=new THREE.MeshBasicMaterial({map:makeSeedTagTexture(w),toneMapped:false,transparent:true});
  const tag=new THREE.Mesh(new THREE.PlaneGeometry(0.36,0.5),tagMat);
  tag.position.set(0,0.42,0);
  tag.userData.workId=w.id;
  sign.add(tag);
  w.seedTag=tag;

  scene.add(sign);
  w.sign=sign;
  w.signPivot=pivot;
  w.signScale=1;
  /* 初始按状态摆好：种子态只显示木签，成树态只显示官方牌 */
  syncSignState(w);
}
/* 种子态 ↔ 成树态：木签与官方牌互斥。
   文档第 5 节：种子态「土里插木签」；生长中「木签同步淡出」；成树态「挂官方牌」。 */
function syncSignState(w){
  if(!w||!w.signPivot||!w.seedTag)return;
  const st=treeStateOf(w);
  w.seedTag.visible=st==='seed';
  w.signPivot.visible=st!=='seed';
  w.boardHidden=st==='seed';
}

function createTree(w){
  const g=new THREE.Group();
  g.position.set(w.wx,0,w.wz);
  scene.add(g);

  const visual=new THREE.Group();
  visual.rotation.y=(((w.x*7+w.y*3)%360)*Math.PI/180);
  g.add(visual);
  w.root=g;
  w.visual=visual;
  w.focus=1;
  w.focused=false;

  /* 点击热区：不可见但仍参与 raycast。
     用 layers 把热区移出渲染层（layer 1），渲染通道不再绘制它，
     拾取时临时启用 layer 1。30 棵树各省 1 次 draw call。 */
  const hit=new THREE.Mesh(hitGeo,hitMat);
  hit.position.y=2.1;
  hit.userData.workId=w.id;
  hit.layers.set(1);
  visual.add(hit);
  w.hit=hit;

  const mound=new THREE.Mesh(moundGeo,moundMat);
  mound.scale.set(1,0.22,1);
  mound.position.y=0.02;
  mound.receiveShadow=true;
  mound.userData.workId=w.id;
  visual.add(mound);
  w.mound=mound;

  const seed=new THREE.Mesh(seedGeo,seedMat);
  seed.scale.set(1,1.3,1);
  seed.position.y=0.18;
  seed.castShadow=true;
  seed.userData.workId=w.id;
  visual.add(seed);
  w.seed=seed;

  const sp=new THREE.Group();
  const stem=new THREE.Mesh(stemGeo,stemMat);
  stem.position.y=0.33;
  stem.castShadow=true;
  stem.userData.workId=w.id;
  sp.add(stem);
  [-1,1].forEach(function(sgn,k){
    const lf=new THREE.Mesh(sproutLeafGeo,sproutLeafMat);
    lf.scale.set(1,0.16,0.5);
    lf.position.set(sgn*0.15,0.56+k*0.07,0.02);
    lf.rotation.z=sgn*-0.55;
    lf.castShadow=true;
    lf.userData.workId=w.id;
    sp.add(lf);
  });
  sp.visible=false;
  visual.add(sp);
  w.sprout=sp;

  /* 认领时用户可能已经选了树种（换设备重进、或本页刷新后的云端记录）。
     CLAIM_SPECIES 在 syncCloudIntoWorks 里就填好了，但那时树还没建，
     swapSpecies 会因为 w.visual 不存在而直接返回。
     所以建树时直接用记录的树种。
     ⚠️ 2026-12-13：模型改成文件加载后，PROTO[spKey] 可能还没到。
     原来写 `(PROTO[spKey]||PROTO.oak)` —— 自己那棵树的模型没到就拿 oak 顶替，
     用户点到的不是自己的树型，而且 w.species 还记着原树种，牌子和模型对不上。

     现在：模型没到就不建树（w.tree 留空），等模型到了由 onProtoReady 补建。
     绝不拿别的树种顶替。 */
  const spKey=claimSpeciesOf(w.id)||w.species;
  w.species=spKey;
  const proto=PROTO[spKey];
  if(proto){
    const tr=proto.clone(true);
    tr.visible=false;
    tr.userData.workId=w.id;
    tr.traverse(function(o){if(o.isMesh)o.userData.workId=w.id;});
    visual.add(tr);
    w.tree=tr;
  }else{
    /* 模型还没到：先只建牌子，树等 onProtoReady 补 */
    w.tree=null;
    (PENDING_TREES[spKey]=PENDING_TREES[spKey]||[]).push(w);
  }

  makeSign(w);
}
/* 等某个树种的模型到了，把还没建树的那些补上 */
const PENDING_TREES={};
function onProtoReady(key){
  const list=PENDING_TREES[key];
  if(!list||!list.length)return;
  delete PENDING_TREES[key];
  const proto=PROTO[key];
  if(!proto)return;
  list.forEach(function(w){
    if(w.tree||!w.visual)return;
    const tr=proto.clone(true);
    tr.visible=false;
    tr.userData.workId=w.id;
    tr.traverse(function(o){if(o.isMesh)o.userData.workId=w.id;});
    w.visual.add(tr);
    w.tree=tr;
    if(appStarted)refresh(w,false);
  });
}

/* 换树种：把 w.tree 换成另一个物种的模型。
   认领时用户选树种（陈嘉璐 20:56：「其他信息都给他弄好了，他只需要选树种」），
   所以树模型在认领那一刻才定下来。
   ⚠️ 材质是 PROTO[species].clone(true) 共享的，不要改原型的材质。 */
function swapSpecies(w,key){
  if(!w||!w.visual||!PROTO[key]||w.species===key)return false;
  const old=w.tree;
  const next=PROTO[key].clone(true);
  next.userData.workId=w.id;
  next.traverse(function(o){if(o.isMesh)o.userData.workId=w.id;});
  /* 保留原来的缩放和可见性 */
  if(old){
    next.scale.copy(old.scale);
    next.visible=old.visible;
    next.rotation.y=old.rotation.y;
    w.visual.remove(old);
  }
  w.visual.add(next);
  w.tree=next;
  w.species=key;
  /* 木签上写的是树种名，换了树种要重画 */
  if(w.seedTag&&w.seedTag.material&&w.seedTag.material.map){
    w.seedTag.material.map.dispose();
    w.seedTag.material.map=makeSeedTagTexture(w);
    w.seedTag.material.needsUpdate=true;
  }
  if(typeof requestShadow==='function')requestShadow();
  if(typeof requestRender==='function')requestRender();
  return true;
}

function targetScale(w){
  if(w.water<2)return 0;
  return w.baseScale*(0.3+0.7*Math.min(1,(w.water-2)/3));
}

/* ================= 三态：种子态 → 生长中 → 成树态 =================
   文档 UC86dYQNwoF30XxvixCcdxQEn2c 第 5 节：
     种子态   土堆 + 种子，土里插木签（写树种名）
     生长中   裂开、抽芽、树冠张开，2 秒，木签同步淡出
     成树态   树冠下挂官方牌
   切换单向不可逆，唯一触发器是认领接口返回 ok。

   ⚠️ 与 water 解耦：原来 water 决定显隐（<1 种子 / =1 幼苗 / >=2 树），
   现在「认领前一律种子态」。浇水票数只影响成树后的大小（targetScale）。

   尺寸按场景实际比例换算（文档给的 48×16、24×32、96、120 是参考值）：
     土堆 moundGeo 半径 0.62 → 直径 1.24
     种子 seedGeo 半径 0.16 → 直径 0.32
     成树高 4.2*scale（树模型原始高度 4.2） */
const GROW_MS=2000;
/* 树的状态：预种（forest_works 里已有）直接是成树，认领只是挂牌 + 选树种。
   79 棵树全预种，每棵都有 work_no —— 没有「现场种」这条路径了。
   判断依据：w.planted —— 预种的树为 true。 */
function treeStateOf(w){
  if(w.growing)return 'growing';
  if(w.claimed||w.planted)return 'tree';
  return 'seed';
}
function refresh(w,animate){
  if(!w.tree)return;
  const st=treeStateOf(w);
  const hasTree=st==='tree';
  /* 种子态：只显示土堆 + 种子 */
  w.seed.visible=st==='seed';
  w.sprout.visible=st==='growing'&&(w.growP||0)<0.45;
  w.mound.scale.set(1,st==='seed'?0.22:0.2,1);
  /* 成树尺寸。
     ⚠️ 原来按 water 算：baseScale*(0.3+0.7*min(1,(water-2)/3))，
     water=0 时算出负数 → Math.max(0.001, 负数) = 0.001 → 树缩到看不见。
     批量种树（79 棵）时新树 water 都是 0，会全部消失。

     改成：成树就是完整大小（baseScale），票数只让树「长得更壮」，
     最多放大到 1.25 倍。0 票的预种树和现有树看起来一样大。 */
  const grow=Math.max(0,Math.min(1,((w.water||0)-2)/3));
  const to=hasTree?Math.max(0.001,w.baseScale*(1+0.25*grow)):0;
  if(hasTree)w.tree.visible=true;
  if(animate&&st!=='growing'){
    w.anim={from:w.tree.scale.x,to:to,t0:performance.now(),dur:hasTree?1150:520};
  }else{
    w.tree.scale.setScalar(Math.max(to,0.001));
    w.tree.visible=hasTree;
  }
  /* 木签 ↔ 官方牌：种子态只有木签，成树态只有官方牌 */
  if(typeof syncSignState==='function')syncSignState(w);
  /* 树的长势/显隐变了 → 阴影要重算 */
  if(typeof requestShadow==='function')requestShadow();
}

/* 生长动画：种子裂开 → 抽芽 → 树冠张开，2 秒；木签同步淡出。
   只在「运行中刚被认领」的树上播（见 claimsRebuild）。 */
function startGrow(w){
  if(!w)return;
  if(w.tree&&w.tree.visible&&!w.growing)return;   /* 已经是树了：不播 */
  w.growing=true;
  w.growP=0;
  const t0=performance.now();
  const base=w.baseScale||0.66;
  /* 生长中树从很小长到成树尺寸（跟 refresh 用同一个公式：成树 = baseScale） */
  const grow=Math.max(0,Math.min(1,((w.water||0)-2)/3));
  const target=Math.max(0.001,base*(1+0.25*grow));
  if(typeof markInteract==='function')markInteract();
  (function frame(){
    const p=Math.min(1,(performance.now()-t0)/GROW_MS);
    w.growP=p;
    /* 三段：0-0.3 种子裂开（土堆鼓起）→ 0.3-0.6 抽芽 → 0.6-1 树冠张开 */
    const e=p<0.5?2*p*p:1-Math.pow(-2*p+2,2)/2;
    w.seed.visible=p<0.3;
    w.seed.scale.set(1+(p<0.3?p*1.2:0),1.3,1);
    w.sprout.visible=p>=0.2&&p<0.6;
    w.sprout.scale.setScalar(p<0.6?Math.min(1,(p-0.2)/0.25):1);
    w.mound.scale.set(1,0.22-0.02*e,1);
    w.tree.visible=p>=0.55;
    w.tree.scale.setScalar(Math.max(0.001,target*e*e));
    /* 木签同步淡出（文档第 5 节「生长中：木签同步淡出」） */
    if(w.seedTag){
      w.seedTag.visible=p<0.9;
      if(w.seedTag.material)w.seedTag.material.opacity=Math.max(0,1-p/0.9);
    }
    if(w.signPivot)w.signPivot.visible=p>=0.9;
    if(typeof requestRender==='function')requestRender();
    if(p<1){requestAnimationFrame(frame);return}
    w.growing=false;
    w.growP=0;
    w.planted=true;              /* 长完了：这棵树存在了 */
    w.seed.visible=false;
    w.sprout.visible=false;
    w.tree.visible=true;
    w.tree.scale.setScalar(Math.max(target,0.001));
    if(w.seedTag){w.seedTag.visible=false}
    if(w.signPivot)w.signPivot.visible=true;
    if(typeof requestShadow==='function')requestShadow();
    if(typeof requestRender==='function')requestRender();
  })();
}

/* ---------------- 加载 GLB ---------------- */
function b64ToBuffer(b64){
  const bin=atob(b64);
  const len=bin.length;
  const bytes=new Uint8Array(len);
  for(let i=0;i<len;i++)bytes[i]=bin.charCodeAt(i);
  return bytes.buffer;
}

/* 5 个树种的 GLB 模型。
   ⚠️ 2026-12-13：原来 5 个 GLB 全内联在 HTML 里（base64，1.93 MB），
   首屏必须下完 3.42 MB 才能开始渲染。抽成独立文件后 HTML 降到 0.88 MB。
   路径相对于 index.local.html（hall/models/*.glb）。 */
const SPECIES_SRC={oak:'oak.glb',maple:'maple.glb',willow:'willow.glb',pine:'pine.glb',ginkgo:'ginkgo.glb'};
const MODEL_DIR='models/';
const PROTO={};
function prepProto(gltf){
  const root=gltf.scene;
  const groundNode=root.getObjectByName('Ground');
  if(groundNode&&groundNode.parent)groundNode.parent.remove(groundNode);
  root.traverse(function(o){
    if(o.isMesh){
      o.castShadow=true;
      o.receiveShadow=true;
      const mats=Array.isArray(o.material)?o.material:[o.material];
      mats.forEach(function(m){
        if(!m)return;
        m.side=THREE.DoubleSide;
        if(m.map)m.map.colorSpace=THREE.SRGBColorSpace;
      });
    }
  });
  const box=new THREE.Box3().setFromObject(root);
  const size=new THREE.Vector3();box.getSize(size);
  const center=new THREE.Vector3();box.getCenter(center);
  const k=4.2/Math.max(size.y,0.001);
  const holder=new THREE.Group();
  root.scale.setScalar(k);
  root.position.set(-center.x*k,-box.min.y*k,-center.z*k);
  holder.add(root);
  return holder;
}
function start(){
  appStarted=true;
  fitCameraToWorks();
  createCenterTree();
  /* ⚠️ 2026-12-13：分帧建树。
     原来 WORKS.forEach 一次性建 79 棵 —— 每棵要克隆模型 + 建牌子 + 算缩放，
     串行下来 1.4 秒全花在 CPU 上（实测资源下载总共不到 200ms）。
     500 人现场用，中低端手机比开发机慢 3-5 倍，这是真瓶颈。

     改成分帧：每帧建 BATCH 棵，loading 先退场，树陆续长出来。
     ⚠️ 排序：离镜头近的先建（用户先看到的是前排），扫码用户自己那棵排最前。 */
  const BATCH=6;
  const mine=(function(){
    /* 扫码进来：地址栏的 code 已经在 decideEntry 里定位到树了（curT） */
    if(curT){const w=WORKS.find(function(x){return x.id===curT});if(w)return w}
    return null;
  })();
  const list=WORKS.slice().sort(function(a,b){
    if(a===mine)return -1;
    if(b===mine)return 1;
    /* 前排（z 大）优先：镜头在 +Z 侧 */
    return (b.wz||0)-(a.wz||0);
  });
  let i=0;
  const step=function(){
    const end=Math.min(i+BATCH,list.length);
    for(let k=i;k<end;k++){
      createTree(list[k]);
      refresh(list[k],false);
    }
    i=end;
    if(i<list.length){
      /* 还没建完：下一帧继续。loading 已经退场，用户看到树陆续长出来 */
      requestAnimationFrame(step);
    }else{
      /* 全部建完 → 阴影重算一次 */
      if(typeof requestShadow==='function')requestShadow();
    }
  };
  step();
  updateVpill();
  $('loading').className='off';
  let openMine=false;
  try{openMine=sessionStorage.getItem('abfl8-openMine')==='1';if(openMine)sessionStorage.removeItem('abfl8-openMine')}catch(e){}
  if(openMine){
    const m=WORKS.find(function(w){return w.isMine});
    if(m)setTimeout(function(){flyAndOpen(m.id,m)},300);
  }else{
    /* 移动端进入即全景：不做自动单树轮播，点树再拉近 */
    fitCameraToWorks();
    const hb=document.getElementById('hintbar');
    if(hb&&innerWidth<=760)hb.textContent='全景展厅 · 点任意一棵树拉近查看';
  }
}

/* 4 秒还没起来：只提示「慢」，不改成「失败」。
   ⚠️ 文案不能说 CDN —— three.js 早就走本地 vendor/ 了，跟联网没关系。
   真正慢的原因是 79 棵树 + 3.5MB 数据，不是网络。 */
const loadTimer=setTimeout(function(){
  const t=$('loadTxt');
  if(t&&!$('loading').className)t.textContent='树苗种得有点慢，稍等一下…';
},4000);

if(renderer){
  const loader=new GLTFLoader();
  const keys=Object.keys(SPECIES_SRC);
  /* ⚠️ 2026-12-13：改成从文件加载（models/*.glb），不再 parse 内联 base64。
     5 个模型并发拉，第一个立刻发、其余每个延 60ms ——
     让浏览器先处理第一个请求，扫码进来的用户能更早看到树。

     模型到了调 onProtoReady(key)：把等这个树种的树补建出来。
     createTree 里模型没到就不建树（w.tree=null），绝不拿 oak 顶替。 */
  const order=keys.slice();
  Promise.all(order.map(function(key,idx){
    return new Promise(function(resolve){
      const src=SPECIES_SRC[key];
      if(!src||src.slice(0,2)==='__'){resolve();return}
      /* 第一个立刻发，其余每个延 60ms —— 让首屏那棵树先到 */
      const go=function(){
        loader.load(MODEL_DIR+src,function(gltf){
          try{PROTO[key]=prepProto(gltf)}catch(e){console.error('species '+key,e)}
          onProtoReady(key);   /* 模型到了，把等它的树补建 */
          resolve();
        },undefined,function(err){
          console.error('species '+key+' 加载失败',err);
          resolve();
        });
      };
      if(idx===0)go();else setTimeout(go,idx*60);
    });
  })).then(function(){
    /* ⚠️ 不再拿 oak 顶替：哪个树种没加载出来，就让那些树继续等（w.tree=null）。
       用户点开时如果模型还没到，会看到牌子但没有树 —— 比看到错的树型好。 */
    clearTimeout(loadTimer);
    return ensureCloud();
  }).then(function(){start()}).catch(function(err){
    clearTimeout(loadTimer);
    console.error(err);
    $('loadTxt').textContent='树模型解析失败';
    try{trackLoadFail('tree_model_parse: '+String(err&&err.message||err).slice(0,80))}catch(e){}
  });
}

/* ---------------- 相机交互 ---------------- */
let down=null,moved=false;
let camAnim=null;

/* 相机约束。
   原来：dist 最小 9、tilt 恒为 1.0（45° 俯视）、tz 恒为 0、拖拽只改 tx/ty。
   问题：放大到 dist=9 时相机在 (tx, 12.4, 9)，而最前排树在 wz≈8.9——
   几乎就在相机正下方，落到视口外，30 棵里 10 棵点不到。

   修法：滚轮缩放以鼠标指向的地面点为中心（见 wheel 处理），
   这样放大哪儿就凑近哪儿，不会出现「凑近了但前面那排掉到脚底下」。
   tilt 也放宽到 0.3~1.25，允许抬头低头。 */
const TILT_MIN=0.3,TILT_MAX=1.25;

function clampCam(){
  /* ⚠️ 2026-12-13 06:10：间距放宽到 3.4，最外圈半径 12.1 → 17.9。
     tx/tz 的 clamp 跟着放宽（原来 ±14 / ±24，够不着最外圈）。 */
  cam.tx=Math.max(-21,Math.min(21,cam.tx));
  /* ⚠️ 2026-12-13：tz 原来没有 clamp。滚轮改成「沿视线前进/后退」之后，
     tz 会跟着视线方向一直漂，不 clamp 的话相机会走出场景、整屏起雾。
     场景半径约 21（最外圈 17.9 + 树冠），留 6 的余量 → ±27。 */
  cam.tz=Math.max(-27,Math.min(27,cam.tz));
  const minTy=cvOpen?-2:1.0,minD=cvOpen?5:9;
  cam.ty=Math.max(minTy,Math.min(5.2,cam.ty));
  /* dist 上限跟着雾起点走：上限 = 雾起点，最远也是清晰的全景。
     ⚠️ 2026-12-13 06:10：间距 3.4 后 79 棵需要 dist 约 43，
     雾起点 FOG_NEAR 从 34 推到 48，上限同步。
     原来上限 44 而雾从 24 起，滚轮缩到最远时整屏泡在浓雾里。 */
  const maxD=Math.min(isPhone()?78:52, FOG_NEAR);
  cam.dist=Math.max(minD,Math.min(maxD,cam.dist));
  if(!cvOpen)cam.tilt=Math.max(TILT_MIN,Math.min(TILT_MAX,cam.tilt));
}

function applyCamera(){
  clampCam();
  camera.position.set(cam.tx,cam.ty+cam.dist*cam.tilt,cam.tz+cam.dist);
  camera.lookAt(cam.tx,cam.ty,cam.tz);
  camera.updateMatrixWorld();
}
applyCamera();

const dom=renderer.domElement;

dom.addEventListener('pointerdown',function(e){
  down={x:e.clientX,y:e.clientY,tx:cam.tx,ty:cam.ty,tilt:cam.tilt};
  moved=false;
  stage.classList.add('drag');
  try{dom.setPointerCapture(e.pointerId)}catch(err){}
});
dom.addEventListener('pointermove',function(e){
  if(!down)return;
  const dx=e.clientX-down.x,dy=e.clientY-down.y;
  if(Math.abs(dx)+Math.abs(dy)>6)moved=true;
  if(!moved)return;
  camAnim=null;
  cam.tx=down.tx-dx*cam.dist*0.00086;
  cam.ty=down.ty-dy*cam.dist*0.0005;
  /* 上下拖同时调整俯角：往下拖（dy>0）视线压低、看得更平，
     往上拖抬高俯视。配合 wheel 的定点缩放，放大后仍能抬头看到前排。 */
  if(!cvOpen)cam.tilt=down.tilt+dy*0.0022;
  applyCamera();
});
function endDrag(e){
  if(!down)return;
  down=null;
  stage.classList.remove('drag');
  if(e&&e.type==='pointerup'&&!moved)pick(e);
}
dom.addEventListener('pointerup',endDrag);
dom.addEventListener('pointercancel',function(){down=null;stage.classList.remove('drag')});

const raycaster=new THREE.Raycaster();
const ndc=new THREE.Vector2();

/* 滚轮缩放：以鼠标指向的地面点为中心。
   原来只改 cam.dist，相机始终盯着 (tx, ty, tz) 那个固定点，
   所以放大到极限时前排树（wz≈8.9）落到相机脚底下、视口之外，30 棵里 10 棵点不到。

   做法：缩放前后各求一次鼠标射线与地面的交点，把差值补回 tx/tz，
   让鼠标指着的那块地面始终留在屏幕上。
   ⚠️ 放大和缩小都要补偿。只补放大不补缩小的话，tz 会单向漂移——
   实测缩回全景后 tz 停在 6.8、第二轮漂到 9.95，相机被推到场景外整屏起雾。 */
const wheelPlane=new THREE.Plane(new THREE.Vector3(0,1,0),0);
const wheelHit=new THREE.Vector3();
const wheelBefore=new THREE.Vector3();
const wheelNdc=new THREE.Vector2();
/* 滚轮 = 沿视线方向前进 / 后退（不是缩放距离）。
   ⚠️ 2026-12-13 用户反馈：「视角往前拉之后，就不能往后，只能放大」。
   原来只改 cam.dist，撞到下限 9 就卡住，没有「走进场景」这个概念。

   现在：滚轮沿「相机 → 注视点」的水平方向推 tx/tz，dist 同时按比例收一点。
   关键：dist 撞到下限之后，继续往前滚仍然会推 tx/tz —— 能真正走进森林。
   保留「以鼠标指向的地面点为中心」的补偿（修「放大后前排树掉到脚底下」那个问题）。 */
dom.addEventListener('wheel',function(e){
  e.preventDefault();
  camAnim=null;
  if(cvOpen)return;                       /* 移动端单树浏览不动 */
  const rect=dom.getBoundingClientRect();
  wheelNdc.x=((e.clientX-rect.left)/rect.width)*2-1;
  wheelNdc.y=-((e.clientY-rect.top)/rect.height)*2+1;
  let hasHit=false;
  raycaster.setFromCamera(wheelNdc,camera);
  if(raycaster.ray.intersectPlane(wheelPlane,wheelHit)){hasHit=true;wheelBefore.copy(wheelHit)}

  /* 步长跟 dist 成正比：离得远时一步大，凑近了步子小，手感才均匀 */
  const step=Math.max(0.6,cam.dist*0.16);
  const dir=e.deltaY<0?1:-1;               /* 往前滚 = 前进 */
  /* ⚠️ 相机永远在注视点的 +Z 侧（轨道相机，没有方位角），
     所以「视线方向」恒为 (0,-1)：前推就是 tz 减小。
     不做归一化 —— 没有 yaw 就没有横向分量。 */
  cam.tz-=step*dir;
  /* dist 也收一点，但被 clampCam 兜住 —— 撞到下限后继续滚仍然推 tz */
  cam.dist*=Math.exp(e.deltaY*0.0006);
  applyCamera();

  if(hasHit){
    raycaster.setFromCamera(wheelNdc,camera);
    if(raycaster.ray.intersectPlane(wheelPlane,wheelHit)){
      cam.tx+=(wheelBefore.x-wheelHit.x);
      cam.tz+=(wheelBefore.z-wheelHit.z);
      applyCamera();
    }
  }
},{passive:false});

/* 拾取：点哪棵开哪棵。
   ⚠️ 原来热区半径 1.55 > 同圈树间距 1.72，热区互相重叠，
   实测点 12 棵错 11 棵。热区缩到 0.8 后实测 79/79 命中自己。

   顺序（实测得出）：
     1) 先查热区 —— 79/79 命中自己，稳
     2) 热区没打到才查树本体/树牌 —— 树心被前排挡住时会命中前排，
        所以不能放第一优先（实测树本体只有 66/79 命中自己） */
function pick(e){
  if(!PROTO.oak)return;
  const rect=dom.getBoundingClientRect();
  ndc.x=((e.clientX-rect.left)/rect.width)*2-1;
  ndc.y=-((e.clientY-rect.top)/rect.height)*2+1;
  raycaster.setFromCamera(ndc,camera);
  /* 热区在 layer 1（不参与渲染），拾取时临时启用 */
  raycaster.layers.enable(1);

  if(CENTER_HITS.length){
    const ch=raycaster.intersectObjects(CENTER_HITS,true);
    if(ch.length){openCenterIntro();return;}
  }

  /* ⚠️ 2026-12-13 05:10：优先级反过来 —— 实体优先，热区兜底。

     实测（像素级对比，4 个缩放级别）：原来「热区优先」有 5-6% 的像素
     「看到的」和「点到的」不是同一棵树。
     根因：热区球在 y=2.1，球心比树冠低；前排树的球在射线方向上更靠近相机，
     于是点在后排树冠上，却打中了前排的球。
     规律很固定：视觉=作品072 → pick=作品029、视觉=作品073 → pick=作品030。

     改成：先查实体（树/牌/种子/幼苗，按距离排序，视觉上看到谁就是谁），
     实体没打中才用热区兜底 —— 热区的作用是「点在树的缝隙里也能点中」，不是抢主体。 */
  const hotspots=[]; /* 兜底：热区（点在缝隙里也能点中） */
  const solids=[];   /* 优先：树 / 种子 / 幼苗 / 树牌（看到谁就是谁） */
  WORKS.forEach(function(w){
    if(w.hit&&w.visual.visible)hotspots.push(w.hit);
    if(w.tree.visible)solids.push(w.tree);
    if(w.seed.visible)solids.push(w.seed);
    if(w.sprout.visible)solids.push(w.sprout);
    if(w.sign&&w.sign.visible)solids.push(w.sign);
  });

  const openOf=function(id){
    if(id===CENTER_ID){openCenterIntro();return}
    /* 点树即拉近：移动端进入单树浏览，桌面端飞近看详情 */
    if(innerWidth<=760)openCarousel(id);
    else flyAndOpen(id,WORKS.find(function(x){return x.id===id}));
  };

  for(const list of [solids,hotspots]){
    const hits=raycaster.intersectObjects(list,true);
    for(let i=0;i<hits.length;i++){
      let o=hits[i].object;
      while(o&&!o.userData.workId)o=o.parent;
      if(o&&o.userData.workId){openOf(o.userData.workId);return}
    }
  }
}

/* ---------------- 聚焦：树放大 / 树牌收起 ---------------- */
const tmpV=new THREE.Vector3();
const FOCUS_SCALE=1.38;

function treeTopY(w){
  if(w.water>=2&&w.tree&&w.tree.visible)return 4.2*w.tree.scale.x*(w.focus||1)+0.15;
  if(w.water===1)return 0.95*(w.focus||1);
  return 0.55*(w.focus||1);
}
function screenOf(w){
  tmpV.set(w.wx,treeTopY(w),w.wz).project(camera);
  return {x:(tmpV.x*0.5+0.5)*vw,y:(-tmpV.y*0.5+0.5)*vh};
}
const sayBox=new THREE.Box3();
function sayScreenOf(w){
  if(w.tree&&w.tree.visible){
    sayBox.setFromObject(w.tree);
    if(!sayBox.isEmpty()){
      tmpV.set((sayBox.min.x+sayBox.max.x)/2,sayBox.max.y,(sayBox.min.z+sayBox.max.z)/2).project(camera);
      return {x:(tmpV.x*0.5+0.5)*vw,y:(-tmpV.y*0.5+0.5)*vh};
    }
  }
  return screenOf(w);
}
function updateFocus(dt){
  const k=Math.min(1,dt*9);
  const ks=Math.min(1,dt*11);
  for(let i=0;i<WORKS.length;i++){
    const w=WORKS[i];
    if(!w.visual)continue;
    const target=w.focused?FOCUS_SCALE:1;
    w.focus+=(target-w.focus)*k;
    w.visual.scale.setScalar(w.focus);

    if(w.root){
      const mv=Math.min(1,dt*4.5);
      w.root.position.x+=(w.wx-w.root.position.x)*mv;
      w.root.position.z+=(w.wz-w.root.position.z)*mv;
    }

    if(w.sign){
      w.sign.position.x=w.root.position.x+(w.signOffX==null?0.72:w.signOffX);
      w.sign.position.z=w.root.position.z+0.36;
      const st=cvOpen?0:(w.focused?0:1);
      w.signScale+=(st-w.signScale)*ks;
      const s=Math.max(w.signScale,0.0001);
      w.sign.scale.setScalar(s);
      w.sign.visible=w.signScale>0.02;
      if(w.sign.visible){
        const top=(w.water>=2&&w.tree.visible)?4.2*w.tree.scale.x*w.focus:(w.water===1?0.95*w.focus:0.55*w.focus);
        const lift=w.slotRow===720?0.4:(w.slotRow===360?0.8:0);
        const by=top+0.72+lift;
        w.signPivot.position.y=by;
        w.signPost.scale.y=Math.max(by-0.26,0.4);
        w.signPivot.lookAt(camera.position);
        /* 种子态的木签要朝向镜头，否则从侧面看不见树种名 */
        if(w.seedTag&&w.seedTag.visible)w.seedTag.lookAt(camera.position);
      }
    }
  }
}

/* ---------------- 循环 ---------------- */
const clock=new THREE.Clock();
const SOS_MSGS=[
  '看看我吧 👀',
  '看看我呀～',
  '浇我一下吧 💧',
  '我也想被看见～'
];
function lowestWork(){
  return WORKS.filter(function(w){return !w.isMine&&!w.isPlaceholder}).sort(function(a,b){return b.rank-a.rank})[0];
}
/* 全景里需要被关注的小树：新种下的 + 票数落后的 */
function bubbleWorks(){
  const list=WORKS.filter(function(w){return !w.isMine&&!w.isPlaceholder&&w.isCloud&&w.visual});
  if(!list.length)return [];
  const now=Date.now();
  const scored=list.slice().sort(function(a,b){return (a.water+a.likes)-(b.water+b.likes)});
  const map={};
  /* 排名靠后的树：至少取票数最低的一棵，再取后 60% */
  scored.slice(0,Math.max(1,Math.ceil(list.length*0.6))).forEach(function(w){map[w.id]=w});
  /* 小树（还没长成大树）与新种下（7 天内）的树 */
  list.forEach(function(w){
    if(w.water<2||(w.createdAt&&now-w.createdAt<7*864e5))map[w.id]=w;
  });
  return Object.keys(map).map(function(k){return map[k]}).slice(0,6);
}
/* 「看看我吧」气泡。
   ⚠️ 2026-12-12 用户反馈「点这棵树跳到别的树」：气泡飘在树上方，
   它的点击区域（76~99px 宽）会盖住旁边的树 —— 用户点那棵树，
   实际点中的是气泡，跳到气泡绑定的另一棵。

   修法：气泡只在自己那棵树的正上方，且只在「不会盖住别的树」时才显示。
   判定：气泡的屏幕矩形内不能包含任何其他树的树心。 */
function bubbleCoversOthers(b,w){
  const rc=b.getBoundingClientRect();
  if(rc.width<1)return false;
  for(let i=0;i<WORKS.length;i++){
    const o=WORKS[i];
    if(!o||o===w||!o.visual||!o.root)continue;
    const p=screenOf(o);
    /* 留 6px 余量：树心离气泡太近也算遮挡 */
    if(p.x>rc.left-6&&p.x<rc.right+6&&p.y>rc.top-6&&p.y<rc.bottom+6)return true;
  }
  return false;
}
let bubEls={},bubKey='',sosRot=0;
function updateSos(){
  const layer=$('bubbleLayer');
  if(!layer)return;
  if(cvOpen||!$('sheet').hidden||$('panel').hidden===false||$('rankPanel').hidden===false){layer.hidden=true;return}
  layer.hidden=false;
  const list=bubbleWorks();
  const key=list.map(function(w){return w.id}).join('|');
  if(key!==bubKey){
    bubKey=key;bubEls={};layer.innerHTML='';
    list.forEach(function(w,i){
      const b=document.createElement('button');
      b.className='miniBubble';
      b.dataset.wid=w.id;
      b.innerHTML=SOS_MSGS[i%SOS_MSGS.length];
      b.addEventListener('click',function(){
        if(innerWidth<=760)openCarousel(w.id);
        else flyAndOpen(w.id,w);
      });
      layer.appendChild(b);
      bubEls[w.id]=b;
    });
  }
  list.forEach(function(w,i){
    const b=bubEls[w.id];if(!b)return;
    const p=screenOf(w);
    if(p.x<58||p.x>innerWidth-58||p.y<100||p.y>innerHeight-72){b.hidden=true;return}
    b.hidden=false;
    b.style.left=p.x+'px';
    b.style.top=(p.y-50-(i%2)*24)+'px';
    /* 盖住别的树就不显示 —— 宁可少一个气泡，也不能让点击跳错树 */
    if(bubbleCoversOthers(b,w))b.hidden=true;
  });
}
setInterval(function(){
  if(!$('bubbleLayer')||$('bubbleLayer').hidden)return;
  sosRot++;
  const bs=$('bubbleLayer').querySelectorAll('.miniBubble');
  for(let i=0;i<bs.length;i++)bs[i].innerHTML=SOS_MSGS[(sosRot+i)%SOS_MSGS.length];
},6000);

let sayWork=null,sayUntil=0,wSayTimer=null,cvSayTimer=null;
function treeSpeak(text,w){
  const el=document.getElementById('treeSay');
  if(el){el.textContent=text;el.hidden=false;sayWork=w;sayUntil=Date.now()+3600}
  const ws=document.getElementById('wSay');
  if(ws){
    ws.textContent=text;ws.hidden=false;
    clearTimeout(wSayTimer);
    wSayTimer=setTimeout(function(){ws.hidden=true},3600);
  }
  const cs=document.getElementById('cvSay');
  if(cs){
    cs.textContent=text;cs.hidden=false;
    clearTimeout(cvSayTimer);
    cvSayTimer=setTimeout(function(){cs.hidden=true},3600);
  }
}
function updateSay(){
  const el=document.getElementById('treeSay');
  if(!el)return;
  if(Date.now()>sayUntil||!sayWork||!$('sheet').hidden){el.hidden=true;return}
  const p=sayScreenOf(sayWork);
  if(p.x<50||p.x>innerWidth-50||p.y<80||p.y>innerHeight-80){el.hidden=true;return}
  el.style.left=p.x+'px';
  el.style.top=(p.y-24)+'px';
  el.hidden=false;
}

/* ================= 按需渲染 =================
   行业标准做法：画面没变化就不重绘。
   阴影贴图只在场景几何变化时重算（autoUpdate=false + 手动 needsUpdate），
   镜头不动、树不动时直接跳过整帧渲染。 */
let needsRender=true;
let shadowDirty=true;
let lastCamKey='';
function requestRender(){needsRender=true}
function requestShadow(){shadowDirty=true;needsRender=true}
/* 画面里持续在动的东西（树摇摆、萤火虫、气泡）决定了「永远静不下来」，
   所以把这类微动效改成「有交互才动」：镜头移动、悬停、聚焦时动，静止时冻结 */
let idleFreeze=false;
let lastInteract=performance.now();
function markInteract(){lastInteract=performance.now();idleFreeze=false}
['pointermove','pointerdown','wheel','keydown','touchstart','touchmove'].forEach(function(ev){
  addEventListener(ev,markInteract,{passive:true});
});

let elapsed=0;
let camMoved=true;        /* 首帧就要剔除一次树牌贴图 */
let signTexDirty=true;    /* 牌面内容变了要重画 */
function tick(){
  requestAnimationFrame(tick);
  const dt=Math.min(clock.getDelta(),0.05);
  /* 静止超过 1.2 秒 → 冻结微动效，停止重绘 */
  if(!idleFreeze&&performance.now()-lastInteract>1200&&!camAnim&&!cvOpen){
    idleFreeze=true;
  }
  const animating=!idleFreeze;
  if(animating)elapsed+=dt;

  if(camAnim){
    const p=Math.min(1,(performance.now()-camAnim.t0)/camAnim.dur);
    const e=p<0.5?2*p*p:1-Math.pow(-2*p+2,2)/2;
    cam.tx=camAnim.from.tx+(camAnim.to.tx-camAnim.from.tx)*e;
    cam.ty=camAnim.from.ty+(camAnim.to.ty-camAnim.from.ty)*e;
    cam.dist=camAnim.from.dist+(camAnim.to.dist-camAnim.from.dist)*e;
    cam.tz=(camAnim.from.tz||0)+((camAnim.to.tz||0)-(camAnim.from.tz||0))*e;
    const ft=camAnim.from.tilt==null?TILT_WIDE:camAnim.from.tilt;
    const tt=camAnim.to.tilt==null?TILT_WIDE:camAnim.to.tilt;
    cam.tilt=ft+(tt-ft)*e;
    applyCamera();
    if(p>=1)camAnim=null;
    needsRender=true;
  }

  /* 镜头变了就重绘 + 重新剔除树牌贴图 */
  const camKey=cam.tx.toFixed(4)+','+cam.ty.toFixed(4)+','+cam.dist.toFixed(4)+','+cam.tz.toFixed(4)+','+cam.tilt.toFixed(4);
  if(camKey!==lastCamKey){lastCamKey=camKey;needsRender=true;camMoved=true}

  const now=performance.now();
  let treeMoving=false;
  for(let i=0;i<WORKS.length;i++){
    const w=WORKS[i];
    if(w.anim){
      const p=Math.min(1,(now-w.anim.t0)/w.anim.dur);
      const e=1-Math.pow(1-p,3);
      const s=w.anim.from+(w.anim.to-w.anim.from)*e;
      w.tree.scale.setScalar(Math.max(s,0.001));
      if(p>=1){
        w.tree.scale.setScalar(Math.max(w.anim.to,0.001));
        if(w.anim.to<0.01)w.tree.visible=false;
        w.anim=null;
        shadowDirty=true;
      }
      treeMoving=true;
    }
    if(animating&&w.tree&&w.tree.visible){
      w.tree.rotation.z=Math.sin(elapsed*0.85+i*0.8)*0.007;
    }
    if(animating&&w.seed&&w.seed.visible){
      w.seed.rotation.y=elapsed*0.6;
    }
  }
  if(treeMoving)needsRender=true;
  if(animating){
    flies.rotation.y=Math.sin(elapsed*0.08)*0.12;
    flies.position.y=Math.sin(elapsed*0.5)*0.08;
    needsRender=true;
  }

  if(animating||needsRender){
    updateFocus(dt);
    updateSos();
    updateSay();
  }

  /* 飘雪：雪一直在动，所以有雪就不该被 idleFreeze 冻住 */
  if(SNOW.on){
    SNOW.update(dt,elapsed);
    needsRender=true;
  }

  /* 树牌贴图按需生成：视锥外的牌面不占显存（79 棵时全量 15.7 MB）。
     只在相机动过之后跑，不每帧跑。 */
  if(camMoved||signTexDirty){
    camMoved=false;signTexDirty=false;
    if(typeof cullSignTextures==='function')cullSignTextures();
  }

  /* 阴影：只在几何变化时重算 */
  if(shadowDirty){
    renderer.shadowMap.needsUpdate=true;
    shadowDirty=false;
    needsRender=true;
  }

  if(needsRender){
    renderer.render(scene,camera);
    needsRender=false;
  }
}
tick();

/* ---------------- 界面逻辑 ---------------- */
function toast(m){const el=$('toast');el.textContent=m;el.className='toast on';clearTimeout(el._h);el._h=setTimeout(function(){el.className='toast'},1600);}
function stageTxt(n){
  return STAGE[Math.min(5,Math.floor(n))];
}
function updateVpill(){
  $('vpill').textContent='浇水＝投票 · 施肥＝点赞';
}
function save(){
  S.votes={};S.likes={};
  WORKS.forEach(function(w){S.votes[w.id]=w.water;S.likes[w.id]=w.likes;});
  localStorage.setItem('abfl8',JSON.stringify(S));
}

/* ---------------- 3D 海报卡：拖动旋转 / 点击翻转 ---------------- */
let flip={dragging:false,moved:false,base:0,rotX:0,rotY:0,downX:0,downY:0,startX:0,startY:0,visTimer:0};
function setFaceVisible(showBack){
  const card=document.getElementById('flipCard');
  if(!card)return;
  const f=card.querySelector('.face.front'),b=card.querySelector('.face.back');
  if(f)f.style.visibility=showBack?'hidden':'visible';
  if(b)b.style.visibility=showBack?'visible':'hidden';
}
function applyFlip(){
  const card=document.getElementById('flipCard');
  if(card)card.style.transform='translate(-50%,-50%) rotateX('+flip.rotX+'deg) rotateY('+flip.rotY+'deg)';
  if(flip.dragging){
    const n=((flip.rotY%360)+360)%360;
    setFaceVisible(n>=90&&n<=270);
  }
}
function setFlip(on){
  if(flip.dragging)return;
  flip.base=on?180:0;
  flip.rotX=0;
  flip.rotY=flip.base;
  applyFlip();
  clearTimeout(flip.visTimer);
  flip.visTimer=setTimeout(function(){setFaceVisible(!!on)},380);
}
function initFlipCard(){
  const card=document.getElementById('flipCard');
  if(!card)return;
  flip.dragging=false;flip.moved=false;flip.base=0;flip.rotX=0;flip.rotY=0;
  clearTimeout(flip.visTimer);
  setFaceVisible(false);
  applyFlip();
  card.addEventListener('pointerdown',function(e){
    if(e.target.closest('button,a,input'))return;
    flip.dragging=true;flip.moved=false;
    flip.downX=e.clientX;flip.downY=e.clientY;
    flip.startX=flip.rotX;flip.startY=flip.rotY;
    card.classList.add('dragging');
    try{card.setPointerCapture(e.pointerId)}catch(err){}
    e.preventDefault();
  });
  card.addEventListener('pointermove',function(e){
    if(!flip.dragging)return;
    const dx=e.clientX-flip.downX,dy=e.clientY-flip.downY;
    if(Math.abs(dx)+Math.abs(dy)>8)flip.moved=true;
    if(!flip.moved)return;
    flip.rotY=flip.startY+Math.max(-55,Math.min(55,dx*0.35));
    flip.rotX=Math.max(-18,Math.min(18,flip.startX-dy*0.3));
    applyFlip();
  });
  card.addEventListener('pointerup',function(){
    if(!flip.dragging)return;
    flip.dragging=false;
    card.classList.remove('dragging');
    if(!flip.moved){setFlip(flip.base===0);return}
    flip.rotX=0;flip.rotY=flip.base;
    setFaceVisible(flip.base===180);
    applyFlip();
  });
  card.addEventListener('pointercancel',function(){
    if(!flip.dragging)return;
    flip.dragging=false;
    card.classList.remove('dragging');
    flip.rotX=0;flip.rotY=flip.base;
    setFaceVisible(flip.base===180);
    applyFlip();
  });
}

function realUrl(u){return /^https?:\/\//i.test(u||'')&&!/example\.com/i.test(u)}
function openWorkPage(w,anchor){
  if(!w)return;
  if(realUrl(w.url)){window.open(w.url,'_blank');return}
  $('webViewTitle').textContent=w.name+' · 作品主页';
  const f=$('webViewFrame');
  f.srcdoc=webPage(w);
  f.onload=function(){
    try{if(anchor)f.contentWindow.location.hash=anchor}catch(e){}
    f.onload=null;
  };
  $('webView').hidden=false;
}
function openSheet(id){
  const w=WORKS.find(function(x){return x.id===id});
  if(!w)return;
  curT=id;
  w.focused=true;
  logVisit(w);
  /* 图片按需拉：列表页不带图，点开才拉这棵树自己的三件套。
     已拉过（有缓存）就直接用，不重复请求。 */
  if(w.isCloud&&mediaState(w.id)===undefined){
    fetchWorkMedia(w.id).then(function(media){
      applyWorkMedia(w,media);
      /* 拉回来时用户可能已经关了详情页或切到别的树 */
      if(curT===w.id)hydrateSheetImages(w);
    }).catch(function(e){console.error('media load failed',w.id,e)});
  }
  const mem=w.members.map(function(m,j){
    return '<article class="mc'+(m.leader?' leader':'')+'">'
      +(m.leader?'<span class="ribbon">'+(w.unit==='个人奖'?'获奖者':'队长')+'</span>':'')
      +'<div class="ava"><img id="avaImg-'+j+'" src="'+esc(photoSrc(w,j))+'" alt="'+esc(memberName(w,j))+' 照片">'
      +(w.isMine?'<button class="up" data-act="photo" data-mid="'+j+'">换照片</button>':'')+'</div>'
      +'<div class="mcBody">'+(m.leader?'':'<span class="memberTag">队员</span>')+'<h5><span class="mName" id="mName-'+j+'">'+esc(memberName(w,j))+'</span>'+(m.leader?'':'<span class="roleTag">'+esc(m.role)+'</span>')
      +(w.isMine?'<button class="editName" data-act="rename" data-mid="'+j+'">改名</button>':'')+'</h5>'
      +'<p class="bio">'+esc(m.bio)+'</p>'
      +(m.duty?'<p class="memDuty">职责 · '+esc(m.duty)+'</p>':'')
      +'<div class="chips">'+m.chips.map(function(c){return '<span>'+esc(c)+'</span>'}).join('')+'</div></div>'
      +'</article>';
  }).join('');
  const memTitle=w.unit==='个人奖'?'获奖者 · 作品背后的人':'种树人 · 队长与成员';
  /* ⚠️ 2026-12-13：成员栏两种情况。
       1) 有 members 姓名数组（28 棵）→ 选手自己填的姓名 + duty + bio 卡片。
          不显示台账的 member_roles —— 那是官方模板标签（「队长（调研负责人）；队员（技术负责人）」），
          跟选手自己写的话放在一起会互相打架，看着像假数据。
       2) 没有 members（51 棵）→ 只放占位：队长 / 队员 A / 队员 B / 队员 C…
          个数按台账的 member_count；同样不显示 member_roles。
          用户 12/13 原话：「新的你只能用队长队员A、B、C占位。别他妈塞一堆恶心的东西。到时候再给你真实名字。」
          样式用 .phList（灰 + 斜体 + 虚线框），跟 28 棵的姓名卡片 .mc 区分开。 */
  const memCount=Number(w.memberCount)||w.members.length;
  const unnamed=memCount-w.members.length;      /* 台账人数 > 已知姓名数 */
  let memSection='';
  if(w.members.length){
    memSection='<section class="sec"><h4 class="secTitle">'+memTitle+'<small>团队 '+memCount+' 人</small></h4>'
      +'<div class="members">'+mem+'</div>'
      +(unnamed>0?'<p class="ghint" style="margin-top:8px">还有 '+unnamed+' 位未署名</p>':'')
      +'</section>';
  }else{
    /* 没有 members 姓名数组（51 棵）：台账只给了 member_count + member_roles。
       名字是占位（队长 / 队员 A / B / C），职责用台账的真数据。

       ⚠️ member_roles 是台账原文，79/79 都有，格式「队长（产品负责人）；队员（技术负责人）」。
       全场只有 5 种职责（产品负责人 / 全栈独立完成 / 设计负责人 / 技术负责人 / 调研负责人），
       是报名表的固定选项 —— 但**是台账里写了的真实数据**，不是我们造的，所以要显示。 */
    const n=Math.max(1,memCount),ph=[];
    const roles=String(w.memberRoles||'').split(/[；;]/).map(function(s){return s.trim()}).filter(Boolean);
    for(let j=0;j<n;j++){
      /* 台账的分工跟占位名字按顺序对齐；台账缺第 j 项就只显示占位名 */
      const roleStr=roles[j]||'';
      const m=/^(队长|队员)(?:[（(](.+?)[)）])?$/.exec(roleStr);
      const duty=m&&m[2]?m[2]:'';
      const nm=(j===0?'队长':'队员 '+String.fromCharCode(64+j));
      ph.push('<li'+(j===0?' class="lead"':'')+'><span class="phName">'+esc(nm)+'</span>'
        +(duty?'<span class="phDuty">'+esc(duty)+'</span>':'')+'</li>');
    }
    memSection='<section class="sec"><h4 class="secTitle">团队成员<small>团队 '+n+' 人</small></h4>'
      +'<ul class="phList">'+ph.join('')+'</ul>'
      +'<p class="phHint">名字是占位，认领后可改名；分工来自参赛台账。</p></section>';
  }
  const wFb=(FEEDBACK[w.id]||[]).length;
  const wVc=w.isPlaceholder?0:(w.isMine?versionEntries(w).length:(Number(w.iterationCount)||1));
  const isNew=!!(w.isMine&&mineData&&mineData.updatedAt&&(Date.now()-mineData.updatedAt)<3*864e5);
  const stats='<div class="posterStats"><span class="psVer">'+esc(workVersion(w))+'</span><span class="psItem">反馈 '+wFb+' 条</span><span class="psItem">迭代 '+wVc+' 版</span>'+(isNew?'<span class="psNew">刚更新</span>':'')+'</div>';
  const useReal=realUrl(w.url),demoReal=realUrl(w.demo);
  const linkRow='<div class="useLinks">'
    +(w.demoImg?'<button class="useLink" data-act="demoImg"><span>▷</span> Demo 预览</button>':'')
    +(useReal?'<a class="useLink" href="'+esc(w.url)+'" target="_blank" rel="noopener"><span>↗</span> 使用链接</a>':'<button class="useLink" data-act="usePage"><span>↗</span> 使用链接</button>')
    +(demoReal?'<a class="useLink" href="'+esc(w.demo)+'" target="_blank" rel="noopener"><span>▶</span> Demo 展示</a>':(w.demoImg?'':'<button class="useLink" data-act="demoPage"><span>▶</span> Demo 展示</button>'))
    +'</div>';
  const linkHTML=linkRow;
  $('sheet').innerHTML=
    '<div class="cardTop"><span class="grp">'+esc(w.group)+' · '+esc(w.award)+'</span>'
      +'<div class="btns">'+(w.isMine?'<button class="gbtn" data-act="editMine">编辑展位</button><button class="gbtn" data-act="poster">换海报</button><button class="gbtn" data-act="exportBooth">导出记录</button>':'')+(w.isCloud&&myKeys.indexOf(w.id)>=0?'<button class="gbtn del" data-act="delMine">删除</button>':'')+'<button class="gbtn" data-act="toWeb">作品网页</button><button class="gbtn" data-act="close">关闭</button></div></div>'
    +'<div class="flipStage" id="flipStage">'
      +'<div class="flipCard" id="flipCard" role="button" aria-label="海报卡：拖动旋转，点击翻转">'
        +'<div class="face front">'
          +'<img id="posterImg" alt="'+esc(w.name)+' 海报">'
          +'<span class="posterVer">'+esc(workVersion(w))+'</span>'
          +'<div class="heroShade"></div>'
          +'<div class="heroTxt"><span class="posterTag">'+esc(w.group)+' · '+esc(w.award)+'</span><h2>'+esc(w.name)+'</h2><p>'+esc(w.tagline)+'</p>'
          +'<div class="heroLead"><span>'+(w.unit==='个人奖'?'获奖者':'队长')+'</span><b id="heroLeader">'+esc(memberName(w,0))+'</b></div></div>'
          +'<span class="flipHint">拖动旋转 · 点击翻转</span>'
        +'</div>'
        +'<div class="face back">'
          +'<div class="backHead"><b>'+esc(w.name)+'</b><span>'+esc(w.award)+'</span></div>'
          +'<p class="backDesc">'+esc(w.desc)+'</p>'
          +'<div class="backTags">'+w.tags.map(function(t){return '<span>'+esc(t)+'</span>'}).join('')+'</div>'
          +'<div class="backFrame"><iframe class="webFrame" scrolling="no" sandbox title="作品网页预览"></iframe></div>'
          +'<span class="flipHint dark">点击返回海报</span>'
        +'</div>'
      +'</div>'
    +'</div>'
    +'<div class="sheetBody">'
      +stats
      +linkHTML
      +claimBoxHTML(w)
      +shotsHTML(w)
      +feedbackHTML(w)
      +versionHTML(w)
      +iterationHTML(w)
      +memSection
      +qrHTML(w)
      +'<section class="water"><div class="wstat">当前长势 <b id="wStage">'+stageTxt(w.water)+'</b></div>'
        +'<p class="wSay" id="wSay" hidden></p>'
        +'<div class="acts"><button class="btn" data-act="water">浇水 · 投票</button><button class="btn gold" data-act="fertilize">施肥 · 点赞</button></div>'
        +(w.isPlaceholder?'':'<div class="acts" style="margin-top:8px"><button class="btn ghost" data-act="unwater">撤回投票</button><button class="btn ghost" data-act="unlike">撤回点赞</button></div>')
        +'<p class="ghint">浇水决定树的生长和排队顺序；票数相同时按点赞数排序，具体计数不展示。</p>'
        +'<p class="voteDeadline" id="voteDeadline"></p>'
        +((!w.isMine&&!w.isPlaceholder&&w.rank>=13)?'<p class="ghint" style="color:#b07a2e">冷门方案求关注 · 它还在等待第一次被看见。</p>':'')
      +'</section>'
    +'</div>';
  const frame=$('sheet').querySelector('.webFrame');
  if(frame)frame.srcdoc=webPage(w);
  initFlipCard();
  hydrateSheetImages(w);
  $('sheet').hidden=false;
  $('mask').hidden=false;
  $('sheet').scrollTop=0;
  updateVoteTimer();
  if(typeof requestRender==='function')requestRender();
  /* 扫码进来的用户手动找到树后：把码预填进这棵树的认领框 */
  if(typeof onSheetOpenedForCode==='function')onSheetOpenedForCode();
}
/* 详情页里的图。
   ⚠️ 2026-12-13：封面优先用台账的 w.cover（文件路径，66 棵），
   其次是旧树的 w.poster（img/legacy/，17 棵），最后才是 SVG 占位。
   截图走 <img loading="lazy">，浏览器自己懒加载 —— 绝不开页预加载。

   ⚠️ 头像循环不能被上面的 return 跳过 —— 66 棵有台账封面的树也要加载头像。 */
function hydrateSheetImages(w){
  if(!w)return;
  const img=$('posterImg');
  if(img){
    if(w.cover){img.src=w.cover}
    else if(mediaOf(w.id).poster){
      /* 先给占位，避免解码期间白屏 */
      img.src=posterArt(w);
      decodePoster(w).then(function(r){
        if(curT!==w.id)return;
        if(r&&r.url){img.src=r.url}
        else{img.src=posterSrc(w)}
      }).catch(function(){
        if(curT===w.id)img.src=posterSrc(w);
      });
    }else{
      img.src=posterArt(w);
    }
  }
  /* 头像：真照片到了才换（占位头像本身是 SVG，无所谓） */
  for(let j=0;j<w.members.length;j++){
    const av=document.getElementById('avaImg-'+j);
    if(!av)continue;
    const p=(mediaOf(w.id).photos||[])[j];
    if(p)av.src=dataUriToBlobUrl(p);
  }
}
/* 点树/点搜索结果/点排行榜 → 镜头飞行与内容构建并行。
   原来写死 setTimeout(openSheet, 650~800) 等镜头飞完才开始建 DOM，
   所以每次点击都有 650~800ms 的空等。改成：立即建 DOM，镜头动画同时跑。 */
function flyAndOpen(id,w){
  if(w)flyTo(w);
  openSheet(id);
  if(typeof markInteract==='function')markInteract();
}
function closeSheet(){
  $('sheet').hidden=true;
  $('mask').hidden=true;
  /* ⚠️ 必须清 focused：被聚焦的树会放大到 FOCUS_SCALE（1.38 倍），
     热区跟着 visual 一起放大，会盖住旁边的树 —— 关了详情页还留着的话，
     下一次点击就可能跳到这棵「隐形的放大树」上。
     实测：循环点 79 棵时 7 棵点错，都是上一次聚焦的树没清。 */
  WORKS.forEach(function(w){if(w.focused){w.focused=false}});
  curT=null;
  if(cvOpen&&cvList[cvI]){curT=cvList[cvI].id;cvResort()}
  if(typeof requestRender==='function')requestRender();
}
function openCenterIntro(){
  const el=$('centerPanel');
  el.innerHTML='<div class="cEmblem cLogo"><img src="'+ABF_LOGO+'" alt="北京 ABF 青年社区"></div>'
    +'<h3>北京 ABF 青年社区</h3>'
    +'<p class="cDesc">这棵水杉代表北京 ABF 青年社区，是整片森林的中心。各小组的树一圈圈环绕着它生长，相邻圈错开排布、前后留出空隙，让每一棵树都能被看见。这里是创意汇聚的森林之心。</p>'
    +'<button class="cBtn" id="centerClose">继续逛展厅</button>';
  el.hidden=false;
  $('mask').hidden=false;
  el.scrollTop=0;
  const b=document.getElementById('centerClose');
  if(b)b.onclick=closeCenterIntro;
}
function closeCenterIntro(){
  $('centerPanel').hidden=true;
  $('mask').hidden=true;
}

/* ---------------- 海报 / 照片上传 ---------------- */
const filePicker=document.createElement('input');
filePicker.type='file';
filePicker.accept='image/*';
filePicker.style.display='none';
document.body.appendChild(filePicker);
let uploadTarget=null;

function loadPhoto(file,target){
  if(!/^image\//.test(file.type))return toast('请选择图片文件');
  const fr=new FileReader();
  fr.onload=function(){
    const img=new Image();
    img.onload=function(){
      const isPhoto=target.type==='photo';
      let sw=img.width,sh=img.height,sx=0,sy=0;
      if(isPhoto){
        const side=Math.min(sw,sh);
        sx=(sw-side)/2;sy=(sh-side)/2;sw=side;sh=side;
      }
      const maxW=isPhoto?240:1100;
      const scale=Math.min(1,maxW/Math.max(sw,sh));
      const cw=Math.max(1,Math.round(sw*scale));
      const ch=Math.max(1,Math.round(sh*scale));
      const cv=document.createElement('canvas');
      cv.width=cw;cv.height=ch;
      cv.getContext('2d').drawImage(img,sx,sy,sw,sh,0,0,cw,ch);
      const data=cv.toDataURL('image/jpeg',isPhoto?0.85:0.82);
      const m=MEDIA[target.id]||(MEDIA[target.id]={});
      if(isPhoto){m.photos=m.photos||[];m.photos[target.mid]=data}
      else{m.poster=data}
      saveMedia();
      if(target.id==='mine'&&mineData){
        mineData.poster=data;
        try{localStorage.setItem(MINE_KEY,JSON.stringify(mineData))}catch(e){}
      }
      if(isPhoto){
        const el=document.getElementById('avaImg-'+target.mid);
        if(el)el.src=data;
      }else{
        const el=document.getElementById('posterImg');
        if(el)el.src=data;
      }
      toast('图片已更新');
    };
    img.onerror=function(){toast('图片读取失败')};
    img.src=fr.result;
  };
  fr.readAsDataURL(file);
}

filePicker.addEventListener('change',function(){
  const f=filePicker.files&&filePicker.files[0];
  const target=uploadTarget;
  filePicker.value='';
  uploadTarget=null;
  if(f&&target)loadPhoto(f,target);
});

function fx(w,cls,life){
  const p=screenOf(w);
  const d=document.createElement('span');
  d.className=cls;
  d.style.left=p.x+'px';
  d.style.top=(p.y-8)+'px';
  document.body.appendChild(d);
  setTimeout(function(){d.remove()},life||900);
}
function syncTree(w,action){
  refresh(w,true);
  const st=$('wStage');if(st)st.textContent=stageTxt(w.water);
  if(action==='water')fx(w,'dropfx',820);
}
function water(){
  ensureDailyQuota();
  const w=WORKS.find(function(x){return x.id===curT});
  if(!w)return;
  if(w.isPlaceholder)return toast('该组还未提交作品，暂时不能投票');
  if(Date.now()-(S.lastVoteAt||0)<5000)return toast('投票太快啦，请 5 秒后再试');
  if(S.myV.indexOf(w.id)>-1)return toast('今天这棵树已浇过水，明天可以再来');
  if(S.myV.length>=3)return toast('今天浇水票只有 3 票，明天再来或先撤回');
  w.water++;S.myV.push(w.id);S.lastVoteAt=Date.now();save();applyRanking(false);syncTree(w,'water');
  logEvent('water',w);
  treeSpeak('收到甘霖，精神抖擞!',w);
  toast('💧 投票成功 · 感谢认可，树又长高了一点');
}
function unwater(){
  const w=WORKS.find(function(x){return x.id===curT});
  if(!w)return;
  const i=S.myV.lastIndexOf(w.id);
  if(i<0)return toast('这棵树没有你的投票记录');
  if(w.water<=0)return;
  S.myV.splice(i,1);w.water--;save();applyRanking(false);syncTree(w);
  logEvent('unwater',w);
  toast('已撤回一票');
}
function fertilize(){
  ensureDailyQuota();
  const w=WORKS.find(function(x){return x.id===curT});
  if(!w)return;
  if(w.isPlaceholder)return toast('该组还未提交作品，暂时不能点赞');
  if(Date.now()-(S.lastLikeAt||0)<5000)return toast('点赞太快啦，请 5 秒后再试');
  if(S.myL.indexOf(w.id)>-1)return toast('今天这棵树已施过肥，明天可以再来');
  if(S.myL.length>=5)return toast('今天施肥票只有 5 票，明天再来或先撤回');
  w.likes++;S.myL.push(w.id);S.lastLikeAt=Date.now();save();applyRanking(false);fx(w,'likefx',900);
  logEvent('like',w);
  treeSpeak('营养到位，努力抽枝!',w);
  toast('🌿 点赞成功 · 感谢认可');
}
function unlike(){
  const w=WORKS.find(function(x){return x.id===curT});
  if(!w)return;
  const i=S.myL.lastIndexOf(w.id);
  if(i<0)return toast('这棵树没有你的点赞记录');
  if(w.likes<=0)return;
  S.myL.splice(i,1);w.likes--;save();applyRanking(false);
  logEvent('unlike',w);
  toast('已撤回一个赞');
}

function renderRank(){
  const list=WORKS.filter(function(w){return w.isCloud&&!w.isPlaceholder}).sort(function(a,b){return a.rank-b.rank});
  const rows=list.length?list.map(function(w,i){
    const cls=i===0?' top1':(i===1?' top2':(i===2?' top3':''));
    return '<button class="rankRow'+cls+'" data-id="'+w.id+'"'+(w.isMine?' style="border-color:#e8d5a6;background:#fffbf0"':'')+'>'
      +'<span class="rankNo">'+(i+1)+'</span>'
      +'<img src="'+posterSrc(w)+'" alt="">'
      +'<div><b>'+esc(w.name)+'</b><small>'+esc(w.group)+' · '+esc(w.award)+'</small></div>'
      +'<span class="votes">浇水 '+w.water+' · 施肥 '+w.likes+'</span>'
      +'<span class="lead">'+(w.unit==='个人奖'?'获奖者':'队长')+' · '+esc(memberName(w,0))+'</span>'
      +'</button>';
  }).join(''):'<p class="rankEmpty">还没有提交作品，提交后会出现在这里。</p>';
  const allGroups=groupRank().filter(function(g){return g.works.some(function(w){return !w.isPlaceholder})});
  const gs=allGroups.slice(0,3);
  const podOrder=gs.length>=3?[gs[1],gs[0],gs[2]]:gs;
  const pod=gs.length?podOrder.map(function(g){
    const i=gs.indexOf(g);
    return '<button class="pod p'+(i+1)+'" data-id="'+g.best.id+'"><span class="podNo">'+(i+1)+'</span><b>'+g.group+'</b><small>'+g.works.length+' 个作品 · '+g.best.name+'</small><em class="pvote">浇水 '+g.votes+' · 施肥 '+g.likes+'</em></button>';
  }).join(''):'<p class="rankEmpty" style="grid-column:1/-1">作品征集中 · 提交后自动参与排行</p>';
  const groupRows=allGroups.map(function(g,i){
    return '<button class="rankRow'+((i<3)?' top'+(i+1):'')+'" data-id="'+g.best.id+'">'
      +'<span class="rankNo">'+(i+1)+'</span>'
      +'<div><b>'+g.group+'</b><small>'+g.works.length+' 个作品 · '+g.best.name+'</small></div>'
      +'<span class="votes">浇水 '+g.votes+' · 施肥 '+g.likes+'</span>'
      +'</button>';
  }).join('');
  $('rankBody').innerHTML=
    '<div class="rankHead"><img src="'+ABF_LOGO+'" alt="ABF"><div><h3>线上人气排行榜</h3><p>浇水每人每天 3 票 · 施肥每人每天 5 票 · 小组按浇水票合计排名</p></div><button class="x" id="closeRank">关闭</button></div>'
    +'<button class="clubCard" id="clubBtn"><img src="'+WECHAT_QR+'" alt="微信社群二维码"><div><b>微信社群</b><p>扫码加入 ABF 社区群，和其他队伍一起交流。</p></div><span class="go">查看大图</span></button>'
    +'<div class="rankSec">小组人气榜 · 前三名</div><div class="podium">'+pod+'</div>'
    +'<div class="rankSec">全部小组排名</div><div class="rankList">'+groupRows+'</div>'
    +'<div class="rankSec">作品人气榜</div><div class="rankList">'+rows+'</div>'
    +'<div class="rankSec">数据导出（管理者）</div><div class="fbOps" style="margin:0 2px 8px">'
      +'<button class="exportBtn" data-act="expBooths">展位记录</button>'
      +'<button class="exportBtn" data-act="expFeedback">反馈记录</button>'
      +'<button class="exportBtn" data-act="expVotes">投票记录</button></div>';
}

const SPECIES_KEYS=['oak','maple','willow','pine','ginkgo'];
const SPECIES_INFO={
  oak:{name:'橡树'},
  maple:{name:'枫树'},
  willow:{name:'柳树'},
  pine:{name:'松树'},
  ginkgo:{name:'银杏'}
};
const SPECIES_PREVIEW={oak:'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAQDAwQDAwQEAwQFBAQFBgoHBgYGBg0JCggKDw0QEA8NDw4RExgUERIXEg4PFRwVFxkZGxsbEBQdHx0aHxgaGxr/2wBDAQQFBQYFBgwHBwwaEQ8RGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhr/wAARCAFoAWgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD2i4nkErAOaj+0y/36Lj/XvUVcQEv2iX+8aPtMv981FRQBL9pl/vmj7RL/AHz+VRUUAS/aJf75o+0y/wB81FR3oAl+0S/3zR9pl/vn8qi60UAS/aZf75o+0y/3z+VRUUAS/aJf75o+0y/3zUVFMCX7RL/fNH2iX++aiopAS/aZf79H2iX++aiooAl+0S/3zR9pl/v1FRQBL9pl/v0faJf75qKigCX7RLj75o+0S/3jUVFMCX7TL/eNH2mX++aiopAS/aJf75o+0y/36iooAl+0y/3zR9pl/vn8qiooAl+0y/3zR9pl/vmoqKAJftMv980faZf75qKimBL9pl/vGj7TL/fNRUUgJftMv980faZf7xqKigCX7RL/AHzR9pl/vmoqKAJftEv9+j7RL/fNRUUAS/aZf75/Kj7TL/fNRUUATC4lz980VEvWigCS5/1zVFUtz/rn+tRUAFFFFMAooooAKKKKQBRRRQAUUUUAFFFFABRRRQAUUUUAFFFFMAooooAKKKKQBRRRQAUUUUAFFFFABRRRTAKKKKQBRRRQAUUUUAFFFFABRRRQAUUUUAKvWihetFAElx/rnqKpbn/XPUVMAoopaQCUUUUAFFHeigAooopgFFLSUAFFFFIAopaSmAUUUUAFFFB6HHJxxSAKKxPD2q3l5aTf25brZXMM7Q4LYEmOhA/GtyhO6EmpK6EooooGFFFFABRS0UAJRS0lABRRR+FMAooopAFFLSUwCiiikAUUUUAFFFFABRRRTAVetFA60UgJLn/XPUdSXH+ueo6AEopaKAEpaKKAEpaKKYCUUtFACUUtFACUUtFIAooooAKinuobVA9zMkKE4Bdsc06WVIUMkzrGg6sxwB+NQNeWvnCJ2DSKf7hOD9cYoAjEh1FUk0+9RbfJDMiBiSD0yelZWnXuunX7uDVUsINNUZg2y5kb0x6+/FVtI8S2TWGr3EJiS2trp1R4ssJGY8EHoSW7VBqetWltYRtr9swvI4Ee4uooBIlsT0OT3z/CKz5k1e5k5J63N260y2udWhvLwvugAEO5gqA59OpPNZ7N4juPFOFSKz0GBOXcBmmP4Hj8egFcBdS3suhat4g1KKG8tMh4L/zSjbQcEqnp7YHesJfHeo69ZrDMrQ6Tsw4tLgiS4X0Yt0J4yaxdRLyMHVinqrdT2q91G+kjnj0O3hubmIod0sm2NlYZyCOvSszV/E2oeHr6x/tbT0bS7iPE13C5Igm5wpB6g8AH1NYHw5eCx8PaheXV39kZF2EPICI1A+U89+axdUim1Dw7b+dqs2oyGQXKkvmNF7DHUt/Kq9o+W5Tqvl5u56Z4a8RQeJ7Jrm1guLfY+x0nTaQcZ49a5zVfiZb2rJDp2mXlzctP5DLLE0SxvnHJxz68dq5+e9sG8N2N7ojG21IuRJbpOcsenJJ6cfrWMnjnX73XozfJbxXungEQRHesgOcngkHjril7V2sS6zSsz2xblElS3mkT7SYvNIAx8ucE/TNZGl62NX17UI7K4im0+0hRMowbdKSSTn2HFcd4N03xDp+tpe3gN5BeR+WTK/MEfLbcdVPPTvXUahZHw9+88KaPE13eTZncL8qjuTz09hWik2rmym2uax09LSKGCrvILY+YjpmitjYWikpaAEooxR0oAKKKKQBRRRTAKKKKACiiigAooopAKvWilXrRQA+5/wBc1R1Lc/65/rUVABRRRQAUUUUAJS0UUwCiiikAUUUUAFFFFMAqpqf2oWUp0+aC3uFG4STqWQAdcge1Raysr2Jjtr4afJK6xiYqGIycYXP8R7GvP/inbalpun2U9rrbw6cpSCS2lfmRvUt/Fnvk1nOXKjOcuWLdiVtG1LXtQjudeuWuLHzmgube3Qqm5cFCMn7hz165NWtQ+JFrHd2tlFZzCF5TDOrkLhMbfwwf0FJp/wAQfs2oLZ362ro6JsWzbdsJAHJ6H6VgfEuIm8iksXjeON0ISJQGVmPQ8c8mudysrx+ZzOdotwfqY/jfWZ7yaO10qzNlp8DulmoULFIFIBk2jk9wM1jz+NNcuNTWC11iO3mEil7RIFMbuBwAMcj1FWPFby3WoM/jmW5slSJdx08gKY9vXJ6ZPYd81xukaZZRW2majp1+0s8V00NxCysdu4/I+/0wR+INZvmcm0yFGdSb5Wdlp2uXWpO0WtC1uLDyLpZYmlVAJG6sueMg4AHpVjSYtK8GeELaHVNI1HUBq7iaE+fHsO1uDkcoO+O+K4LVTb6dqOoQ6lGt1HavJFvwflAJzjHTOOvWt/xT42tdXjtriyhkt4Y4kFtbBdw2qoxgemc8UczQSn77LMOi+INT15Es4YrzT7iZDIiAqsUe4HHsP1xWgni7XPBk+oWUdsGErbUtZl2eSzHl1OMhcdqxLfWNT1e20xMG1tQg8wW7FBIwJO4g4y3J/DFLc+Lr2212G8itVvZ7WMRMbgGXpkA7T6CknbqZJ8uz1G63r2taidPvwEhe0XyktcA+YjEnIH8Q6jPNbel38mnb9Q028fTbnyQJoobIysufu7s8AFuOM+9cjdMdeuLTU9RlRrdLwyqdu0KO67B79hVi8v7W71pJGmujpyHbKkT7HI6/LkevrRfW5a973l0PY/AWtXFuWj1Sw1aXUNRm8yS4mh+RuONrZwRj6V1mga1fanPexahpk1mIZmWOQj5WUevv+hrjn+I8mm6DYz6baLqJcCMQpKu+IDgl0GOMdCKm8Sf8JXqNx4eu9JupYrWfa9zbQMEjUZB+Z/vYIPP8q6YyS2dzpjJLZ3PSaxPEXiBvD62ztaPcQzNtLqwUIf8A9WfyrRtbZoWeaV5PMfllMpZE/wB3PSvPPFkMM2jf25pFxLqFtHcsxt5Zz5aqCVIVRz97mtJtqOhpUk1HTc9MVg6qynIYZB9qRnVCoJwWOB7muM8L+PbfVtMEt5bNZtGBEFB3eY4XLBfXtXRWd9bapbLeqXiSJtx8wbdmAc/oetNST2KU4y2Zp0VzV74ggv7uzsdF1e0SWV8uy/vGK/3V7Z+tdGjK6gowdexBzmmmm9BqSlsLS9qKKooKKSlpAJS0UlABRRS0wCikpaQAvWilXrRQBJc/65qiqW4/1z1FTAKKKKQBRRRTAKKKKQBRRRTAKKKKACiisptYWXXBpNtFJI8cXm3Mw4SIfwqT3Y+npS2Arazc6PPqWl2uo3sa3UNyJ4bcNks+CFyPqc1wXxA0G78T3y6e17bzXSM80diJ8kDjHyYx0H15rsNf07SoL43otoINUmUeXfS4CRsOh5PX6CvN7bLeILi/1W+vLa8gjLC4sYPM88jszqCBnpnriuao/svqclSTvyvqckI4GSa31K1iM8cyyR3CuVK4GNu3p15+tXJPFmqWl7aSXd7M9taxMY9rAsnO3Bz64/GrmpRab4i1Z5rmyms7dz5lxhj5jM33mJxxg9gOlYOm6TYQ6kyXk0mpaSdwSRo2VonByrDJ5I/umud+TOVKNn7x1fiaxsNP0s/2w0xmltI3hR8goH5OT0wM9PU15y0jaTBGkVs8NpqcYhS4YDMfzZDp6N/Q4r0DTNDhuby/k1m2vdQ09IMbriU8LnjaAfmdumO1ZupR6dN4Jsob2zuNOn06Rs3DAlZRnAXnvz1HAxTt2KitbxOQ1O2tf9KitnMrlsTOwyGG0Zznjr1PvVSwt7u98+5t5/JFuEQKi52sfu/dAGcA4FWbEQLbXpRJFllUtE5BKlSMZb8QOO+ahhimayni0uGW0t7dldpg21nlQZVm7AZz780ttzVQcZe87PQvarrF7fpEL66mv/skRtIpYkCkHk44xgitD/hIrmGxi017EX6suzz37J746nnOawtRtVtdTshbahLqKM+6UAGJInYAEjPXqc8dq7rXNPsfCPkWup27Q3JufKe4eXKOAgZSg/2t2Dn04oab1MqnNPXojiTNa6XGkkk8sJDFSYicqM/MQPWul8N6TDr2munh8ozXuprLJ/aGST5YyFB7KTxioryGBILy1l2QzebskiZQWXcckbj0966DwPc22hXlzf2MQuLZJo7WNJpMok7KSH2qCcHAHFENWVQfRb/obEI0i01i90i4ie28RT3CCKIyF44w/wA2egxk8YxWp4sh1SXTrW1jhuBPbh47tocFGXOQcD/AVW0y6MOqXN1c3WnajfXEbzQ37Io+z3O3kEE7lUAFQD7VHF4m1vxF4K1OaXUbbTnF3HCZo7cl+cHtjGT1bnHpWtk7lWi01sRTa3qF1q1j4e0+91C2dgplibBaMlctls/dA5weayNTLCO3k+22wsLKVrJUhyHcgljLg+ue9ckj6pYa39tjltFkgkMiSqzyGVhzlg3XNXdRvrhriXUbq2hh1R3BuLaOJohHkZ3bW/iPX05rJu6Mb8yZ2MPjnQZFtR/ZsFoLWJzas8p+aY9CR3BbmpvDXxE1e8ivtO1Oym1K5ljbyyUAAJ4G4HChB+tedQvMkH2p9Oc3EbFAyxbUCkZBPvXXaN4XuLq0t5NV1QWDXsTXCwzI4/dLnLZHHTJx6Yqoyk3oVCc3KyOo0nxBZX4NhqujS2mvANCbnS7cMgX1UqccivULO2t9MsobeLEMEYCqHb+Z9a8K8NeLYvDtnqVu8V06XON0kWA0UYBAZQexyDnNa9xqt38QbnSrYyFIWlJhREIDjB/eSc8YAHTua1hNJeZvTqJLzPaKK4zTjafD/Rw+q3t3dLOVBdsyjeFxwR0zjpXRaTrVnrumpf6e7yW75GChDAg4II9a6FJPTqdSknp1NAHcoI6HpS1Gs0ZJXeAwAJUnBA7cVJVlBRRRQAUUUUgCiiimAo60UL1opASXH+ueoqmuf9c1RUwEopaKAEpaKKACiiigAooooAKSlrA1PxFPpmsW1lJplxLbXAwt1EN4De6j0qW0txNqO5uu4jRnbhVBYn0Arz3X/Fk+qzT2XhG1a+jtFWa7nSIMhz0VfVq7S8snu7bZdPI5XJ227mLzBjoef61yun6L/wAIXcyzeHtOxZ3pVrmW8vQiw4J+ULjJPPFRPmenQzmpS0W34lH4j3ej3GgWiXDyRX8sQksYh8uSSud3bjuOtcJda9d+D7m/sYtYdoAIxI6IFO7AIIwenNemTeDrDU/EiavFcSCaBvOksZUBy2OOp+XP5VxnxK1m9Xw19o17Q1spWuTsgiKyyrCRhWfHTBH05FYTi3eRz1YN3n1OetJ7vVtZ01ry58y6vLQyJhyzSqhbtzliB9OlZELql/qCarMZYY70Rw27htwV1yzt0A5AHrwarQaZqd/EdY8Nxy3d5poSfdBxIik/wD8Oa3k8b6br+s6tfX+kJZm7slRYrtwSs4wN2V4yRnj2rLlVrkypRSvfdf1/XUZrmqXtrPcafHMse1l8p4x95cDGD/EM55Fbmr+LdLf4cw6NtSXU5V8i5R1KNHh8nJI7kdPesu/gu9dtdGD30dzHFbnd5ihWiAYnbuH0zWPqVtp98bmC6vJYb7YXtWiw6O4HRm6nPYjvQnbYmD1tDdmbBqUOlzOdTmwroYicgrt7KfTkVn3Us2oaj5Eri70qIxyTrA+0tuAJUHH3gOCeRT9d1SwstPuUlD3OozKDKkgyfMwMkse3ervhy0VNY8q48qWO0sjLNJbndFJGED8dMckD6mpSv0LqQk3zRWmlv67G4+jweMNe0aHwzbwxafbIsMsU04XKBvmaR+CxPTjnpVvxXodtAY5dI1W21jU5JngljuJziBF6Hcc4Axj8a0vhvpXhmDTX1XXmtxdX0jiz+0yEoWxztHfHTd/WuJuvOtdSk8tHurZZT58UM2x5QDxjPPvk1o7ct5dROMeVue5pJdya1pk8E0NrI8AEt1dom8xgDAz2UE9SeTisiPSp5NBna0mEbpN5zOjbfMZTx06AVqyWrjQNVt9IsJ/sN1cJJcXLffEZX5A49AxPTvUOn6Bq7aBZQaVBNdLFPM7yIMlwAODjsO31qH5GfvJe69d/6ZqahqPhs+FbPVbKzuU1DUkM4kQfuVkVgrgjJI5z1/KtLQdW/wCEc8IXkeu3631heqJLNbeMSSRPnLK44wenJ9a5Sw0S+lktrd4zDp8Es0kqYKld2Mgqfu5ODxya7H4XeFtOvNTubu51FLyLTp1iWCU5R9y7lOM4yDnj2q0+aWh0w5Jtq3/DdbnBJplzqfiG5vXjOmiCNLuKKZ24UkbVyOjdTk1093JeKYdas5IjdZH2qe4m3tNGwKYwfvAc8jkCuo+MWrW+orBYaLM01+hEzpCVMMqA8rLgZIGPoK4rV7R7XVoLvUdXsL+5lgWGaysYcQ2yAEgRsDjg4UnqT1oklG9mYyioXaexo6Q0ukzWM11OLyF7rZHpzKfLxjAkJPHI6A+1dZr3jiy8SzldK025nTT7WdzN5RJRmQrtAXgDnqT2rzy9khuLuc3IlmggsDJAysfLeTjgjHYZGPUdau211YeD/C999qknm1XUbTyoI7bKxxI38TMODwenJ4pQbWg6blGST0uS2ut3l7Zw6bd7LyFI1ZGZBuVVXlN2AduODmt/T7aLxKt1J4FvL7Q5IY0kEJiDq0u7ozYJCHqAOOuc1S0Xw/a6X4E/trULVbprt41WWSQytnzMKvlgY28dPXrUlt4pm0xr7W9O1S2+1XLES2kcQ2lQMBiRwBnOMU17rTbC3LNXe/X/AIJ3d5pMtr4VsNBvZYf7Ru5B58cLnEx/iKsw+XsasTAeAdE0xYHtbGyWYJdCRjIWZiOQ2M54PauOTxDewT6ZqFzd29xfzKDHJdl0S33ZBYqMdQOPrTfFviO01uytTr7yTpAwZbO1jKmQ/wATFjx09Kvnjv1L54a23PX7SG1aSW/syHN4qMZA2Q6gfLj2watVjrfxzaBbXmlTwWMMkKmD7QAEAIwoPPFaNgHFlB5spmkCDdJkHce5yOK6kzrTJ6KWiqGJRRRQAUUUtAAvWilXrRSAkuP9c9RVLc/656ipgFFFFABRRRQAUUUUAH1ooooAztdm1GDSrh9CgS41DAEKSH5ckjJPsBk1LdX9pZrFDqV1DA842rvcJvOOcVYkaRFcrHv2qSoB5Y+leceIraK/XTPEGs21zY3sP37JbdrkPtbjcB90f41nJtbGc5OOx3UFzdfbxam3P2WKIF7lzje3YKO/vWbqH9iRXcq61crcPcRshE8mY0XuoHRfr196khv5dXtowZUga5s2lW2CkSDIwOT7+wrjdOtltfC82o6toIubmaQtFCN8hYDgmRjnGeeKmUmtiZSlHY5ybXF0Ky8Q2fhi6ivUnKpHqVtOXa2cniNn74AOCKLrQLr+y4TP5vi6aFGk1WWO4CMmeQq5ycD16cV0ng34f6fBp+p6reWaR2WrEXSaVCu1IAMkAEYySD0rm9E8VTeAxc6hFD/afg+5kMbNF889jKM7Vc/xAjFZOOyexPI6stepD4U8RWuhw6q/h6xkinurmH7HA8hfy1A53N1JJPT3rnJfA6X8kt7exXdnqFxO5NuY8Ap1LDPfOR+FepfCW1gu/CFndS2UM9xeXE1y8jBT5fzkLnuOBwKq6xqV7qzajDLI/hq4iIURyqNl4gznDEZUEZHGO1S4PlV2RUpy2lLy8jkfDOhwf2Jc3Ph/XmednMHk3FvuaA4IcFccgg5DCotQdfEWl6XpzxW9tc6ezQxT28ZDyYQkfKcdSB+dZ9/qVhoGom7ghNiJIxA8DT71LA5yr+hx0PSurv7XRNam8L3WiXk88GrXXky+dIZHidAGKnoc9sZqVqtB04yi+amtEeT3OkaldRSOBHcaieYlmAwGUZAPtWVqHie60q3ntWtzBeXsa28qxnBQFgXUfXGK9Rv9NF94/wBa07SWITTICQF2oAigBsk+5+prznS4rbWfiPpFpLlYZL2MTPKPfnI/DFTFNSsdFKPLJRlHZbnrcuj6lZeCdO0u0nF21nMiSxwjiDcNyjdgfNk4bJIrM8PppOo2eta94quEWCRmtrZY0w004HzEBeSAcD0r1nXNQPhqeV3TTU02TOyEErMXb+LH3SM968Kt/DN9qlotjqTW9nCbmRbe6XK43vlpc5AIBxjntWk0kznko3cm7vsZus6jqvh17yz1SG7sWvrVBFG7fKQGDKfcdffNJ4V8T67ZlYdD1G8tZJps3BiClWXGMhCOo9c1ueLNQh1DSdKtvEF7aajdaYkkZvouGuCG2AH14AOR1zVjwnaW3hzQv+EigW31WwSX7NqsbjEtsrcDaf7pypyOeKlLW0ehpGCqQ9xWa/qxMs+maFqDyCfUNZvJnzJaszOZ5XGN3AyT3wKTX9EmtfEjXfhqePSo3jhWW2ljYLHJt5coecgHIBGc81f8B+JrXTNR13UbqRLtIbZninC7lj2thAhx/ESAM4qj4Wh1TVvEVxfXmnx6zLcbvOWSVlUF+N2VBxjseMUlstdWRGLgruVm+52kd3o3gbw+l3BanX7m9BjuJ5SB5i7sHcp5xkjgCs6+sW8drHPpulQ6bpVim2QRssR3nk446Zx26V0Nno1xoOpXmkx2MF9p998yyXKgLCx6AueXA9ql1yz1rSIGgttRiuGnspUFkLVVgiVEP70seQB79TWtm1Z7EuLno9u3meH+Jtc1lAt8mnRWcUcpsba2Ef7ojO4qCOp6sT710lrejWPDWsGCxt75rWAObr5lFswH3ACOWJOMexrhbrUL1r7SJ4JluHtv9IRnO8ea3AG3pkAA169oE1lrrWvhfRrNzaIvn3k0o2NLNwXc49M4FZaPV7mk4Rg05Jc3b8PuOcPjLVrPwxpKCGK0soU4ihYhnJ7tx16nPvWpc2PhkzaLceHYlL7kury42BnQ8YQjGAF5OMV1+n+GtAi8TXdummRzafp0bCeWZmlCtt3c5OBxntWD8P5tLt9K1XUpreSOz8QX0kNlBb/eW2Q7RgHsTnNWovdszjCWs20v66HYzL4cSa08Q3aXF616/wBnjeVQy7ugyvAHTik0O1tofGGo6cdMtMW0O9JRvJCv1HzZHNajPp8Fw2kXkMS6db2a3MctywYK24rjk9Rx+dZGl3V1/bsd3Frun6jZzYSVvMSIyHkbQvXgnitXo0W1ZrT+upP4g0iE6dcz/bEn0nTULDT0QMoKD7pNdNok0lzpdvK9mLEMgKQqwO1McdOnHaq+l6Lp+lrcWNmN0bZeWJzuJLk5JPvyPwrF8QeGdV1m5W40/Uf7NktlaKMYOHGeDx04OKuzjqkXZx95I6hr+2S9SyaZRdOm9Yu5X1qzVOzsjHHbSX3lT38UWxrgJgnjnH1q5WiuaK/UKKKKYwooooAVetFC9aKQElx/r3+tRVLc/wCueo6YCUUUtACUUtFACUUtFACVxXiLWtR1G+fS/DELzm1YG+kRwhj9AD3PXIHPFdtTViRCxRFQscsVUAk+p9amSclYmUeZWOHh8W3+my3dvdWgvIbSIMJRLh3J6Eg4yOew4qeLSJmsNXv7q8vIDquyWO3MmWtpSNpRSOqk44qexv8AUNW8UalYanpsJ0i3jZI5TDne2R1Y+3YVjeJvE93pNzb6R4aNrd3CYOzhUHXCHB4x1z1rG6irt3RhdJXbujldSm1DwnOsN7HdQ3MMkclreY3W4OTlGb/a6BR613X2uy+JWgXFjb3VzpcgA+0RKAGB7Z9Uz6daikuxqXgqabxzaWizxMz/AGd5wFd0+6wI5BOK5JZr7wjex+LGjt7Wx1ZQggyQkYLZUH0JA47dan4PQIrkXKtvxOi1i11rT7DUVbXIoltLRcpHH8zRgYJEa/cBIIzXnHhjXbLTLG+0+K4kmhmi33emzRfJMHO3CnGVYAg89a6Xx3Z6lF4pt9S8LFnv54ALi2iHmMcjow6MCMflWdrdxq9hpgXWdJtLG6ubq2knubRB++RSP3bHnBAUcD0qHZO/YiPKql3fQ1PAPjD/AIR+wutAnsv9Osrj/UDCssbc4IHOfT610HiaTSZvEOmy6lbXMt3OkaG13bBGCThmIzn0IrmtbaHwt8QdJ8U2s7z6dqoKXEsmeQcAjkdBlSPpXq2qzRWk1hcm1W4dpxEJQuTGjA5b6cVootq19jolTdk76dDltS8KDWPDmqafL4f0+2kO42w2A5fOePT614xe+H5/hv4n0LVDbXDW5ufOCg7VZlGHwp7jPB7ivqMHIBByDWD4q8K6f4osfL1OEyyQJI1uwYgo5Xrx9BVSp9VuXBcrTueSfDDSrPxZr3iDUpmuJpFUeYsnyiRyxZd3qMjOK4vxX4afQfFb3eroxu5D5jrCBgFs4kBHv2rqfhp4jsdG1eaOW4lgW4iYPjOxZF4y4H4gVL8QNGsL/Upp9E1OOaznQyPGST5T5zwT2J5+ua5nbkv1MpOMU7Nr16r+tiPxPr0niz+xbWzkuJ76SNIQrIF3n+NjjqoALdePau20q+0efQP7G8qK4a6227TGM+UB0HXldoGQPXvXBfBnTL/U76eW2nTbYOYRLuDPHG4OWUMMHpjP1rpPH7XHhfS4P7PuLF7We7ZFgt48SzSYIy56DAJBwB1FXFytzGfLOF29+p5zp/g5tf8AFwtNFRHsg0kkCORjao++T7kD86v+ItOtvDetNpE7pLZM0TXc8AJUN1yU/i25ro/BOoN4c0PxD4kulhg1dttraW0nOyNeScDnBJ6+1dr4q8EW/iLwXcXMMK2+rvbLdrIvAEgXcwHoG54pKHMr9RxpptL0v/SPmma/Z0vIY99taSzgOqjAkVWyOP1xXt3w58Otrfgy5DyyWVpq96oSaOQ+aY48rsC9AOCTye9c/wDAfw5Z6/PqE2s2yXEVkVZElG7944PJHsAfzrtPh3qVt4UvdX8Maq7r9jvHls8Rs+FbhhwDgcg/jVwjs2d805Jp9DvIPClmNJtNOvpJ9QS2/wBXLM/7we2R2rjfil4n0+38O6noGn3rw6rJCsW5AT5aZ5DN9M8V6HqOqWulWcl1eyiOKNC5GeSPYd6+cPiDfjWbnVtcvZwFljS2sbQDbtyfvEjqQAT9TV1Go6LdnOlHnUU7NnK+H5ILOQGC6SXOAQAFIAPUZ6ZNe8+FNQ8L+D/C4vr29hF1egzTnrM5P8CjrgYx6ZFfOXhZX1WSaBIWMglCxBMEyjsMdT3r6H8HfDGXP9o+MX8+ZwDHZZysajorH/2UcVjTT5tETaXtZSf4/wDDHA/8JHqHiiLUdP0q7uLHRbmRjcSNHh2RicIW6scdeeldb4f+F3hnTdK0+3vJ9T1L7SW8lLaWRU2jkkr2Hr2r1ZbTT5InshHbyRx43QYU7PTjt7Uq6ZbrqX9obSbgQCBOeETOSAPc1sqbW+o0pLRPQ8q8e+ELLR7e1tfDOkyG7uVZVm3tISR0QbieTzXQfDrSYTpijWfDsNhqcLb9z23OM8EM2efp0rvDbRGQSMgZwcqTzg+o9Ko6/e6jYac02i2I1G6DACIvt4Pf3xVcijJyE01NzbLrxxRytcybUcJtZycfLnPNSI6yKHjZXQ9CpyDVOFbm80lRqUEcFzLFiaIYkUHHI9xUunRCCxt41jSIBB8qLtUH2HatSyxRS0UxiUUtFACUUtFAAvWilXrRQBJc/wCueoqluf8AXPUVABRRRQAUUUUAFFFLQAlRziRoZBA22XadhI6N2qWkoA5ptav5bi30660W4d5YSZJeBEJB2znp3rkl8JvqEj2ct5pB1p52lnMMQV44x2+UDPJ5z7V6dczm3t5JRG8uxSxROpx6Vz3hfT4jPfatJpkllc3czMrzn94yHB5H8I9qxlC7s9TGUW9LnH+H/Aui31xqket6e0E8GAZELxqQMgtnOD+FLP8ADjw5qkAh0e8ubuySTN1G1yZAFxwV3DHB7V6DqOqy2Wpaba/ZXmt7xmRpRyEbGR/Wq8MWqy61OsjRW2kQnakSRjdLkDknsOvApKEUrGkZSirJnlmreEfE3hDUbK88N3a6mVDfZ1dcyhAvKlT94YPY9q4/xF8Rtc1eCDT9T0m2hW1ulml+zQtHIQucqVPHevpnbFOyOyAyQsdpI5Q4xx+Fcb49stFv5bOz1fQbrUprw7VuLOPDxDIBJcc8ZzSlTsnZmvNBJ8yOY8R6pYePfhtdS2FzFPe6ev2lbfy/LkSNeqlP93PI44rqfhV4mXxR4NspmffcWg+zTc5OVHyn8VxXnPiH4N6voYefwvctfwKCNu7ZMqnqPRhiue+FHiM/DvxHe2Otxz22nXagSIyHMMgPDY64xkGhSal7xu4pwtF3PptW3E4B47kU4cMPTNQ2l3b39tHc2U8dxbyDKSRsGVh9aqatJqUcUX9jQxSytIBJ5rYCp3Nbt2VzlbsfNE2jXNt4w1TT7BQbl7qdYh0ywyQv49PyrJuvGsut6TDow01be+t32XlyIwqugJK4778n5vZR611fxE1E+GPik1wPlAuYLoEeh25/kavaLbWOt/GaQRWsEmmT3M8zIF+Viq8H8+a4+VXZ2ShCXvtdDl/CSDSPELWP9u32j2lwpWaS1YFsgZCg/Wm+K78ReI7eDw1NPcxKVWGW4OZZpGIBYjHGTWZ4w06bw94n1O0hlZJba4cwt6A8qR+BFdN8G7O78V+KdPl1IJLFpEf2mR9vLP0UH8efwqUm7RM5QkuVvVW177HeeJNCuPDVjpUTWcF2JY3F/cOm4O7D5lwfugDp9K6izt7HXfCs1w8k8y2tvKkS4aBUwnA2g4bHqc12k8MdzE8VxGssTjDKwyCKy7nTbXStB1OHT4RBC1vM+wdASh6V0qnyvyOGNPllpseK/s2Tk3fiGE8gxQv19CR/Wuh8dXh8F/EjR9fzstLxRHPjuPuvn8CD+FYHwCWO28RapGnWWxU/k4/xrqPj7DbXPhS2iZs6gLjdboByVxhyfbpUr+Hc9F6Vbdzmfi1rtpqHieO00mbdJbqFvLnO5EHoo74Bya4jXItO1yS4j0KeWK1VlVBPy0mAAX9s8nHauY0jSDaxYM8s0j/Ly3UmuzsPA15cxNHoCyapqqjfJ5bfu0wfukkCuefvPQ460Iwa5Wubp3+Z3Hwn+GjRwwa3LcPYywz/AOjtEoLSKOGyT0B6ce9eqQeIIv7dvNLmhnS6jXzEZsFZF7Bfzql4Iu0v/Dlpci4lt1CCJ7WRUT7M68MnTPXueta0Wll9ak1SeVZVEQitkXog/ibPcmuqMeVLlFLmv59SLR/DlppF5qF9CHa7v33zPI+4gf3QfStaORJUDxOHU9CpyKeRkEe1V7G0SwtIraIkpGuAT1PvWqVthpW0RPRS0UxiUUtFACUUtFACUYpaPrQAUlLRQAL1opV60UASXH+ueoqluP8AXPUVABRRRQAUUUUAFFFFABRRRQAUdaKKADHI46UUUUAJjk8cnvTunTikooAz9a0v+2NOltPtEltv/jjP6H1HtWJrHw/0zW9HhsbxpGuIU2xXjcyD2PqvtXV0VLim7sF7suZbnzoq+KfhRrJjicGykbIUgmCcf0b9a9f8J/EHSvFQWFH+x6jj5rWVuT/uH+IfrXRajptpq9nJaajAlxbyD5kYfqPQ+9eDeOvhrfeGi+oaSZbzTVO4Ov8Arbf646j/AGhWTUqeq1R1Jwq6S0ZH+0Fpav4h06fBDXFsFzjurY/kad8HIRL44RuvlWcrfngf1rzrxb4z1nXl0a21WVbtLOQqlyRiQq2OGPfp1r0z4Ep5vifUpD/yyssfm4/wrK6lUTRq7xpNMrfHzRRF4js7+Bghu7YCQY7qcZ/LH5V13wA0u3tPCt7dxndc3N2yyHHRVA2j9SfxrL/aBXB0R/VZV/UGtD9n+5L6Hq1sTny7pXA/3l/+xrVWVQzetFHrtUNcO3RNTP8A06S/+gmtCs3xCdugaqT2s5f/AEE1s9jlW588/CDWLbRvFFzcX8oigTTZWYk8nBU4HvWf4z8WT67f3Go3ORv+SCLrsTsv+NcfYkeb57ctt2p7CvXvhT4AbW72PxBrcedPtmzaRMOJpB/GR/dXt6muJXlaKPRk4wbmzS8EfBuyvNJh1HxbHOl7IA8EMcpj8leoLAdWPXB6V6vo9lYWNnDFosUMVmBx5QHzH1J7n61onnOec1laHoiaHHdRRSNJHLN5i7uqjHSupRUWrI8yWs+a25gafrsOp+ItW8P3+jRQxmR90nVbjAHzEY6kd/apQ1voV2ug+GoniknRicuzrAxHBAbOB3OK0ZdO1FfED6o14PsEcBX7LGnzPgZGSferGiXP9rwLqVxp5sp2ykYf75jzwfxqbN6Pf9DLV6N6/oLpF3AiLpy3Ml1d2y4maRGDH/aOR0JrUqOBXHmmXq0hx/u9qlxWq2NVohKKXFFMYlFLRQAlFLRQAUlLRQAlFLRQAL1opQOaKAH3H+uaoqmuP9c9RUAJRS0dKACkpcUUAJS0UUAJS0UUAFFFFABRRRQAUUUtACUUUZxQAYoIDAhgCCMEHvRmk3CgDxT4qfCe1+w3GueHEFs8P7y4tQPkYZ5ZfTHXHSuX+EOtt4b8ViK/Crbakgt2f+4+cqc+mePxr6PnjjuYZIJgGilQo4PcEYNfMGvaM+k6neWL5V7aUqrDg4Byp/LFctRcklJHZSftIuLPQfj/AAb7PRG7iWVf0H+FZ3wDn8nUdYtCeHgSQfg2P61W8c69/wAJR4B0G7lIN5b3LQXP++E6/iADWZ8F7v7P43WMnie2lT8Rg/0p3/eJlcrVFpn0hXDfFPxOmg+HZLOFgb7UlaGMf3UI+Z/yOPqa7G5vIbO3luLqRYoIkLyOegA6mvl/xR4in8Wa/c6nPlYM+Xbxn+CIHj8T1P1rSpLlRhRhzy12Q74f+BZfE3iBLS5O2wgXzLiRP7g6L7Enj86+ore3itIIre1jWKCJAkaKMBVHQCuM+GOg/wBieHEmuE23d8fOkyOQv8K/lz+NdpvFFOPKhVpc0vIfRTQwNLmtTEWiiloAKKKKAEpaKKACijFFABRRS0AJRiloxQAlGKWigAXrRSr1ooAdcf656jqW4/1zVFQAUUUUAFFFFACUUtFACUtFFABRiiigAooooAKSlppoACcUwvikY1C7UrgPaUComnxUDuagZqQFo3OO9eUfFbTQl5aapGPlnXyZT/tDofy/lXo7NWP4p0v+2tBvLULmYJ5kXs68j/D8azmuaNjSnLkmmfP928iRNEsjCFmDMmeCw4Bx681a+Hl2bPxzpD5wDPsP0YEf1qlO3mIykYPcHtWHbaw2k6lb3EWGuIJ1ZFPcg5FcsWenJJpo91+K/icui6BZScth7wg9F/hT8ep/CuG8IaGNc8QWlmy5t0PmzntsXt+JwKxpLya6kmvL1zJcTuZJGPcmvX/hlop0/RTfzri4vyHGRysY+6Px61d/aTMJWo07Lc9CWfAAHAHAAqVZc1RTJqzHxXUeeW1fNShqrrTwcUwJwadmoN9L5lMCfNFQiTNSB6YD6KQGgGgBaKWigBMUtFGKAEpaKKACiijFACr1opVHNFAC3A/fNUeKluP9c1RUAJRS0UAJRS0UAFJS0UAJRS0UAJRS0UAFJS0UAJTGNOJqNjQBGxqFjUjmq7mpAjeomWpDSCgCBkpuNtWGFRMKkD558f6X/YXiW6jQbYLg+dF6YbqPwOa4CS0WXXIJz/Chr3z4xaN9r0OHUolzLZvtf3Rv8Dj868IEmJd7Z+UYHFck1yyPSpS5oo6/wzpT+I9es9PQExFt85HaMcn/AA/Gvo+JFjRUjAVEAVVHYDoK84+D3h77Do0ur3K/6RfnEee0QP8AU/yr0jpW1ONkclafNK3YlXHFSqcVWDYqRWrYwLQfFBeoQad1pgOLmlDmmAUtAEgepVaq4p4fFAFpWqQNVVZBUgkpgWQaWoFepA1MB9LSA0tABRRS0AJiilooAVetFKvWigBbj/XPUVS3H+uaoqACiiigAooooASilooAKKKKAEo6UZppagBc0maYXxTDJQBIWqJmphkqNmzUgDsKgY05qZtoAbSgUu2lxQA00xhUmKQikByHxCbb4ZuB/eljX9a8ckiTB+Rfyr134lNt0CNf79yn6AmvJ5Bwa5anxHpYb4D2XwI+7wnp3srD/wAeNb7dK5n4etnwraZ7PIP/AB411GM1vHZHBU+NkYUk1Oi4pAMU8CqIHinZpqinGqATNNLUEUw5pALvpQ1NwTT1Q0AKGqVCaYEqVVpgSqalU1CoqVRQBMpp4NRiniqAfRSCloAWiiigBV60Uq9RRQAtwP3zVFUtx/rmqKgAooooASilooASilpKACkNLRQAwmonapiKjZKAKzOajLVYaOozFUgQlqTdUhiNNMRoAZu9aXeKaYmpPKNAEgwaQigRmlMZ7UARnr7UZoZGFRFivWgDifii4Gl2Kf3rkn8lP+NeWS9DXo3xRm3R6Wn+27foK83lbg1x1PiPUw/8M9d+GpD+GIx/dnkH612ewYriPha27w44/u3Lj9BXd5wK6YfCjz6nxshK4pM460rNUZDN0qjMlDgU7fmoVhapREe9ABkGlC5pRHipkXFMBix57VKsXtUiipVWgCIRU8RVMBTsU7ARCOnBKkxRimA0LTgMUtLQAlLRRQAtFJS0AKvWihetFADrj/XNUVS3H+uao6AEooooAKSlooASiiigApKWigBDTSKdRQAwrSFakxSYoAj2ZpPLqXFFAEPlCl8oVKKKAIxEvpSGIVLRQBA1uDVaW1yK0KCM0rAeL/Ff93e6XH/0zdv1ArzqVuK9C+MkgXXtOjH8NoSfxY15tK/HWuGp8TPUo/w0etfCucDQrpfS6P8A6CK74Sl+lecfCFPtGnaiufu3I4/4DXq0FmqgZrpp/Cjgq/GytHAz9atpaAdasqgXoKdWtjIh8hQOlMaIDtVkimlc0WAq7KULU5QUbKLANUVIKQLThTAcKUUgpaAFopKWgAooooAWikpaAClpKKAHL1ooXrRQA+4/1zVFiprj/XNUVACUlLRQAlFFFABRRRQAlFFFACUUtFACUUUUAFJS0lABRRRQAUUlFAC0maKQmgDwb4xz58YJH/zzs4/1JNeeSSZBrrvi5cbvHd4oP+rhiT/x3P8AWuFkl4NefU+JnqUvgR7L8D3322rr6Txn/wAdNeyDgV4j8BZN8mtp2Bib+de25rrpfCjgq/Gx1FJmjNamQtLTc0ZoAWjFJmjNADqKSjNAC0UlLQAtFJRQAtFFFAC0UlLQAUtJRQA5etFIvWigCa4/1zVFUtx/rm/CoqAEooooASiiigApKWkoAKKKSgBaSikoAWikoNABRmkozQAZoJpDSUALmkzSYo20ABYUxpAKdszTTFmgZ8u/FC68zx9rBbK4dAMjGQEArkHnGOtfYOo+HdL1gD+1NPtrwgcGWMEj8etZKfDfwoj710Gy3e6E/pmuaVJt3udca6jG1jy/9n+Zje69gEp5cXzY4zk8V7qJCahs9NtNPhWGwtobaFeiRIFA/AVZ2D0raMeVWOacuaVxAxpcmlxS4qyRKWlxRigQUUUuKACiiigApaSloAKWkooAXNFFFAC5opKWgApaSigBy9aKF60UATXH+ub8KiqW4/1zVFQAUlFFABSUtJQAUlLRQAlJS0UAJRRRQAlFLiigBKTFLiigBKMUtBoATFGKWigBMUlOpKAEoxS0UAJRS0UAJS0UUAFFFFABRRRQAtFFFABRRRQAUtJS0AFFFFABRRRQAtFJRQA5etFC9aKAJ7j/AFzVFUtx/rmqKgApKWkoAKSlpKACiiigApKWigBKKKKAEopaSgAooooAKKKKAEoxRRQAUUUUAFFFFABSUtJQAUUUtACUUUtACUUtFABRRRQAUUUUAFFFFABRRRQAUtJRQAtFFFACr1ooXrRQBYuP9c1RVLcf65qioAKSlooASiiigBKKWkoAKKKKAEooooAKKKKACkoooAKKKKACkopaACkpaSgAooooAKKKKACkpaKACiiigAooooASiiloAKKKKACiiigAooooAKKKKACiiigBy9aKRetFAFm4BMzYqPaaKKADBpMGiigA2mkwaKKADBo2miigA2mk2miigA2n0o2nvRRQAbTSbTRRQAbTRtNFFABtNG00UUAG00m00UUALg0m00UUAG00bTRRQAbTRtNFFACbTS7TRRQAm00u00UUAJtNLtNFFACbTRtNFFABtNG00UUALtNJtNFFABtPpRtPpRRQAu00m00UUAG0+lLg0UUAKqnNFFFAH//Z',maple:'data:image/jpeg;base64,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',willow:'data:image/jpeg;base64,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',pine:'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAQDAwQDAwQEAwQFBAQFBgoHBgYGBg0JCggKDw0QEA8NDw4RExgUERIXEg4PFRwVFxkZGxsbEBQdHx0aHxgaGxr/2wBDAQQFBQYFBgwHBwwaEQ8RGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhr/wAARCAFoAWgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD2i4uJBKwDmo/tMv8AfouP9c1RVxAS/aZf75/Kj7RL/fNRUUwJftMv980faJf75/KoqKQEv2mX++aPtEv981FRQBL9pl/vmj7TL/fP5VF1ooAlFzL/AHzR9pl/vn8qiopgS/aJf75o+0y/3zUVFICX7RL/AHzR9ol/vmoqKYEv2iX+/R9pl/vmoqKQEv2iX++aPtMv98/lUVFAEv2mX+/R9ol/vmoqKYEv2iX++aPtMv8AeNRUUAS/aZf7xo+0S/3zUVFICX7TL/fP5UfaZf75/KoqKAJftMv980faZf75/KoqKAJftMv980faZf75qKigCX7TL/fNH2mX+8aiopgS/aZf7xo+0S/3zUVFICX7TL/fNH2mX++aiooAl+0S/wB80faZcffqKigCX7RL/fo+0S/3zUVFMCX7TL/fP5UfaZf75qKikBMLiXP3zRUS9aKYElz/AK56iqa5/wBc/wBahoAKKKKQBRRRQAUUUUwCiilpAJRRRQAUUUUAFFFLTASilpKQBRRRQAUUUUAFFFFMAooopAFFFFMAooopAFFFFABRRRTAKKKKQBRRRTAKKKKQBRRRQAUUUUAKvWihetFAElx/rnqOpLn/AFz1FQAtJS0UwEoopaQCUUUtACUtFJTAKKWkpAFFFLTASilpKACiiigBaSilpAJRS0UAJRRRQAUUUtACUtFJQAUUtFACUUUUwFpKKKQBRS0UAJRRRQAUUUUAFFFFABRRRTAVetFA60UgJbn/AFz1FUtx/rnqKgAooooAKKKKACiiigAooopgFFFFIAooopgFFFFABRRRQAUUUUAFYV/q/wBm8T6Tp27C3MMzMPUjG3+RrdryXxRrHlfEa1lDfJZSQxH2z97/ANCrOcuVGVSfIk/M9aooPXjpRWhqFJ3paKQBRRRQAUUUUwCikpaACiiikAUlFFABRS0UAFFFFMBKKWkoAKKWikAL1opV60UASXP+uaoqluf9c1RUAFFFFABRRRQAUUUUwCiiikAUUUUAFFFFMAooopAFFFFABRRRQAfXpXzprl4b7VdSuwcmS4dlPsDx+gFe+a5eDT9G1C6Jx5Vu7D644r5zyfJOepHNc9d7I4cU9Ej6Q0q6F9pdlcqciaBH/Ejmrdcp8N737Z4RsgTloC0J/A8foRXV1vF3SZ2RfNFMKKKKooKKKKQBRRRTAKKKKQBRRRQAUUUUwCiiikAUUUUAFFFFABRRRQAq9aKF60UASXP+uaoqluP9e9RUwCiiikAUUUUALSUtFACUUUUwCilpKACiiigAopaSkAUUUtACUUUtMDjvide/ZPCc6D71zKkQ+mcn+VeHs42n6V6Z8Zb/AGjSbIHqXmYfhgf1ryd5uK4az9483Eu8z134N3/mWmqWTHmORZVHsRg/yr0+vBvhBqPkeLWticLdWzrjPdcMP5Gvea6KTvA66DvTQUUUVsbhRRRQAUUUtIBKKKKYBRRRQAUUtJQAUUUUAFFFFABRRRQAUUUUAKvWihetFICS4/1z1HUtz/rmqKmAUUUUAJS0UUAFFFFABRRRQAUlLRQAUUUUAFFFFABRRRQAUhIAJYgAckk8Vma74i03w5befq1wIQR8qAbnb6CvHPFnxEufFGbfTWa10v8AuDh5fQt6D2rOU1EynVjT3M/4n63HrXiWSaxfzbS2iWAOOhIJyR7ZNcSzyF1QI24jI4rdCJFGTIwUAZJPSkVUkAeMhlIyCO9cMnzO55U5ubuyn4U1GbSPEFnqSJv+xzBnjPBZSMEfka+otN1K21exivLCQSwSjKn09j6GvmSRPKmDY4bg11HhTxqfB9zm6Jk06dgJYxyQf7yj1/nWtKfLozooVeR2ex79RXAaJ8VNP1fW5rKWB7O0ZgttcSnG8/7Q/hz2/Wu/rrTT2PQjJS2EpaKKooKKKKAEpaKKACkpaKAEopaKAEpaKSgBaKKKAEopaKAEoopaAFXrRQvWikBJcf656iqW4/1z1FTAKKKKACiiigAooooAKKKKACiiigAooooAKKKWgBKrahHdSWcyabNHBdsuIpJE3Kp9SKs0jDcrDJXIxkHkfSkB84eK7TWrfV7q31+eCWbALTJN5m4Htj+H6VzFp9oWQrYrCtvEMM7Anmtz4q6JeaV4iltNENwqNGJDLdSCTzC3Ug+lcnZW1yLNrT7bgD5rnahMjnv9B6VwSum0ePNWkzZ1We3tbYzX8yqAABk4BPsKq22pRyWNlHBMI5S2CpBB6nAqJLHT9XWAC3kja2UgLPGVYD8eoqETWS6VdussaPbuy4zyp/hqTM3mn852jmQRPnCDdy3HUVh6/oNtfvaahIjyXdlKHi2k5b/Zx+v4Uy0hmvLSK68QhftYVfKaFDuQf3uOh9a0beZ5opBBdJNLjC7kwyn1Ip7Ma0KMPiyxlcQCKVLgHaVKHOa+m/h/NPN4UsWu3unm2nP2lNrAdgM9V9DXhXglprLxXptzOsEc6zBGLIChVjgnHrjvX04TzXRRXU78NFasSiiiuk7AooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKAFXrRQvWigCS4/1z1FUtx/rnqOgBKKKWgBKKWigBKKWigBKKWigBKKWigAooooASilqtf39rplrJdX8yW8EYyzucAUAR6pq1no1q1zqU6wRDpnqx9AO5rgNN+LkN94oi02azFtp85Kx3DyYZGAJy3bBx+FeceLfE9ne6zc3L6rNc2xP7rzyqFR6ADoK5eKYaqGmsyFtlOPNPQn29a5XWd9DgniHzabHX/E7xnJ4lvk/4R+K3WKzZkEzrl5wD0z2X0ry2e+8Ux6lFqEUUS2UIxJYr/y1B6nPXPpWzHPBa3yq0jMhJLnqF9z7Van1H9+iLAfLc4Dd89jj0rJyu7nNKbk7syLvx9o89tInnXmnTDhibYsQO/SsqGfwtqBhuVvi8dkd4t2UiSQ9eQeWJNdl9hti7B1hMuMkEDOKij0yxh3XKwQKRzvVB/OldEXSOY/tbxRNI1ywhsLAklIEiDyovbdnr7gVa0jxvN5ixeItKe1nAx58K5VvfHUVutdWRU7pMYHQqc1PbwxSKrxkPGeVNDd+g790Q+HLrVLbWv7Xjme3mRt0AIyFHQDB9q+m/CXiKPxJo8NyZITeKNtzFGfuN9Ooz1r5tla581Vs/JCJ9/zATn6Yq34P8Q6n4TvJXtLxGnkJMyyjKyAnIGO1aQnys6KdXkeux9S0VwegfFLTNRCR6sP7OuDxuzuiJ+vUfjXcxSxzxrJDIssbDKsjAgj2NdSkpbHoRnGaumPpKWiqKCiiigBKKWigBKWiigBKKWigBKKWigBKKWigBKKWigAXrRSr1ooAkuf9c9RVLc/656ioAKKKKACiiigAoopaAEopaSgAopaKAEFFFLQAlNeNJF2yorr6MMin0UAeafE/WX0WK3stNtLOKS7jZmuDbqzKAcYXIwD714FeWWo3UnlwXH2W3UYXgE/gOgr2z4r/ANpXWyaPw7eSR2Yb/S0kDqU6n5V6fU15FZa/p97OLfzBFcnojnr7A9M1x1LuR5lfm5vIp6a9rpVtMJt8wjP7+5kHzSN2UAdqqWXiJb3U98ljKluv+rc4BJ9QO9Tave+H9N1GP+0buGC5kb5kXnd/vgf1q/CLKS0lvYLpLmIfKjKRtX24rI5iLUfL1CN7hXIhiyCMYOfesWOU22m2c8rFbMzMXPZATgE+1ETaldE2cFqPsMshmedn2ll6bQMfrWnNBfyQfZlgsorcrs2lWf5f0FCHsXNStmgsxcWuxpsqY88gk9KzNE1bUZywvlt2kVmUiFSoP6nms/Tp9Q0KeDTdS3XeniQyQyqMMigH5cdx7VM0i6XMdRglja3lJeSNnC5HqM9/agfQ6Sz1D7cSn2WaB1OGDjj8D3qnFFb3lzPDvLsjYJP9Kpf8JroEkDy2+pwJu4eMn58+1Yb60dTu0+x2ckEIIVJVl2vknuOmKfK7jUW2fRnw60zwjd20NleaXANXRcEzksJ8fxLk4z7V6ta2kFjAsFnBHbwr0jjUKo/AV5b8OfhzANMW68SG6uL/AH5WN3KrGv8ACQQfmPfINesAYAA5AFdlNNLU9Okmo6oKKWitDYSilxRQAlFLRQAlFLRQAlFLRQAlFLRQAlGKWigApKWigAXrRSr1ooAkuP8AXPUVS3H+uaoqACiiigAooooAKKKKACiiigAooooAKKKKACuY13x/oWgh1nuhc3C/8sbYb2z7noPxNYninSvG+pXM8WnXVsNOJ/dpFL5LFfRupP514F4uvNR8OX0+nPaJPcxHEq20ysFPoT61jKclsjlqVZR2R2Pjz4s6h4gtJtOtrddP0yXiTbITLIvoT0A9hXjM2l22oCX7FcYkjPKHgqa07eK+vofterRmxjP3I2YFm9/aqMSqbzFipfn52HQD3qE29zglUlJ3bMv/AIRoGF1Rd97JzJcschP9lR3PqapPYa1oMVtY6fdtNA0xnZPLBBbjJb1HHSuxurH7LG9yt5LZ5+9zuUn/AHT/AEqK0N/DIDeul9bSDKypHtZPqO4pk87Ktr8U4Led4dSsHaJCVWaDjcB3KHp+dX3+K3h8RuwS9LAEhTCBk+mc8VW1Gz0mBC9/BGQBkARFjj8BXPtZ2Al8yLSIih5UljyOxxS5IPoCcX0M+XxFrHie/e8mtg+nbXhEH8EYYYznruHBzVeP4e3RwLi6TA6cFq7OLTnt55JbNAq8b4/4WGPStBlvjzFHbMv90lgR+NXzW+EbqNfDocDbeBzFfCO6LPAR8rpxz712FjYPpNq0YdpbbGSjjOD6g9qfJe6xFKY10qBlPRzcYH8s1YDXFuvn6ncB2/hghXan+J/Gpbb3Dnl1Z2HgL4m654TtdhKXGn7+beQ5A+ncfhXvng34laZ4wkFtBFNb3m3cUK7l/wC+h0/GvlW2urN1f7aFtosjDOeM/XtWvZOLKRZ7C5bK8pJDJhh9CDTUmjeFeUX5H2PRXh3g74qa+YlF5p11rtmG2edHbsJFI7ZAwT9a9i0fV4datPtFvFcQDOGjuIWjdT9D/MVqpJnfCpGa0L9FFLiqNBKKWigBKKXFFACUUtFACUUtFACUUtFACUUuKKABetFKvWigB9x/rmqKpbj/AFz1HQAlFLRQAlFLRQAlFLRQAlLRRQAUUUUAFFY+vXmt2sY/4R/S7fUXxz5115WPwxz+leX69r/xQ2uP7FltY/8ApxRZD+eSalysZyny9GezSSR26GS4kSKMclnYKB+Jr5Q8aSed4o1q5sXSdZbtyjKQVbngg9Kzdf1XVprvyvEVtqLzMMhLsPyPoeMV55q3jLUdI1qK1sreAwsApt3yAOeoI6VDvPRHFUqOt7qR0F3pF7etvvL2UDuseM/mavaZb2dpGYrZJFY/e3qcsfrUbeKNPjhDXjtbybclMbvyxWPqHxC060tQdPSSed88MMbPr/hWaTfQ4+WT6F3UoZXCRSO00jN8qk5xntXQQRrFGgmU7FXB2jPbtXC6fquiai3n6lqaPcsOkpMYT2X/ABrZg0vTbkhtN1STdngw3p6/TNDT6g01ubc8fmxMMY3DBrJvoktdJjmRBJKSqqg43HPSriW2qWw2rdJdL/08R4b/AL6XGfyqr/Z2pS30bSm3+ypmQIAxxJ0zSEhi6hdWcomu7ILbEbZfLl3lf9oDHbvV+OB7mMg3LqHHymP5cDsauC3criQA/QUkzwWce66ljgjHeRgo/Wi4rmfZ6Y1rIzNeXMufvLLJuH61HfLDK42TAyp0Uc/nSQ+KNBeTyYtTgd84xuPNRXninRrVtrXG9z0WNCc07Mtxl2LNtJZy/uLwpG7DBV+M03TPCNwmoJFo8i3TTyBYosDknoPT8a4+XW59UuZCqCGMHEQ43KPXPrXbfD/xtqPgPUzfNp9rrULLtO4FJFHqMcZ98VSi0bQptbs+pfh14H/4QzTHFxKZNRusNcbXOxMfwqP5nvXZHJ6mvPPCfxo8MeKUVTcNpl1nDRXXAB/3un54r0KORJUWSJ1kjYZVlOQfoa2Vuh6ceW1oi0UtFMsKSlooASilooASilooASilooAKSlooASlxRRQAL1opV60UAPuR++eoqluP9c1RUAFFLRQAlFLRQAlFLRQAlFLRQAlGKWigBGIVSTnAGeBXk3xA+LOpeHbaRtM0DUIYd2z7ZcWxAJPTav8Aj+Veq3LyxwSNbQieYDKRlwu4+mT0rwb4wQeLxbJq2sRWy6bBwsVs5kWDJxljjkn1qJNpaGNZtR0PN77xLrGvyte6oJd56PdPlsew7CuI1qwsruZ5bpQ0z/xKcH8Ka2r6jrN2YLVXVD1kK8D8Cau/2XJa24NyQbj+KXP8h2rJXR5TbWtzmovDt5cT7Dcr5P8AD5rfPj6d6ZqPhSWKSOKIq8jngdMD1NdZb20etgpPaxzyJx5hX+tT3tlBpltmVwiRjlien40Odh87Z55P4KvxuCCJz/vVLe+E7z7PDDpwEkEfJcfKXfuR7Z6V3WlzW91A0qXUMi9RtkBIHqRSvJeCMS2K299EegJMbfnyKrnYe0mjgIfEHiXRENv9qmVRwBMgfH0JrOutY17UW/0i+vJPZGKj8hXpgvXkH+m6Rcxe4CyD9DmnpeacTt81IX67ZE2H9RT57dBqpbWx5hZ3erxTqpu75QeOZHqhdRXt9MWuXnuXBxlyWNewK5nObOHcv/PWQYB+g6mnfZD8zPHGuTk7RT9pZ3sUqzTvY8jg0a6cgC2kJPTC112k2dxZQ7dds1lsJDtLSH95H6FTXQLdtvLQxbo1P0NaVvFHcBZnHmBx/Fzj2qZSb3JdST3Mq0sLILsihu51H3ZfK25/OtW30xlVT8wX+6eCKkuFuoIhHpUMUjDqZ2IUD0GOTVjSrXWLhc3FzaebjJhWEgD6NnJqeayGpsj06GHS7icTknziGBPpXc+H/FN5oxDaNqkluB1i3bkP1U8VxlxDfRKxm2KxPKFdy/hVzQfDia1rOm2twzWjXNwkbNExGATzxWbTbumJOXNoe/6B8W7OeOOLX4zBNjDTwjch9yvUfrXoNjqNnqcIm065iuo/70bA4+vpWGnw88LxKqLotsdoAyQSTjuTnrVyx8I6Jpdwtxp2nRWsynIaMkf15roiprc9SCqL4nc2aMUUtaGolFLiigBKKWigAoxRRQAUUUtACUUtFAAvWilXrRQA64/1z1FUtx/rmqKgAooooAKKKKACiiigAooooAKKKWgBKyvE+iR+I/D2paVMAVu4GQZ7N1U/mBV68vbbTrZ7i+njt4E+9JI2AK8x8VfHvw5oMUn9mJNrFwo4EXyJn/eP9BS8iJSil7zPA7xD4faeCKx2XcTGN/M4IYHBGK4+a7u7/VoYNRiu/KkYACGIsWJ7Z7CtTxd8Vdf8Y+IRqX9i6dYwKNrIiEGQerOeSffFRjxnawxOyxy29ww27tu7b64NZODR5UoWemp0Wp6rp3hS0WCMLLeMMLFHyc+lciNPvvEFyLjWiUhBylsDx+P+FFrrXh2BvMmvCbhuTJLG2a2LXxNoEmFTVLbPoW2n9azUGtWZ2ktkUptGt7R5bzy0jd12ghcYUCtDSZpTYg3FtsVf9XsHLr647GrLRHUpFmkGLfrGnYj1NTbblWIBh8vH90g0XIuUbm/ewiRnt5LhpXwiKQGwfr6VFcPBPpzX8sTQqrYZZV+ZcHHQVbuY/tOqALkpapg+m8j/AAqveQyB44PKaS1lkEkhUZ2lenHvx+VMCNdXeYD7BptzNno8uIl/Xn9KfbvfXjSpI0EBAwBECxU/U/4VdSbH3LedvqoH8zUVvL9gvhLPbtDaSH942Qdjf3iB29al7aDVjKtS1neG3vwcMeJj0J9/StqRIdNjL3EiQwE/eY4ANWfE+hi6tlZJHjRiNxjONwPv6VlWs01jALTVAbu0OBHMRll9Aw/rRF3RWhaTVLe4GzTHW6mPTAO1fcmo4dHu4pPN/ta8aTO7G4BQfQDHStWKFVACKAPYVn+IdYTQtOaZziaQ7IgOu71x7dapdkNa6IztU+Ilvo9zJZau8d3OmMrEhDD6npmpPDvxV06z12xvEsJ5obeVZCjShGJHQA4NeZX2jwX5e4BYTuSzOh++fcGs/RtLuJ7/AGcwBG6ycHFdCpQSujr5IRje+x936R8fvC+oop1CO80tm6mSPzEH4r/hXeaN4r0PxD/yBNVtL5sZ2RyDcB/u9a+VfA/ifTvDnlpq3hvTdbiH/LV8+cPoSSp/EV9CeE/iF4L1IJHppttGuWGPJmhWA/QMOD+dBtSq8+7R31LSAhlDKQVbkEHINLTOoKKKKACiiigAopaKAEopaKAEopaMUAKvWihetFADrj/XNUVS3H+uaoqADFFFFABRRRQAUUUUAFFFFABRRXG/E/xHf+GfCs91pMLNNI4hM46QA/xn+Q96BNqKuziPi5HrUWnXTX/jSzsbdgfK023szvl9AfmyfqeK8AW3RRvkLTP/AHn/AKCr9xPLcyNLcSPNIxyzuxJP1Jqs3BxipPKqVOd3Rzmq20jMWUHb6CsJkG0iQEEdOK7ueBwpOAo9WrJCRQs/2hFRnPEjdG/w+lNSvoSp9zhbqymlB8mJnHqBms97FrELNeQksRmOMjr7n0Felm3T7ygfUVWktUfO9dxPUnkmquCrNHAad4l1fSpTJZXjoCeYm+ZD7bTWtffEjXrpAsLw2gxyYo+T+JzW3NoNncH95AoPqvFVf+ESsgckSEemafuPVo09rTericfHr2rpdNcpqFyJi2SwkPJ+nSu10z4i31tp6zanBHeYfYSvyMf6VEvh7TLVG+1bVyeC7YxUE9nYS2I0+zaRo2mM5eNC2CBjFKXLLoEqlOfQg1T4maveblsEi0+M9Co3P+Z/wrlpNU1KZ3eS9unZvvHzW5rak8NRCNmjZ5MHGSNp/KujsLGKGwgEdurPsGeB1+tWuWOyL9rTgvdRQ0X4gX9t4futF1B5Zo3jxaXCtiSBuwz3X+VYX/CSa8haKXUrn0ILZzWvqGjSC7Sc28flMcOqE/nWm3hi0vLdcF0nj6HP319PqKj3U9tyfaQ3tuYUXiXWpAFl1K5KgYG1sfyp73cl0Ve8uJrgr08zJI/OteLw3DCN253A7VZg0xUfckeD2GaTcUT7SJVtYleNAXGTg4Hb2qzd6deX3lfZ7hYUj52heWP1rKvrbUYL2SW1VXQ4/dng/SrWm+KRG+y8tpEIOGwM4NPzIfNutT0v4WeD9M8Uaymj63fala3U4JglgKFcgZKsCM9ute1n9nPT1GIfEV+P9+BDXhvhTxMmmarZ6rpMqJe2z7oxIhwcjGCPcGvpLwh8ZdI11ktNb26RqB4G9sxOfZu30NTozppeykrSWpHoXww1/wAMHGieNZ0hH/LCezEkf/fJb+WK9HsluktkGoyRS3A+88KFFP0BJx+dTghlBUhgRkEHIIpaZ2xio7BRRRQUFFFFABRS0UAJS0UUAFFFFACr1opV60UALcf65qiqW4/1zVFQAUUUUAFFFFABSUtFABSUtJQAVXv7G31KyuLO9jEttcIY5EYcEGrNNd1jQvKyoijJZjgD8aAPC/FHwRsNJs576019bO3iGSL5ePpuHJP4V43qc8Hh+KOW6hlmeUkQsYmCOR/dyOa+jfGXxZ8F6LcQJeJ/blzHIFVbeESrDk4LFj8ox7ZNeWfFj9o3w5qVlLonhnRE8RsjfLcXUZWGNh/Eijk/oKi3NscM6VOXws8mmuNS1J1nVhbhTlY2XII9CKjm1WCH93qcTWxPBZl3Rn8f8a45vEurHzGuZGibd8scZAAHvWtofihtUmjsNUt/MllO1JEXIP8AvD+tXy2RyunKKOkgEEqBrRo3j/6ZkEfpTjDWfJpdrDK8FhGI5n5d4+CvvkVditbiBQoummA/56qCfzGKRzsQx7eQM0xmHmMsSbwvBYHjNWxvPEir9QaTaqDCJj6UAUJ9O+2Rksvyr260y2tRHEqqMCtbz1g0u9dk+fcqoM9SawZTrDjbA9rbL2IQuf14qVdtlLUvQ2aSPJGwGWGR71Qa2ugGSG5ESgkACIEj8TUYsdYJWQ6od6HcoEKgEj19qeNPv5iZzezWryEs0S7WRT6DI6VY7LuOgsbqRGU3jvMOQWVcflin2x1CM7bmCGXB+/GxQ/kf8aQWmqKQyXUTsv3S0OCPyNTSSXl/iPe1hdoP3uxQyyD1UnpSAupETyVwT1pfK8jMgGU6sD2qhHo8x5nvbuT1zKVH6USS6Vp/FxcrI4/hMhkP5UrXC19jaGn22sWu6BwrkfK47VzN94QNtODl1OcnnIb3p6azELlH09p4ACMkYAI9MHiuk8UePPD9utjHY2Gpy20sWLt5ym6OTPG0rwRjntUpSRrGE7XOj+GHgvw3rCznXdY1Cw1BZFFqljA7nj+IsFI69B7V9HaZ8O7aOIQ6/cxeJLUp8pvrGMTD0JkXBP418/8Agr9oXUtBe2sEhstb0xvlTEItrhB6MVG1j745r3vw/wDF3w5raotxLJpVw3/LO6GFz7OOP5U1Y7qbp2tc6nRtBstAiaHSxNFbH7sDTM6J/ug5x9BWnTIpY7iNZLeRJY25DowYH8RT6s6loFLRSUALRRRQAUUUUAFFLRQAUUUUAKvWihetFAC3H+uaoqmuP9c1RUAJRRRQAUUUUAFFFFABWVrHiTSfD8XmazfwWgxwrv8AMfoo5NatV5bG1mkMk1rBLJjG94lY/mRQJ36HkviD47WsIaPw9ZvMe006HH1Cjn868b8X/FLUtSjaXWn1CS3zgA27pED6YwBX2CsMMKkrFFGoGSQgAAr5k+M3j628Z3Nrp2k+YdNsZHZpC2Fnfpnb6DnB96jlfVnHWi1G8pfI8ZuNfN/GwhtZkjbjcRt4rn0sLhYzsUiNemBj/wDXXZfZQw4UYHc0ySFQuPv/AKCqjaOxwxm47Hnt2kqsFjtpZ3P90f1q1bakNBs3kjg8q9kyGkkH+rX+6o7n3rsinlxkrGE9+1YN/ZQ3ysZ1MqDlmHGPpV3uX7RN2aOUstWvWuZLxLmWHB+aTOd3tjua3IPHmoRn/SbeGdO3BVv8KpR6Vdyxl4rIeSuREgkxgfQ/zqu+nSk4dDE/92QYz9D0NPRmsnBvY6mP4hWJX9/aXCP6LhhSN8Q9OHS1uj+C/wCNcVcWTwnEi4NV/srt91SfpT5YgqdJnav4+09yHeyuflPHzDGfpTx8QdN72t0PwX/GuHewuG2qIX6Z+6akTQ76T7tu/wCPFPlgX7KjbX8zrJ/iLGBiz09m95ZMfoKyrnx7qs2RCsFuO21MkfnVCLw/d4/fIsI/2z1/CpRoiKwEssn0WBj/AEotFAlRjsrkF1ruqX0W576bjh1Vto+vFUFu7tW3Lczg+vmGujtdKsoJVeYXhT+IG3IDD0qSTRNKEmIrpgp5GQc4/LrRzJaDVWEdEjnTqF+4KteTsp6q0hINW7K4QkCYbDmt2Lw1aycx3DMPYVbTwvbtjJfj360nJEutALNQwBXkdqZrOnS39oscMgjKtuOe9bNrpiWUZ2MBGPvB+h/wqjrFrdlPO00lkbGU7/hUJ6iVRMreGtB8q+tm1G+ktod48xoot5C9yOeTX1bovwPtNQ063u7DxW97azoGjlW2GGH5/pXy7o2qRysI52EUw4Ktx/Ova/hl8R7vwS7wzRvfaRMcvAr8xt/fTP6jvUySb1CM6cn76PXNI+EuoaFIJNJ8W3loe4SAbT9VJwa9E0u3vra38vVL1L+UHiVYBFke4BIzWR4a8caJ4rjB0m9VpsfNbyfJKv8AwE9fwro6EktjvhGKXui0UUCmWLRSUUALRSUtABS0lFACiikpaAFXrRQvWigB1x/rmqKpbj/XNUVABSUtJQAUUUUAFFJRmgAopKKAMLxlZ6pqPhnUbPw+8aX88WxDI2BtP3gD2JGQK+RtW0W+0S8az1a1ktLhOqSLjPuPUfSvtasvW9C0zX7X7PrVjDexD7vmLyv0PUUjnq0faa3Pi4x5OT+ZPArMudYtLZ/KtkN9dHoqD5B9TX0B4m+BmmXUrNpOozWkJ58iZfMUH68HFcZP8FNXtdxspbK4A6YYof1FK5wyoVI9DywwXN4fM1Bs+kScKP8AGiS3adVV1EUS8iMc5+prfuNPlt7+Swws13GcMkDCTH/fOaqSQMjbXRlbptIwadznd0UFU8KUI9CoyKR4VkU5AdT+IrWmiFnD5fWZx8x/uj0rKktYM5z5Z9VYrSTuSZeoWEJtnEcKB24B2jIrmLuE6aY2hH74MNuO59K7gRxw2007zM8aDHzNkA1ztlanUrs30gKwKT5A6Fv9r/CrTNYu2+xppLGoXznjSTA3KWHBx0qRpIIwDJNGo7ZcVinTx5LTyZY8sSec1paNZItlCzxqXYbiSBnk0aEtK1ywBDNgxMknupzTxDjHFWkhVDkAL+FVpbuVXxDYyyxjq24L+QNSQMmlt4l23EqJkdCeakCBFQsCQ/Q7etN+2REjzreeE+rR5/UVs6XcWuqK1o5Kyj7jMpUN9M96TbWozGmnWAZMM0n/AFzTNL9pchPs1rJIX9SAF/3ucio73+2oLyWKG3tAkZwPMLEsPX2ohkvFdZLnTotwP34p8fzFMq1jQjty4H2jEjemOB9BVkIpO3Iz6V0Hg/wTqPjTdLaz29pYxttlfzA7g+mBz/nrXcar8DYJrONND165sblByzxK6OffuP1pXN4Uak1dI8bvdDtdQBWSFXY9MDmq1noL2DYimu4QOmJGx+Rr6c8F2WraUI7DxNpGnSSp8seo2EahJAP76EAqfccV6VbW9pIAJIYm+qA0Js6I4fTc8b8CfCnSvE3hbTdVOq6la6gwYSMjKQHViMjjI6DvXrXhvRNb0MpDeeIDrNiOALm3xKo9nB5/EVuwQW8CbbdEiXOdqKAPyFTjA6GnY6o04x2JM0uaZmlzTNB1GabmlzQAtLTc0uaAFzS02lzQAtFJRmgBy9aKF60UAPuD++aoqkuP9c1RUAGaKSigAozSZpM0ALmkzSZpM0ALmkLgDk00mmtg9aAEe6jTqaoXWqKoIWrbhFBJUflXM6tf5cpGAAOtS3YCO9v3kVjEoZ8fKCcAn61y9/okutAprmoStanraWjGKMj0ZvvN+Y+laDzn1qleajFZwPPdzJDCgyzucAVnuJ2e5Z03TdN0WLytJsrezTHPloAT9T1NeXfEj4mWrNJoPha2XVdWkOyWWOMMsf8AshhyT9OlX9VudY8Zxm20+STRtGfiS5YYmnX0UdgaveHvDekeFYPL0m1VJCPnnf5pH+p7fQUaGbvNWWxwnhX4R6hfyrf+M9QmgEmGNpC+HI9CRwo9hk16Ff8AgDw1dxKiWZtWVdoeFyD+Oc5q+98R0NVXvyO9FwVKCVrHnnif4Rz3Eca6TfrcWytue2kXYz/8C6GuCazWIsiADy2KEKeARwRXtOuarcx6dMtgc3ko8uD2Y8ZPsOv4VyesWVr4e8ETWVsqs643SsBuaQkbm/HmnzNGEsMpu0NDznVYPK0+3gT78xCD+tXoIFijVRwqgAVm3N2Z3ic/K0S7VP8AM1VkmZj8zE/U1Dqroi45dNr3pWOhLxL96RB+NP0tF1u/+waW6XN4FLGNWAIA6nmuXL1f8NmbTNds9etv9Xb3CQ3IHXY+Rn6URqczsOpgI0483Nc9Bg+HOszEeYtvAP8Ablz/ACrUtfhKZWB1LUkRRziBCW/AmusTUvRqsJqGe9VzMSw1NHl+v6Tq/gvVbXUL6wh8RaJExEr7TuZO28dmHY9DXruh3XhvxPoSSaXaWdxp0ww0RgX5T3Vh2IqIXYdSrYZWGCCMgiuV/wCEZl0HU21Xwcy25kP+k2DHEUw9v7p9KVy1BU9loX7j4WWNle/2h4M1C58O3wOQIm3xN7FT29q3NP8AE2t6RiDxlp/mRjgalYKZIiPV0+8n1wRU+m6zHqMReMPFIpxLFIMNG3oR/WtOO496LlpLdGpa38N3Ck1pMk8LDKvG2Qa0rSVWbDsR9DXN28UEEjyQRJG8n3ygxu9yPWr8U5VgRTuWdpbwxlQQWP41dRQOlYmm6nGyBX4NbCTo/wB1hWiAnzTs1GG9KcDVAOzS5puaUGgY7NFNpaBDs0UlFADs0UlFAD16iikXrRQBJcf65qhqa4/1z1DmgA7UlFIaACkzRRQA2kJpTSGgBpNNNOIppFAEbYIweayr/SIbkEqNreorWaomFAHC6hpVzbZKqXX2rmLrTo5rgTX6mdkOY0kHyJ7hemfc1646gjkZrOubK1cEPCHJ7AVDiK1zzKWUiqkk2O9d5c+Fo7lsxoIF9+tZl14JYKTFPk+hFTysDipbg+tU5bg+tdNN4MvySE2n8ayrzwnqcIJ8ncPY0WYGFJcc57iuS8dX4GibCeXmUf1/pXU3en3NuSJoXT6iuV8R6C2sWyxiUxMjbl4yM+9JrQuDSkmebNcZ71C8/vV698KazbuwS289R0aNhz+BrNfRNYBwdNuc/wC5WPIzu9pF9QNx711ngSZJpdStZgGSWJcg+x/+vXMw+FtcnYBbCRM93IUCu28KeFLnR5JZ7qRXkkQLtXoOc1UY2ZlVlFxaO3sbtxBGj53INpPrjvWlFdZ71kQQP0xWpb2NxKQI4XbPoprQ49jRiuTgc1eiuKis/DeozFcQMoP97iumsvBFywBnlVPalZjMRRG8yTDKyLxuXgkeh9RWpb+ZIcRozfQV0lh4TgtmzOPN966K3sbeAARxKPwqlEDkLbTbuXH7ogH1rZtvD0zAGV9tdEqgdBipVFUooCnZaVHa9TuPuK0VjQdFApFp4qrAPHFOBpopwpgOFLmmiloAXrS0lLQMWlpKKBC0tJSigBV60UL1ooAluP8AXNUJqa4/1z1FQAlJS0lACUlOpKAG0hp1JigBhFNIqQikIoAiIpjLUxFIVoArMtRlKtFaaUzQBTZKjZPWrpjphjoAomOmNED2q+YqYYqAMa50qC5BEsasPpWHe+CNOuVOIghPcV2flU0w0rIDymf4cjzcQyHafarMXwyh4Mtw30Ar0zyPajyPalyoDgIvhxp6ffaR/rVxPAmlIOIST7muz8ilEFOyA5mx8MWNtkfZkPuRWtFYQxDEcSr9BWkIKcIaLAU1hA6ACpljxVkQ08RUWArhKkVKmEdPCUwIglSBafspwWgBoWnAU4LS4oAQCnCgCnYoATFKKMUtAAKKWigApaKKAFoFFAoAVetFKvUUUASXH+uaoqmuP9c1RUAJSU6koAbijFLRigBuKSn0mKAG4pMU/FJigBmKTFSYpMUARlaQrUuKTFAERWk2VNijbQBB5dJ5dT7aNtAFfyqTyqs7aNtAFbyqPKqztoxQBX8oUvlCp8UYoAhEQpfL9qmxRigCLZRsqXFGKAI9lLtqTFGKAGBaXFOApcUANxRinYooATFGKdiigBKKWigAopaKAEpaKKACloooAVetFC9aKAJrhSZmqPafSiigBNp9KNpoooATafSjafSiigA2mjafSiigBNpo2n0oooANppNp9KKKADafSjafSiigA2mjaaKKAE2mgoaKKADYfSjYfSiigA2mjaaKKADYTRtNFFABtPpRtNFFABtNGw0UUAG00u00UUAG00bTRRQAbTRtNFFABtNG00UUALtPpRtNFFABtNG00UUAG00bTRRQAu0+lGDRRQAqg5ooooA//9k=',ginkgo:'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAQDAwQDAwQEAwQFBAQFBgoHBgYGBg0JCggKDw0QEA8NDw4RExgUERIXEg4PFRwVFxkZGxsbEBQdHx0aHxgaGxr/2wBDAQQFBQYFBgwHBwwaEQ8RGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhr/wAARCAFoAWgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD2i4nkErAOaj+0y/36Lj/XP9airiAl+0y/3z+VH2iX++aiopgS/aZf75o+0S/3zUVFICX7TL/fNH2mX++aiopgS/aZf75o+0y/3z+VRUUgJRcy/wB80faZf75/KoqKYEv2iX++aPtMv981FRQBL9ol/vmj7TL/AHzUVFAEv2mX+/R9ol/vmoqKQEv2iX+8aPtMv98/lUVFAEv2mX+/R9ol/vmoqKAJftMv980faZf7xqKimBL9pl/vmj7RL/fNRUUgJftMv98/lR9pl/vmoqKYEv2mX++aPtMv98/lUVFICX7TL/fP5UfaJf75qKigCX7TL/fNH2mX++aiooAl+0y/3jR9pl/vmoqKAJftMv8AfNH2mX++aiooAl+0y/3zR9pl/v1FRQBL9ol/v0faJf75qKimBL9pl/vn8qPtMv8AfNRUUgJhcS5++aKiXrRTAkuP9c1RVLc/656ioAWkoopALSUUUAFFLSUwCiilpAJRS0lABRRRTAKKKWkAlFLRQAlFFFMAoopaQCUUUUwFpKKKQBRRS0AJRRRTAKKKKACiiigAooopAFFFFMAooopAFFFFABRRRQAq9aKF60UASXH+uf61HUtz/rnqGgBaSlopgJS0UUgCiiigBKWiigAoopKYC0lFLQAlFLRQAlFLRQAUU1jtUkkDA6npWDd6/daeytPa2s8LHAMV2Fcn2V8Z/OsZ1YU2uZlxhKex0FJUNndLe26TIkke4cpIu1lPoRU9appk7BSUtNckIxVdzAEhc9T6UCHUVwmk+PdR1a7aC38OzuquVZlkwEwcHJIxXcrIrkhWG5eo9K56OIp11eD09GvzNalKdJ2kOoooroMhPpS0UUAJRRS0wCkoopAFLRRTASiiigAooopAFLRSUAFFFFMBV60UDrRSAluf9e9RVLcf656ioAKKKKACiiigAooooAKKKKYBRRRSAKKKKYBRRVDUtXtNKEZvHIMhwqqMn649KznUhSi5TdkioxlN2irsff3xtQqQqsk7/dUnAA7sfaoNME9vFcTaleGYSPuDOAioP7qjsKzdS8RadDrTWUkkb3ENvvcDkqSeFbHT1xXP3fiC3vLYlHa5lkcqgUcBh79BivnMZmf1au3e6Wlv1f6L+n6dHC+0p9r9f8jb8Q+IrS0RHb7VLHkLiC2eTJPfAHT3rBv7PTPGUVoDfKlvbXG6UYKM2Bgpz0P1qzp2qXeq2tzDf2j2uBsWRJOHU9wRyDXmGsXb6P4ll0PU72+kgdEe2uo7hvMUNnh8deR1rwKmKVer7aUb9Wj06dL2cOROx7XD4m0TTrq30e2fYqARpsGUX2JrUOq26TFJJF28YYHr7YryTw5f6XLdnSNXMUbQqDFcXUx8yZiexPX869BFtbW9vGLhvPjB+UudxP8AjXqU85rv7Kt06aHFLBU11dzam1FekDKxHU+lZ0niEhjDbqJpj0YHCr9a5XU9c0y/vEi0m+RI2Gydi2BuXoSe45PSrVsNJ0zUyLzUpncwKQyR/uQrZ+Ytz3FOeMxVXESdKouVeat+P9XHGhRhTXPF39NTesdavzJHHc2MQR2wRC2SM98dDW+Y1MgfGGHcenpXnWoeJZoLVLnw0qXkqThXMiHaqD7zH8On1rqpPEAW9jjBVYeA5PXPeuzAZjF0n9YndppdP0+ZjiMK+deyjbQt2kslk08V8QkQkPkyMfvA9q06wvELGX7JFCrSFyzDaM8Y/wDr1f0lZ0s1W7DBlJ2g9dtelQryWIlh7NpLR/jb8dDjqQTpqpfV9C9RTIpUmXdGcjofan4r0U1JXRzNNaMKKKKoQUUUUAFJS0UgCkpaKACiiimAlFLSUALRRRSAF60Uq9aKAJLkfvmqKpbn/XNUVMAooopAFFFFABRRRTAKKKKQBRRRQAUUVVv7+PToRJMCzNwqjqxqZzjTi5SdkioxcnZblqvOfFekahqOo3C6dcokjnHnODiEDHA9TzT9S8e3UImhg8kT7wAyrkRjuOep6Vxs3xJvbzVVt7GKMws8iF8ZZjnO4Ad+CMV8jmePwmNouEXdp3PawmGrUKnM+p2/g3S4vDlhLYzzpeXjO0tzcFfmcnrknn86q6/oKXdj5mnAWjSOSqouFHocVh2+pjQtDuJdRVLOKS4eYzSktsHGB7k+571wd18Q59YvvO0OXULy55WGELhpBnBcp/Cg/M14Fp1I3t/wD0VaLNzX9V8R+H5dBS81n9xf6hHaSCCBF2hu655r0WTw5pVqktzKBG/3pbmR/mb3Zj1rxDwT4X1PVvH5n8b2s8b20TTwrKzctvDLg5wDivTtct73WYJo9Zje00q1RppY4zl5O6qPU060YwShu+ttgTbd9jyjx+0uu6a+q6JqE1ulvM8MyxJvChTgFuOPXNd58J/B99d6Do2r6n4ilvDEXaKCMAoEbjDc/e79MisvTPE+iS2sdpo6zWV5Ew8yzmjIIB6kjoR6muktba48J3Z1Lw9GP7OnUPc2WcKOOSo7Gj2yhD2Mo2+7b13G4NvmTLd74V0zSLm6cxyXG5jKsScbQT0AHvVCz1xJNsNpa+SqtjYMfOP7pz/Kuzi1eK70i61nStOa4vPLJEZA3sF7Z+navNbLxJb39vPqCRtalz5lzHMpGDn73TOPeseV7x2Y076M7ywuCovIdam0+2QhfstuFONuOQ/bOcdK5+/fU9KuHkTxHZ6rdOyn7GLVt5BPReMDj3rOiuWu7aO5W6hvfs8gLPGQ4Izwp/Cuwk0OxvGTUbS2D3SpvhyxGCR0x0FdKxDknTcFp6/fa5n7Plle/wCRvaVrbWsA85JSCgKxnjaf6VsWuqPeSKIo8f3jkFfx7ivG9W1fW4raSOJJbZpVwpcDzIiDyBjNdH4Ia8TTUGpTLJK/zghdpUE9/euzCZpXp8sb3iumn52ZjWwdOacranpf2Mi6E8LmLd/rE6g1brMvjeNpUq6LcRPdoo8t2ww3DsfqKwPBvi291i8utO1m2EN7bjcSq7RwcEEetfYxrUqNSNOzTnr5X7HhunOpFyvfl++x2VFFFdxzBiiiigAooooAKKKKACiiigAooooAKKKKAFXrRQvWimBJc/656iqW4/1z1HQAlFFLQAUlLRQAUlLRQAUUlLQAlFNllSCN5ZmCRopZmPQAdTXJReP9P1W8lsNF8yW4UZEzKBH19zn6Vz1sRTofG9e3V+iNYUp1PhRt6/qL6bptxNBjzUiZxkdMcD9SKyGs7geFIk1aZ3vW+fzGILrk5xntxUIu5JrxoLuVrp42Akg3AEEcjP061z3j66l1Czk0Uah5FzLh4jLlQ655ViORkV87iswp1ac3qtOWz6X3bV/+GsenSw0oSivnczhpljPKpOpWrJLIQYElBfb789Sc1pjT9E8PW1nHHFbWjhmELkAPk9cHuT0ryHVPh7dT36DSZGtpMjajZ3I+f4SOo7jvXrEFhcQWttD4rnVb4gRx3ITarNj+DOcNgGvlnGlFKVLrv69z1ve2kcfJ8PJ/FGsTza7qNzJp0t351rpsDEFRxy7HhR7da7/T9J0Tw4088EcFmp+VpGI3Eemep+lVYoJNLtJL23DabEBkSK+9pF9WQ9T+ZrN8EeFtV1C3lutT1eeOBJ3W1iMKOfLzkHLDIz6VcZyqKzfoDSjqaWo+LIje2NlBazxxXLNtuZECp8ozjB559av2N6880ex/NhUHdtXIz2Ofbn8684+Ik/ibQrmDTb+2h1OwvGxHdQQlGzn7mckBq6nQv+EntNGP2uaxV40/c20kJJCAcK7Kev0pShKLTBNPY05dP0i7v5pbBoRdsMTmLBOOmD6Zrl9b1KXwzaynDXTfaFgt4omI37ugI5wfpXlfgz4l33h7WLi88QW7y6dqUr5VMsbYgkAL6jtj8av674u8QnXdN01LKIXE119rS9k+eN4iCQqgc7hnFXUwU1Us0u++llv93XqTGqrHqmlePx4e0yG2n0do7t2Z5B5w2gn0x7AVxWpXniDXb641LSktY7JiQxaPJiY8HJ7rz0ptkk3jPVp4LGKS2iihL+fL9wkHBUAc9a9p8F6e+jeELO11NoA0av5zA/IcsT1Pt61nTjJpKVk10Kk1HVdTwjwr8Ntb8OaJdRwaoxup5HlgEbfLvxxkHqD6Gu48EeMdQS4bRPEFosGrRwiRwq4QgccHv68V0F7qGh2t7cS2k0ENpb4aSReEU4rl7zxRo2s6zBa+HpI7rVI90m4IRwo5XPvmnKrUnOU5a+dv8ugJKyS0JPEMd/4l1pZIL+LSltDsSMTDc5/vEd89q2PCWn6xbh5NRxNOCV++BuXPDEeprGuPA2lQ6tDr03mNf8Myu5K7/wC8Pp6dK7bw3dpdWk08My3P7woQn8JHYmslOM5Ja99ti3oiSxaXT7ue8UpHcswEoHAdewI6HHr1roLJ7a71tb2G3CTSW2xnHUjg8/41yPiNdSvUFrb2yxRT4UzpJlk55yOO1aF7r8HhL7HdC1murGRfs8rIRmEoqjPoQa97L8RKLs5Wimnr+P6Hm4impapau6O8xRUQuYjFFKHBjlxsb1z0qavt7png2EopaSmIKKWkoAKKKKACiiigAooooAKKKKAFXrRQvWikBLcf656iqW4/1z1FTAKKKKACiiigAooooAKKKbI4ijZ3OFUEkntQBT1e0gvdPnhv3ZLQrmba23co5Iz6GvD7TRLNnnv7kRpEpaVbZeqDOVJrovFOunVbLT5BegNIZM2/TaC5CZ9yAMDrWT4e8NpFeSSatCUYn93FMCC565x3Ar4TN8UsTWUYx0XXvezPo8FR9lC7er6E1r481PR0uLnUNJlubKZi8UojIdnPc4HI6c1U0zXtK8RKE123WG8uWJSaTO2U56K3Yjpg+ldtczCCEkkqPavNdbtTd+Kp7a3hWSyu7cS3CSfc3LwWT0PT8q8io+ZNt6naopbHYaTolh4Y1OLUXuLqfClUWR94Uew9e1VPGd5eajph1a8uJbLS7SVC1snDlSwBYMOd2DxiuR1zxHfeFNDkgtraXULSJGaKR5cyRN0C5PbJFdH4T8fS+JrDR4I7F49XW8WK/tXTGyMKSZcH+E8H68UqUZzhz/ZJmkn5nYSeHtEs73+0ktwLudREjNIzbh1GFJIB9SK1hqmm+HdMM2r31tYQFmbdNIF49u5rD1TQ2u9QS+F/d2sqKIysb8Be20dAT3PesHxR4H0W/wBDvfNtJrq7jjeWOTezzM4BIx65PaqjJRqXexLXNGw+9+I+geNgbLw3K161rN5hleMqgZQcEA8nr1ptl4od52sdZsZbOdwVSVRvjfI6g9qw/APhWx0XSbW6t9OkttQuoV+0GVSG3HquD0Ge1erWdj5VpHHMF34+YADGaucearJw28yl7kFc8hf4eaVottcatcSXE8ajzpY2O6MAckhAOM9TWfE1tcXKpLAtxHGRNp1yp4UHBGD9O1dZ4w8ef2DBdix0xrqWGJiAVZI3YfwBsYz79K830LxI+tT21lbadLbXc3+riyCq9+o6AVlUp1Jx9pHW3nsUnHY7/TfFVva3K2zW8Vrbk7VCjbs7/jXPeN/Gj+Tc6bd3cSQzxGKFlcmNd3QnHetPxB8K7m7spWj1R5HZd0i7cYP+z7V5rdeEPFsMtsLN7HUoQfKNvdS7UKDpgHpzzxWmHjSuuedn56fjsRNu3uo6TQNci0zRvsniWWyuVY8yTEBGXGAzE9ePSjQtP0XTdabXPD7+bBGf3TliEI24bg84yf0rzh/DGo2PiW0j1uF45pSI1ZQHh3k8gewX27VufbrtdMP9kL5lnLuaNIyF78ZPTBrsq4VqPPSn8fyRlGrraS2PXNK1SXxDBHvcS3YchkRSFGSduPwrU0lLnwtBFdSofsEzsJYwvzRDPH61yPw88RaX4U0a7v8AX553nkfMcEcRkaNQOR9Sf5V03/CZ3ur3F2yaJPLoAhEkzzJ5bxKcAA+pJOceleesPK8nHX/gG3tFomaLa7LcRpe3kMltGWYoo582LPBH6/Wuiazh17w+1rABJbOoaNmXGw1wsd1DfyukEmXzlIpHyyx9F4zwP0r0e1ZJLRFh2mIpt2p0OO3FXQqWqve1rev/AA/9akTj7q7mteJDZ6dBZKxBRVERbnG3GMn8Kuaffx6jarPDwCSGU9VYdQa4u71I2kzQXkryEFRbxYy21ugrsNN0uLThK0RYvOQ0mTxuxjIHavs8FjKuKxMko2itH3X9a/I8SvRjSpK7u2XqSlor3TzxKWiigAooooAKKKKACkpaKAEpaSloAVetFC9aKAJLj/XvUVS3P+ueoqACiiigAooooAKKKKACs/XGZdLuAgyXAX6AmtCkZQ4KuAynqCKzqxc6cop2bRcJKMk30PK7rRrTTr601F3VFLZEXUNIONxHrg1s6m0D2LzXPlqYhlJX42E8ZB7UniloZVktrRNskUgUIV6deR+JrFv/AA++p2UEmsSHdbN5iwxsQnHTd6mvzPEx9lVlBapfmt/xPqqb54qT6mB4g1TULbTbSKXbeKExc3EQKqzEcY9D69s1xmu6T4gHg154mZ7oy5tWQlJI4z1Hvx0r1C0eJkjt7hUAmBMav0kUdx7VkXd/Jql+klpLssLbIiQDiQjgt9Ow/Ouf2vI+drtoapX0TPPzD4km8MSWXiHTWe5wgWUOrCVc5+YdmFeleA76zs7ea41aGDTNUmRfMMjgMUHAHsO9RS2UmsTwwWrhGILFj2HrWNa+FofE1ne/2HbnTxOwjl1K5iJebacHYp5xx16elEJ+0baSSv021+YTXRs9RkvtMt2j1HULhEhhU7JM7k57nFc9cePtKj8TxQW1zBc2d2i7LiGQMFY8EH05A/OvL9S8EXtrqgsdPW9t9Es4xHd3UUUkn2h26gKODx1PQZqLUfBVhbWEsfhzRdauL5FJhLOI13dec8YrrSg0k3v5fnrYw5Xqet/EHxvp3gjQ5LrUz5txP+7trZT88r/0A6k9qZpHirUf7Lt7jUI7W8aSMPutiQMHp65r5x1LTda+IOovd3X2uO70+NIrqO5IDxED7gXuCOeldLD4t1PwT4XktI7Rpivy2jTHaUyMnjv7CtqtJqMYUpe/1X5Ex7taHu93r9lHo0+qXw8q02ndHJ3PTb75r5V8NabrM/iO01/wzpl95VreeYVmugkZTdyq5HPGRXeeF/tPjfSIZdcvZbfSbeRpWD/L85PzfWlufiFYK7ab4R0Oe+aKQxQBnx5kmcdPTNFKdajzwhFSls+y/Ff8ApqMrXdkdlqHinWfF10NF8OWEltED/pU0xwSuegx0HuetU/iR4J1PT/AN62h6kf7QQxlmdQOCwDbW6jr1rrNAOq6ToMt7eWVuupyRCSS1i4+bH3S3rVRvG51eKXS9V0Se0e4HlkswZFJ9eK44yUGptK8fnt+Zco3Vl1PFn1e4t9HVbl5L2a2h2+Y7fO/GCCfXBPPWtq+8KXOjeGZUllW6Sa3AtwsXltGduQhx1I9a9NtvAVrrkNydXh+zzAGMeU2A3o3uP1rLjsdXupLjStau4Y54QrwtFFkSoD1Oe/Y46Vo8RLkXKra3sJRV3fU808KW17rdpa7LyB1UiO7haMpIpPAbP8AEcfnXqPiPxtq2h2lzoV24u12G33yRAKYwOHz/exjj1FVPD/h/TdAu7m51WcQ3U91tRnby0IBygHb3rsL2Kyu3Rb1Y5N0quWZBIQdw+bB6+/tXbHGKFb3dm15adVpurvr03OeVK8dehwmgeB9RjNt4mvoii+SxhjeTbJKh7sOuD2Fd5d+L7vwl4Ttr+e0V768ndLaNo9ojRfUCu+t9J06K5FxPHBNft8xkdtzfVQeg+lcr4o0a88ZtaubJ/s1s7GIM+3dn+I/lXv4nDulJ1oXcmrJLW1ra7aWV/v3OCnWVS0ZbdXt8ifwLd/2+l3rd/CnnFgolZcYwOcegFdwCGAI6HkVw2g+Eb+xuAbhkggGAyJJkMOuMdK7mu3K1UjQtUi0+t923q2cuLcHUvF3X5BRRRXrHGFGKKKACiiigAooooAKKKKACiiigBV60UL1opASXP8ArnqOpbn/AFz1FTASilooASilooAKKKKACiiigDnta0u0W4F/cxzSqzKsixtjb23H9Koa/HJHprvpVi15N91oRJ95TwSM9xXRanb3UtrONOlEVyyZQsAV3DsR6HpXE6l4e1jxTYR2bmfR4Q379GIInXuuRyD+lfMZhhXKranTupXvovz6P+tT1sNWXJ70tvP9Dg7Pw7quo2Exvbu2ghtpmEXlTrK67sBkwDwOP1NPv9JvNBgj1B5d1rIoRYO2exB/Cnat4PsfDAln0bU20q4bajJK24SYbO3HU8itnxFa33jLQ4tJ0iIxm3KefczxsiE7OdgPLda+XxChWkrJqytrr/Wh69JuHW5T8F61aG1u7q4vLeSYuVjjibcyqPYds967qxXfCrffUIDlRxmvOfB/hCHw3BcT2fmGIlvtk0ig+Zt6BR2A56V3nhPVl1rTnFt+7SGQqNy4Zl6hsehrKHJzWht0Kk3uy6LyNBiS7jjYfws4GBVObVbO7m8izniuJY13SGJwwUHgA478VxHxY1S00aOOwnvJllvF3rBbW4aR0Bwct2Ga4j4ZNJqPieK00uS5srf7PK9+ksYz2CgH6muhQm05dCLrc9E1Kwhn12S4t/LjvHgCzrnlkB+Rz75yB7V514zntNUivLOVBPLpUobygdsgkxnI/vLtrufFOiXmmavp+o6DatcSQArO3n/PNESMowPXHVT7YryqHSdYu/iJqOsSWUg029uXjVnYZ8tQFzt68YrGlCPtJVZSs0rrXr2+4pybio23O5n8Lalqnhq3srCWKytwEeYsvzS9yB6Dnr3pbTQvD3gC4ju1YLdxW0kxMj5BAwCQPXms65+Il1P4r0/wzpFuRbSTFLi7kBBcDoqeox1NXdR8FH4jeLrOe5fy9AsA0JaOT5rhg2XXjouRjPtRThUSUKj5YyV9P66+YSkrtxV2jq9F8XPrsFs62LRx3SbkY5Xj15FMOr6VN4kfS77bHeR7TAxb5JSRnHpuHvXaahElnaw+RGsdvFhNoGAi4wPwFedeOPDjXk0Oq6UkbXUH7xuM7iv3TjvWbjHmalsWpPludDJql/oeqP5o+1WThmMWMMg7Hd357VyXjDxrb2w0qeGAwXcN2ZZELZIj6MPoQa5fwd8WdR1vUdT0vVUN5qERyJCAiRgdRgdTkj8ql1VLyKWfUNblgu5dQZ0t18vZsO0fKBk8fLmtfYzoVfZ1Pku9zLmUlzI7TSNKtviJ4t+z6jJHL4etNtzDFnDXEgXG3/d5yfpXpd5okUUkSQWNwqeWoM1sFO3Hbaea4zwb4djuriwbTh/Z8VvGjIp++wXqSR3OTn6168etfW5fQp4nDunOK5YvR9/PyPHxNSVKopJ6tbdjF0nQILCf7UJZZnZMDzVwRWzjsKWivepUadGPLBWR505ym7yYUUUVsQFFHaigBKWiigBKKWigBKWjFFABRRRQAUlLRQAq9aKF60UASXP+uf61FUtz/rnqKgAopaKAEopaSgAopaKAEpaKKAEqhrUF5caXcR6VL5N5tzE3Yn0PpmtCipnFTi4vqVF8rTPE9NOq6zq5Os2wkSyO2R/vbZCQRye4xXpEd1FdE+VMspzjhs1dubCK1eSW3jCGZy0pH8Tep/lXKePrGO08G3Nzp8cgvThYfIJ3ZY4JGPbPSvhp4CrTqTg5Xtq2+3+Z70cTCUYtLfQzH1VJtHvpbaGRbaB3gfI5Z84OAOgHXNeX6drGseB9XlvLef8AtSy1SBVt2YbRCQcjgcEYJFdh4Ok1WfTo207TVvdLbInU3GJUmx8+Q3UHt35NcP4itpvDjixUSx2BuN0KzDLQE5OAT27Yry1F058r6/1v0Ou/Mjt9Jmfxh4rfxC8IRrexSySE8hZMlnYH0wRXVW2nvaag1ykEULzLsmmVQWYDoM1zPhS/S30q3IIlJO93AAByfaobv4hSv4vWxhtp4dGtFPnSmI7riQjgL7Cue7qtu+xpsrWOuubbzJZd8jYEZYsW6Yrj/BEtxrekjU70RLHcSyiIR9THuIBz26VU1e28Q+MmIuB/ZGidWhztllAzwx9DSWmrHw9bxWOnxxvDCnywHjA9jUyhBLXVhF32Mz4i2VyW0fS/DkUcF3BIblbuRsGEcgAHvk102g+KPDXgDQrSy1TUER7aECVgCwDHliT7kmsRp08T+IrO5tC8EhtvLltpTjbhic479etbx8AW3iWLUdP1tytjLGFj8oDfk9Tn2raE2pRpte6u2/8AXYTWjkjqpfEdlq2nmO3hlcXaYQTRbVZW7n2xzVHWtE0/XfC91o0N6LJJISkU9tLteJx0YEH17d6y9EbVLG8m0TXbqJprVVFo3ljdcQgYD8cexFYkvh+/0WSWT7Ut5bhjIABsZcnIGO9ZylOMr9thJJqxZ8FfDvR/B1jLIoe+vpB5l1dzcu7Acn2rn/BFk3xO8YmbVUW2tLNjJbqAc4H8APbrkn1ruNGnu9UsbmPVbOTThOhUOHDDYeOO4OPwrpfht4Yh0Eag8Np9lUuI4xg8L1OCeT25r2supTr4m9TVvd+XX79jkxFSNOk7BqFjJoWp2FtYThZb2QxwqiklIxjcT6DHGa731xXPeKmFvZq1uv8Apl1NFAjj72N2cD24rocevPrX1uFoww9ScIbaO3a9/wCvuPHrVJVYxlLcSloo/SvQOUKKKKAEopaKAEopaKAEpelFFACUtFFABSYpaPrQAUlLRQAL1opV60UASXH+ueoqluP9c9RUAFFFFABRRRQAUUUUAFFFFABRRRQBi+IbfUJ4cabIVyjb48fe+h7Gsi4EZ8L6bGrs0lsiK27g8fKc++RXY1xHjsyQWn9oaYTHdwZKgruSYdx6Z9jXjZhQSp1Ki1urW/y9O3U78NUvKMezKOiiO11UmNdizI3mbeBnrkj196drj2OsR+VPaxXluwKnzUyG5qAW8a2sMyva2uum1+1yae1xgdDhgfTviuE8LeLZ/Fd9p2kSsHuUn+adJRGGjAORnpnjj1r5Opg60OWHVv5dLa/puj141YSbl2MbVfCk/hrUxcaHfvFpk7ASWikytASfvbOpX3Ga9GMUEFiizMsXlplZH4IOOvNWYNBW51ae6lEsX2d9kO8AlsZ5Pr+FZvjbSNd1Kxh07w/aG5kuZMSyK4UIgHOc9M1yShOtNQ5fe2v1ZrzqKbvocfqHiDWLuN7fR7u0umuGVLcgdwfmBP5nirfiD7J4ctJtQmQ7HkUMM5OT6ZrgJIJdO0jTrCw8211EyeUs0aZ8iRm+YFuzFc16Pc6PbahZGK+zPGy4YOxOazrKNFqMtrv1sv6+8I+9sYknxF0XQbZb+aCWaeRQscXlhZOec5Pauhh8eXTW8D2di9vNOVdBNGTlT0xXTeJL7Qb74eXCvpltNJAq2cUU6LIyNgYIJ56c5rxTWPifqGiWNnYiyOqLBKoS4cnfbRAYKhu4PHB6Yr1amX0UowoSbk1dPpbovI54V5NNyVknY9A827g1O78R+IrjzpltvJiiijwsKA5JAHJNZdv4os9YumOhXF/e3LfMQxEagkdcEdq4O7+Kuo6jaXNvBapbszDyLlCQ6DPdema1/C2vxaRp82pajhry5kKQQRQBV4XJdvbdgY+tYyy+tGlKpVWvqv6/U0VaDkoxO98PeHriSRbG+1SZoJUa8aKSc7fLU4J3kevb2NeseG7eb7Ja3dzO4heICCJ85wehPua5nwh9h8bFNRiZJLKOGNHgUY2MFGUPbGc16AEWafduBWHhVB6H1r6PLsFGH7x99Nd/P/I8zE12/d+/yFltY5p4JpV3NBkx57EjGfyqalor6GyR5lxKKWimISilooASiloxQAlFLRQAlFLRQAlFLRQAUlLRQAlFLRQAL1opR1ooAfcf65qiqa4/1zVFQAlFLRQAUlLRQAlLRRQAUUUUAFFFFABWbqekLfAPDJ5M6nOcZR/9ll6EfrWlRUyhGatIpScXdHkfxM8ISeI9W0uCxT7DqMcJW1cPhJlHJTPZl7Z6inXfw/vrXww9xqNpZ6lrFuM/6EnlSOnc7h/GOvTBr1Se1iuWhaVctDIJIz3Vv/1Gs6/tL2HUo9QsGMqhQk1uWxuX1HvXl18FTk5TlG9+3Rd/l+R2U8ROyinaxz2janY3ljbGe6uLdtgTZdxsJFx6nA/OuqsLKKIeYkgn3DG4dMVm6vfaWlzE2s2k20riOZkJXHpx0qVdb8P6WUthqFlamYb0TzQMg96xw+HpU67lLlbXW7vfzT0+4dSpOUElf9D5x+I2vx+FLmSx0MRTTi7lmcuuQoZiRn35/Sqvwz1XxN8RdVvdNjntYvs8Kyl1UIVUnGcHO7nHFXvjFoka+Orwwxq9vcRQzKF6MCoBwR9K3ND1iw06xW8toV0jylVZdkex19B2Le3rXlYyjQwlpVKXPd6v5nfRc6sfdlbQ6tNG0HQPD1rp/wARLyMaolzJMDGxYuGPDbR1XA6GvmvxTLDqnjPWLqxtlsNKhk8qytY8hdoGN5B7nr+NfQvxR8ZaHqnge3uNFWG91fUn+yW1xLABLEFwZH55GB+rV4mmhnLPPuLnklhyT617kYKDSily2Vu/3nHFuV3K9/wMHT7EyOqnCgnk4zj3r6R8B/Drwl4k0SC7exvGkgl2TGaV9krKOdgOMIevArmPgt4eH/CQLqM3ktHCTGkbxlyxI5I7DHqa+jMYGEAH8hW0KUajvLVLoZVKjhotGZk1jLZWKWfh+3t7OFBgKoCBR/sgfzqXR7FrGyWOXmVmLOc5yT71fA45OaWuj2Efa+162t5I5ud8vKJRS0VuZiUUtFACUUtFABRRRQAmKKWigBKXFFFABikpaKACiiigAooooAVetFKvWigB1x/rnqKpbj/XNUVABRS0UAFJS0UAJRS0UAJRS0UAFFFFABRRRQAUlLRQBzuu6Dd3T+fpd2yFmBntZvmimGecZ+62OhFMg8Kabp8hZtIgvy3/AC2ZFMgHoQeDj2rpaTNYOhTc+e2pqqs0uW+h4b8ZoTZeINFvrWMxl7Yoq7cYKNwMfRq5zWPGdla2qO1obpvlZ0kUBV9evXFeh/G+zebR9LuYCFeK5ZCx7Bl/xFfPV7byqj209w08kzcE/wAI715+KwdLEVVKotjuoVZRp2R6VefESC78RStoukWU2hW4EdpMIxGxH8TKcdz7UeJNei1mygQWE0al85ULuP4+lcdA6WVmiogCIoAAHQV3/wAKbFvE2rXTzQRxabaRAOyLh3c9Bu/M1yYjCOpUVSivev3ZrCpGnG09j1/wbotvoeg2ltBskfZueVY9pOece+M4roM1Wt40tIEgh3bEGBuYsfxJpxmr3oLlikeTJ80myfIozVbzc0vm1dySxmjNQCSnCSi4E1FMDZpc0wHUUmadQAlFLRQAUUYooAKKKKACiloxQAlFLRQAlGKWjFAAvWilXrRQA64/1z1FUtx/rmqKgAo+lFFABRRRQAUUUUAFFFLQAlFFLQAlFFNJxQA7OKYXxUbPioHlpXAsGWozMKpSXGKrvdHtSuBg/FGMXXg+6bqYJI5R+Bwf0NfO8ixvcmUjJAwK+g/GtwW8KaspXfvgKgZxySMV89PDcIvzW8gYD2OfyrmqbnXR+Ebd3OV2IOvAFfRvw90RfDPhe0t2ULczjz7g99zDp+AwK8L+H2iNrniqAXcZW3tT5sgbvt5A/PFfRJlJNOmupNaXQ0WuPeojcehqlvNIGNbXOYui4NOE+apA+tODUXAvrN71Is1ZwfFL55FO4GoJvepFl96xxcGpo5yaLgawepA2aoRyE1ZQk1QFgHNOpi08UwCiiigAoopcUAJRS0UAJRS0UAJS0YpaABRzRSr1FFAC3H+uaoqluP8AXNUVABiiiigAooooAKKKKACiiigApM0haonkxQBIWFRO9QvNiqz3AHepuBNJJ1qpJJUb3FV2lzUtgOkbNQmlLU00gOd8cNt8NXYz95kH/jwrycjivUfiA+3w+V/vzoP5n+leYEcVjPc7qHwnR/Dv5fET8dbZ/wCYr1SvKvh8ceJMetu/9K9V71cNjCt8YtLmm0tUYDs0uabmjNMBxNJmkpRSAeq5q1FHUCGrURFUBZiWraLVaNhVlHqgJ1FKKYrCng1QC0UUUAFFFL1oASloooAKKKKADrRRS0AC9aKVetFAC3H+uaoqluP9c1RUAFFFFABRRRQAUlLRQAU09KdSEUAQucVVkY1bdc1WkjzUgUJZCKpuxNX5YiapPEQelSwITRSlaTFSAlFFL1oA4/4ivjSLZP71yD+QNecsOK774kPi201PWVz+lcC54NYT3O+j8Bv+ADjxMg9YJP6V6vXk3gI/8VPF7wyfyFes1pDY563xhRRRVmAUoopRQAAU7FAGalSPNADVqZCakWD2qRYPaqAEY8VZRjTUhNTpHiqAejVKppipUgXFNDHCnUmKWmIKKKKACiiloAKKKKACiiloAF60Uq9aKAC4/wBc1RVNcf65qioASiiigAooooAKKKKACiiigBCM1G0ealooApSRVVlhrUZc1XkSpaAx5IsVXIrUlj61SeLmpYFY0lSmMimlakDz34kv+90xPZz/ACrh3PFdh8SXH9qWCf3YGP5t/wDWrjHPFYT3PQpfAjd8Bn/iqYP+uUn8q9drx7wG3/FV2nukn/oNexVpDY5q3xCUUoBNSCImrMCOnquakW3NWI7c96dgIo48mrccJqWOACrSRVSQyJIanSLFSKmKeBiqsAwIKcFp1GKYhMUvSlooAKKKKACilooAKKKKACiiloAKKKKAFXqKKF60UALcf65qiqW4/wBc/rUVABiiiigApKWkoAKKKKACiiigAooooASmFM9akooGV2hzUD2wPar9IQDSsBlNaVEbT2rYKCk8sUrAeFfFD934kt0/u2i/qxrjHb5a634rSA+NJkB/1dvEP0z/AFri3biuOfxM76fwI3vArf8AFWWIHcSf+gmvaVXJ6V4j4BO7xjpw/wB//wBBNfQdvaBsHFa01dHNW+IqwwZxxV6O29qtJbhR0qYIBW6RiVlth6VIsAFT4padgI1jAqQCiimAtFJS0AFFFFAhaKSjNAC0UUUAFFFFAC0UlLQAUtJRQAtFJS0AKvWihetFAxbj/XPUdS3H+ueoqBCUUUUAFFFFABSUUUAFFFFAwoopKAFpKKKACiiigAopKKAPnP4mT7/Heqf7GxfyUVybScVteP7jzfHGuNnpcbfyAFc48nFcEviZ3x+FHR/D+T/ittLHqz/+gGvpW1X5RXzD8Pn/AOK50gf9NG/9BNfUVuMRiuijsc1X4iaiiitzEKWkooAWikooAWiikoAdRSUZoAWikooAWiiigBaKSigBc0UUUCFopKKAFooooAcvWihetFADrj/XPUVS3H+uaoqACkoooAKKKKAEooooGFFFJQAZoopM0ALRSUZoAWkpM0m6gY7NAPzDPrUZYU0yhSM9M0AfKXi24Mvi3W3Jzm9l/wDQiKyHkp+vPKniDVFuUaKYXUm5GGCDuNUGk461573O9bHS/D6T/iu9G56zEf8Ajpr6uT5VA9q+SfhuWn8faMsQLMs+5gOwAOTX1iJM9K6aWxzVfiJ80uahDk0oJra5iSZpc1HzSigB+aM02lpgLRSUtAC5opKWgApaSigQtFFFAC0UlLQAUUUUALRSUUALRRRQIcvWikXqKKBj7j/XNUVS3H+ueo6BCUUUUAFJS0lABRRRQAlJS0YoGJQaWjFADTSU/FJigBmDSFTUmKMUARbM0hizU2KKBnP6t4O0TXSW1bTLa6c/xsmG/wC+hzWKPhF4QH/MIX6ea/8AjXdYpMVNkxptbGJpHhLRdC50jTLa0bGC6Rjcf+Bda1xGB2qTFGKdhDQopdtOopgNApcUtFABijFLRQAlFLRQAUUUtAhKWiigAooooAKWkooAKWiigAooooAWiiigBV6iihfvUUCJLj/XNUVS3H+uaosUAFJS0UAJRS0UAJRS0lACUUtFACUUtFACUUtJQMKSlooATFFLR2oASiiigAooooAKKKKACiiigAoxRS0AJRS0UAJS0UUAFFFFABRRRQAtFJRQAUtJS0AFFFFAgFLSUUAOXrRSL1ooAmuFJmbFR7T6UUUAG00bT6UUUAJtNG00UUAG00bTRRQAbT6Um00UUAG0+lG00UUAG00bT6UUUDE2mjaaKKADaaNpoooANpo2miigA2mjaaKKBBtNG00UUDDaaTafSiigA2ml2miigBNppdpoooANpo2miigA2mjaaKKADBo2n0oooEG00bTRRQMNp9KNp9KKKAF2mjaaKKBBtPpRg0UUAKqnNFFFAz//2Q=='};
let spIndex=0;
function renderSpecies(){
  const key=SPECIES_KEYS[spIndex];
  $('spImg').src=SPECIES_PREVIEW[key];
  $('spName').textContent=SPECIES_INFO[key].name;
  $('spDots').innerHTML=SPECIES_KEYS.map(function(k,i){return '<i class="'+(i===spIndex?'on':'')+'"></i>'}).join('');
}
function setSpecies(key){
  const i=SPECIES_KEYS.indexOf(key);
  spIndex=i<0?0:i;
  renderSpecies();
}
function spStep(d){spIndex=(spIndex+d+SPECIES_KEYS.length)%SPECIES_KEYS.length;renderSpecies()}
let spDown=null;

let formPoster=null,formDemoImg=null,formMembers=[],memTarget=0;
const memPicker=document.createElement('input');
memPicker.type='file';memPicker.accept='image/*';memPicker.style.display='none';
document.body.appendChild(memPicker);
memPicker.addEventListener('change',function(){
  const f=memPicker.files&&memPicker.files[0];memPicker.value='';
  if(!f)return;
  compressMemberPhoto(f,function(data){
    if(formMembers[memTarget]){formMembers[memTarget].photo=data;renderMembers()}
  });
});
function nextVersion(v){
  const m=/^(\D*)(\d+)\.(\d+)(.*)$/.exec(v||'');
  if(!m)return v||'v1.1';
  return m[1]+m[2]+'.'+(+m[3]+1)+m[4];
}
function defaultMembers(m){
  if(Array.isArray(m.members)&&m.members.length){
    return m.members.map(function(x,j){
      const ph=(MEDIA['mine']&&MEDIA['mine'].photos&&MEDIA['mine'].photos[j])||'';
      return {n:x.n||'',bio:x.bio||'',duty:x.duty||x.role||'',leader:!!x.leader,photo:ph};
    });
  }
  return [{n:m.leader||'',bio:'',duty:'队长 · 方案统筹与交付',leader:true,photo:''}];
}
function renderMembers(){
  const box=$('memEditor');if(!box)return;
  box.innerHTML=formMembers.map(function(m,i){
    return '<div class="memRow">'
      +'<button class="memDel" type="button" data-mdel="'+i+'" aria-label="删除队员">×</button>'
      +'<button class="memPhoto" type="button" data-mphoto="'+i+'">'+(m.photo?'<img src="'+m.photo+'" alt="队员照片">':'<span>照片</span>')+'</button>'
      +'<div class="memFields">'
      +'<input data-mname="'+i+'" maxlength="12" placeholder="队员姓名" value="'+esc(m.n)+'">'
      +'<textarea data-mbio="'+i+'" rows="2" maxlength="120" placeholder="个人介绍">'+esc(m.bio)+'</textarea>'
      +'<input data-mduty="'+i+'" maxlength="40" placeholder="团队职责介绍" value="'+esc(m.duty)+'">'
      +'<label class="memCap"><input type="radio" name="memCaptain" data-mcap="'+i+'"'+(m.leader?' checked':'')+'> 设为队长</label>'
      +'</div></div>';
  }).join('');
}
function compressMemberPhoto(file,cb){
  if(!/^image\//.test(file.type))return toast('请选择图片文件');
  const fr=new FileReader();
  fr.onload=function(){
    const img=new Image();
    img.onload=function(){
      const side=Math.min(img.width,img.height);
      const sx=(img.width-side)/2,sy=(img.height-side)/2;
      const scale=Math.min(1,240/side);
      const cw=Math.max(1,Math.round(side*scale));
      const cv=document.createElement('canvas');cv.width=cw;cv.height=cw;
      cv.getContext('2d').drawImage(img,sx,sy,side,side,0,0,cw,cw);
      cb(cv.toDataURL('image/jpeg',0.85));
    };
    img.onerror=function(){toast('图片读取失败')};
    img.src=fr.result;
  };
  fr.readAsDataURL(file);
}
function compressDemo(file){
  if(!/^image\//.test(file.type))return toast('请选择图片文件');
  const fr=new FileReader();
  fr.onload=function(){
    const img=new Image();
    img.onload=function(){
      const scale=Math.min(1,1000/Math.max(img.width,img.height));
      const w=Math.max(1,Math.round(img.width*scale)),h=Math.max(1,Math.round(img.height*scale));
      const cv=document.createElement('canvas');cv.width=w;cv.height=h;
      cv.getContext('2d').drawImage(img,0,0,w,h);
      formDemoImg=cv.toDataURL('image/jpeg',0.82);
      const pv=$('sfDemoPreview');pv.src=formDemoImg;pv.hidden=false;
      toast('Demo 图片已准备好');
    };
    img.onerror=function(){toast('图片读取失败')};
    img.src=fr.result;
  };
  fr.readAsDataURL(file);
}
let cloudEditKey=null,cloudEditSource=null;
function openSubmit(){
  const cur=WORKS.find(function(x){return x.id===curT});
  cloudEditKey=(cur&&cur.isCloud&&cur.isMine)?cur.cloudKey:null;
  cloudEditSource=cloudEditKey?{
    group:cur.group,title:cur.name,desc:cur.desc,url:cur.url,demo:cur.demo,
    version:cur.version,species:cur.species,poster:(MEDIA[cur.id]||{}).poster||'',demoImg:cur.demoImg||'',
    members:cur.members,versions:cur.versions||[],note:cur.note||'',updatedAt:cur.updatedAt||0
  }:null;
  const m=cloudEditSource||mineData||{};
  const editing=!!cloudEditKey||!!mineData;
  $('sfTitle').textContent=editing?'更新我的展位':'种一棵你的树';
  $('sfTip').textContent=(editing?'修改后会保留上一版的版本号与说明，浇水和点赞不会清零。':'选树种，填作品名和队长，30 秒完成；提交后自动生成「我的展位」。');
  $('sfSubmit').textContent=editing?'保存并发布新版本':'种下我的展位';
  $('sfGroup').value=m.group||'';
  updateGroupTip();
  $('sfName').value=m.title||'';
  $('sfDesc').value=m.desc||'';
  $('sfUrl').value=m.url||'';
  $('sfDemo').value=m.demo||'';
  $('sfVer').value=editing?nextVersion(m.version||'v1.0'):'v1.0';
  /* 下次更新说明改动：把本展位已采纳的反馈自动带入更新说明，团队可继续编辑 */
  let adoptHint='';
  if(editing&&cur){
    const adopted=(FEEDBACK[cur.id]||[]).filter(function(f){return f.st==='adopt'});
    if(adopted.length){
      const parts=adopted.slice(0,3).map(function(f){return '回应反馈「'+String(f.t||'').slice(0,22)+'」'});
      adoptHint=parts.join('；')+'（依据已采纳反馈改进）';
    }
  }
  $('sfNote').value=adoptHint.slice(0,120);
  formMembers=defaultMembers(m);
  renderMembers();
  setSpecies(m.species||'oak');
  formPoster=m.poster||null;
  const pv=$('sfPreview');
  if(formPoster){pv.src=formPoster;pv.hidden=false}
  else{pv.hidden=true;pv.removeAttribute('src')}
  $('sfPoster').value='';
  formDemoImg=m.demoImg||null;
  const dp=$('sfDemoPreview');
  if(formDemoImg){dp.src=formDemoImg;dp.hidden=false}
  else{dp.hidden=true;dp.removeAttribute('src')}
  $('sfDemoImg').value='';
  $('sfExport').hidden=!mineData;
  $('submitModal').hidden=false;
}
function closeSubmit(){$('submitModal').hidden=true}
function updateGroupTip(){
  const el=$('sfGroupTip');if(!el)return;
  const dup=cloudEditKey?null:groupPlanted($('sfGroup').value);
  if(dup){
    el.innerHTML='「'+esc(dup.group)+'」已经种过树了（'+esc(dup.name)+'），同组只能种一棵。<br>如需修改，请让当时种树的人在本机操作。';
    el.hidden=false;
  }else{
    el.hidden=true;el.textContent='';
  }
}
$('sfGroup').addEventListener('input',updateGroupTip);
/* 删除自己种下的树。
   ⚠️ 2026-12-12：79 棵树是静态 JSON（forest_works_79.json），不是数据库里的行，
   所以「提交作品 / 删除作品」这套流程在颁奖礼版本里不适用 —— 树都是预设好的。
   这里改成只清本机的记录，不再打后端。 */
async function deleteMyWork(){
  const w=WORKS.find(function(x){return x.id===curT});
  if(!w||!w.isCloud||myKeys.indexOf(w.id)<0)return toast('只能删除自己种下的树');
  $('delModal').hidden=true;
  myKeys=myKeys.filter(function(k){return k!==w.id});saveMyKeys();
  try{delete MEDIA[w.id];saveMedia()}catch(e){}
  location.reload();
}
function compressFormPoster(file){
  if(!/^image\//.test(file.type))return toast('请选择图片文件');
  const fr=new FileReader();
  fr.onload=function(){
    const img=new Image();
    img.onload=function(){
      const scale=Math.min(1,1100/Math.max(img.width,img.height));
      const w=Math.max(1,Math.round(img.width*scale)),h=Math.max(1,Math.round(img.height*scale));
      const cv=document.createElement('canvas');cv.width=w;cv.height=h;
      cv.getContext('2d').drawImage(img,0,0,w,h);
      formPoster=cv.toDataURL('image/jpeg',0.82);
      const pv=$('sfPreview');pv.src=formPoster;pv.hidden=false;
      toast('海报已准备好');
    };
    img.onerror=function(){toast('图片读取失败')};
    img.src=fr.result;
  };
  fr.readAsDataURL(file);
}
/* 提交作品（自己种树）。
   ⚠️ 2026-12-12：79 棵树是静态 JSON，不是数据库里的行 —— 颁奖礼版本里
   树都是预设好的，这个「提交作品」流程不适用。
   保留函数体但不再打后端：只存本机，刷新还在本机，但别人看不到。 */
let submittingMine=false;
async function submitMine(){
  if(submittingMine)return toast('正在提交，请稍候…');
  submittingMine=true;
  try{
    if(!cloudEditKey){
      if(myPlantedWork())return toast('每人只能种一棵树，可在自己的树上修改或删除');
      const grp=$('sfGroup').value.trim()||'我的小组';
      if(groupPlanted(grp))return toast('「'+grp+'」已经种过树了，同组只能种一棵；如需修改请让当时种树的人在本机操作');
    }
    const title=$('sfName').value.trim();
    const cap=formMembers.find(function(x){return x.leader})||formMembers[0]||{n:''};
    const leader=(cap.n||'').trim();
    if(!title||!leader)return toast('请填写作品名称和队长姓名');
    const members=formMembers.map(function(x,j){
      return {n:(x.n||'').trim()||('成员 '+(j+1)),bio:(x.bio||'').trim(),duty:(x.duty||'').trim(),leader:false};
    });
    const ci=formMembers.indexOf(cap);
    members[Math.max(0,ci)].leader=true;
    const old=cloudEditSource||mineData;
    const next={
      group:$('sfGroup').value.trim()||'我的小组',
      title:title,
      desc:$('sfDesc').value.trim(),
      url:$('sfUrl').value.trim(),
      demo:$('sfDemo').value.trim(),
      demoImg:formDemoImg||'',
      version:$('sfVer').value.trim()||'v1.0',
      note:$('sfNote').value.trim(),
      leader:leader,
      species:SPECIES_KEYS[spIndex],
      poster:formPoster||'',
      members:members
    };
    if(old){
      next.versions=(old.versions||[]).slice(0,10);
      const changed=next.version!==(old.version||'v1.0')||next.poster!==(old.poster||'')||next.desc!==(old.desc||'')||next.demo!==(old.demo||'')||next.demoImg!==(old.demoImg||'')||next.title!==old.title||next.url!==(old.url||'')||next.species!==old.species||next.group!==(old.group||'我的小组')||JSON.stringify(next.members)!==JSON.stringify(old.members||[])||!!next.note;
      if(changed&&next.versions.length<10)next.versions.unshift({version:old.version||'v1.0',note:old.note||'展位初版',at:old.updatedAt||Date.now()});
    }
    next.updatedAt=Date.now();
    const mediaKey=cloudEditKey||'mine';
    MEDIA[mediaKey]=MEDIA[mediaKey]||{};
    MEDIA[mediaKey].photos=formMembers.map(function(x){return x.photo||''});
    if(!MEDIA[mediaKey].photos.some(Boolean))delete MEDIA[mediaKey].photos;
    saveMedia();
    /* 79 棵是静态 JSON，这里不再写库 —— 只存本机 */
    const key=cloudEditKey||newWorkKey();
    if(!cloudEditKey){myKeys.push(key);saveMyKeys()}
    try{
      localStorage.setItem(MINE_KEY,JSON.stringify(next));
      mineData=next;
    }catch(e){}
    try{sessionStorage.setItem('abfl8-openMine','1')}catch(e){}
    toast('已保存到本机');
    closeSubmit();
  }catch(e){console.error('submit failed',e);toast('提交失败，请重试')}
  finally{submittingMine=false}
}
function exportMine(){
  if(!mineData)return toast('还没有我的展位');
  const blob=new Blob([JSON.stringify(mineData,null,2)],{type:'application/json'});
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download='abf-booth.json';
  a.click();
  setTimeout(function(){URL.revokeObjectURL(a.href)},1500);
  toast('已导出展位 JSON');
}

function flyTo(w){
  const tz=isFinite(w.wz)?w.wz:0;
  camAnim={from:{tx:cam.tx,ty:cam.ty,dist:cam.dist,tz:cam.tz,tilt:cam.tilt},to:{tx:w.wx,ty:2.3,dist:11.5,tz:tz,tilt:TILT_NEAR},t0:performance.now(),dur:750};
}

/* ---------------- 移动端单棵树滑动浏览 ---------------- */
var cvList=[],cvI=0,cvOpen=false,cvDown=null,cvSwipeMove=false,cvHelpTimer=null;
const CV_HELP=[
  '我还在队伍后面…可以给我浇一次水吗？',
  '冷门方案也在认真生长，求一次被看见的机会。',
  '排名靠后，但我的方案值得你停下来看看。',
  '如果你愿意，我会用一整棵树回报你的这一票。'
];
function cvWorks(){
  return WORKS.filter(function(w){return !w.isMine}).sort(function(a,b){return a.rank-b.rank})
    .concat(WORKS.filter(function(w){return w.isMine}));
}
function openCarousel(id){
  cvList=cvWorks();
  if(!cvList.length)return;
  const target=id||curT;
  const idx=target?cvList.findIndex(function(w){return w.id===target}):0;
  cvI=idx<0?0:idx;
  cvOpen=true;
  camera.fov=42;camera.updateProjectionMatrix();
  document.body.classList.add('cv-open');
  $('cvLogo').src=ABF_LOGO;
  $('cv').hidden=false;
  showCv();
}
function closeCarousel(){
  clearInterval(cvHelpTimer);
  cvOpen=false;
  document.body.classList.remove('cv-open');
  $('cv').hidden=true;
  $('cvHelp').hidden=true;
  WORKS.forEach(function(w){w.focused=false;if(w.visual)w.visual.visible=true});
  curT=null;
  const t=panoramaTarget();
  camera.fov=isPhone()?58:42;camera.updateProjectionMatrix();
  camAnim={from:{tx:cam.tx,ty:cam.ty,dist:cam.dist,tz:cam.tz,tilt:cam.tilt},to:{tx:t.tx,ty:t.ty,dist:t.dist,tz:0,tilt:t.tilt},t0:performance.now(),dur:700};
}
function cvResort(){
  const id=curT;
  cvList=cvWorks();
  const idx=cvList.findIndex(function(w){return w.id===id});
  cvI=idx<0?0:idx;
  if(cvOpen)showCv();
}
function cvScreenY(x,y,z){
  tmpV.set(x,y,z).project(camera);
  return (-tmpV.y*0.5+0.5)*vh;
}
function cvFrame(w){
  const saved={tx:cam.tx,ty:cam.ty,dist:cam.dist,tz:cam.tz,tilt:cam.tilt};
  cam.tilt=TILT_NEAR;/* 单树浏览固定低俯角，保留树的立体感 */
  const panel=document.querySelector('.cvPanel');
  const ph=panel?panel.getBoundingClientRect().height:0;
  const top=70;
  const bottom=Math.max(top+150,vh-ph-58);
  const avail=bottom-top;
  const sc=w.water>=2?targetScale(w):0;
  const yTop=sc>0?4.2*sc*FOCUS_SCALE:(w.water===1?0.95:0.5);
  const yBase=0;
  let d=18,ty=2.3;
  /* 相机对准当前树所在的行：后排水树即使很矮也不会落到相机背后 */
  const tz=isFinite(w.wz)?w.wz:0;
  for(let i=0;i<4;i++){
    cam.tx=w.wx;cam.ty=ty;cam.dist=d;cam.tz=tz;applyCamera();
    const y1=cvScreenY(w.wx,yTop,w.wz),y2=cvScreenY(w.wx,yBase,w.wz);
    const hpx=Math.abs(y2-y1);
    if(hpx>1)d=Math.max(5,Math.min(36,d*(hpx/(avail*0.84))));
    cam.tx=w.wx;cam.ty=ty;cam.dist=d;cam.tz=tz;applyCamera();
    const a=cvScreenY(w.wx,yTop,w.wz),b=cvScreenY(w.wx,yBase,w.wz);
    const cy=(a+b)/2,want=(top+bottom)/2;
    const ppw=Math.abs(b-a)/Math.max(0.3,Math.abs(yBase-yTop));
    ty+=(want-cy)/Math.max(0.5,ppw);
    ty=Math.max(-2,Math.min(4.2,ty));
  }
  cam.tx=saved.tx;cam.ty=saved.ty;cam.dist=saved.dist;cam.tz=saved.tz;cam.tilt=saved.tilt;applyCamera();
  return {tx:w.wx,ty:ty,dist:d,tz:tz,tilt:TILT_NEAR};
}
function showCv(){
  const w=cvList[cvI];
  if(!w)return;
  /* 兜底：云端后加入或渲染异常的作品，进入单树浏览前补建它的树 */
  if(!w.visual||!w.tree){
    try{
      if(w.root)scene.remove(w.root);
      if(w.sign)scene.remove(w.sign);
      createTree(w);
      refresh(w,false);
    }catch(err){console.error('tree rebuild failed',w.id,err)}
  }
  WORKS.forEach(function(x){
    x.focused=x.id===w.id;
    if(x.visual)x.visual.visible=x.id===w.id;
  });
  curT=w.id;
  $('cvIdx').textContent=(cvI+1)+' / '+cvList.length;
  $('cvProg').style.width=((cvI+1)/cvList.length*100)+'%';
  const panel=document.querySelector('.cvPanel');
  if(panel){panel.classList.remove('sw');void panel.offsetWidth;panel.classList.add('sw')}
  $('cvGroup').textContent=w.group+' · '+w.award;
  $('cvStage').textContent='长势 · '+stageTxt(w.water);
  $('cvName').textContent=w.name;
  $('cvLead').textContent=(w.unit==='个人奖'?'获奖者':'队长')+' · '+memberName(w,0);
  $('cvExtra').textContent=w.tags.join(' · ');
  const wVer=workVersion(w);
  const wFb=(FEEDBACK[w.id]||[]).length;
  const wVc=w.isPlaceholder?0:(w.isMine?versionEntries(w).length:(Number(w.iterationCount)||1));
  if($('cvStats'))$('cvStats').textContent=wVer+' · 反馈 '+wFb+' 条 · 迭代 '+wVc+' 版';
  const und=document.querySelector('.cvUndo');if(und)und.style.display=w.isPlaceholder?'none':'';
  clearInterval(cvHelpTimer);
  const low=!w.isMine&&!w.isPlaceholder&&w.rank>=13;
  $('cvHelp').hidden=!low;
  if(low){
    let i=w.idx%CV_HELP.length;
    const tick=function(){$('cvHelp').textContent='冷门方案求关注 · '+CV_HELP[i%CV_HELP.length];i++};
    tick();
    cvHelpTimer=setInterval(tick,6000);
  }
  const f=cvFrame(w);
  camAnim={from:{tx:cam.tx,ty:cam.ty,dist:cam.dist,tz:cam.tz,tilt:cam.tilt},to:f,t0:performance.now(),dur:650};
}
function cvStep(d){
  if(!cvList.length)return;
  cvI=(cvI+d+cvList.length)%cvList.length;
  showCv();
}
function emojiBurst(emoji,x,y){
  for(let i=0;i<7;i++){
    const s=document.createElement('span');
    s.className='emojiFx';s.textContent=emoji;
    s.style.left=(x-10)+'px';s.style.top=(y-20)+'px';
    s.style.setProperty('--dx',(Math.random()*80-40)+'px');
    s.style.setProperty('--rot',(Math.random()*60-30)+'deg');
    s.style.animationDelay=(i*0.035)+'s';
    document.body.appendChild(s);
    setTimeout(function(){s.remove()},1100);
  }
}

let cloudFilter=false;
function search(q){
  q=(q||'').trim().toLowerCase();
  const list=WORKS.filter(function(w){
    if(cloudFilter)return !!w.isCloud;
    if(!q)return true;
    /* ⚠️ 2026-12-13：搜索串加 workNo。
       邀请函印的是作品编号（作品001…作品079），现场引导「搜你的作品编号」——
       原来搜不到（实测搜「作品010」0 条结果），选手必须知道队名才能找到自己的树。
       加 w.workNo 和 w.memberRoles（台账的分工）。 */
    const s=w.name+w.group+w.unit+w.award+w.desc+(w.workNo||'')+(w.memberRoles||'')
      +w.members.map(function(m,j){return memberName(w,j)+m.role}).join('');
    return s.toLowerCase().indexOf(q)>-1;
  }).sort(function(a,b){return a.rank-b.rank});
  $('resBox').innerHTML=list.length?list.map(function(w){
    return '<button class="res" data-id="'+esc(w.id)+'"><div><b>'+esc(w.name)+'</b><small>'+esc(w.group)+' · '+esc(w.award)+' · '+(w.members||[]).map(function(m,j){return esc(memberName(w,j))}).join(' / ')+'</small></div><span class="wm">'+(w.unit==='个人奖'?'获奖者':'队长')+' · '+esc(memberName(w,0))+'</span></button>';
  }).join(''):(cloudFilter?'<p class="empty">还没有树。</p>':'<p class="empty">没有找到，试试作品名、作品编号、队名或成员姓名</p>');
}

$('sheet').addEventListener('click',function(e){
  const b=e.target.closest('[data-act]');
  if(!b)return;
  const a=b.dataset.act;
  if(a==='close')closeSheet();
  else if(a==='water')water();
  else if(a==='unwater')unwater();
  else if(a==='fertilize')fertilize();
  else if(a==='unlike')unlike();
  else if(a==='poster'){
    uploadTarget={type:'poster',id:curT};
    filePicker.click();
  }
  else if(a==='photo'){
    uploadTarget={type:'photo',id:curT,mid:+b.dataset.mid};
    filePicker.click();
  }
  else if(a==='rename'){
    const w=WORKS.find(function(x){return x.id===curT});
    if(!w)return;
    const j=+b.dataset.mid;
    const cur=memberName(w,j);
    const nv=prompt('输入成员姓名',cur);
    if(!nv||!nv.trim())return;
    const arr=NAMES_DB[w.id]||(NAMES_DB[w.id]=[]);
    arr[j]=nv.trim();
    saveNames();
    const el=document.getElementById('mName-'+j);
    if(el)el.textContent=arr[j];
    if(j===0){const h=document.getElementById('heroLeader');if(h)h.textContent=arr[j]}
    const m=mediaOf(w.id);
    if(!(m.photos&&m.photos[j])){
      const av=document.getElementById('avaImg-'+j);
      const seedName=(/^成员/.test(arr[j])||/队长$/.test(arr[j]))?w.members[j].role:arr[j];
      if(av)av.src=avatarArt(seedName,w.idx*3+j);
    }
    toast('姓名已更新');
  }
  else if(a==='toWeb'){setFlip(flip.base===0)}
  else if(a==='demoImg'){
    const w=WORKS.find(function(x){return x.id===curT});
    if(w&&w.demoImg)openImgView([w.demoImg],0);
  }
  else if(a==='shotView'){
    /* 作品截图点开看大图（复用 Demo 预览那个弹窗），带左右切换 */
    const w=WORKS.find(function(x){return x.id===curT});
    const shots=w&&Array.isArray(w.shots)?w.shots:[];
    const src=b.dataset.src;
    if(!src)return;
    const i=shots.indexOf(src);
    openImgView(shots.length?shots:[src],i<0?0:i);
  }
  else if(a==='usePage'){openWorkPage(WORKS.find(function(x){return x.id===curT}))}
  else if(a==='demoPage'){openWorkPage(WORKS.find(function(x){return x.id===curT}),'demo')}
  else if(a==='fbSend'){sendFeedback()}
  else if(a==='fbEditAsk'){editFbAsk(b.dataset.fid)}
  else if(a==='fbEditSave'){saveFbEdit(b.dataset.fid)}
  else if(a==='fbCancelEdit'){rerenderFb(WORKS.find(function(x){return x.id===curT}))}
  else if(a==='fbDel'){delFb(b.dataset.fid)}
  else if(a==='fbMark'){markFb(b.dataset.fid,b.dataset.st)}
  else if(a==='fbReplyAsk'){replyFbAsk(b.dataset.fid)}
  else if(a==='fbReplySave'){saveFbReply(b.dataset.fid)}
    else if(a==='fbReplyDel'){delFbReply(b.dataset.fid)}
  else if(a==='exportBooth'){exportBoothRecords(WORKS.find(function(x){return x.id===curT}))}
  else if(a==='claimDo'){claimDo()}
  else if(a==='verNew'){openSubmit()}
  else if(a==='editMine'){openSubmit()}
  else if(a==='delMine'){
    const w=WORKS.find(function(x){return x.id===curT});
    if(!w)return;
    $('delTip').textContent='确定删除「'+w.name+'」吗？删除后这棵树、它的投票和留言会从公开展厅中移除，无法恢复。';
    $('delModal').hidden=false;
  }
});
$('delCancel').addEventListener('click',function(){$('delModal').hidden=true});
$('delModal').addEventListener('click',function(e){if(e.target===$('delModal'))$('delModal').hidden=true});
$('delOk').addEventListener('click',deleteMyWork);
$('mask').addEventListener('click',function(){
  if($('ringSheet')&&!$('ringSheet').hidden){closeRing();return}
  if($('centerPanel')&&!$('centerPanel').hidden)closeCenterIntro();
  else closeSheet();
});
$('searchBtn').addEventListener('click',function(){cloudFilter=false;$('rankPanel').hidden=true;$('panel').hidden=false;$('q').placeholder='搜索作品、小组或成员';$('q').value='';search('');$('q').focus()});
$('cloudBtn').addEventListener('click',function(){
  cloudFilter=true;
  $('rankPanel').hidden=true;
  $('panel').hidden=false;
  $('q').placeholder='公开展厅 · 输入关键词筛选';
  $('q').value='';
  search('');
  $('q').focus();
});
$('closeSearch').addEventListener('click',function(){$('panel').hidden=true;cloudFilter=false});
$('q').addEventListener('input',function(e){cloudFilter=false;$('q').placeholder='搜索作品、小组或成员';search(e.target.value)});
$('resBox').addEventListener('click',function(e){
  const b=e.target.closest('.res');
  if(!b)return;
  const w=WORKS.find(function(x){return x.id===b.dataset.id});
  $('panel').hidden=true;
  flyAndOpen(w.id,w);
});
$('rankBtn').addEventListener('click',function(){$('panel').hidden=true;renderRank();$('rankPanel').hidden=false});

/* ================= 刻一轮 · 一段话，一圈年轮 ================= */
const RING_KEY='__ringwall__';
/* 本机凭证：用来认领「我写的这一句」，只存本机 localStorage */
const RING_TK=(function(){
  try{
    var k=localStorage.getItem('abfl9-ring-tk');
    if(!k){k='rk'+Math.random().toString(36).slice(2,10)+Date.now().toString(36).slice(-4);localStorage.setItem('abfl9-ring-tk',k)}
    return k;
  }catch(e){return 'rk-local'}
})();
let RING_EDIT_ID=null;
const RING_MAX_CHARS=2400;
const RING_CRACKS=[
  {ang:0.34,from:0.10,bend:0.02,w0:58,w1:76},
  {ang:2.10,from:0.55,bend:0.00,w0:48,w1:66},
  {ang:3.62,from:0.22,bend:-0.16,w0:54,w1:72},
  {ang:5.18,from:0.75,bend:0.03,w0:44,w1:60},
  {ang:4.28,from:0.88,bend:-0.10,w0:34,w1:48}
];

/* 胶囊入口上的两个数字：多少句 / 几圈 */
function ringPillSet(n){
  const a=$('rfChars'),fab=$('ringBtn');
  if(a)a.textContent=String(n||0);
  if(fab)fab.classList.toggle('empty',!n);
}
let RING_PILL_TRIES=0;
function ringPillWarm(){
  const list=ringEntries();
  if(!list.length){
    ringPillSet(0);
    if(RING_PILL_TRIES++<4)setTimeout(ringPillWarm,2400);
    return;
  }
  ringPillSet(list.length);
}
function ringEntries(){
  const base=[],edits=[];
  (ALL_EVENTS||[]).forEach(function(ev){
    if(!ev)return;
    let d=null;try{d=JSON.parse(ev.body||'')}catch(e){return}
    if(!d)return;
    if(ev.kind==='ring'){
      const t=(d.t?String(d.t):'').trim();
      if(!t)return;
      base.push({
        t:t.slice(0,120),
        n:String(d.n||ev.author||''),
        at:new Date(ev.created_at||0).getTime()||0,
        k:String(d.k||''),
        id:ev.id==null?'':String(ev.id)
      });
    }else if(ev.kind==='ringEdit'){
      edits.push({id:d.id==null?'':String(d.id),t:(d.t?String(d.t).trim():''),k:String(d.k||'')});
    }
  });
  if(edits.length){
    const byId={};
    base.forEach(function(x){if(x.id)byId[x.id]=x});
    edits.forEach(function(e){
      const b=byId[e.id];
      if(!b||!e.t)return;
      if(b.k&&e.k&&b.k!==e.k)return;
      b.t=e.t.slice(0,120);
    });
  }
  base.sort(function(a,b){return a.at-b.at});
  return base;
}
/* 年轮容量有限：取最近的若干句，整棵只刻得下这么多字 */
function ringTextOf(list){
  let total=0,start=list.length;
  for(let i=list.length-1;i>=0;i--){
    const add=list[i].t.length;
    if(total&&total+add>RING_MAX_CHARS)break;
    total+=add;start=i;
  }
  return {text:list.slice(start).map(function(x){return x.t}).join(''),used:list.length-start};
}

/* 把一串文字逐字排成同心圆；返回 {play,stop,info} */
function ringArt(cv,text,opt){
  opt=opt||{};
  const SIZE=opt.size||1200,K=SIZE/2400,TWO=Math.PI*2,START=-Math.PI/2;
  const BG=opt.bg||'#0d0804',FG=opt.fg||'#e0b87a';
  const FONT='"Source Han Serif SC","Noto Serif CJK SC","Songti SC",SimSun,serif';
  const CX=SIZE/2,CY=SIZE/2,R_OUT=SIZE*(opt.rOut||0.366),R_IN=SIZE*(opt.rIn||0.108);
  const CHARS=Array.from(String(text||''));
  const CRACKS=RING_CRACKS.map(function(c){return {ang:c.ang,from:c.from,bend:c.bend,w0:c.w0*K,w1:c.w1*K}});
  cv.width=SIZE;cv.height=SIZE;
  const g2=cv.getContext('2d');
  const mctx=document.createElement('canvas').getContext('2d');
  mctx.font='100px '+FONT;
  const BW=CHARS.map(function(c){return mctx.measureText(c).width/100});

  function rgba(hex,a){
    const h=hex.replace('#','');
    const n=parseInt(h.length===3?h.split('').map(function(c){return c+c}).join(''):h,16);
    return 'rgba('+(n>>16&255)+','+(n>>8&255)+','+(n&255)+','+a+')';
  }
  function radiiFor(n){const a=[];for(let i=0;i<n;i++)a.push(n>1?R_IN+(R_OUT-R_IN)*i/(n-1):(R_IN+R_OUT)/2);return a}
  function measure(f){const a=new Array(BW.length);for(let i=0;i<BW.length;i++)a[i]=BW[i]*f+f*0.10;return a}
  function crackAt(cr,r){
    const r0=cr.from*R_OUT;if(r<r0)return null;
    const t=Math.min(1,(r-r0)/(R_OUT-r0));
    const wp=cr.w0+(cr.w1-cr.w0)*Math.pow(t,0.85);
    return {ang:cr.ang+cr.bend*Math.pow(t,1.3),half:wp*0.5/Math.max(24,r)};
  }
  function skipCracks(theta,r,charAng){
    for(let pass=0;pass<3;pass++){
      let hit=false;
      for(let ci=0;ci<CRACKS.length;ci++){
        const s=crackAt(CRACKS[ci],r);if(!s)continue;
        let a=s.ang;
        while(a<START)a+=TWO;
        while(a>=START+TWO)a-=TWO;
        const span=s.half+charAng*0.78;
        const d=theta-a;
        if(d>-span&&d<span){theta=a+span;hit=true}
      }
      if(!hit)break;
    }
    return theta;
  }
  function walk(f,radii,collect){
    const mw=measure(f),inset=f*0.55,pos=[];
    let ri=0,theta=START;
    for(let i=0;i<mw.length;i++){
      let guard=0;
      while(theta-START>=TWO&&guard++<8){
        ri++;if(ri>=radii.length)return {ok:false,fill:1,rings:ri+1,pos:pos};
        theta=START;
      }
      const step=mw[i]*1.04/Math.max(8,radii[ri]-inset);
      theta=skipCracks(theta,radii[ri],step);
      if(theta-START>=TWO){
        ri++;if(ri>=radii.length)return {ok:false,fill:1,rings:ri+1,pos:pos};
        theta=START;
        theta=skipCracks(theta,radii[ri],step);
      }
      if(collect)pos.push({ch:CHARS[i],r:radii[ri],th:theta});
      theta+=step;
    }
    return {ok:true,fill:(theta-START)/TWO,rings:ri+1,pos:pos};
  }

  /* 字号上限按画布边长比例锁定（约 2.45%），保证字距有呼吸感；
     圈数按字数估目标，排不下加圈、太空减圈 */
  const visible=CHARS.filter(function(c){return c.trim()!==''}).length;
  const target=Math.max(2,Math.min(10,Math.round(visible/48)));
  function scan(fLo,fHi){
    const out=[];
    for(let n=2;n<=14;n++){
      const rs=radiiFor(n);
      for(let f=fLo;f<=fHi;f+=1){
        const s=walk(f,rs,false);
        if(s.ok&&s.rings===n)out.push({n:n,f:f,fill:s.fill});
      }
    }
    return out;
  }
  const fLo=Math.max(7,SIZE*0.0105),fHi=SIZE*0.0245;
  let candsAll=scan(fLo,fHi);
  if(!candsAll.length)candsAll=scan(fLo,SIZE*0.05);
  let pool=candsAll.filter(function(a){return a.fill>=0.5&&a.fill<=0.97});
  if(!pool.length)pool=candsAll.filter(function(a){return a.fill>=0.5});
  if(!pool.length)pool=candsAll;
  let LAY={f:Math.round(SIZE*0.023),n:target,fill:0};
  if(pool.length){
    pool.sort(function(a,b){
      const da=Math.abs(a.n-target),db=Math.abs(b.n-target);
      if(da!==db)return da-db;
      return b.fill-a.fill;
    });
    LAY=pool[0];
  }

  const radii=radiiFor(LAY.n),f=LAY.f;
  const fit=walk(f,radii,false);
  const res=walk(f,radii,true);
  const N=res.pos.length;

  const layer=document.createElement('canvas');
  layer.width=layer.height=SIZE;
  const lc=layer.getContext('2d');
  /* 木片外形：半径带一点不规则起伏，边缘自然 */
  const WOOD_R=Math.min(SIZE*0.5-4,R_OUT*1.105);
  const WOOD=[];
  (function(){
    const steps=260;
    for(let i=0;i<steps;i++){
      const a=i/steps*TWO;
      const n=Math.sin(a*3+0.7)*1+Math.sin(a*7.3+1.9)*0.55+Math.sin(a*13.1+3.4)*0.28+Math.sin(a*23.7+0.3)*0.14;
      const rr=WOOD_R*(1+n*0.0062);
      WOOD.push([CX+Math.cos(a)*rr,CY+Math.sin(a)*rr]);
    }
  })();
  function woodPath(){
    lc.beginPath();
    for(let i=0;i<WOOD.length;i++){i?lc.lineTo(WOOD[i][0],WOOD[i][1]):lc.moveTo(WOOD[i][0],WOOD[i][1])}
    lc.closePath();
  }
  function clearLayer(){
    lc.clearRect(0,0,SIZE,SIZE);
    woodPath();lc.fillStyle=BG;lc.fill();
    woodPath();lc.strokeStyle=rgba(FG,.16);lc.lineWidth=Math.max(2,7*K);lc.stroke();
    woodPath();lc.strokeStyle=rgba(FG,.05);lc.lineWidth=Math.max(3,20*K);lc.stroke();
    lc.font=f+'px '+FONT;lc.fillStyle=FG;
    lc.textAlign='center';lc.textBaseline='middle';
  }
  clearLayer();
  function drawChar(p){
    if(!p||p.ch===' ')return;
    lc.save();
    lc.translate(CX+Math.cos(p.th)*p.r,CY+Math.sin(p.th)*p.r);
    lc.rotate(p.th+Math.PI/2);
    lc.fillText(p.ch,0,0);
    lc.restore();
  }
  function drawDot(){
    lc.beginPath();lc.arc(CX,CY,Math.max(3,7.5*K),0,TWO);
    lc.fillStyle=FG;lc.globalAlpha=.5;lc.fill();lc.globalAlpha=1;
  }
  function drawSeed(){
    for(let i=0;i<4;i++){
      lc.beginPath();
      lc.arc(CX,CY,R_IN*(1.7+i*0.95),0,TWO);
      lc.strokeStyle=rgba(FG,(0.54-i*0.09).toFixed(3));
      lc.lineWidth=Math.max(1,1.2*K);
      lc.stroke();
    }
  }
  function compose(){g2.clearRect(0,0,SIZE,SIZE);g2.drawImage(layer,0,0)}

  const at=new Array(N);
  for(let i=0;i<N;i++){
    const p=N>1?i/(N-1):1;
    at[i]=2.35*(0.55*p+0.45*p*p);
  }
  let seq=0,raf=0;
  function play(){
    const my=++seq;
    if(raf){cancelAnimationFrame(raf);raf=0}
    clearLayer();
    if(!N){drawSeed();drawDot();compose();return}
    compose();
    let shown=0,dot=false;
    const t0=performance.now();
    function frame(){
      if(my!==seq)return;
      const t=(performance.now()-t0)/1000;
      while(shown<N&&at[shown]<=t){drawChar(res.pos[shown]);shown++}
      if(!dot&&shown>=N){drawDot();dot=true}
      compose();
      if(shown>=N&&dot){raf=0;return}
      raf=requestAnimationFrame(frame);
    }
    raf=requestAnimationFrame(frame);
  }
  cv.onclick=function(){play()};
  return {play:play,stop:function(){seq++;if(raf){cancelAnimationFrame(raf);raf=0}},info:{rings:LAY.n,chars:N,fill:Math.round(fit.fill*100),font:Math.round(f)}};
}

/* ---------------- 引子小窗：宽度对齐留声条里的「回应」 ---------------- */
function ringFit(){
  const card=$('leaderCard'),sh=$('ringSheet');
  if(!card||!sh)return;
  const r=card.getBoundingClientRect();
  let right=r.left+150;
  const notes=card.querySelectorAll('.vcNote');
  if(notes.length>=2)right=notes[1].getBoundingClientRect().right;
  const w=Math.max(118,Math.min(Math.round(right-r.left),Math.round(window.innerWidth*0.62)));
  sh.style.left=Math.round(r.left)+'px';
  sh.style.width=w+'px';
  sh.style.top=Math.round(r.bottom+8)+'px';
}
function openRing(){
  ringFit();
  $('ringSheet').hidden=false;
  $('ringBtn').hidden=true;
  $('mask').hidden=false;
  $('mask').classList.add('ringMask');
  ensureCloud().then(function(ok){
    if(ok){ringPillWarm();ringFit();}
  });
}
function closeRing(){
  $('ringSheet').hidden=true;
  $('ringBtn').hidden=false;
  $('mask').hidden=true;
  $('mask').classList.remove('ringMask');
}

/* ---------------- 全屏留言板（海报） ---------------- */
let RB_ART=null,RB_OPEN=false;
function ringBoardRender(){
  const list=ringEntries(),cap=$('ringBoardCap'),box=$('ringBoardList');
  if(cap){
    if(list.length){
      const last=list[list.length-1];
      const d=last.at?new Date(last.at):null;
      const ds=d&&!isNaN(d)?' · 最近 '+(d.getMonth()+1)+'月'+d.getDate()+'日':'';
      cap.textContent='已经刻下 '+list.length+' 句'+ds;
    }else{
      cap.textContent='还没有人刻下第一句';
    }
  }
  ringPillSet(list.length);
  if(box){
    const latest=list.slice(-5).reverse();
    if(!latest.length){
      box.innerHTML='<div class="rbEmpty">下面写一句，它会留在这一页上。</div>';
    }else{
      box.innerHTML=latest.map(function(x){
        const d=x.at?new Date(x.at):null;
        const ds=d&&!isNaN(d)?(d.getMonth()+1)+'月'+d.getDate()+'日':'';
        const mine=!!(x.k&&x.id&&x.k===RING_TK);
        const ops=mine?'<span class="rbOps"><button type="button" data-re="'+esc(x.id)+'">改</button>'
          +'<button type="button" class="del" data-rd="'+esc(x.id)+'">删</button></span>':'';
        return '<div class="rbItem'+(mine?' mine':'')+'"><div class="rbTx">'+esc(x.t)+'</div>'
          +'<div class="rbMeta"><span>'+esc(x.n||'匿名观众')+'</span>'+(ds?'<em>·</em><span>'+ds+'</span>':'')+ops+'</div></div>';
      }).join('');
    }
  }
  const head=$('ringListHead');
  if(head){
    const n=list.length,wrap=head.parentNode;
    head.textContent=n>5?'最近留言 · 共 '+n+' 句':'刻下的 '+n+' 句';
    if(wrap&&wrap.classList&&wrap.classList.contains('rbListHead'))wrap.hidden=!n;
  }
}
function openBoard(){
  const b=$('ringBoard');
  if(!b)return;
  closeRing();
  b.hidden=false;
  RB_OPEN=true;
  document.body.style.overflow='hidden';
  const s=$('rbScroll');if(s)s.scrollTop=0;
  ringBoardRender();
  ensureCloud().then(function(ok){if(ok&&RB_OPEN)ringBoardRender()});
}
function closeBoard(){
  const b=$('ringBoard');
  if(!b)return;
  b.hidden=true;
  RB_OPEN=false;
  if(RING_EDIT_ID)clearRingEdit();
  document.body.style.overflow='';
  if(RB_ART){RB_ART.stop();RB_ART=null}
  $('ringBtn').hidden=false;
}

function updRingLen(){
  const ta=$('ringText'),n=$('ringLen');
  if(ta&&n)n.textContent=String(ta.value.length);
}
async function ringSubmit(){
  const ta=$('ringText');
  if(!ta)return;
  const t=(ta.value||'').trim();
  if(!t){ta.focus();toast('先写一句吧');return}
  const btn=$('ringSend');
  if(!cloud){toast('云服务还没连上，稍后再试');return}
  const name='匿名观众',editing=RING_EDIT_ID;
  const bodyObj=editing
    ? {id:editing,t:t.slice(0,120),k:RING_TK,ts:Date.now()}
    : {t:t.slice(0,120),n:name,k:RING_TK,ts:Date.now()};
  btn.disabled=true;btn.textContent=editing?'保存中…':'刻写中…';
  let out=null;
  try{
    out=await eventInsert({work_key:RING_KEY,kind:editing?'ringEdit':'ring',body:JSON.stringify(bodyObj),author:name});
  }catch(e){console.error('ring save failed',e)}
  btn.disabled=false;
  if(!out||out.error){
    if(out&&out.error)console.error('ring save failed',out.error);
    btn.textContent=editing?'保存修改':'刻下';
    toast(editing?'没保存上，请稍后再试':'没刻上，请稍后再试');
    return;
  }
  if(editing){
    ALL_EVENTS.push({work_key:RING_KEY,kind:'ringEdit',body:JSON.stringify(bodyObj),author:name,created_at:new Date().toISOString()});
    clearRingEdit();
    ringBoardRender();
    toast('已保存修改');
    return;
  }
  ta.value='';updRingLen();
  btn.textContent='刻下';
  let fresh=false;
  try{await refreshCloud();fresh=true}catch(e){console.error('refresh after ring failed',e)}
  if(!fresh)ALL_EVENTS.push({work_key:RING_KEY,kind:'ring',body:JSON.stringify(bodyObj),author:name,created_at:new Date().toISOString()});
  ringBoardRender();
  toast('刻好了，这一句已经留在这里');
  var _sc=$('rbScroll'),_lh=document.querySelector('.rbListHead');
  if(_sc&&_lh)_sc.scrollTo({top:Math.max(0,_sc.scrollTop+_lh.getBoundingClientRect().top-_sc.getBoundingClientRect().top-18),behavior:'smooth'});
}
function startRingEdit(id){
  const list=ringEntries();
  let pick=null;
  for(let i=0;i<list.length;i++)if(list[i].id===id){pick=list[i];break}
  if(!pick)return;
  RING_EDIT_ID=id;
  const ta=$('ringText');
  if(!ta)return;
  ta.value=pick.t;updRingLen();
  const btn=$('ringSend');if(btn)btn.textContent='保存修改';
  const c=$('ringEditCancel');if(c)c.hidden=false;
  ta.focus();
  try{ta.setSelectionRange(pick.t.length,pick.t.length)}catch(e){}
}
function clearRingEdit(){
  RING_EDIT_ID=null;
  const btn=$('ringSend');if(btn){btn.textContent='刻下';btn.disabled=false}
  const c=$('ringEditCancel');if(c)c.hidden=true;
  const ta=$('ringText');if(ta)ta.value='';
  updRingLen();
}
async function delRing(id){
  if(!window.confirm('删掉这一句？删了就找不回来了。'))return;
  let bad=true;
  try{
    const r=await fetch('/api/event/'+encodeURIComponent(id),{method:'DELETE'});
    bad=!r.ok;
  }catch(e){console.error('ring delete failed',e)}
  if(bad){toast('没删掉，请稍后再试');return}
  ALL_EVENTS=(ALL_EVENTS||[]).filter(function(ev){
    return !(ev&&String(ev.id||'')===id&&ev.kind==='ring');
  });
  if(RING_EDIT_ID===id)clearRingEdit();
  ringBoardRender();
  toast('已删掉');
  /* 顺带删掉这条的编辑记录（body 里带同一个 id 的 ringEdit） */
  try{
    const r=await fetch('/api/events?limit=1000',{cache:'no-store'});
    if(r.ok){
      const j=await r.json();
      (j.events||[]).forEach(function(x){
        if(x.kind==='ringEdit'&&String(x.body||'').indexOf('"id":"'+id+'"')>=0){
          fetch('/api/event/'+encodeURIComponent(x.id),{method:'DELETE'}).catch(function(){});
        }
      });
    }
  }catch(e){}
}


$('ringBtn').addEventListener('click',openRing);
$('ringClose').addEventListener('click',function(e){e.stopPropagation();closeRing()});
$('ringSheet').addEventListener('click',openBoard);
$('ringBoardClose').addEventListener('click',closeBoard);
$('ringSend').addEventListener('click',ringSubmit);
$('ringText').addEventListener('input',updRingLen);
$('ringEditCancel').addEventListener('click',function(){clearRingEdit();toast('已取消修改')});
$('ringBoardList').addEventListener('click',function(e){
  const el=e.target;
  if(!el||!el.getAttribute)return;
  const re=el.getAttribute('data-re'),rd=el.getAttribute('data-rd');
  if(re){e.preventDefault();startRingEdit(re)}
  else if(rd){e.preventDefault();delRing(rd)}
});
document.addEventListener('keydown',function(e){
  if(e.key!=='Escape')return;
  if(RB_OPEN){closeBoard();return}
  if($('ringSheet')&&!$('ringSheet').hidden)closeRing();
});

/* 入口沿用 ABF 圆标；等事件拉回来再把数字填上 */
(function(){
  const src=$('leadLogo')&&$('leadLogo').getAttribute('src');
  if(src){
    ['ringLogo','ringLogo2','ringLogo3'].forEach(function(id){
      const el=$(id);if(el)el.src=src;
    });
  }
  setTimeout(ringPillWarm,1300);
})();
$('leaderCard').addEventListener('click',function(){
  markVoiceSeen();
  updateVoiceCard();
  const own=myPlantedWork()||WORKS.find(function(w){return w.isCloud&&w.isMine});
  if(own){
    closeSheet();
    flyAndOpen(own.id,own);
  }else{
    toast('先种下自己的树，就能收到大家的留言和来访');
  }
});
$('submitBtn').addEventListener('click',function(){
  if(cloudEditKey){openSubmit();return}
  const own=myPlantedWork();
  if(own){
    toast('每人只能种一棵树，可在自己的树上修改或删除');
    closeSheet();
    flyAndOpen(own.id,own);
    return;
  }
  openSubmit();
});
$('singleBtn').addEventListener('click',function(){openCarousel(curT)});
$('sfCancel').addEventListener('click',closeSubmit);
$('submitModal').addEventListener('click',function(e){if(e.target===$('submitModal'))closeSubmit()});

$('sfPoster').addEventListener('change',function(e){const f=e.target.files&&e.target.files[0];if(f)compressFormPoster(f)});
$('sfDemoImg').addEventListener('change',function(e){const f=e.target.files&&e.target.files[0];if(f)compressDemo(f)});
$('memAdd').addEventListener('click',function(){
  formMembers.push({n:'',bio:'',duty:'',leader:false,photo:''});
  renderMembers();
});
$('memEditor').addEventListener('input',function(e){
  const t=e.target;
  let i=-1;
  if(t.dataset.mname!=null)i=+t.dataset.mname;
  else if(t.dataset.mbio!=null)i=+t.dataset.mbio;
  else if(t.dataset.mduty!=null)i=+t.dataset.mduty;
  if(i<0||!formMembers[i])return;
  if(t.dataset.mname!=null)formMembers[i].n=t.value;
  else if(t.dataset.mbio!=null)formMembers[i].bio=t.value;
  else if(t.dataset.mduty!=null)formMembers[i].duty=t.value;
});
$('memEditor').addEventListener('click',function(e){
  const del=e.target.closest('[data-mdel]');
  if(del){
    formMembers.splice(+del.dataset.mdel,1);
    if(!formMembers.length)formMembers.push({n:'',bio:'',duty:'',leader:true,photo:''});
    if(!formMembers.some(function(m){return m.leader}))formMembers[0].leader=true;
    renderMembers();return;
  }
  const ph=e.target.closest('[data-mphoto]');
  if(ph){memTarget=+ph.dataset.mphoto;memPicker.click();return}
  const cap=e.target.closest('[data-mcap]');
  if(cap){
    const i=+cap.dataset.mcap;
    formMembers.forEach(function(m,j){m.leader=j===i});
    renderMembers();
  }
});
$('sfSubmit').addEventListener('click',submitMine);
$('sfExport').addEventListener('click',exportMine);
$('spPrev').addEventListener('click',function(){spStep(-1)});
$('spNext').addEventListener('click',function(){spStep(1)});
$('spView').addEventListener('pointerdown',function(e){spDown=e.clientX});
$('spView').addEventListener('pointerup',function(e){
  if(spDown==null)return;
  const dx=e.clientX-spDown;spDown=null;
  if(Math.abs(dx)>30)spStep(dx<0?1:-1);
});
$('cvClose').addEventListener('click',closeCarousel);
$('cvPrev').addEventListener('click',function(){cvStep(-1)});
$('cvNext').addEventListener('click',function(){cvStep(1)});

$('cv').addEventListener('click',function(e){
  const b=e.target.closest('[data-cv]');
  if(b){
    const a=b.dataset.cv;
    if(a==='water')water();
    else if(a==='fertilize')fertilize();
    else if(a==='unwater')unwater();
    else if(a==='unlike')unlike();
    if(a==='water'||a==='fertilize'){
      const r=b.getBoundingClientRect();
      emojiBurst(a==='water'?'💧':'🌿',r.left+r.width/2,r.top+8);
      try{if(navigator.vibrate)navigator.vibrate(18)}catch(err){}
      b.classList.add('pop');setTimeout(function(){b.classList.remove('pop')},320);
    }
    cvResort();
    return;
  }
  if(cvSwipeMove)return;
  if(e.target.closest('.cvPanel')&&curT)openSheet(curT);
});
$('cv').addEventListener('pointerdown',function(e){
  if(e.target.closest('button'))return;
  cvDown={x:e.clientX,y:e.clientY};
});
$('cv').addEventListener('pointerup',function(e){
  if(!cvDown)return;
  const dx=e.clientX-cvDown.x,dy=e.clientY-cvDown.y;
  cvDown=null;
  if(Math.abs(dx)>42&&Math.abs(dx)>Math.abs(dy)*1.4){
    cvSwipeMove=true;
    cvStep(dx<0?1:-1);
    setTimeout(function(){cvSwipeMove=false},400);
  }
});
$('cv').addEventListener('pointercancel',function(){cvDown=null});
$('rankBody').addEventListener('click',function(e){
  if(e.target.closest('#closeRank')){$('rankPanel').hidden=true;return}
  if(e.target.closest('#clubBtn')){$('community').hidden=false;return}
  const ex=e.target.closest('[data-act]');
  if(ex){
    const ea=ex.dataset.act;
    if(ea==='expBooths'){exportAllBooths();return}
    if(ea==='expFeedback'){exportAllFeedback();return}
    if(ea==='expVotes'){exportAllVotes();return}
  }
  const b=e.target.closest('.rankRow,.pod');
  if(!b)return;
  const w=WORKS.find(function(x){return x.id===b.dataset.id});
  $('rankPanel').hidden=true;
  if(w)flyAndOpen(w.id,w);
});
$('rulesBtn').addEventListener('click',function(){$('rules').hidden=false});
$('rulesOk').addEventListener('click',function(){$('rules').hidden=true});
$('rulesCommunity').addEventListener('click',function(){$('community').hidden=false});
$('communityOk').addEventListener('click',function(){$('community').hidden=true});
$('community').addEventListener('click',function(e){if(e.target===$('community'))$('community').hidden=true});
/* ---------- 大图查看器（#imgView）----------
   成熟的 lightbox 方案（GLightbox / PhotoSwipe / medium-zoom）都是为「整站图库」准备的，
   要么引外部 CSS+JS，要么改一遍 DOM 结构；这里只有一个弹窗、一组图，
   所以用原生组合：左右箭头按钮 + keydown 方向键 + Pointer Events 滑动。
   方案出处：
     · <dialog>/showModal 的 top-layer 与 ::backdrop 语义 —— MDN HTMLDialogElement.showModal()
     · 左右切换用「上一张/下一张」按钮 + 键盘 ←/→（同页面已有的 cvPrev/cvNext 交互）
     · 触摸滑动用 Pointer Events（pointerdown/up 比 touchstart/end 少一套兼容分支）
   不循环：到头就禁用箭头（避免「点了没反应」）；单张图时整组控件隐藏。 */
const imgViewState={list:[],i:0};
function imgViewShow(){
  const st=imgViewState,n=st.list.length;
  if(!n){closeImgView();return}
  st.i=Math.max(0,Math.min(n-1,st.i));
  const img=$('imgViewImg');
  img.src=st.list[st.i];
  img.alt='大图预览 '+(st.i+1)+' / '+n;
  const multi=n>1;
  const prev=$('imgViewPrev'),next=$('imgViewNext');
  prev.hidden=!multi;next.hidden=!multi;
  prev.disabled=st.i<=0;next.disabled=st.i>=n-1;
  $('imgViewIdx').textContent=multi?(st.i+1)+' / '+n:'';
}
function openImgView(list,i){
  imgViewState.list=(list||[]).filter(Boolean);
  imgViewState.i=i|0;
  if(!imgViewState.list.length)return;
  $('imgView').hidden=false;
  imgViewShow();
}
function closeImgView(){
  $('imgView').hidden=true;
  imgViewState.list=[];imgViewState.i=0;
}
function imgViewStep(d){imgViewState.i+=d;imgViewShow()}
$('imgViewClose').addEventListener('click',closeImgView);
$('imgViewPrev').addEventListener('click',function(e){e.stopPropagation();imgViewStep(-1)});
$('imgViewNext').addEventListener('click',function(e){e.stopPropagation();imgViewStep(1)});
$('imgView').addEventListener('click',function(e){if(e.target===$('imgView'))closeImgView()});
/* 键盘：←/→ 切换，Esc 关闭。弹窗没开时整段短路，不抢别的输入框的方向键。 */
document.addEventListener('keydown',function(e){
  if($('imgView').hidden)return;
  if(e.key==='ArrowLeft'){e.preventDefault();imgViewStep(-1)}
  else if(e.key==='ArrowRight'){e.preventDefault();imgViewStep(1)}
  else if(e.key==='Escape'){e.preventDefault();closeImgView()}
});
/* 触摸滑动：横向位移 > 40px 且大于纵向位移才算切图（纵向留给页面滚动）。 */
(function(){
  const card=$('imgViewCard');
  let pid=null,x0=0,y0=0;
  card.addEventListener('pointerdown',function(e){pid=e.pointerId;x0=e.clientX;y0=e.clientY});
  card.addEventListener('pointerup',function(e){
    if(pid!==e.pointerId)return;
    pid=null;
    const dx=e.clientX-x0,dy=e.clientY-y0;
    if(Math.abs(dx)<40||Math.abs(dx)<Math.abs(dy))return;
    imgViewStep(dx<0?1:-1);
  });
  card.addEventListener('pointercancel',function(){pid=null});
})();
$('webViewClose').addEventListener('click',function(){$('webView').hidden=true;$('webViewFrame').srcdoc=''});
$('webView').addEventListener('click',function(e){if(e.target===$('webView')){$('webView').hidden=true;$('webViewFrame').srcdoc=''}});

addEventListener('resize',function(){
  vw=innerWidth;vh=innerHeight;
  camera.aspect=vw/vh;
  if(!cvOpen){camera.fov=isPhone()?58:42;camera.updateProjectionMatrix()}
  renderer.setSize(vw,vh);
  if(!cvOpen){const t=panoramaTarget();cam.tx=t.tx;cam.ty=t.ty;cam.dist=t.dist;cam.tilt=t.tilt}
  applyCamera();
  if(typeof requestRender==='function')requestRender();
});

updateVoteTimer();
setInterval(updateVoteTimer,1000);
/* 60 秒全量轮询已移除：原来每分钟重拉 4.72 MB works + 0.25 MB events，
   500 人在线时每分钟 2.4 GB 持续打云端，且每次都卡一下画面。
   改成：只在用户自己操作后补一次刷新（见 markDirty / flushCloud）。 */
let cloudDirty=false;
function markDirty(){cloudDirty=true}
/* 本地已写入但云端可能还没同步的认领：刷新后要合并回来，
   否则 syncCloudIntoWorks 里 ALL_EVENTS 被整体替换会把刚认领的人冲掉。

   ⚠️ 竞态：refreshCloud() 是异步的（2~3 秒），期间用户可能又认领了一个人。
   那条记录不在刷新开始前抓的 mine 里，会被云端旧数据冲掉。
   所以用 LOCAL_CLAIMS 单独存一份本地写入的认领（带 work_key），
   每次刷新前后都从这里恢复，不依赖 ALL_EVENTS 的时序。

   ⚠️ 持久化到 localStorage：只放内存的话页面一刷新就丢，
   用户会看到自己刚认领的树变回种子态。
   这只是「本机写入的缓存」，服务端仍是唯一事实源 —— 换设备查不到是正常的。 */
const LOCAL_CLAIMS_KEY='abfl9-localClaims';
let LOCAL_CLAIMS=[];   /* [{code,name,workKey,ts}] */
try{LOCAL_CLAIMS=JSON.parse(localStorage.getItem(LOCAL_CLAIMS_KEY)||'[]')||[]}catch(e){LOCAL_CLAIMS=[]}
function localClaimSave(){
  try{localStorage.setItem(LOCAL_CLAIMS_KEY,JSON.stringify(LOCAL_CLAIMS.slice(-500)))}catch(e){}
}
/* 本机已写入但云端可能还没同步的认领。
   ⚠️ 存哈希不存明文暗号（防 localStorage 被读）。 */
function localClaimAdd(hash,name,workKey,species){
  if(!hash)return;
  const want=String(hash).toLowerCase();
  if(LOCAL_CLAIMS.some(function(lc){return lc.hash&&String(lc.hash).toLowerCase()===want}))return;
  LOCAL_CLAIMS.push({hash:want,name:name,workKey:workKey,ts:Date.now(),species:species||null});
  localClaimSave();
}
function restoreLocalClaims(){
  if(!LOCAL_CLAIMS.length)return 0;
  const have={};
  (ALL_EVENTS||[]).forEach(function(ev){
    if(!ev||ev.kind!=='claim')return;
    const c=claimParse(ev);
    if(c&&c.hash)have['h:'+String(c.hash).toLowerCase()]=1;
  });
  let restored=0;
  LOCAL_CLAIMS.forEach(function(lc){
    if(!lc.hash)return;
    if(have['h:'+String(lc.hash).toLowerCase()])return;
    const body=lc.species
      ?JSON.stringify({hash:lc.hash,name:lc.name,ts:lc.ts,species:lc.species})
      :JSON.stringify({hash:lc.hash,name:lc.name,ts:lc.ts});
    ALL_EVENTS.push({work_key:lc.workKey,kind:'claim',author:lc.name,
                     body:body,
                     created_at:new Date(lc.ts).toISOString(),id:''});
    restored++;
  });
  return restored;
}
/* 页面首次加载：把本机上次写入但云端还没同步的认领补回 ALL_EVENTS */
function restoreLocalClaimsAtBoot(){
  if(!restoreLocalClaims())return 0;
  claimsRebuild();
  return 1;
}
async function flushCloud(){
  if(!cloudDirty||!cloud||document.hidden)return;
  cloudDirty=false;
  try{await refreshCloud()}catch(e){console.error('cloud flush failed',e);return}
  if(restoreLocalClaims()){
    claimsRebuild();
    const w=WORKS.find(function(x){return x.id===curT});
    if(w){refreshClaimSign(w);claimRerender(w)}
  }
}
/* 用户有操作时最多 20 秒补一次；页面隐藏时不拉 */
setInterval(function(){flushCloud()},20000);
addEventListener('visibilitychange',function(){
  if(!document.hidden)flushCloud();
});
updateVpill();
setTimeout(function(){$('hintbar').className='hintbar off'},5500);

/* ================= 视角切换按钮 =================
   不依赖拖拽手势：不同浏览器/输入设备对拖拽的处理有差异，
   按钮是确定可用的入口。三档循环：俯视 → 平视 → 全景。 */
/* 三档视角。dist 跟着新布局（79 棵需要 31.9）调整：
   全景 34（雾起点，看得清整片林子）/ 平视 28 / 俯视 24。 */
const VIEW_PRESETS=[
  {key:'top',  label:'俯视', tilt:1.25, dist:24, ty:4.6},
  {key:'low',  label:'平视', tilt:0.42, dist:28, ty:2.0},
  {key:'wide', label:'全景', tilt:1.0,  dist:34, ty:3.4}
];
let viewIdx=2;
function cycleView(){
  viewIdx=(viewIdx+1)%VIEW_PRESETS.length;
  const v=VIEW_PRESETS[viewIdx];
  const base=panoramaTarget();
  const from={tx:cam.tx,ty:cam.ty,dist:cam.dist,tz:cam.tz,tilt:cam.tilt};
  const to={tx:base.tx,ty:v.ty,dist:v.dist,tz:0,tilt:v.tilt};
  camAnim={from:from,to:to,t0:performance.now(),dur:650};
  if(typeof markInteract==='function')markInteract();
  if(typeof requestRender==='function')requestRender();
  const btn=$('viewBtn');
  if(btn)btn.textContent='视角 · '+v.label;
  toast('视角：'+v.label);
}
$('viewBtn').addEventListener('click',cycleView);
/* 分享链接 #树ID：等 WORKS 加载完再打开（原来在 start() 前读 hash，树还没建） */
if(location.hash)setTimeout(function(){openSheet(location.hash.slice(1))},1200);
/* ================= 认领：输暗号 → 树牌变社区样式 =================
   ⚠️ 暗号规则以《数据与对接说明》（12/11）为准，12 位字母数字 + SHA-256 查表。
   早先 20:00 的《认证码规则 v1.0》（9 位纯数字 1001 开头）已被取代，代码里不再用。
   数据落在 forest_events，kind='claim'，与现有 ring 事件同构，不新建表。
   body: {"hash":"<64位十六进制>","name":"张三","ts":1796...,"species":"oak"}
   ⚠️ 不存明文暗号。 */

let CLAIMS={};   /* work_key -> [{hash,code,name,at,id,species}] */

/* 解析认领事件。
   新格式 body = {hash, name, ts, species?}（哈希，不含明文暗号）。
   旧格式 body = {code, name, ts, species?}（明文，已废弃）—— 兼容读，claimUsed 按 hash 判重，
   旧记录没有 hash 所以判不出「已认领过」，这批是测试数据，上线前会清。 */
function claimParse(ev){
  let d=null;try{d=JSON.parse(ev.body||'')}catch(e){return null}
  if(!d||(!d.hash&&!d.code))return null;
  return {hash:d.hash?String(d.hash).toLowerCase():null,
          code:d.code?String(d.code).trim():null,
          name:String(d.name||ev.author||'').trim(),
          at:new Date(ev.created_at||0).getTime()||0,id:String(ev.id||''),
          species:d.species&&SPECIES_KEYS.includes(d.species)?d.species:null};
}
/* 认领记录。
   ⚠️ 2026-12-13 修致命缺陷：原来只从 ALL_EVENTS（即 /api/events）重放 claim 事件，
   但认领已经改成写 claims 表（POST /api/claim），events 里 0 条 claim ——
   结果就是「认领写库成功，但页面上完全看不出哪棵被认领了」。

   现在：启动时读 GET /api/claims 灌进 CLAIMS，同时保留 events 重放（兼容旧数据）。 */
let SERVER_CLAIMS=[];   /* /api/claims 返回的记录 */
async function fetchClaims(){
  try{
    const r=await fetch('/api/claims',{cache:'no-store'});
    if(!r.ok){SERVER_CLAIMS=[];return}
    const j=await r.json();
    SERVER_CLAIMS=Array.isArray(j.claims)?j.claims:[];
  }catch(e){SERVER_CLAIMS=[]}
}
function claimsRebuild(){
  CLAIMS={};
  const seen={};
  /* 1) 服务端 claims 表（权威）：{work_key, work_no, code_hash, role, nickname, species, created_at} */
  (SERVER_CLAIMS||[]).forEach(function(c){
    if(!c||!c.work_key)return;
    const k='h:'+String(c.code_hash||'').toLowerCase();
    if(seen[k])return;seen[k]=1;
    (CLAIMS[c.work_key]=CLAIMS[c.work_key]||[]).push({
      hash:String(c.code_hash||'').toLowerCase(),
      code:null,
      name:String(c.nickname||'').trim(),
      at:Number(c.created_at)||0,
      id:String(c.id||''),
      role:c.role||'member',
      species:c.species&&SPECIES_KEYS.includes(c.species)?c.species:null
    });
    if(c.species&&SPECIES_KEYS.includes(c.species))CLAIM_SPECIES[c.work_key]=c.species;
  });
  /* 2) 旧数据：events 里的 claim 事件（12/12 之前的记录） */
  (ALL_EVENTS||[]).forEach(function(ev){
    if(!ev||ev.kind!=='claim')return;
    const c=claimParse(ev);if(!c)return;
    /* 新记录按 hash 去重；旧记录（只有明文 code）按 code 去重 */
    const k=c.hash?('h:'+c.hash):('c:'+claimNormalize(c.code));
    if(seen[k])return;seen[k]=1;
    (CLAIMS[ev.work_key]=CLAIMS[ev.work_key]||[]).push(c);
    if(c.species)CLAIM_SPECIES[ev.work_key]=c.species;
  });
  Object.keys(CLAIMS).forEach(function(wk){
    CLAIMS[wk].sort(function(a,b){return a.at-b.at});
  });
}
function claimsOf(wk){return CLAIMS[wk]||[]}
function claimNames(wk){return claimsOf(wk).map(function(c){return c.name||'匿名'})}

/* ================= 暗号规则（按《数据与对接说明》2026-12-11）=================
   ⚠️ 这份规则取代了 12/11 20:00 的《认证码规则 v1.0》（9 位纯数字 1001 开头）。
   两套完全不同，别混：

   |          | 旧（认证码规则 v1.0）  | 新（数据与对接说明）        |
   | 码长     | 9 位纯数字            | 12 位字母数字                |
   | 字符集   | 0-9                   | ABCDEFGHJKLMNPQRSTUVWXYZ23456789（去掉 0/O/1/I）|
   | 展示     | 100107901             | XXXX-XXXX-XXXX              |
   | 校验     | 前缀 1001 + 作品编号   | SHA-256 哈希查表             |
   | 存云端   | 明文码                | 只存哈希，严禁明文            |

   清洗：去首尾空格 → 去掉所有 - 和空格 → 转大写
   哈希：前缀 "abf-island-claim-v1:" + 清洗后的码 → SHA-256 → 64 位小写十六进制
   查表：code_hash → work_no（作品001..作品079）

   联调自测向量（文档给的，已实测一致）：
     输入 abcd-2345-efgh → 清洗 ABCD2345EFGH
     → 7f4710dc0b544a3fa838c990715673103ca1bd6583630a9fbc52c9cb5b8f7f18 */
const CLAIM_HASH_PREFIX='abf-island-claim-v1:';
const CLAIM_CHARSET='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CLAIM_CODE_RE=/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{12}$/;

/* 手输容错：去掉首尾空格、- 和空格，转大写。
   不做全角转换——字符集里没有全角字母，用户输全角就该报格式错。 */
function claimNormalize(s){
  return String(s||'').trim().replace(/[-\s]/g,'').toUpperCase();
}
/* 第 1 步：清洗后是否 12 位、字符都在字符集内（纯格式判断，不查表） */
function claimFormatOk(code){
  return CLAIM_CODE_RE.test(claimNormalize(code));
}
/* 计算 code_hash。crypto.subtle 只在 HTTPS / localhost 可用；
   不可用时返回 null（调用方按「网络异常」处理，不能当「码不存在」）。 */
async function claimHashOf(code){
  const clean=claimNormalize(code);
  if(!CLAIM_CODE_RE.test(clean))return null;
  if(typeof crypto==='undefined'||!crypto.subtle)return null;
  const bytes=new TextEncoder().encode(CLAIM_HASH_PREFIX+clean);
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(digest),function(b){return b.toString(16).padStart(2,'0')}).join('');
}
/* code_hash → work_no 映射表。数据来自 claim_code_hashes.json（188 条）。
   ⚠️ 交接包里还没给这个文件；给之前表是空的，所有码都会走 TREE_NOT_FOUND。 */
const CLAIM_MAP=new Map();
function claimLoadMap(list){
  if(!Array.isArray(list))return 0;
  let n=0;
  list.forEach(function(it){
    if(it&&it.code_hash&&it.work_no){CLAIM_MAP.set(String(it.code_hash).toLowerCase(),String(it.work_no));n++}
  });
  return n;
}
/* 第 2 步：查表得 work_no；查不到返回 null */
function claimWorkNoOfHash(h){
  return h?CLAIM_MAP.get(String(h).toLowerCase())||null:null;
}
/* 第 3 步：作品编号查不到树。
   ⚠️ 交接文档说「79 份作品全预种」，所以 work_no 必然对应一棵树。
   台账没导入前这里恒 null，扫码会走「没找到」分支。 */
function findWorkByWorkNo(workNo){
  if(!workNo)return null;
  const want=String(workNo).trim();
  return WORKS.find(function(w){return w.workNo===want})||null;
}
function claimUsed(hash){
  if(!hash)return false;
  const want=String(hash).toLowerCase();
  for(const wk in CLAIMS){
    if(claimsOf(wk).some(function(c){return c.hash&&String(c.hash).toLowerCase()===want}))return true;
  }
  return false;
}

/* ================= 认领校验 =================
   校验逻辑在 claimPrecheck()（选树种前）与 claimSubmit()（写库）。
   返回码见 CLAIM_CODE / CLAIM_TEXT，前端按码分支不按文案。

   规则 v1.0 的六步已被《数据与对接说明》的「哈希查表」取代：
     旧：9 位数字 → 前缀 1001 → 中间三位查作品库 → 树是否被认领 → 码是否用过 → 写库
     新：12 位暗号 → SHA-256 → 查哈希表得 work_no → 找树 → 哈希是否用过 → 写库
   同队多人凭各自哈希认领同一棵树并列挂名；一棵树人数上限用 TREE_FULL 兜底。 */
/* ================= 选树种（陈嘉璐 20:56）=================
   「你其他的信息都给他弄好了，他接下来就只需要选树种了」
   数据模型不变：树和作品的绑定关系一样，只是树种在认领那一刻由用户挑。

   流程：码校验通过 → 弹树种选择 → 用户选 → 树换模型 → 写认领记录。
   树种存在认领事件的 body 里（species 字段），换设备重进时按它还原。 */

/* 校验通过但还没写库：先让用户选树种。返回 {ok, msg, exit, hash, workNo}
   失败时跟 claimSubmit 一样要打埋点 —— 首次认领全走这条路径，
   漏了的话 PRD F7 要的「失败原因分布」就缺一大半。

   流程（按《数据与对接说明》第二节）：
     1 清洗 + 格式（12 位、字符集内）→ INVALID_FORMAT
     2 SHA-256 查表得 work_no        → 查不到 = TREE_NOT_FOUND
     3 该哈希是否已认领过             → ALREADY_CLAIMED
     4 树上人数上限                   → TREE_FULL
     5 名字                           → NO_NAME / NAME_LONG
     6 本机是否认领过别的树           → ONE_TREE_ONLY
   ⚠️ 哈希是异步的，所以这个函数也是 async。 */
async function claimPrecheck(workKey,code,name){
  const fail=function(c,extra){
    if(c!==CLAIM_CODE.EMPTY&&c!=='NO_NAME'&&c!=='NAME_LONG')claimTrack('fail',c);
    return Object.assign({ok:false,code:c,msg:claimText(c)||CLAIM_MSG.noName,exit:claimExit(c)},extra||{});
  };
  const clean=claimNormalize(code);
  if(!clean)return fail(CLAIM_CODE.EMPTY);
  if(!CLAIM_CODE_RE.test(clean))return fail(CLAIM_CODE.INVALID_FORMAT);
  const hash=await claimHashOf(clean);
  if(!hash){
    /* crypto.subtle 不可用（HTTP 非 localhost）——不是「码不存在」，是环境不对 */
    return fail(CLAIM_CODE.SERVER_BUSY,{reason:'no-webcrypto'});
  }
  const workNo=claimWorkNoOfHash(hash);
  if(!workNo)return fail(CLAIM_CODE.TREE_NOT_FOUND,{hash:hash});
  /* 哈希指向的作品必须存在。
     79 棵树全在森林里、每棵都有 work_no，188 条哈希 100% 覆盖 ——
     所以「哈希查到了但树没种」这个情况不存在了。树找不到 = 码对不上，报错。 */
  const target=findWorkByWorkNo(workNo);
  if(!target)return fail(CLAIM_CODE.TREE_NOT_FOUND,{hash:hash,workNo:workNo});
  if(target.id!==workKey)return fail(CLAIM_CODE.TREE_NOT_FOUND,{hash:hash,workNo:workNo});
  if(claimUsed(hash))return fail(CLAIM_CODE.ALREADY_CLAIMED,{workKey:workKey,hash:hash});
  if(claimsOf(workKey).length>=CLAIM_TREE_MAX)return fail(CLAIM_CODE.TREE_FULL);
  const n=String(name||'').trim();
  if(!n)return {ok:false,code:'NO_NAME',msg:CLAIM_MSG.noName,exit:'stay'};
  if(n.length>12)return {ok:false,code:'NAME_LONG',msg:CLAIM_MSG.nameLong,exit:'stay'};
  const mine=claimMineWorks();
  if(mine.length&&mine.indexOf(workKey)<0)return fail(CLAIM_CODE.ONE_TREE_ONLY);
  return {ok:true,code:'PRECHECK_OK',hash:hash,workNo:workNo,species:null};
}

/* 已认领过的树不需要选树种（已经有树种了） */
function claimNeedsSpecies(w){
  return !w||!claimsOf(w.id).length;
}

/* 记下用户选的树种（存进认领事件 body，换设备能还原） */
function claimSetSpecies(workKey,key){
  if(!SPECIES_KEYS.includes(key))return;
  CLAIM_SPECIES[workKey]=key;
}
function claimSpeciesOf(wk){return CLAIM_SPECIES[wk]||null}

/* 第 5 步 / 本机记录：无账号体系下「本人」= 本机 localStorage。
   规则 6 说「换设备、清缓存后凭码仍可从服务端查回」，那是服务端的事，
   本地记录只做体验优化，不参与校验。 */
const CLAIM_MINE_KEY='abfl9-claimMine';
function claimMineRead(){
  try{return JSON.parse(localStorage.getItem(CLAIM_MINE_KEY)||'[]')||[]}catch(e){return []}
}
function claimMineWrite(list){
  try{localStorage.setItem(CLAIM_MINE_KEY,JSON.stringify(list.slice(-200)))}catch(e){}
}
function claimMineWorks(){return claimMineRead()}
function claimMineAdd(workKey){
  const list=claimMineRead();
  if(list.indexOf(workKey)<0){list.push(workKey);claimMineWrite(list)}
}
/* 埋点：失败原因分类（PRD F7 要「失败原因分布」）。
   2026-12-13：除了本地计数，真的上报给后端 —— 否则「当晚出数」出不来。
   失败原因放进 detail，后端 /api/stats 按它分组出 claim_fail_by_code。 */
function claimTrack(result,reason){
  const C=window.__claimStats=window.__claimStats||{};
  const k=result==='ok'?'success':('fail:'+reason);
  C[k]=(C[k]||0)+1;
  try{
    if(result==='ok')trackSend('claim_ok');
    else trackSend('claim_fail',reason||'UNKNOWN');
  }catch(e){/* 静默：埋点失败不影响认领流程 */}
}

/* ================= 返回码与文案 =================
   十种情况，每条都要有出口。出口只有四个：留在输入框、跳转到树、重试、转人工。
   前端按返回码分支，不按文案匹配——以后改字不用动代码。

   文案口径：不出现「失败」「无效」「错误」这类系统词；不出现「比赛」「排名」「奖」；
   每条不超过 20 字，出口必须指向四个动作之一；现场文案优先给「找谁」。

   ⚠️ 文案里的「9 位数字」已按《数据与对接说明》改成 12 位暗号。
   ⚠️ PREFIX_MISMATCH 删掉了：12 位暗号没有前缀概念，格式不对就是 INVALID_FORMAT。 */
const CLAIM_CODE={
  OK:'ok',
  EMPTY:'EMPTY',                       /* 一个字符都没输 → 按钮置灰 */
  INVALID_FORMAT:'INVALID_FORMAT',     /* 清洗后不是 12 位 / 含字符集外的字符 */
  TREE_NOT_FOUND:'TREE_NOT_FOUND',     /* 哈希查不到作品，或作品没种树 */
  TREE_FULL:'TREE_FULL',               /* 树上人数已到上限 */
  ALREADY_CLAIMED:'ALREADY_CLAIMED',   /* 该哈希已有认领记录 */
  ONE_TREE_ONLY:'ONE_TREE_ONLY',       /* 该设备已认领过别的树 */
  PENDING_UNKNOWN:'PENDING_UNKNOWN',   /* 超时且不确定是否写入 */
  SERVER_BUSY:'SERVER_BUSY',           /* 5xx 或明确失败 */
  OFFLINE:'OFFLINE'                    /* 断网 */
};
/* code → { msg, exit }。exit 是四个出口之一：stay / tree / retry / manual / disabled */
const CLAIM_TEXT={
  ok:{msg:'这棵树现在是你的了，欢迎上岛',exit:'tree'},
  EMPTY:{msg:'输入邀请函上的 12 位暗号',exit:'disabled'},
  INVALID_FORMAT:{msg:'这串暗号不太对，核对一下邀请函上的 12 位',exit:'stay'},
  TREE_NOT_FOUND:{msg:'没找到这张邀请函对应的树，找现场工作人员登记一下',exit:'manual'},
  TREE_FULL:{msg:'这棵树的人已经满了，找工作人员加一下',exit:'manual'},
  ALREADY_CLAIMED:{msg:'你已经认领过这棵树了，去看看它吧',exit:'tree'},
  ONE_TREE_ONLY:{msg:'一个人只能认领一棵树哦！',exit:'close'},
  PENDING_UNKNOWN:{msg:'刚才可能已经认领成功了，先去看看那棵树',exit:'tree+retry'},
  SERVER_BUSY:{msg:'网络有点晃，稍等一下再试',exit:'retry'},
  OFFLINE:{msg:'好像断网了，连上再试一次',exit:'retry'}
};
function claimText(code){return (CLAIM_TEXT[code]||CLAIM_TEXT.SERVER_BUSY).msg}
function claimExit(code){return (CLAIM_TEXT[code]||CLAIM_TEXT.SERVER_BUSY).exit}
/* 兼容旧调用：CLAIM_MSG.xxx */
const CLAIM_MSG={
  ok:claimText('ok'),format:claimText('INVALID_FORMAT'),notFound:claimText('TREE_NOT_FOUND'),
  treeTaken:claimText('TREE_FULL'),codeUsed:claimText('ALREADY_CLAIMED'),
  noName:'请填写你的名字',nameLong:'名字太长了（最多 12 个字）',network:claimText('SERVER_BUSY')
};
/* 树上人数上限（文档 TREE_FULL 提到「人数已到上限」，具体值待产品确认） */
const CLAIM_TREE_MAX=6;

/* 返回 {code, msg, exit, workKey?} —— 前端按 code 分支。
   species 是用户选的树种，存进事件 body，换设备重进时还原。

   ⚠️ 写云端只存哈希，严禁明文暗号（《数据与对接说明》第二节第 3 条）。
   body 里是 {hash, name, ts, species}，没有 code。 */
async function claimSubmit(workKey,code,name,species){
  /* 空输入：按钮本来就该置灰，这里兜底 */
  const clean=claimNormalize(code);
  if(!clean){return {code:CLAIM_CODE.EMPTY,msg:claimText(CLAIM_CODE.EMPTY),exit:'disabled'}}
  /* 格式：12 位、字符集内 */
  if(!CLAIM_CODE_RE.test(clean)){claimTrack('fail','INVALID_FORMAT');return {code:CLAIM_CODE.INVALID_FORMAT,msg:claimText(CLAIM_CODE.INVALID_FORMAT),exit:'stay'}}
  const hash=await claimHashOf(clean);
  if(!hash){claimTrack('fail','SERVER_BUSY');return {code:CLAIM_CODE.SERVER_BUSY,msg:claimText(CLAIM_CODE.SERVER_BUSY),exit:'retry',reason:'no-webcrypto'}}
  return claimSubmitWithHash(workKey,hash,name,species);
}

/* 已知哈希的提交（选树种弹窗用：预检已经算好哈希了，不重算）。
   校验只做「写库前必须再确认」的那几项 —— 哈希查表、目标树、是否已认领过。 */
async function claimSubmitWithHash(workKey,hash,name,species){
  if(!hash){claimTrack('fail','SERVER_BUSY');return {code:CLAIM_CODE.SERVER_BUSY,msg:claimText(CLAIM_CODE.SERVER_BUSY),exit:'retry'}}
  /* 断网 */
  if(typeof navigator!=='undefined'&&navigator.onLine===false){
    return {code:CLAIM_CODE.OFFLINE,msg:claimText(CLAIM_CODE.OFFLINE),exit:'retry'}
  }
  if(!cloud){return {code:CLAIM_CODE.SERVER_BUSY,msg:claimText(CLAIM_CODE.SERVER_BUSY),exit:'retry'}}
  /* 哈希查不到作品 */
  const workNo=claimWorkNoOfHash(hash);
  if(!workNo){claimTrack('fail','TREE_NOT_FOUND');return {code:CLAIM_CODE.TREE_NOT_FOUND,msg:claimText(CLAIM_CODE.TREE_NOT_FOUND),exit:'manual'}}
  /* 哈希指向的作品必须存在：79 棵树全在森林里，找不到就是码对不上。 */
  const target=findWorkByWorkNo(workNo);
  if(!target||target.id!==workKey){claimTrack('fail','TREE_NOT_FOUND');return {code:CLAIM_CODE.TREE_NOT_FOUND,msg:claimText(CLAIM_CODE.TREE_NOT_FOUND),exit:'manual'}}
  /* 该哈希已认领过 */
  if(claimUsed(hash)){claimTrack('fail','ALREADY_CLAIMED');return {code:CLAIM_CODE.ALREADY_CLAIMED,msg:claimText(CLAIM_CODE.ALREADY_CLAIMED),exit:'tree',workKey:workKey}}
  /* 树上人数已到上限 */
  if(claimsOf(workKey).length>=CLAIM_TREE_MAX){claimTrack('fail','TREE_FULL');return {code:CLAIM_CODE.TREE_FULL,msg:claimText(CLAIM_CODE.TREE_FULL),exit:'manual'}}
  const n=String(name||'').trim();
  if(!n){return {code:'NO_NAME',msg:CLAIM_MSG.noName,exit:'stay'}}
  if(n.length>12){return {code:'NAME_LONG',msg:CLAIM_MSG.nameLong,exit:'stay'}}
  /* 该设备已认领过别的树 */
  const mine=claimMineWorks();
  if(mine.length&&mine.indexOf(workKey)<0){claimTrack('fail','ONE_TREE_ONLY');return {code:CLAIM_CODE.ONE_TREE_ONLY,msg:claimText(CLAIM_CODE.ONE_TREE_ONLY),exit:'close'}}
  const sp=SPECIES_KEYS.includes(species)?species:null;
  /* 写入：POST /api/claim（服务端校验 + 唯一约束去重）。
     ⚠️ 只传哈希，不传明文暗号（防拖库/日志泄露）。
     ⚠️ 服务端是唯一事实源：并发去重、树上人数上限都在后端判。 */
  let resp=null,threw=false;
  try{
    const r=await fetch('/api/claim',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({code_hash:hash,nickname:n,species:sp}),
      keepalive:true
    });
    resp={status:r.status,data:await r.json().catch(function(){return {}})};
  }catch(e){console.error('claim save threw',e);threw=true}

  if(!resp||resp.status!==200||!resp.data||resp.data.ok===false){
    const code=resp&&resp.data&&resp.data.code;
    /* 后端明确拒绝：按返回码走 */
    if(code==='ALREADY_CLAIMED'){claimTrack('fail','ALREADY_CLAIMED');return {code:CLAIM_CODE.ALREADY_CLAIMED,msg:claimText(CLAIM_CODE.ALREADY_CLAIMED),exit:'tree',workKey:workKey}}
    if(code==='TREE_FULL'){claimTrack('fail','TREE_FULL');return {code:CLAIM_CODE.TREE_FULL,msg:claimText(CLAIM_CODE.TREE_FULL),exit:'manual'}}
    if(code==='CODE_NOT_FOUND'||code==='TREE_NOT_FOUND'){claimTrack('fail','TREE_NOT_FOUND');return {code:CLAIM_CODE.TREE_NOT_FOUND,msg:claimText(CLAIM_CODE.TREE_NOT_FOUND),exit:'manual'}}
    /* 网络层没拿到响应：写没写进去不确定 → PENDING_UNKNOWN */
    if(threw){claimTrack('fail','PENDING_UNKNOWN');return {code:CLAIM_CODE.PENDING_UNKNOWN,msg:claimText(CLAIM_CODE.PENDING_UNKNOWN),exit:'tree+retry',workKey:workKey}}
    console.error('claim save failed',resp&&resp.data);
    claimTrack('fail','SERVER_BUSY');
    return {code:CLAIM_CODE.SERVER_BUSY,msg:claimText(CLAIM_CODE.SERVER_BUSY),exit:'retry'};
  }
  /* 本地先补一条，不必等全量刷新 */
  const bodyObj={hash:hash,name:n,ts:resp.data.created_at||Date.now(),species:sp};
  const row={work_key:workKey,kind:'claim',author:n.slice(0,12),body:JSON.stringify(bodyObj)};
  ALL_EVENTS.push({work_key:workKey,kind:'claim',author:n,body:row.body,
                   created_at:new Date(resp.data.created_at||Date.now()).toISOString(),
                   id:resp.data.claim_id||''});
  claimsRebuild();
  claimMineAdd(workKey);
  if(sp)claimSetSpecies(workKey,sp);
  /* 记进 LOCAL_CLAIMS：refreshCloud 异步期间新增的认领靠它保命。
     存哈希，不存明文暗号。 */
  if(typeof localClaimAdd==='function')localClaimAdd(hash,n,workKey,sp);
  claimTrack('ok');
  if(typeof markDirty==='function')markDirty();
  return {code:CLAIM_CODE.OK,msg:claimText(CLAIM_CODE.OK),exit:'tree',workKey:workKey,species:sp};
}

/* 树牌重画：牌面材质在 board.material[4]。
   贴图现在按需生成（见 ensureSignTexture），所以这里要标记「需要重画」，
   下一次 cullSignTextures 时重新生成。 */
function redrawSign(w){
  if(!w||!w.signPivot)return;
  const board=w.signPivot.children[0];
  if(!board||!Array.isArray(board.material))return;
  const front=board.material[4];
  if(!front)return;
  if(front.map&&front.map.dispose)front.map.dispose();
  front.map=null;
  front.needsUpdate=true;
  signTexState.delete(w.id);
  signTexDirty=true;
  /* 被聚焦的树立刻重画，不用等下一轮剔除 */
  ensureSignTexture(w);
  if(typeof requestRender==='function')requestRender();
}
function refreshClaimSign(w){
  if(!w)return;
  const names=claimNames(w.id);
  const was=!!w.claimed;
  w.claimed=names.length>0;
  w.claimNames=names;
  if(was!==w.claimed){
    redrawSign(w);
    /* 状态变了（种子态 ↔ 成树态）→ 树本身要跟着变。
       页面加载时同步到的已认领树走 refresh(w,false) 直接落成树，
       这里只处理「运行中刚被认领」的情况：播生长。 */
    if(w.claimed&&!w.growing&&w.tree&&!w.tree.visible)startGrow(w);
    else if(typeof refresh==='function')refresh(w,false);
  }
}

/* ---------- 树详情页里的认领框 ---------- */
/* 已认领的树仍然保留输入框：同组队友要用各自的码认领同一棵树 */
/* 详情页的认领框。
   4 人及以上：牌面不排姓名，但详情页要列全名单，按认领时间列，不排名次。

   ⚠️ 观众态（无作品）不渲染认领输入框 —— PRD「没有认证码的人不出现认领入口，
      避免现场反复解释」。CSS 用 .visitor-mode 兜底，这里再判一次更稳。 */
function claimBoxHTML(w){
  const claims=claimsOf(w.id);
  const names=claims.map(function(c){return c.name||'匿名'});
  /* 暗号关闭时按观众态：不给输入框 */
  const visitor=entryState===ENTRY_STATE.VISITOR||!CLAIM_ENABLED;
  let head;
  if(!names.length){
    head=visitor
      ?''
      :'<h4 class="secTitle">认领这棵树<small>邀请函里的 12 位暗号</small></h4>';
  }else{
    const list=claims.map(function(c){
      /* 按认领时间列，不排名次；时间来自事件 created_at */
      const d=c.at?new Date(c.at):null;
      const ts=d&&!isNaN(d)?(d.getMonth()+1)+'月'+d.getDate()+'日':'';
      return '<li class="claimRowItem"><span class="claimChip">'+esc(c.name||'匿名')+'</span>'
        +(ts?'<span class="claimAt">'+ts+'</span>':'')+'</li>';
    }).join('');
    head='<h4 class="secTitle">已认领<small>社区成员 · '+names.length+' 人</small></h4>'
      +'<ol class="claimList">'+list+'</ol>'
      +(names.length>=4?'<p class="claimNote">牌面写「'+names.length+' 人共同的树」，全名单在这里，按认领时间排列。</p>':'');
  }
  /* 观众态 / 暗号关闭：只给名单，不给输入框；没名单就整块不渲染 */
  if(visitor){
    if(!names.length)return '';
    return '<section class="claimBox done">'+head+'</section>';
  }
  const tip=names.length?'队友也有暗号？在这里继续认领，名字会一起刻在树上。':'认领后树牌换成社区样式，你的名字刻在上面。同组队友可以用各自的暗号认领同一棵树。';
  return '<section class="claimBox'+(names.length?' done':'')+'">'
    +head
    +'<div class="claimRow">'
    /* 12 位暗号含字母，不能用 inputmode=numeric（手机会弹数字键盘，输不了字母） */
    +'<input id="claimCode" maxlength="14" placeholder="邀请函上的 12 位暗号" autocomplete="off" autocapitalize="characters" spellcheck="false">'
    +'<input id="claimName" maxlength="12" placeholder="你的名字" autocomplete="off">'
    /* EMPTY 的出口：没输码时按钮置灰 */
    +'<button class="btn" data-act="claimDo" disabled style="opacity:.5">认领</button>'
    +'</div>'
    +'<p class="claimHint" id="claimHint">'+tip+'</p>'
    +'</section>';
}
function claimRerender(w){
  const box=document.querySelector('#sheet .claimBox');
  if(!box||!w)return;
  const html=claimBoxHTML(w);
  if(!html){box.remove();return}     /* 暗号关闭 + 没名单：整块拿掉 */
  const tmp=document.createElement('div');
  tmp.innerHTML=html;
  box.replaceWith(tmp.firstChild);
  /* 新渲染出来的按钮要按当前输入框状态同步置灰 */
  if(typeof claimSyncBtn==='function')claimSyncBtn();
}
/* ---------- 选树种弹窗 ---------- */
let spPick=null;           /* 当前选中的树种 key */
let spPending=null;        /* {workId, code, name} 等待用户选完再提交 */
function spRenderGrid(){
  const grid=$('spGrid');
  if(!grid)return;
  grid.innerHTML=SPECIES_KEYS.map(function(k){
    return '<button class="spOpt'+(k===spPick?' on':'')+'" type="button" data-sp="'+k+'">'
      +'<img alt="" src="'+SPECIES_PREVIEW[k]+'">'
      +'<b>'+SPECIES_INFO[k].name+'</b></button>';
  }).join('');
}
function openSpeciesPick(workId,code,name,hash){
  spPending={workId:workId,code:code,name:name,hash:hash||null};
  spPick=null;
  spRenderGrid();
  const ok=$('spOk');
  if(ok){ok.disabled=true;ok.textContent='认领我的树'}
  $('spModal').hidden=false;
}
function closeSpeciesPick(){
  spPending=null;
  spPick=null;
  $('spModal').hidden=true;
}
/* 选完树种 → 真正提交。
   ⚠️ hash 从预检结果直接拿，不重算——重算会走到「本机已认领别的树」之类的分支，
   而且预检已经把哈希查过表了。 */
async function spConfirm(){
  if(!spPending||!spPick)return;
  const {workId,code,name,hash}=spPending;
  const ok=$('spOk');
  if(ok){ok.disabled=true;ok.textContent='认领中…'}
  const r=await claimSubmitWithHash(workId,hash,name,spPick);
  closeSpeciesPick();
  const w=WORKS.find(function(x){return x.id===workId});
  if(!w)return;
  const hint=document.getElementById('claimHint');
  const showHint=function(txt){if(hint){hint.textContent=txt;hint.className='claimHint err'}};
  if(r.code===CLAIM_CODE.OK){
    /* 换树种：树模型换成用户选的那个 */
    swapSpecies(w,r.species||spPick);
    const hadOthers=claimsOf(w.id).length>1;
    refreshClaimSign(w);
    claimRerender(w);
    /* 预种的树已经是成树：只挂牌不播生长。
       没导入台账、这棵树还没种过：现场播 2 秒生长。 */
    if(w.planted){claimFx(w)}else{startGrow(w);claimFx(w)}
    clearPendingCode(code);
    /* 首页分流：认领成功后主按钮换成「去看我的树」 */
    if(typeof entryAfterClaim==='function')entryAfterClaim(w);
    /* PRD F2 要弹窗；4 人以上要单独亮出本人名字（文档第 5 节） */
    if(typeof showClaimOk==='function')showClaimOk(w,name);
    return;
  }
  /* 失败：按返回码走原来的出口 */
  const btn=document.querySelector('#sheet [data-act="claimDo"]');
  if(btn){btn.disabled=false;btn.textContent='认领'}
  if(r.code===CLAIM_CODE.ALREADY_CLAIMED||r.code===CLAIM_CODE.PENDING_UNKNOWN){
    refreshClaimSign(w);claimRerender(w);toast(r.msg);
  }else if(r.code===CLAIM_CODE.EMPTY){
    /* 按钮置灰，不提示 */
  }else if(r.code===CLAIM_CODE.SERVER_BUSY||r.code===CLAIM_CODE.OFFLINE){
    showHint(r.msg);
  }else{
    showHint(r.msg);
    if(r.exit==='manual'||r.exit==='close')toast(r.msg);
  }
}

/* ---------- 认领成功弹窗 ----------
   PRD F2 要弹窗；文档第 5 节：
   「4 人以上组里，弹窗必须单独亮出他自己的名字，这是他们唯一一次看到自己名字挂上去的机会。」
   所以 4 人以上时，弹窗大字亮出本人姓名 + 说明牌面只写「N 人共同的树」。 */

/* PRD B5：下周活动预告文案。
   ⚠️ TODO（等运营给文案）：把文案填进这个字符串即可，不用改别的地方。
   留空时「下周活动预告」区块只显示标题，不显示空行。 */
const NEXT_EVENT_TEXT='';

function showClaimOk(w,name){
  const m=$('okModal');
  if(!m||!w)return;
  const all=claimsOf(w.id);
  const total=all.length;
  const nm=$('okName'),lb=$('okLabel'),msg=$('okMsg'),more=$('okMore');
  if(nm)nm.textContent=name||'你';
  if(lb)lb.textContent=total>1?('这棵树 · 共 '+total+' 人'):'这棵树现在是你的';
  if(msg)msg.textContent=claimText(CLAIM_CODE.OK);
  if(more){
    more.textContent=total>=4
      ?'牌面写「'+total+' 人共同的树」，你的名字在详情页的名单里，按认领时间排列。'
      :'你的名字刻在树牌上了。';
  }
  /* PRD B5：社区群二维码 + 下周活动预告（每次打开都重填，避免常量被改后不刷新） */
  const qr=$('okClubQr');
  if(qr&&qr.getAttribute('src')!==WECHAT_QR)qr.src=WECHAT_QR;
  const nx=$('okNextText');
  if(nx)nx.textContent=NEXT_EVENT_TEXT||'';
  m.hidden=false;
}
function closeClaimOk(){
  const m=$('okModal');
  if(m)m.hidden=true;
}

/* ══════════════════════════════════════════════════════════════
   「我的」页（2026-12-13）
   认领只是入口，之后是长期使用：有树的人能改自己的作品。
   后端：GET /api/me  PATCH /api/tree/:key  DELETE /api/tree/:key/edit
        POST /api/tree/:key/upload  POST /api/tree/:key/recovery  POST /api/me/revoke
   ⚠️ 认证走 cookie（abf_edit，HttpOnly），前端不用管。
   ══════════════════════════════════════════════════════════════ */
let MY=null;          /* {work_key, work_no, nickname, role, tree, edits, revisions, recovery_left} */
let MY_REV={};        /* field -> revision（乐观锁用） */
const MY_FIELDS=[
  {k:'desc',    label:'简介',     type:'textarea', max:2000},
  {k:'url',     label:'使用链接', type:'url'},
  {k:'demo',    label:'Demo 链接',type:'url'},
  {k:'tryUrl',  label:'试用链接', type:'url'},
  {k:'species', label:'树种',     type:'species'},
  {k:'version', label:'版本号',   type:'text', max:20}
];

/* 拉「我是谁」。没认领过 → 401，顶栏按钮不显示。
   ⚠️ 后端返回三层兜底：顶层 trees[]/edits/revisions/recovery_remaining（按 work_key 索引）
   也有 data 兜底。冲突码是 REVISION_CONFLICT，401 码是 UNAUTHORIZED。 */
async function loadMe(){
  try{
    const r=await fetch('/api/me',{cache:'no-store'});
    if(!r.ok){MY=null;return null}
    const j=await r.json();
    if(!j||!j.ok){MY=null;return null}
    /* 优先用顶层（按 work_key 索引），退回 data */
    let wk=null;
    if(j.trees&&j.trees.length){wk=j.trees[0].work_key||null}
    if(!wk&&j.data&&j.data.work_key)wk=j.data.work_key;
    if(!wk){MY=null;return null}
    const tree=(j.trees&&j.trees[0])||(j.data&&j.data.tree)||null;
    const edits=(j.edits&&j.edits[wk])||(j.data&&j.data.edits)||{};
    const revs=(j.revisions&&j.revisions[wk])||(j.data&&j.data.revisions)||{};
    const left=(j.recovery_remaining&&j.recovery_remaining[wk]);
    MY={
      work_key:wk,
      work_no:tree?(tree.payload&&tree.payload.work_no)||tree.work_no||'':'',
      nickname:(j.data&&j.data.nickname)||'',
      role:(j.data&&j.data.role)||'member',
      tree:tree?(tree.payload||tree):null,
      edits:edits,
      revisions:revs,
      recovery_left:(left!=null?left:((j.data&&j.data.recovery_left)||0))
    };
    MY_REV=Object.assign({},revs);
    return MY;
  }catch(e){MY=null;return null}
}

/* 存一个字段。乐观锁：带 revision，冲突返回 409 + 当前值。 */
async function mySave(field,value){
  if(!MY)return false;
  const btn=document.querySelector('[data-my-save="'+field+'"]');
  if(btn){btn.disabled=true;btn.textContent='保存中…'}
  try{
    const r=await fetch('/api/tree/'+encodeURIComponent(MY.work_key),{
      method:'PATCH',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({field:field,value:value,revision:MY_REV[field]||0})
    });
    const j=await r.json().catch(function(){return {}});
    if(r.status===409){
      /* 别人刚改过：给当前值，让用户选覆盖还是放弃。后端码是 REVISION_CONFLICT */
      const cur=j&&j.current;
      const ok=window.confirm('这个字段刚被别人改过。\n\n当前值：'+String(cur&&cur.value!=null?cur.value:'(空)').slice(0,80)+'\n\n要覆盖成你的吗？');
      if(ok){
        MY_REV[field]=cur?cur.revision:0;
        return await mySave(field,value);   /* 带新 revision 重试 */
      }
      toast('已放弃修改');
      return false;
    }
    if(r.status===401){toast('登录已过期，需要用恢复码重新登录');myShowRecover();return false}
    if(!r.ok||!j.ok){
      const code=(j&&j.code)||'';
      const msg={FIELD_NOT_EDITABLE:'这个字段不能改',BAD_URL:'链接要以 http(s):// 开头',
        BAD_SPECIES:'树种不对',TOO_LONG:'太长了',BAD_VALUE:'内容格式不对',
        BAD_MEMBER_NAME:'成员名字不能为空',BAD_PATH:'图片路径不对'}[code]||'保存失败，请重试';
      toast(msg);
      return false;
    }
    MY_REV[field]=(j.data&&j.data.revision)||((MY_REV[field]||0)+1);
    if(MY.edits)MY.edits[field]=value;
    /* 同步到本地的树对象，否则详情页还是旧数据 */
    const w=WORKS.find(function(x){return x.id===MY.work_key});
    if(w){
      if(field==='species'){try{swapSpecies(w,value)}catch(e){}}
      else{w[field]=value}
      if(curT===w.id&&typeof openSheet==='function'){try{openSheet(w.id)}catch(e){}}
    }
    toast('已保存');
    return true;
  }catch(e){
    console.error('mySave failed',e);
    toast('保存失败，请检查网络');
    return false;
  }finally{
    if(btn){btn.disabled=false;btn.textContent='保存'}
  }
}

/* 撤销某字段的编辑，回到台账基线 */
async function myRevert(field){
  if(!MY)return;
  if(!window.confirm('撤销对「'+field+'」的修改，恢复成台账里的原始内容？'))return;
  try{
    const r=await fetch('/api/tree/'+encodeURIComponent(MY.work_key)+'/edit',{
      method:'DELETE',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({field:field})
    });
    if(!r.ok){toast('撤销失败');return}
    delete MY_REV[field];
    if(MY.edits)delete MY.edits[field];
    await loadMe();
    myRender();
    const w=WORKS.find(function(x){return x.id===MY.work_key});
    if(w&&curT===w.id){try{openSheet(w.id)}catch(e){}}
    toast('已恢复成台账内容');
  }catch(e){toast('撤销失败')}
}

/* 上传图片。
   ⚠️ 后端收 multipart/form-data（busboy 流式 + sharp 重编码 webp），
   不是 base64 JSON。kind 走 query 参数。 */
async function myUpload(kind,file){
  if(!MY||!file)return;
  if(!/^image\//.test(file.type)){toast('只能传图片');return}
  if(file.size>5*1024*1024){toast('图片不能超过 5 MB');return}
  const fd=new FormData();
  fd.append('file',file,file.name);
  try{
    const r=await fetch('/api/tree/'+encodeURIComponent(MY.work_key)+'/upload?kind='+encodeURIComponent(kind),{
      method:'POST',body:fd
    });
    const j=await r.json().catch(function(){return {}});
    if(r.status===413){toast('图片太大或这棵树的额度用完了（单张 5 MB / 每棵 15 MB）');return}
    if(r.status===401){toast('登录已过期');myShowRecover();return}
    if(!r.ok||!j.ok){toast((j&&j.code)==='NOT_MULTIPART'?'上传格式不对':'上传失败');return}
    /* 后端返回 {ok, id, url} 或 {ok, data:{id,url}} */
    const d=(j.data||j);
    const url=d.url||(d.id?'/api/upload/'+d.id:null);
    if(!url){toast('上传失败');return}
    if(kind==='poster'){
      await mySave('poster',url);
    }else if(kind==='shot'){
      const cur=(MY.edits&&MY.edits.shots)||(MY.tree&&MY.tree.shots)||[];
      await mySave('shots',cur.concat([url]));
    }
    await loadMe();
    myRender();
  }catch(e){console.error('upload failed',e);toast('上传失败')}
}

/* 重新生成恢复码 */
async function myNewRecovery(){
  if(!MY)return;
  if(!window.confirm('重新生成恢复码会作废旧的全部恢复码，确定吗？'))return;
  try{
    const r=await fetch('/api/tree/'+encodeURIComponent(MY.work_key)+'/recovery',{method:'POST'});
    const j=await r.json().catch(function(){return {}});
    if(!r.ok||!j.ok){toast('生成失败');return}
    myShowCodes(j.data.codes);
  }catch(e){toast('生成失败')}
}

/* 用恢复码换设备 */
function myShowRecover(){
  const box=$('myRecoverBox');
  if(box){box.hidden=false;box.scrollIntoView({behavior:'smooth',block:'center'})}
}
async function myDoRecover(){
  const codeEl=$('myRecoverCode'),keyEl=$('myRecoverKey');
  const code=String(codeEl&&codeEl.value||'').trim().toUpperCase();
  const workKey=String(keyEl&&keyEl.value||'').trim();
  if(!code||!workKey){toast('恢复码和作品编号都要填');return}
  try{
    const r=await fetch('/api/recover',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({code:code,work_key:workKey})
    });
    const j=await r.json().catch(function(){return {}});
    if(!r.ok||!j.ok){toast('恢复码不对，或者已经用过');return}
    toast('登录成功');
    const box=$('myRecoverBox');if(box)box.hidden=true;
    await loadMe();
    myRender();
  }catch(e){toast('登录失败')}
}

function myShowCodes(codes){
  const box=$('myCodes');
  if(!box)return;
  box.innerHTML='<b>恢复码（只显示这一次，截图保存）</b>'
    +'<div class="myCodesGrid">'+(codes||[]).map(function(c){return '<code>'+esc(c)+'</code>'}).join('')+'</div>'
    +'<p class="myHint">换手机或清浏览器数据后，用它重新登录。一个码只能用一次。</p>';
  box.hidden=false;
}

/* 渲染「我的」面板 */
function myRender(){
  const body=$('myBody');
  if(!body)return;
  if(!MY){body.innerHTML='<p class="myHint">你还没有认领任何树。</p>';return}
  const t=MY.tree||{};
  const ed=MY.edits||{};
  const val=function(k){
    /* 优先显示编辑覆盖层，没有就用台账基线 */
    if(ed[k]!==undefined)return ed[k];
    return t[k]!==undefined?t[k]:'';
  };
  const speciesOpts=SPECIES_KEYS.map(function(k){
    return '<option value="'+k+'"'+(val('species')===k?' selected':'')+'>'+SPECIES_INFO[k].name+'</option>';
  }).join('');
  const rows=MY_FIELDS.map(function(f){
    const v=val(f.k);
    const input=f.type==='textarea'
      ?'<textarea data-my-field="'+f.k+'" maxlength="'+(f.max||2000)+'" rows="4">'+esc(v)+'</textarea>'
      :f.type==='species'
        ?'<select data-my-field="'+f.k+'">'+speciesOpts+'</select>'
        :'<input data-my-field="'+f.k+'" type="text" maxlength="'+(f.max||200)+'" value="'+esc(v)+'">';
    const reverted=ed[f.k]===undefined?'<span class="myBase">台账原始值</span>':'<button class="myRevert" data-my-revert="'+f.k+'">恢复台账值</button>';
    return '<div class="myRow"><label>'+f.label+'</label>'+input
      +'<div class="myActions">'+reverted+'<button class="btn" data-my-save="'+f.k+'">保存</button></div></div>';
  }).join('');

  const shots=val('shots')||[];
  const members=val('members')||[];

  body.innerHTML=
    '<div class="myHead"><b>'+esc(t.title||MY.work_no)+'</b>'
    +'<span>'+esc(t.group||'')+' · '+esc(MY.work_no)+' · 你是'+(MY.role==='captain'?'队长':'队员')+'（'+esc(MY.nickname)+'）</span></div>'
    +'<p class="myHint">作品名、队名、赛道、机构由台账锁定，不能改。下面这些你可以自己改。</p>'
    +rows
    +'<div class="myRow"><label>封面</label>'
    +'<div class="myImg">'+(val('poster')?'<img src="'+esc(val('poster'))+'" alt="封面">':'<span class="myBase">还没有封面</span>')+'</div>'
    +'<div class="myActions"><input type="file" accept="image/*" data-my-upload="poster" hidden><button class="btn ghost" data-my-pick="poster">上传封面</button></div></div>'
    +'<div class="myRow"><label>截图</label>'
    +'<div class="myShots">'+shots.map(function(s,i){
      return '<div class="myShot"><img src="'+esc(s)+'" alt="截图'+(i+1)+'"><button data-my-delshot="'+i+'">×</button></div>';
    }).join('')+(shots.length?'':'<span class="myBase">还没有截图</span>')+'</div>'
    +'<div class="myActions"><input type="file" accept="image/*" data-my-upload="shot" hidden><button class="btn ghost" data-my-pick="shot">加一张截图</button></div></div>'
    +'<div class="myRow"><label>成员</label>'
    +'<div class="myMems">'+members.map(function(m,i){
      return '<div class="myMem"><input data-my-mem="'+i+'" data-my-memf="n" maxlength="12" value="'+esc(m.n||'')+'" placeholder="名字">'
        +'<input data-my-mem="'+i+'" data-my-memf="duty" maxlength="60" value="'+esc(m.duty||'')+'" placeholder="职责">'
        +(m.leader?'<span class="myLead">队长</span>':'')+'</div>';
    }).join('')+(members.length?'':'<span class="myBase">台账没给姓名，认领后可以自己加</span>')+'</div>'
    +'<div class="myActions"><button class="btn ghost" data-my-addmem="1">加一个成员</button><button class="btn" data-my-savemem="1">保存成员</button></div></div>'
    +'<div class="myFoot">'
    +'<button class="btn ghost" data-my-recovery="1">重新生成恢复码（剩 '+(MY.recovery_left||0)+' 个）</button>'
    +'<button class="btn ghost" data-my-logout="1">退出这台设备</button>'
    +'</div>'
    +'<div class="myCodes" id="myCodes" hidden></div>'
    +'<div class="myRecover" id="myRecoverBox" hidden>'
    +'<b>用恢复码登录</b>'
    +'<input id="myRecoverCode" maxlength="9" placeholder="XXXX-XXXX">'
    +'<input id="myRecoverKey" maxlength="40" placeholder="作品编号（w-开头）" value="'+esc(MY?MY.work_key:'')+'">'
    +'<button class="btn" data-my-dorecover="1">登录</button>'
    +'</div>';
}

/* 事件委托：面板里所有按钮 */
document.addEventListener('click',function(e){
  const b=e.target.closest('[data-my-save],[data-my-revert],[data-my-pick],[data-my-delshot],[data-my-addmem],[data-my-savemem],[data-my-recovery],[data-my-logout],[data-my-dorecover]');
  if(!b)return;
  if(b.dataset.mySave){
    const f=b.dataset.mySave;
    const el=document.querySelector('[data-my-field="'+f+'"]');
    if(!el)return;
    mySave(f,el.value);
  }else if(b.dataset.myRevert){
    myRevert(b.dataset.myRevert);
  }else if(b.dataset.myPick){
    const inp=document.querySelector('[data-my-upload="'+b.dataset.myPick+'"]');
    if(inp)inp.click();
  }else if(b.dataset.myDelshot){
    const i=Number(b.dataset.myDelshot);
    const cur=(MY&&MY.edits&&MY.edits.shots)||(MY&&MY.tree&&MY.tree.shots)||[];
    const next=cur.slice();next.splice(i,1);
    mySave('shots',next).then(function(){loadMe().then(myRender)});
  }else if(b.dataset.myAddmem){
    const box=document.querySelector('.myMems');
    if(!box)return;
    const i=box.querySelectorAll('.myMem').length;
    const d=document.createElement('div');
    d.className='myMem';
    d.innerHTML='<input data-my-mem="'+i+'" data-my-memf="n" maxlength="12" placeholder="名字">'
      +'<input data-my-mem="'+i+'" data-my-memf="duty" maxlength="60" placeholder="职责">';
    box.appendChild(d);
  }else if(b.dataset.mySavemem){
    const rows=[...document.querySelectorAll('.myMem')];
    const out=rows.map(function(r){
      const n=r.querySelector('[data-my-memf="n"]');
      const du=r.querySelector('[data-my-memf="duty"]');
      return {n:n?n.value.trim():'',duty:du?du.value.trim():'',bio:'',leader:r.querySelector('.myLead')?true:false};
    }).filter(function(m){return m.n});
    if(!out.length){toast('至少要有一个成员名字');return}
    mySave('members',out).then(function(){loadMe().then(myRender)});
  }else if(b.dataset.myRecovery){
    myNewRecovery();
  }else if(b.dataset.myLogout){
    if(!window.confirm('退出这台设备后，需要用恢复码才能再改这棵树。确定吗？'))return;
    fetch('/api/me/revoke',{method:'POST'}).then(function(){
      MY=null;MY_REV={};
      const m=$('myModal');if(m)m.hidden=true;
      const btn=$('myBtn');if(btn)btn.hidden=true;
      toast('已退出');
    }).catch(function(){toast('退出失败')});
  }else if(b.dataset.myDorecover){
    myDoRecover();
  }
});
document.addEventListener('change',function(e){
  const inp=e.target.closest('[data-my-upload]');
  if(!inp||!inp.files||!inp.files[0])return;
  myUpload(inp.dataset.myUpload,inp.files[0]);
  inp.value='';
});

/* 打开「我的」 */
async function myOpen(){
  const m=$('myModal');
  if(!m)return;
  m.hidden=false;
  const body=$('myBody');
  if(body)body.innerHTML='<p class="myHint">加载中…</p>';
  await loadMe();
  myRender();
}

/* 页面起来后：认领过才显示「我的」按钮 */
async function myBoot(){
  const btn=$('myBtn');
  if(!btn)return;
  const me=await loadMe();
  btn.hidden=!me;
  btn.addEventListener('click',myOpen);
}
$('okClose').addEventListener('click',closeClaimOk);
$('okModal').addEventListener('click',function(e){if(e.target===$('okModal'))closeClaimOk()});

/* 认领提交：按返回码分支，不按文案匹配。
   四个出口：stay 留在输入框 / tree 跳转到树 / retry 重试 / manual 转人工。
   （close = 关闭，disabled = 按钮置灰，tree+retry = 跳转加重试）

   首次认领要先选树种：码校验通过后弹树种选择，选完再写库。 */
async function claimDo(){
  const w=WORKS.find(function(x){return x.id===curT});
  if(!w)return;
  const codeEl=$('claimCode'),nameEl=$('claimName'),hint=$('claimHint');
  const btn=document.querySelector('#sheet [data-act="claimDo"]');
  const usedCode=codeEl?codeEl.value:'';
  const usedName=nameEl?nameEl.value:'';
  /* 首次认领（这棵树还没人认领）→ 先选树种 */
  if(claimNeedsSpecies(w)){
    const pre=await claimPrecheck(w.id,usedCode,usedName);
    if(!pre.ok){
      /* 校验没过：按返回码走出口，不弹选树种 */
      if(btn){btn.disabled=false;btn.textContent='认领'}
      if(hint&&pre.code!==CLAIM_CODE.EMPTY){hint.textContent=pre.msg;hint.className='claimHint err'}
      if(pre.code===CLAIM_CODE.ALREADY_CLAIMED){refreshClaimSign(w);claimRerender(w);toast(pre.msg)}
      else if(pre.exit==='manual'||pre.exit==='close')toast(pre.msg);
      return;
    }
    openSpeciesPick(w.id,usedCode,usedName,pre.hash);
    return;
  }
  if(btn){btn.disabled=true;btn.textContent='认领中…'}
  const r=await claimSubmit(w.id,usedCode,usedName,null);
  if(btn){btn.disabled=false;btn.textContent='认领'}
  const showHint=function(txt){
    if(hint){hint.textContent=txt;hint.className='claimHint err'}
  };
  /* 按 code 分支 */
  switch(r.code){
    case CLAIM_CODE.OK:{
      /* 第二人认领（树已有人认领过）：不播生长，牌轻晃 0.3 秒 */
      refreshClaimSign(w);
      claimRerender(w);
      claimFx(w);
      clearPendingCode(usedCode);
      /* 首页分流：认领成功后主按钮换成「去看我的树」 */
      if(typeof entryAfterClaim==='function')entryAfterClaim(w);
      /* PRD F2 要弹窗；4 人以上要单独亮出本人名字（文档第 5 节） */
      if(typeof showClaimOk==='function')showClaimOk(w,usedName);
      return;
    }
    case CLAIM_CODE.EMPTY:
      /* 按钮置灰：不弹提示，输入框占位符已经说明了 */
      return;
    case CLAIM_CODE.INVALID_FORMAT:
      /* 留在输入框，不清已输内容 */
      showHint(r.msg);
      return;
    case CLAIM_CODE.ALREADY_CLAIMED:
      /* 跳转到树：这棵树就是当前树，刷新一下牌面 */
      refreshClaimSign(w);
      claimRerender(w);
      toast(r.msg);
      return;
    case CLAIM_CODE.PENDING_UNKNOWN:
      /* 可能已经成功：先跳到树看，同时给重试 */
      refreshClaimSign(w);
      claimRerender(w);
      showHint(r.msg);
      toast(r.msg);
      return;
    case CLAIM_CODE.ONE_TREE_ONLY:
      showHint(r.msg);
      toast(r.msg);
      return;
    case CLAIM_CODE.TREE_NOT_FOUND:
    case CLAIM_CODE.TREE_FULL:
      /* 转人工：文案里已经写了「找工作人员」 */
      showHint(r.msg);
      toast(r.msg);
      return;
    case CLAIM_CODE.SERVER_BUSY:
    case CLAIM_CODE.OFFLINE:
      /* 重试：按钮已恢复可点，文案提示稍后再试 */
      showHint(r.msg);
      return;
    default:
      showHint(r.msg||CLAIM_MSG.network);
  }
}
/* 输入框没内容时按钮置灰（EMPTY 的出口） */
function claimSyncBtn(){
  const codeEl=$('claimCode'),btn=document.querySelector('#sheet [data-act="claimDo"]');
  if(!codeEl||!btn)return;
  const empty=!claimNormalize(codeEl.value);
  btn.disabled=empty;
  btn.style.opacity=empty?'.5':'';
}
document.addEventListener('input',function(e){
  if(e.target&&e.target.id==='claimCode')claimSyncBtn();
});
/* 选树种弹窗的事件 */
$('spGrid').addEventListener('click',function(e){
  const b=e.target.closest('[data-sp]');
  if(!b)return;
  spPick=b.dataset.sp;
  spRenderGrid();
  const ok=$('spOk');
  if(ok){ok.disabled=false;ok.textContent='认领我的树'}
});
$('spOk').addEventListener('click',spConfirm);
$('spCancel').addEventListener('click',closeSpeciesPick);
$('spModal').addEventListener('click',function(e){if(e.target===$('spModal'))closeSpeciesPick()});
document.addEventListener('keydown',function(e){
  if(e.key!=='Escape')return;
  if($('spModal')&&!$('spModal').hidden)closeSpeciesPick();
});
/* 回车提交：在码或名字输入框里按 Enter 等同点「认领」 */
document.addEventListener('keydown',function(e){
  if(e.key!=='Enter')return;
  if(!e.target||(e.target.id!=='claimCode'&&e.target.id!=='claimName'))return;
  e.preventDefault();
  const codeEl=$('claimCode');
  if(!codeEl||!claimNormalize(codeEl.value))return;   /* 空输入不回车提交 */
  claimDo();
});
/* 认领动效：树转一圈 + 闪一下光
   用 emissive 自发光，不用 PointLight：增删光源会改 NUM_POINT_LIGHTS 宏，
   触发全场景材质重新编译 shader，30 棵树一起卡。
   ⚠️ 树材质是 PROTO[species].clone(true) 共享的（实测 19 个材质被多棵树共用），
   所以动画前必须给这棵树克隆一份材质，否则同树种的所有树会一起亮。 */
function claimFx(w){
  if(!w||!w.root)return;
  /* 克隆这棵树的材质（只克隆一次，重复认领复用） */
  if(!w.fxMats){
    w.fxMats=[];
    w.tree&&w.tree.traverse(function(o){
      if(!o.isMesh)return;
      const ms=Array.isArray(o.material)?o.material:[o.material];
      const cloned=ms.map(function(m){
        if(!m||!m.emissive)return m;
        const c=m.clone();
        c.userData.baseEmissive=c.emissive.clone();
        w.fxMats.push(c);
        return c;
      });
      o.material=Array.isArray(o.material)?cloned:cloned[0];
    });
  }
  const t0=performance.now(),dur=1500,from=w.root.rotation.y,turn=Math.PI*2;
  if(typeof markInteract==='function')markInteract();
  (function frame(){
    const p=Math.min(1,(performance.now()-t0)/dur);
    const ease=1-Math.pow(1-p,3);
    w.root.rotation.y=from+turn*ease;
    const k=Math.sin(p*Math.PI);
    for(let i=0;i<w.fxMats.length;i++){
      const m=w.fxMats[i];
      m.emissive.setHex(0xffd27a);
      m.emissiveIntensity=k*2.4;
    }
    if(typeof requestRender==='function')requestRender();
    if(p<1){requestAnimationFrame(frame);return}
    w.root.rotation.y=from;
    for(let i=0;i<w.fxMats.length;i++){
      w.fxMats[i].emissiveIntensity=0;
      w.fxMats[i].emissive.copy(w.fxMats[i].userData.baseEmissive);
    }
    if(typeof requestShadow==='function')requestShadow();
  })();
}
/* 回车提交 */
document.addEventListener('keydown',function(e){
  if(e.key!=='Enter')return;
  if(!e.target||(e.target.id!=='claimCode'&&e.target.id!=='claimName'))return;
  e.preventDefault();
  claimDo();
});

/* ================= 扫码进入：地址栏 code 参数 → 定位树 + 预填认领码 =================
   邀请函二维码形如 /?sharecode=T3GXZEJCO5&code=XXXX。
   这里只负责「带码进来」这一段：读码 → 找树 → 飞过去开详情 → 把码预填进认领框。
   码本身是否有效、是否已被用过，仍然交给 claimSubmit / claimUsed 判断，这里不碰。 */

/* 地址栏带来的认领码；没带 code 时恒为 ''，所有预填逻辑因此全部短路 */
let PENDING_CODE='';

/* 码 → 树。
   12 位暗号 → SHA-256 → 查 CLAIM_MAP 得 work_no → 找那棵树。
   ⚠️ 异步（WebCrypto）。
   ⚠️ CLAIM_MAP 空（哈希表没给）或作品没导入时返回 null —— 那是「还没接上」，
      调用方按「没找到」提示用户手动找树，不报「错误」。 */
async function findWorkByCode(code){
  const hash=await claimHashOf(code);
  if(!hash)return null;
  const workNo=claimWorkNoOfHash(hash);
  if(!workNo)return null;
  return findWorkByWorkNo(workNo);
}

/* 读地址栏的 code 并立刻擦除（防截图/转发泄露个人暗号）。
   《数据与对接说明》第二节第 2 条：
   「读取后立刻用 history.replaceState 从地址栏删除 code 参数（保留 sharecode）」 */
function codeFromLocation(){
  let raw='';
  try{raw=new URLSearchParams(location.search).get('code')||''}catch(e){return ''}
  if(!raw)return '';
  /* 擦除：只删 code，保留 sharecode 和其他参数 */
  try{
    const url=new URL(location.href);
    url.searchParams.delete('code');
    history.replaceState({},'',url.pathname+url.search+url.hash);
  }catch(e){/* replaceState 在某些嵌入环境会抛，忽略：码已经读到了 */}
  return claimNormalize(raw);
}

/* 把码填进当前打开的认领框；只填空框：用户已经自己填过码就不覆盖。
   成功认领后 PENDING_CODE 会被清空，所以不会把用过的码反复塞回去。 */
function prefillCode(){
  if(!PENDING_CODE)return false;
  const codeEl=$('claimCode');
  if(!codeEl)return false;
  if(String(codeEl.value||'').trim())return false;
  codeEl.value=PENDING_CODE;
  try{codeEl.dispatchEvent(new Event('input',{bubbles:true}))}catch(e){}
  return true;
}
/* 预填 + 光标停在名字框（详情页刚打开时用） */
function applyPendingCode(){
  if(!PENDING_CODE)return false;
  const nameEl=$('claimName');
  if(!nameEl)return false;
  prefillCode();
  try{nameEl.focus({preventScroll:true})}catch(e){try{nameEl.focus()}catch(e2){}}
  return true;
}
/* 认领成功后这个码已经用掉：不再往后面打开的树里预填。
   只在用掉的正是地址栏带来的那个码时才清；用户手输别的码认领成功，不影响待预填的码。 */
function clearPendingCode(usedCode){
  if(!PENDING_CODE)return;
  if(usedCode!=null&&claimNormalize(usedCode)!==claimNormalize(PENDING_CODE))return;
  PENDING_CODE='';
}

/* 提示条：没找到树时留在页面上，直到用户关掉或打开任意一棵树。
   ⚠️ 不回显暗号原文——提示条可能被截图。 */
function showCodeBanner(code){
  const el=$('codeBanner');
  if(!el)return;
  const tx=el.querySelector('.cbText');
  if(tx)tx.textContent=claimFormatOk(code)
    ?'这张邀请函的暗号没对上作品，请手动找到你的树'
    :'这串暗号不太对，核对一下邀请函上的 12 位';
  el.hidden=false;
}
function hideCodeBanner(){const el=$('codeBanner');if(el)el.hidden=true}

/* 入口：读地址栏 → 找树 → 定位/提示 */
function handleCodeParam(){
  const code=codeFromLocation();
  if(!code)return;                     /* 没带 code：什么都不做，保持现有行为 */
  PENDING_CODE=code;
  let w=null;
  /* 查找失败不能变成静默失败：出岔子也按"没找到"走提示 */
  try{w=findWorkByCode(code)}catch(e){console.error('findWorkByCode failed',e)}
  if(w){
    /* 找到了：镜头飞到那棵树，开详情，码预填，光标停在名字框 */
    hideCodeBanner();
    flyAndOpen(w.id,w);
    applyPendingCode();
    return;
  }
  /* 没找到（当前没有映射数据，必然走这里）：不静默失败，提示用户手动找树 */
  showCodeBanner(code);
  applyPendingCode();                 /* 如果此刻详情页已经开着，顺手预填 */
}
/* 用户已经手动找到树并打开了详情：提示条任务完成，码预填进这棵树的认领框 */
function onSheetOpenedForCode(){
  if(!PENDING_CODE)return;
  hideCodeBanner();
  applyPendingCode();
}
$('codeBannerX').addEventListener('click',function(){hideCodeBanner()});

/* ================= 首页分流（PRD 表 7）=================
   「首页根据用户状态切换看到什么和主按钮是什么。没有认证码的人不出现认领入口，
     避免现场反复解释。」

   | 用户             | 首页看到                     | 主按钮     |
   | 已种树、未认领   | 自己的树高亮，其余树正常显示   | 认领我的树 |
   | 已种树、已认领   | 自己的树高亮，树牌为官方样式   | 去逛逛     |
   | 无作品           | 展厅全貌，无认领入口          | （无按钮，只留一句引导文字）|

   判定优先级（PRD 3.3）：地址栏 code → 本机认领记录 → 都没 = 无作品（观众态）。
   三条底线：服务端说了算；判定失败最差也要能逛展；不认识的码不报「错误」。

   ⚠️ 原来还有一态「无树、有作品 → 去种一棵」，现在删掉了：
      79 棵树全在森林里、每棵都有 work_no，188 条哈希 100% 覆盖 79 棵树，
      所以「森林里没这棵树」不存在 —— 查不到就是码错了，直接落全景。

   ⚠️ ENTRY_STATE / entryState 在文件前面（云服务常量附近）已声明，别重复声明。 */

/* 按当前状态渲染入口条 */
function renderEntry(state,opts){
  opts=opts||{};
  const bar=$('entryBar'),txt=$('ebText'),btn=$('ebBtn'),top=$('topBar');
  if(!bar||!txt||!btn)return;
  entryState=state;
  const set=function(t,b,primary,onclick){
    txt.textContent=t;
    btn.textContent=b;
    btn.className='ebBtn'+(primary?'':' ghost');
    btn.onclick=onclick;
    /* ⚠️ 2026-12-13：b 为空 = 这个态没有动作可点（观众态）。
       按钮藏掉，入口条退化成一句引导文字；原来空的胶囊按钮还会留一块右侧留白。 */
    btn.hidden=!b;
    bar.classList.toggle('noBtn',!b);
    bar.hidden=false;
  };
  /* 观众态：详情页里不显示认领输入框（PRD「无认证码的人不出现认领入口」）。
     暗号关闭时一律按观众态处理。 */
  const visitor=state===ENTRY_STATE.VISITOR||!CLAIM_ENABLED;
  document.body.classList.toggle('visitor-mode',visitor);
  /* 暗号关闭：顶部条（邀请函入口）也藏掉 */
  if(top&&!CLAIM_ENABLED)top.hidden=true;

  if(state===ENTRY_STATE.SEED){
    set('找到你的树了','认领我的树',true,function(){
      const w=opts.work;
      if(w)flyAndOpen(w.id,w);
    });
    if(top)top.hidden=true;
  }else if(state===ENTRY_STATE.MINE){
    /* PRD 表 7：已认领 → 主按钮是「去逛逛」，不是「去看我的树」 */
    set('你的树在这片林子里','去逛逛',false,function(){
      const w=opts.work;
      /* 自己的树高亮 + 镜头落位，然后可以继续逛 */
      if(w)flyAndOpen(w.id,w);
    });
    if(top)top.hidden=true;
  }else{
    /* 无作品：展厅全貌，无认领入口。
       ⚠️ 2026-12-13：观众态不给了按钮。页面一打开就是全景，「逛展」点下去是
       fitCameraToWorks()（镜头复位到已经在的地方）+ toast，纯多余。
       只留一句引导文字；认领态 / 已认领态的按钮保留（那是有邀请函的人用的）。 */
    const n=WORKS.filter(function(w){return w.isCloud}).length;
    set(n+' 棵树 · 拖动漫游，点任意一棵树','',false,null);
    /* ⚠️ 2026-12-13：观众态隐藏顶栏。
       原来显示「有邀请函？输入 12 位暗号认领你的种子」，但观众态详情页没有输入框
       （PRD：「没有认证码的人不出现认领入口，避免现场反复解释」）——
       观众点顶栏 → 打开一棵树 → 没输入框 → 死路。
       观众不需要码，顶栏对观众是多余的引导，直接隐藏。
       有邀请函的人是扫码进来的（地址栏带 code），不靠这条顶栏。 */
    if(top)top.hidden=true;
  }
}
function hideEntryBar(){
  const bar=$('entryBar');
  if(bar)bar.hidden=true;
}

/* ================= 暗号认领：暂时关闭（2026-12-12）=================
   开关 CLAIM_ENABLED 在文件前面声明（claimBoxHTML 要用）。 */

/* 入口判定（PRD 3.3 的优先级）。
   ⚠️ 异步：暗号要算 SHA-256 才能查表定位树。 */
async function decideEntry(){
  /* 暗号关闭时：一律观众态，展厅全貌，不显示认领入口 */
  if(!CLAIM_ENABLED){
    renderEntry(ENTRY_STATE.VISITOR);
    return ENTRY_STATE.VISITOR;
  }
  /* 1) 地址栏带 code */
  const code=codeFromLocation();
  if(code){
    /* 先记下码：用户手动找到树打开详情时要预填进去 */
    PENDING_CODE=code;
    let w=null;
    try{w=await findWorkByCode(code)}catch(e){console.error('findWorkByCode failed',e)}
    /* 码不认识（哈希表里没这个码 / 树找不到）→ 提示条 + 落观众态。
       不是「错误」：不认识的码不报「错误」，引导用户手动找到自己的树。
       ⚠️ 哈希表完全没载入（CLAIM_MAP 为空）时也走这里 —— 那是「还没接上」，
          不是「码是假的」，所以不给「没对上作品」的错。 */
    if(!w){
      /* 哈希表里没这个码：提示条 + 落观众态，最差也要能逛展 */
      showCodeBanner(code);
      applyPendingCode();
      renderEntry(ENTRY_STATE.VISITOR);
      return ENTRY_STATE.VISITOR;
    }
    hideCodeBanner();
    /* ⚠️ 先 renderEntry 再 flyAndOpen：详情页的认领框按 entryState 决定
       要不要渲染输入框（观众态不给）。顺序反了会按旧状态渲染。 */
    renderEntry(ENTRY_STATE.SEED,{work:w});
    flyAndOpen(w.id,w);
    applyPendingCode();
    return ENTRY_STATE.SEED;
  }
  /* 2) 本机有认领记录 → 已认领态（主按钮「去逛逛」） */
  const mine=claimMineWorks();
  if(mine.length){
    const w=WORKS.find(function(x){return mine.indexOf(x.id)>=0});
    if(w){renderEntry(ENTRY_STATE.MINE,{work:w});return ENTRY_STATE.MINE}
    /* 本地记录对不上（树被删了）：回落成观众态 */
  }
  /* 3) 都没有 → 无作品（观众态）：展厅全貌，无认领入口 */
  renderEntry(ENTRY_STATE.VISITOR);
  return ENTRY_STATE.VISITOR;
}
/* 认领成功后：入口条换成「去逛逛」 */
function entryAfterClaim(w){
  renderEntry(ENTRY_STATE.MINE,{work:w});
}
$('topBar').addEventListener('click',function(){
  /* 顶部条点了就聚焦到最近的种子详情，让用户输码 */
  const w=WORKS.find(function(x){return x.isCloud&&x.tree});
  if(w)flyAndOpen(w.id,w);
  else toast('点任意一颗种子，输入邀请函上的 12 位暗号');
});
/* 页面加载完成后调用一次：等加载遮罩退场、展厅全景已经出来再处理，
   这样镜头飞行和提示条用户都看得见；WORKS 还没建好时不抢跑（否则 openSheet 找不到树）。
   现在不管带不带 code 都要跑：观众态也要渲染入口条。 */
function bootCodeParam(){
  let tries=0;
  (function wait(){
    if(appStarted&&$('loading').className==='off'){setTimeout(decideEntry,900);return}
    if(++tries>300){decideEntry();return}   /* 60 秒还没起来：不再等，按现状提示 */
    setTimeout(wait,200);
  })();
}
bootCodeParam();
/* 「我的」按钮：认领过才显示。延后 1.5s，别跟首屏抢资源。 */
setTimeout(function(){try{myBoot()}catch(e){console.error('myBoot',e)}},1500);
$('myClose').addEventListener('click',function(){const m=$('myModal');if(m)m.hidden=true});
$('myModal').addEventListener('click',function(e){if(e.target===$('myModal'))$('myModal').hidden=true});

