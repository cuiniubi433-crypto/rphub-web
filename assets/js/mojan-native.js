/* 完整墨匠聊天副驾的原生宿主。
 * 原模块在 Shadow DOM 内运行，不使用 iframe 装载副驾，不改原工程引擎。
 * 文档/窗口/存储只做实例级路由，不覆盖主站 document、fetch 或 Storage.prototype。
 * 预览的隔离 iframe 仍由原引擎创建（它只是预览，不是副驾载体）。
 */
(function () {
    'use strict';
    // currentScript 在动态注入/测试环境里可能是 null，退回按本站路径推算。
    const SELF_SRC = (document.currentScript && document.currentScript.src)
        || new URL('assets/js/mojan-native.js', location.href).href;
    const BASE = new URL('../../mojan/studio/', SELF_SRC);
    const MODULES = ['../designs/before-redesign/vendor-markdown-it.min.js','agent-markdown.js',
        'agent-core.js','entry-browser.js','entry-progress.js','worldbook-review.js','artifact-review.js',
        'agent-runtime.js','direct-preview.js','project-agent.js','agent-toolkit.js',
        'workbench-0.js','workbench-1.js','workbench-2.js','studio.js','agent-ui.js'];
    const copy = value => JSON.parse(JSON.stringify(value));
    let instance = null;
    let pending = null;

    const textFile = async name => {
        const r = await fetch(new URL(name, BASE));
        if (!r.ok) throw Error('墨匠资源读取失败：' + name + '（' + r.status + '）');
        return r.text();
    };
    const scopeStorage = (store, prefix) => ({
        getItem: key => store.getItem(prefix + key),
        setItem: (key, value) => store.setItem(prefix + key, String(value)),
        removeItem: key => store.removeItem(prefix + key),
        clear() { const keys=[]; for(let n=0;n<store.length;n++){const k=store.key(n);if(k?.startsWith(prefix))keys.push(k);}keys.forEach(k=>store.removeItem(k)); },
        key: n => {const keys=[];for(let i=0;i<store.length;i++){const k=store.key(i);if(k?.startsWith(prefix))keys.push(k.slice(prefix.length));}return keys[n] ?? null;},
        get length(){let count=0;for(let i=0;i<store.length;i++)if(store.key(i)?.startsWith(prefix))count++;return count;}
    });
    const scopedCss = css => css.replace(/:root\b/g, ':host')
        .replace(/(?<![-\w])html(?=[\s.#:[,>+{])/g, '.mc-document')
        .replace(/(?<![-\w])body(?=[\s.#:[,>+{])/g, '.mc-body')
        // 原版以独立 WebView 为视口；这里以聊天面板为视口，保留原断点和尺寸。
        .replace(/([\d.]+)(?:d|s|l)?v(h|w)\b/g, (_, n, axis) => `calc(var(--mc-${axis === 'h' ? 'height' : 'width'}) * ${Number(n) / 100})`)
        .replace(/@media\s*(\((?:min|max)-width:[^{}]+)/g, '@container mojan $1');

    async function mount(options) {
        const realWindow = window, realDocument = document;
        const controller = new AbortController();
        const host = realDocument.createElement('section');
        host.id = 'rphub-mojan-native';
        host.style.cssText = 'position:relative;width:100%;height:100%;min-height:0;display:block;overflow:hidden;contain:layout paint;container:mojan / size;';
        host.setAttribute('aria-label','墨匠副驾 · 当前对话');
        const shadow = host.attachShadow({ mode: 'open' });
        const header=realDocument.createElement('header');
        header.innerHTML='<strong>墨匠副驾</strong><span data-mc-status role="status">正在准备完整引擎…</span><button type="button" data-mc-sync>当前角色工程</button><button type="button" data-mc-apply>应用到当前对话</button><button type="button" data-mc-close aria-label="关闭墨匠副驾">收起 ×</button>';
        header.className='mc-host-header';
        const docRoot=realDocument.createElement('div');docRoot.className='mc-document';
        const head=realDocument.createElement('div');head.className='mc-head';
        const body=realDocument.createElement('div');body.className='mc-body';
        docRoot.append(head,body);
        docRoot.dataset.panelVisible='true';
        const style=realDocument.createElement('style');
        style.textContent=':host{font:14px/1.5 system-ui,sans-serif;color:#252422;background:#f3ede1;display:block}.mc-host-header{height:52px;box-sizing:border-box;display:flex;align-items:center;gap:8px;padding:7px 12px;background:rgba(248,244,235,.96);border-bottom:1px solid #d6cabb;position:absolute;inset:0 0 auto;z-index:20000}.mc-host-header span{flex:1;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.mc-host-header button{min-height:38px;border:1px solid #cabcaa;background:#fff8ef;border-radius:9px;padding:5px 10px;cursor:pointer}.mc-document{position:absolute;inset:52px 0 0;overflow:auto}.mc-body{position:relative;min-height:100%;margin:0}#lh-agent{position:fixed!important;top:52px!important;bottom:0!important;height:calc(100dvh - 52px)!important}.mc-body>style{display:none}@media(max-width:600px){.mc-host-header{height:88px;flex-wrap:wrap;align-content:center;gap:4px}.mc-host-header strong{font-size:13px}.mc-host-header span{flex-basis:65%;font-size:10px}.mc-host-header button{font-size:11px;min-height:34px}.mc-document{top:88px}#lh-agent{top:88px!important;height:calc(100dvh - 88px)!important}}';
        const embedStyle=realDocument.createElement('style');
        embedStyle.textContent=`
:host{--mc-height:600px;--mc-width:400px;--mc-bar:42px;isolation:isolate}
.mc-host-header{height:var(--mc-bar);gap:5px;padding:4px 8px;z-index:100}
.mc-host-header strong{font-size:12px;white-space:nowrap}.mc-host-header button{min-height:30px;padding:3px 7px;font-size:11px}.mc-host-header span{flex:1;min-width:0;flex-basis:auto;font-size:10px}
.mc-document{inset:var(--mc-bar) 0 0;overflow:hidden;contain:layout paint}.mc-body{height:100%;min-height:0;overflow:hidden;position:relative}
#lh-agent{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;min-height:0!important}
#lh-agent .ag-drawer,#lh-agent.ag-canvas-open .ag-canvas{position:absolute!important;max-height:100%;width:100%!important;inset:0!important}
/* 原工作台会把工程工具插到 document 第一个 header；宿主栏不属于原文档。 */
.mc-host-header{overflow:hidden}.mc-host-header [data-mc-status]{pointer-events:none}
#lh-agent .ag-popover-panel{max-height:min(420px,calc(var(--mc-height) - 160px));max-width:calc(var(--mc-width) - 28px)}
.mc-body dialog{max-width:calc(var(--mc-width) - 24px);max-height:calc(var(--mc-height) - 64px)}
@container mojan (max-width:600px){.mc-host-header{height:var(--mc-bar);flex-wrap:wrap;align-content:center}.mc-host-header strong{font-size:12px}.mc-host-header span{flex-basis:60%}.mc-document{top:var(--mc-bar)}}
`;
        shadow.append(style,header,docRoot,embedStyle);
        (options.getMountTarget?.()||realDocument.body).append(host);
        const status=header.querySelector('[data-mc-status]');
        let currentOptions=options, linkedProject='', expectedCard='', engineCard='', applying=false, ready=false, destroyed=false, syncEpoch=0;
        const measure=()=>{const r=host.getBoundingClientRect(),width=r.width||realWindow.innerWidth;host.style.setProperty('--mc-width',width+'px');host.style.setProperty('--mc-height',(r.height||realWindow.innerHeight)+'px');host.style.setProperty('--mc-bar',width<=600?'76px':'42px');};
        const resizeObserver=typeof realWindow.ResizeObserver==='function'?new realWindow.ResizeObserver(measure):null;
        resizeObserver?.observe(host);measure();
        let updateChain=Promise.resolve();
        const errors=[];
        let styleObserver;
        const eventBus = new EventTarget();
        const timers=new Set(),intervals=new Set(),rafs=new Set();
        const bindings=[];
        const domReady=[];
        const locationProxy={href:new URL('index.html#workspace',BASE).href,hash:'#workspace',origin:BASE.origin,pathname:new URL('index.html',BASE).pathname,
            search:'',protocol:BASE.protocol,hostname:BASE.hostname,host:BASE.host,
            toString(){return this.href;},reload(){status.textContent='请返回聊天后重新打开副驾';},assign(url){realWindow.open(new URL(url,BASE).href,'_blank','noopener');},replace(url){this.assign(url);}};
        const local=scopeStorage(realWindow.localStorage,'rphub-mojan-native:');
        const session=scopeStorage(realWindow.sessionStorage,'rphub-mojan-native:');
        const scopedDb={open:(name,...args)=>realWindow.indexedDB.open('rphub-copilot-'+name,...args),deleteDatabase:name=>realWindow.indexedDB.deleteDatabase('rphub-copilot-'+name),cmp:realWindow.indexedDB.cmp?.bind(realWindow.indexedDB)};
        let proxyWindow;
        const rectOf = node => node.getBoundingClientRect();
        const documentProxy=new Proxy(realDocument,{
            get(target,key){
                if(key==='head')return head;if(key==='body'||key==='documentElement')return key==='body'?body:docRoot;
                if(key==='defaultView')return proxyWindow;if(key==='readyState')return ready?'complete':'loading';
                if(key==='location')return locationProxy;if(key==='currentScript')return {src:new URL('bootstrap.js',BASE).href};
                if(key==='referrer')return realWindow.location.href;
                if(key==='querySelector')return selector=>shadow.querySelector(selector);
                if(key==='querySelectorAll')return selector=>shadow.querySelectorAll(selector);
                if(key==='getElementById')return id=>{
                    // ShadowRoot 的 getElementById 不是所有引擎都有，退回属性选择器
                    if(shadow.getElementById)return shadow.getElementById(id);
                    let found=null;for(const el of shadow.querySelectorAll('[id]')){if(el.id===id){found=el;break;}}return found;
                };
                if(key==='getElementsByTagName')return tag=>shadow.querySelectorAll(tag);
                if(key==='activeElement')return shadow.activeElement||body;
                if(key==='elementFromPoint')return (x,y)=>shadow.elementFromPoint?.(x,y)||shadow.activeElement||body;
                if(key==='addEventListener')return (type,fn,opts)=>{if(type==='DOMContentLoaded'){domReady.push(fn);return;}shadow.addEventListener(type,fn,opts);};
                if(key==='removeEventListener')return (type,fn,opts)=>shadow.removeEventListener(type,fn,opts);
                if(key==='dispatchEvent')return event=>shadow.dispatchEvent(event);
                const v=Reflect.get(target,key,target);return typeof v==='function'?v.bind(target):v;
            }
        });
        const scope={window:null,self:null,globalThis:null,document:documentProxy,location:locationProxy,
            localStorage:local,sessionStorage:session,indexedDB:scopedDb,
            Zaojing:{},__STUDIO_PROFILE:{key:'member-10001',loggedIn:true,name:'当前对话'},
            STUDIO_BASE:BASE.pathname.replace(/\/studio\/$/,''),BASE_PATH:BASE.pathname.replace(/\/studio\/$/,''),
            MOJAN_PACKAGED:false,MOJAN_WEB_STANDALONE:true,
            navigator:realWindow.navigator,DOMPurify:realWindow.DOMPurify,
            console:realWindow.console,
            history:{replaceState(_s,_t,url){if(url){locationProxy.hash=new URL(url,locationProxy.href).hash;}},pushState(_s,_t,url){this.replaceState(_s,_t,url);}},
            get innerWidth(){return host.clientWidth||realWindow.innerWidth;},get innerHeight(){return docRoot.clientHeight||host.clientHeight||realWindow.innerHeight;},
            get visualViewport(){return {width:docRoot.clientWidth||host.clientWidth||realWindow.innerWidth,height:docRoot.clientHeight||host.clientHeight||realWindow.innerHeight,offsetTop:0,offsetLeft:0,scale:1,addEventListener:realWindow.visualViewport?.addEventListener.bind(realWindow.visualViewport)||(()=>{}),removeEventListener:realWindow.visualViewport?.removeEventListener.bind(realWindow.visualViewport)||(()=>{})};},
            get scrollY(){return docRoot.scrollTop;},get scrollX(){return docRoot.scrollLeft;},
            scrollTo(arg,y){docRoot.scrollTo?.(typeof arg==='object'?arg:{left:arg||0,top:y||0});},scrollBy(arg,y){docRoot.scrollBy?.(typeof arg==='object'?arg:{left:arg||0,top:y||0});},
            getComputedStyle:realWindow.getComputedStyle.bind(realWindow),
            setTimeout(fn,ms,...args){const id=realWindow.setTimeout(()=>{timers.delete(id);fn(...args);},ms);timers.add(id);return id;},
            clearTimeout(id){timers.delete(id);realWindow.clearTimeout(id);},
            setInterval(fn,ms,...args){const id=realWindow.setInterval(fn,ms,...args);intervals.add(id);return id;},
            clearInterval(id){intervals.delete(id);realWindow.clearInterval(id);},
            requestAnimationFrame(fn){const id=realWindow.requestAnimationFrame(t=>{rafs.delete(id);fn(t);});rafs.add(id);return id;},
            cancelAnimationFrame(id){rafs.delete(id);realWindow.cancelAnimationFrame(id);},
            addEventListener(type,fn,opts){if(['message','pageshow','pagehide'].includes(type)){eventBus.addEventListener(type,fn,opts);}else {realWindow.addEventListener(type,fn,opts);bindings.push([type,fn,opts]);}},
            removeEventListener(type,fn,opts){eventBus.removeEventListener(type,fn,opts);realWindow.removeEventListener(type,fn,opts);},
            dispatchEvent:event=>eventBus.dispatchEvent(event),
            fetch:async(input,init)=>{
                const url=new URL(typeof input==='string'?input:(input?.url||String(input)),locationProxy.href);
                // 站点原生版继承 APK 的本地证据；不触碰宿主主请求 fetch。
                if(url.origin===BASE.origin&&url.pathname.includes('/api/')){
                    let value;
                    if(url.pathname.endsWith('/api/forum/profile'))value=scope.__STUDIO_PROFILE;
                    else if(url.pathname.endsWith('/api/studio/source/status')||url.pathname.endsWith('/api/studio/source/check'))value=scope.__STUDIO_SOURCE_STATUS;
                    else if(url.pathname.endsWith('/api/studio/source/context'))value=scope.__STUDIO_SOURCE_CONTEXT;
                    else return new Response(JSON.stringify({error:'此功能需要原服务端连接；本地工程与副驾仍可使用。'}),{status:404,headers:{'Content-Type':'application/json'}});
                    return new Response(JSON.stringify(value),{status:200,headers:{'Content-Type':'application/json'}});
                }
                return realWindow.fetch(url.href,init);
            }
        };
        proxyWindow=new Proxy(scope,{
            has:()=>true,
            get(t,k){if(k===Symbol.unscopables)return undefined;if(k in t)return Reflect.get(t,k,t);
                if(['window','self','globalThis','parent','top'].includes(k))return proxyWindow;
                if(['module','exports','require'].includes(k))return undefined;
                const v=realWindow[k];return typeof v==='function'&& !/^[A-Z]/.test(String(k))?v.bind(realWindow):v;},
            set(t,k,v){t[k]=v;return true;}
        });
        scope.window=scope.self=scope.globalThis=proxyWindow;
        scope.Zaojing.studioIdentity={isValid:()=>true,verify:async()=>true};
        scope.Zaojing.access={ready:Promise.resolve(),unlocked:true};
        scope.Zaojing.clientError=(tag,e)=>{errors.push({tag,message:String(e?.message||e)});};

        const info = async() => {
            const packed=JSON.parse(await textFile('source-baseline.json'));
            const bytes=Uint8Array.from(realWindow.atob(packed.data),c=>c.charCodeAt(0));
            const raw=await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
            const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw));
            const id='baseline-'+[...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,'0')).join('').slice(0,16);
            scope.__STUDIO_SOURCE_CONTEXT={source:{id,name:'MyRP',origin:'baseline',runtimeUrl:null,license:'CC BY-NC 4.0',upstream:''},evidence:JSON.parse(raw)};
            scope.__STUDIO_SOURCE_STATUS={selected:scope.__STUDIO_SOURCE_CONTEXT.source,network:'cached',updateAvailable:false,portable:true,running:false};
        };
        const execute=(source,name)=>{
            const run=new Function('scope','with(scope){return (function(){\n'+source+'\n}).call(window);}\n//# sourceURL=mojan-native/'+name);
            return run(proxyWindow);
        };
        const show=()=>{if(destroyed)return;const target=currentOptions.getMountTarget?.();if(target&&host.parentNode!==target)target.append(host);host.hidden=false;host.style.display='block';docRoot.dataset.panelVisible='true';measure();shadow.dispatchEvent(new realWindow.CustomEvent('mojan-panel-visibility',{detail:{visible:true}}));status.textContent=linkedProject?'已绑定当前对话':'正在准备完整引擎…';};
        const hide=()=>{if(destroyed||host.hidden)return;for(const dialog of shadow.querySelectorAll('dialog[open]')){try{dialog.close?.();}catch{}dialog.removeAttribute('open');}host.hidden=true;host.style.display='none';docRoot.dataset.panelVisible='false';shadow.dispatchEvent(new realWindow.CustomEvent('mojan-panel-visibility',{detail:{visible:false}}));currentOptions.onClose?.();};
        header.querySelector('[data-mc-close]').onclick=hide;
        // 桌面按 ESC、手机按返回键都走同一条关闭路径
        const onKeyDown=event=>{if(event.key==='Escape'&&!host.hidden&&!shadow.querySelector('dialog[open]')){event.preventDefault();hide();}};
        realWindow.addEventListener('keydown',onKeyDown,true);
        bindings.push(['keydown',onKeyDown,true]);
        const getScope=()=>String(currentOptions.getScopeId?.()||'');
        const projectKey=scopeId=>'rphub:'+encodeURIComponent(scopeId);
        const syncApi = () => {
            const cfg=currentOptions.getApiConfig?.()||{};
            // 仅首次初始化借用聊天接口；原版独立设置（包括主动清空）始终保留。
            if(local.getItem('zaojingtai.settings')===null){local.setItem('zaojingtai.settings',JSON.stringify({base:cfg.apiUrl||'',key:cfg.apiKey||'',model:cfg.model||''}));}
        };
        const apply = async(force=false)=>{
            const h=scope.Zaojing.integrationHost;
            if(!h||applying||h.projectId()!==linkedProject||!linkedProject)return false;
            const target=getScope();
            if(projectKey(target)!==linkedProject)throw Error('角色或分支已切换，旧工程不会应用到新角色。');
            const card=h.getCard(), json=JSON.stringify(card);
            if(json===engineCard&&!force)return false;
            applying=true;
            try {
                // 宿主必须核对 expected 和 scope，阻止异步请求写错卡/覆盖并发编辑。
                await currentOptions.applyCard(copy(card),{scopeId:target,expected:expectedCard});
                expectedCard=JSON.stringify(currentOptions.getCard?.());engineCard=json;status.textContent='已应用到当前对话 · '+new Date().toLocaleTimeString();return true;
            } finally {applying=false;}
        };
        const sync = async()=>{
            const h=scope.Zaojing.integrationHost;if(!h)throw Error('墨匠还没准备好');
            const epoch=++syncEpoch,opts=currentOptions,scopeId=getScope(),raw=copy(opts.getCard?.());
            if(!scopeId)throw Error('请先选择角色卡');if(!raw?.data)throw Error('当前角色卡为空');
            const baseline=JSON.stringify(raw),valid=()=>!destroyed&&epoch===syncEpoch&&opts===currentOptions&&scopeId===getScope()&&baseline===JSON.stringify(opts.getCard?.());
            linkedProject='';await h.stopProjectTasks();if(!valid())return false;
            await scope.Zaojing.projects.saveCurrent();if(!valid())return false;
            const id=projectKey(scopeId);let project=await scope.Zaojing.projects.get(id);if(!valid())return false;
            if(!project)project={id,name:raw.data.name||'当前角色',history:[],updatedAt:new Date().toISOString(),mode:'managed',sourceType:'json',projectDraft:{goal:'',uiMode:'variable'}};
            project.card=raw;await h.activateProject(project);if(!valid())return false;
            expectedCard=baseline;engineCard=JSON.stringify(h.getCard());linkedProject=id;
            await scope.Zaojing.projects.saveCurrent();if(!valid())return false;
            status.textContent='绑定当前角色与分支：'+(raw.data.name||'未命名');return true;
        };
        const queueApply=()=>{
            if(!ready||!linkedProject||applying)return;
            updateChain=updateChain.then(()=>apply()).catch(e=>{status.textContent='同步未完成：'+e.message;});
        };
        header.querySelector('[data-mc-sync]').onclick=()=>sync().catch(e=>status.textContent=e.message);
        header.querySelector('[data-mc-apply]').onclick=()=>apply(true).catch(e=>status.textContent=e.message);
        try {
            const html=await textFile('index.html');
            const parsed=new DOMParser().parseFromString(html,'text/html');
            for(const css of parsed.querySelectorAll('style')){const n=realDocument.createElement('style');n.textContent=scopedCss(css.textContent);head.append(n);}
            for(const link of parsed.querySelectorAll('link[rel="stylesheet"]')){
                const name=link.getAttribute('href');if(!name||/^(?:https?:|data:)/.test(name))continue;
                const n=realDocument.createElement('style');n.textContent=scopedCss(await textFile(name));head.append(n);
            }
            body.innerHTML=parsed.body.innerHTML;
            body.querySelectorAll('script,link').forEach(n=>n.remove());
            await info();syncApi();
            for(const name of MODULES){status.textContent='加载 '+name;execute(await textFile(name),name);}
            // 原模块仅在这一实例的 ready 队列运行，绝不向主页面重发 DOMContentLoaded。
            ready=true;
            for(const fn of domReady){await fn.call(documentProxy,new Event('DOMContentLoaded'));}
            const deadline=Date.now()+20000;
            while(!shadow.querySelector('#lh-agent')){if(Date.now()>deadline)throw Error('墨匠完整界面初始化超时');await new Promise(r=>realWindow.setTimeout(r,40));}
            await scope.Zaojing.projects.ready;
            const h=scope.Zaojing.integrationHost;
            // 热回写必须挂在 rp-card-changed 上：saveProjectAgent 是「先落盘 → 再 renderWorkspace()
            // → 最后派发事件」，只有事件到达时表单里才是新内容。挂在 persist 会读到改之前的快照。
            shadow.addEventListener('rp-card-changed',queueApply);
            // 原版 Diff 的部分提交只写工作区，不刷新旧表单；在宿主事件层恢复真实已保存卡。
            shadow.addEventListener('studio-agent-proposal',event=>{
                if(event.detail?.status!=='applied')return;
                const live=scope.Zaojing.integrationHost,id=live.projectId(),epoch=syncEpoch;
                updateChain=updateChain.then(async()=>{
                    const saved=await scope.Zaojing.projects.get(id);
                    if(destroyed||epoch!==syncEpoch||id!==live.projectId()||!saved?.card)return;
                    await live.activateProject(saved);
                    await apply();
                }).catch(e=>{status.textContent='同步未完成：'+e.message;});
            });
            // 原模块运行中动态追加的样式也按面板视口转换，避免弹层逃逸和断点误判。
            const adaptStyles=()=>{for(const n of shadow.querySelectorAll('style')){if(n===style||n===embedStyle)continue;const next=scopedCss(n.textContent);if(next!==n.textContent)n.textContent=next;}};
            styleObserver=new realWindow.MutationObserver(adaptStyles);
            styleObserver.observe(head,{childList:true,subtree:true});styleObserver.observe(body,{childList:true,subtree:true});adaptStyles();
            await sync();
            const api={get host(){return scope.Zaojing.integrationHost;},shadow,scope:proxyWindow,errors,show,hide,sync,apply,
                get element(){return host;},get isOpen(){return !destroyed&&!host.hidden;},get linkedProject(){return linkedProject;},
                async bind(opts){if(destroyed)throw Error('副驾实例已销毁');currentOptions=opts;show();
                    const live=scope.Zaojing.integrationHost;
                    if(!live||linkedProject!==projectKey(getScope())||(live.projectId()===linkedProject&&expectedCard!==JSON.stringify(currentOptions.getCard?.())))await sync();},
                async refresh(){const live=scope.Zaojing.integrationHost;if(!destroyed&&live?.projectId()===linkedProject&&expectedCard!==JSON.stringify(currentOptions.getCard?.()))await sync();},
                async stop(){await scope.Zaojing.integrationHost?.stopProjectTasks?.();},
                async suspend(){try{await scope.Zaojing.integrationHost?.stopProjectTasks?.();}finally{hide();}},
                async destroy(){try{await scope.Zaojing.integrationHost?.stopProjectTasks?.();}finally{cleanup();if(instance===api)instance=null;}}
            };
            return api;
        } catch(e){errors.push({tag:'boot',message:e.message});cleanup();throw e;}

        function cleanup(){if(destroyed)return;destroyed=true;++syncEpoch;linkedProject='';eventBus.dispatchEvent(new Event('pagehide'));controller.abort();resizeObserver?.disconnect();styleObserver?.disconnect();timers.forEach(id=>realWindow.clearTimeout(id));intervals.forEach(id=>realWindow.clearInterval(id));rafs.forEach(id=>realWindow.cancelAnimationFrame(id));bindings.forEach(args=>realWindow.removeEventListener(...args));host.remove();}
    }
    async function open(options){
        if(instance){await instance.bind(options);return instance;}
        if(!pending)pending=mount(options).then(i=>(instance=i)).finally(()=>pending=null);
        return pending;
    }
    window.RPHubMojanNative={open,getInstance:()=>instance,close:()=>instance?.hide(),suspend:()=>instance?.suspend(),MODULES};
})();
