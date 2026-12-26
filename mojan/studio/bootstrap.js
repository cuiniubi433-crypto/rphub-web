/* Account-scoped, local-only storage. Connection settings persist in this browser, isolated by Lighthouse account. */
(()=>{
 'use strict';
 // Phone browsers often run an old engine. These are the newer built-ins the studio relies on.
 if(!AbortSignal.timeout)AbortSignal.timeout=ms=>{const c=new AbortController();setTimeout(()=>c.abort(new DOMException('signal timed out','TimeoutError')),ms);return c.signal;};
 if(!Object.hasOwn)Object.hasOwn=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
 for(const type of [Array,String])if(!type.prototype.at)Object.defineProperty(type.prototype,'at',{configurable:true,writable:true,value(n){n=Math.trunc(n)||0;if(n<0)n+=this.length;return n<0||n>=this.length?undefined:this[n];}});
 if(window.crypto&&!crypto.randomUUID)crypto.randomUUID=()=>{const b=crypto.getRandomValues(new Uint8Array(16));b[6]=b[6]&15|64;b[8]=b[8]&63|128;const h=[...b].map(x=>x.toString(16).padStart(2,'0')).join('');return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);};
 if(!window.structuredClone)window.structuredClone=v=>JSON.parse(JSON.stringify(v));
 const here=new URL('./',document.currentScript.src),base=here.pathname.replace(/\/studio\/$/,'');
 window.STUDIO_BASE=base;window.BASE_PATH=base;
 let ready=false;
 // index.html paints this notice from its first frame, so the unfinished workbench never shows.
 const notice=document.querySelector('#studio-load-status')||Object.assign(document.createElement('div'),{id:'studio-load-status',textContent:'正在准备墨匠…'});notice.setAttribute('role','status');if(!notice.isConnected)document.body.append(notice);
 const say=text=>{const sub=notice.querySelector('.mj-load-sub');if(sub)sub.textContent=text;else notice.textContent=text;};
 const request=async url=>{const r=await fetch(url,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(25000)});if(!r.ok)throw Error('连接暂不可用，请稍后重试');return r.json();};
 // The source context is about 2 MB on first open: show how far it has got, and give up only when it stops moving.
 const STALL=30000;
 async function download(url){
  const controller=new AbortController();let stall=setTimeout(()=>controller.abort(),STALL);
  try{
   const r=await fetch(url,{credentials:'same-origin',cache:'no-store',signal:controller.signal});if(!r.ok)throw Error('连接暂不可用，请稍后重试');
   if(!r.body)return await r.json();
   const reader=r.body.getReader(),parts=[];let size=0;
   for(;;){const {done,value}=await reader.read();if(done)break;parts.push(value);size+=value.length;clearTimeout(stall);stall=setTimeout(()=>controller.abort(),STALL);say('首次打开要下载创作资料，之后会留在本机 · 已下载 '+(size/1048576).toFixed(1)+' MB');}
   return await new Response(new Blob(parts)).json();
  }catch(error){throw controller.signal.aborted?Error('网络太慢，创作资料没能下载完，请稍后重试'):error;}
  finally{clearTimeout(stall);}
 }
 const identity=p=>p?.loggedIn&&/^(?:account|member)-[1-9][0-9]*$/.test(p.key)?p.key:'guest';
 // index.html preloads the tools (content-hashed, so they stay cached) while the data below is still arriving;
 // they download side by side and still run in order.
 const scriptURL=name=>document.querySelector('link[rel=studio-module][as=script][href*="'+name+'"]')?.href||new URL(name,here).href;
 async function loadBundle(names,files){for(const name of names){if(files[name]===undefined){await loadFiles([name]);continue;}const s=document.createElement('script');s.textContent=name==='studio.js'?files[name].replaceAll(' · 万象灯塔',''):files[name];document.body.append(s);}}
 const loadScripts=names=>window.__MOJAN_FILES?loadBundle(names,window.__MOJAN_FILES):loadFiles(names);
 const loadFiles=names=>Promise.all(names.map(name=>new Promise((resolve,reject)=>{const el=document.createElement('script');el.src=scriptURL(name);el.async=false;el.onload=resolve;el.onerror=()=>reject(Error('创作工具加载失败，请刷新重试'));document.body.append(el);})));
 // 墨匠 access: binding a Lighthouse account to a QQ number by posting a code in the group.
 const post=(path,body)=>fetch(base+'/api/forum/'+path,{method:'POST',credentials:'same-origin',cache:'no-store',...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
 const el=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
 const btn=(text,fn)=>{const b=el('button',text);b.type='button';b.style.margin='6px 6px 0 0';b.onclick=fn;return b;};
 function bindPanel(host,first){
  const box=el('div');box.style.cssText='max-width:460px;margin:12px auto;line-height:1.8;text-align:left';host.replaceChildren(box);let timer=0,stopped=false;
  const paint=a=>{
   clearTimeout(timer);box.replaceChildren();const group='「'+((a.groups||[]).join('、'))+'」';
   if(a.left){box.append(el('p','你绑定的 QQ（'+(a.qq||'')+'）已经不在 QQ 群'+group+'里。重新进群后会自动恢复，不用再绑定。'),btn('重新检查',()=>refresh()));timer=setTimeout(refresh,15000);return;}
   if(a.code&&a.code.error){box.append(el('p',a.code.error),btn('换一个绑定码',getCode));return;}
   if(a.code){const c=el('p',a.code.code);c.style.cssText='font:700 24px/1.4 monospace;letter-spacing:2px;margin:6px 0;user-select:all';box.append(el('p','1. 打开 QQ 群'+group+'。'),el('p','2. 在群里发下面这串字（包括 MJ-，只发这一行）：'),c,btn('复制',()=>navigator.clipboard?.writeText(a.code.code).catch(()=>{})),el('p','3. 发完回到这里，几秒后会自动继续。这个码 15 分钟内有效。'));timer=setTimeout(refresh,4000);return;}
   box.append(el('p','墨匠只对 QQ 群'+group+'的成员开放。把你的灯塔账号绑定到 QQ，一次就好，已做的工程不会丢。'),btn('获取绑定码',getCode));
  };
  async function refresh(){if(stopped)return;try{const a=await request(base+'/api/forum/studio-access');window.__STUDIO_ACCESS=a;if(a.bound&&!a.left||a.exempt){stopped=true;location.reload();return;}paint(a);}catch{timer=setTimeout(refresh,8000);}}
  async function getCode(){try{const r=await post('studio-bind-code');const out=await r.json().catch(()=>({}));if(!r.ok)throw Error(out.error||'没有成功，请稍后重试');await refresh();}catch(error){box.append(el('p',error.message));}}
  paint(first);return ()=>{stopped=true;clearTimeout(timer);};
 }
 window.__studioBind=()=>{const a=window.__STUDIO_ACCESS;if(!a)return;const shade=el('div');shade.style.cssText='position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:14px';const card=el('div');card.style.cssText='background:#fff;color:#222;border-radius:12px;padding:16px;width:min(480px,100%);max-height:90vh;overflow:auto';const body=el('div');let stop=()=>{};card.append(body,btn('关闭',()=>{stop();shade.remove();}));shade.append(card);document.body.append(shade);stop=bindPanel(body,a);};
 function approveLink(code){notice.replaceChildren(el('p','有一台设备想用你的灯塔账号打开墨匠 App。是你本人在操作才允许。'),btn('允许',async()=>{try{const r=await post('app-link-approve',{code});const out=await r.json().catch(()=>({}));if(!r.ok)throw Error(out.error||'没有成功');notice.replaceChildren(el('p','已允许，回到 App 就能继续了。'));}catch(error){notice.append(el('p',error.message));}}));}
 // The packaged apps ship without the studio's code: it comes from the site after the owner of the device signs in.
 const SITE='https://wxdt.duckdns.org',TOKEN='mojan.app.token',WEEK=7*864e5;
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 const appApi=async(path,body)=>{const r=await fetch(SITE+'/api/forum/'+path,{method:'POST',credentials:'omit',cache:'no-store',headers:{'Content-Type':'text/plain'},body:JSON.stringify(body),signal:AbortSignal.timeout(90000)});return {status:r.status,out:await r.json().catch(()=>({}))};};
 const external=url=>{if(window.mojanAndroid)location.href=url;else window.open(url,'_blank');};
 function shellStore(mode,value){return new Promise(resolve=>{let q;try{q=indexedDB.open('mojan-shell',1);}catch{resolve(null);return;}q.onupgradeneeded=()=>q.result.createObjectStore('b');q.onerror=()=>resolve(null);q.onsuccess=()=>{try{const tx=q.result.transaction('b',mode==='get'?'readonly':'readwrite'),s=tx.objectStore('b'),r=mode==='get'?s.get('bundle'):mode==='put'?s.put(value,'bundle'):s.delete('bundle');r.onsuccess=()=>resolve(r.result||null);r.onerror=()=>resolve(null);}catch{resolve(null);}};});}
 function waitFor(message,extra){return new Promise(resolve=>{notice.replaceChildren(el('p',message));if(extra)notice.append(extra);notice.append(btn('重试',resolve));});}
 async function appLink(){for(;;){let start;try{start=await appApi('app-link',{});}catch{await waitFor('连不上灯塔，请检查网络。');continue;}const {code,device}=start.out;if(!code){await waitFor(start.out.error||'暂时无法登录，请稍后重试。');continue;}const url=SITE+'/studio/?applink='+code;notice.replaceChildren(el('p','墨匠 App 需要用灯塔账号登录。点下面的按钮，在浏览器里登录灯塔后点「允许」。'),btn('打开灯塔授权',()=>external(url)));for(;;){await sleep(3000);let out;try{({out}=await appApi('app-link',{device}));}catch{continue;}if(out.token){try{localStorage.setItem(TOKEN,out.token);}catch{}return out.token;}if(out.expired)break;}}}
 async function appGate(){
  let cached=await shellStore('get');
  for(;;){
   let token='';try{token=localStorage.getItem(TOKEN)||'';}catch{}
   if(!token)token=await appLink();
   say('正在取得墨匠…');let res=null;try{res=await appApi('app-bundle',{token,have:cached?.version});}catch{}
   if(res?.status===401){try{localStorage.removeItem(TOKEN);}catch{}continue;}
   if(res?.status===403){await shellStore('del');cached=null;await waitFor(res.out.error||'这个账号还不能使用墨匠。',btn('去灯塔绑定 QQ',()=>external(SITE+'/studio/')));continue;}
   if(res?.status===200&&res.out.unchanged&&cached){cached={...cached,at:Date.now()};await shellStore('put',cached);return cached.files;}
   if(res?.status===200&&res.out.files){cached={version:res.out.version,files:res.out.files,at:Date.now()};await shellStore('put',cached);return cached.files;}
   if(cached&&Date.now()-cached.at<WEEK)return cached.files;
   await waitFor(res?.out?.error||'连不上灯塔。墨匠需要定期联网确认账号，请检查网络后重试。');
  }
 }
 async function boot(){
  // If identity cannot be established, never open another account's local drafts.
  const [profile,status]=await Promise.all([request(base+'/api/forum/profile'),request(base+'/api/studio/source/status')]);window.__STUDIO_PROFILE=profile;
  if(identity(profile)==='guest'){notice.textContent='工作台向灯塔所有注册用户开放，请先注册或登录灯塔。';const a=document.createElement('a');a.href=base+'/#me';a.textContent='注册 / 登录灯塔';notice.append(a);return;}
  const applink=new URLSearchParams(location.search).get('applink');if(applink&&!window.MOJAN_PACKAGED){approveLink(applink);return;}
  const access=window.MOJAN_PACKAGED?null:await request(base+'/api/forum/studio-access').catch(()=>null);window.__STUDIO_ACCESS=access;if(access&&access.allowed===false){bindPanel(notice,access);return;}
  window.Zaojing=window.Zaojing||{};window.Zaojing.access={ready:Promise.resolve(),unlocked:true};
  const scope=identity(profile),prefix='lighthouse-studio:'+scope+':',get=Storage.prototype.getItem,set=Storage.prototype.setItem,remove=Storage.prototype.removeItem;
  let credentialsLocked=false;
   let verifyPromise=null;
   const lockIdentity=()=>{credentialsLocked=true;window.Zaojing.agentRevision?.invalidate();window.Zaojing?.integrationHost?.stopProjectTasks?.().catch(()=>{});document.dispatchEvent(new Event('studio-identity-locked'));notice.textContent='账号已切换，请刷新以打开对应的本机工程。';document.body.append(notice);};
   window.Zaojing.studioIdentity={isValid:()=>!credentialsLocked,verify:async()=>{
    if(credentialsLocked)throw Error('账号已切换，请刷新工作台');
    if(!verifyPromise)verifyPromise=request(base+'/api/forum/profile').then(now=>{if(identity(now)!==scope){lockIdentity();throw Error('账号已切换，请刷新工作台');}return true;}).finally(()=>{verifyPromise=null;});
    return verifyPromise;
   }};
  const scoped=k=>String(k).startsWith('zaojingtai.'),credential=k=>['zaojingtai.settings','zaojingtai.image-settings','mojan.fullAccess'].includes(String(k));
  Storage.prototype.getItem=function(k){if(credentialsLocked&&credential(k))return null;const v=get.call(this,scoped(k)?prefix+k:k);if(v===null&&k==='zaojingtai.agent-theme')return get.call(this,'lighthouse:theme');return v;};
  Storage.prototype.setItem=function(k,v){if(credentialsLocked&&credential(k))throw Error('账号已切换，请刷新后保存设置');if(k==='zaojingtai.agent-theme'&&(v==='dark'||v==='light'))try{set.call(this,'lighthouse:theme',v);}catch{}return set.call(this,scoped(k)?prefix+k:k,v);};
  Storage.prototype.removeItem=function(k){if(credentialsLocked&&credential(k))return;return remove.call(this,scoped(k)?prefix+k:k);};
  const open=indexedDB.open.bind(indexedDB),del=indexedDB.deleteDatabase.bind(indexedDB),dbName=name=>String(name).startsWith('zaojingtai-')?'lh-studio-'+scope+'-'+name:name;
  indexedDB.open=(name,...args)=>open(dbName(name),...args);indexedDB.deleteDatabase=name=>del(dbName(name));
  const revision=status.selected?.id;
  if(!/^(?:[a-f0-9]{40}|baseline-[a-f0-9]{16})$/.test(revision||''))throw Error('源码版本尚未就绪，请稍后刷新');
  // Public technical evidence may be cached across accounts; no project or Key is cached here.
  const url=base+'/api/studio/source/context?revision='+encodeURIComponent(revision);let context,cache;
  try{cache=await caches.open('lighthouse-studio-source-v1');const hit=await cache.match(url);if(hit)context=await hit.json();}catch{}
  if(!context){context=await download(url);if(context.source?.id!==revision||!Array.isArray(context.evidence))throw Error('源码缓存不完整');try{await cache?.put(url,new Response(JSON.stringify(context),{headers:{'Content-Type':'application/json'}}));}catch{}}
  window.__STUDIO_SOURCE_CONTEXT=context;window.__STUDIO_SOURCE_STATUS=status;
  if(window.MOJAN_SHELL)window.__MOJAN_FILES=await appGate();
  say('正在启动创作工具…');await loadScripts(['../designs/before-redesign/vendor-markdown-it.min.js','agent-markdown.js','agent-core.js','entry-browser.js','entry-progress.js','worldbook-review.js','artifact-review.js','agent-runtime.js','direct-preview.js','project-agent.js','agent-toolkit.js','workbench-0.js','workbench-1.js','workbench-2.js','studio.js','agent-ui.js']);
  // Original workbench modules register initialization after they have all loaded.
  document.dispatchEvent(new Event('DOMContentLoaded'));ready=true;if(document.getElementById('lh-agent'))notice.remove();else setTimeout(()=>notice.remove(),2500);
  window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
  let checking=false,switched=false;
  async function checkIdentity(){if(checking||switched||document.hidden)return;checking=true;try{const now=await request(base+'/api/forum/profile');if(identity(now)!==scope||!now.loggedIn){switched=true;lockIdentity();window.Zaojing?.integrationHost?.stopProjectTasks?.().catch(()=>{});window.LighthouseAudit?.syncIdentity('changed');document.querySelectorAll('dialog[open]').forEach(d=>d.close());notice.textContent='账号已切换，请刷新以打开对应的本机工程。';document.body.append(notice);const b=document.createElement('button');b.textContent='刷新墨匠';b.onclick=()=>location.reload();notice.append(b);}}catch{}finally{checking=false;}}
  setInterval(checkIdentity,30000);addEventListener('focus',checkIdentity);
 }
 boot().catch(error=>{notice.textContent=error.message+'。卡片仍保存在本机，不会被清除。';const button=document.createElement('button');button.textContent='重新加载';button.onclick=()=>location.reload();notice.append(button);});
})();

