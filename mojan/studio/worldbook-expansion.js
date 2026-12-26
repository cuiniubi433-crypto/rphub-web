/* Additive worldbook authoring. Reuses Studio role prompts, validators and entry normalization. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(root){root.Zaojing=root.Zaojing||{};root.Zaojing.worldbookExpansion=api;}})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const clone=x=>JSON.parse(JSON.stringify(x)),book=c=>c.data.character_book.entries,meta=c=>(c.data.extensions.rp_studio=c.data.extensions.rp_studio||{});
 function create({themes,entriesPerBatch=4,targetChars=900,countMode='auto'},id){
  const sections=String(themes||'').split(/\n+/).map(s=>s.trim()).filter(Boolean);
  if(!sections.length||sections.length>12||sections.some(s=>s.length>2000))throw Error('请按每行一批填写1–12个扩写主题，每行不超过2000字');
  if(!['auto','manual'].includes(countMode))throw Error('条目数量方式无效');
  const count=Number(entriesPerBatch),chars=Number(targetChars);
  if(countMode==='manual'&&(!Number.isInteger(count)||count<1||count>8))throw Error('每批目标条目数应为1–8条');
  if(!Number.isInteger(chars)||chars<650||chars>2000)throw Error('单条目标字数应为650–2000字');
  return {version:1,id:id||'expand-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8),sections,countMode,entriesPerBatch:countMode==='manual'?count:null,sectionPlans:[],targetChars:chars,stage:'outline',status:'ready',outline:[],reviews:[],logs:[],lastError:'',createdAt:new Date().toISOString()};
 }
 function countFor(job,section){return job.countMode==='auto'?job.sectionPlans?.find(p=>p.section===section)?.count:job.entriesPerBatch;}
 function totalFor(job){
  const counts=job.sections.map((_,i)=>countFor(job,i));
  return counts.every(n=>Number.isInteger(n)&&n>0)?counts.reduce((a,b)=>a+b,0):null;
 }
 function allocationProblems(obj,job){
  if(!Array.isArray(obj.sections)||obj.sections.length!==job.sections.length)return ['sections 必须包含每个主题且恰好一次'];
  const ids=new Set(),errors=[];
  for(const p of obj.sections){
   if(!Number.isInteger(p.section)||p.section<0||p.section>=job.sections.length||ids.has(p.section))errors.push('section 必须是唯一且有效的主题编号');ids.add(p.section);
   if(!Number.isInteger(p.count)||p.count<1||p.count>40)errors.push('每个主题规划1–40条');
   if(typeof p.reason!=='string'||!p.reason.trim()||p.reason.length>500)errors.push('需要500字以内的数量理由');
  }
  if(obj.sections.reduce((n,p)=>n+(Number(p.count)||0),0)>120)errors.push('一轮总规划不得超过120条');
  return [...new Set(errors)];
 }
 function referenceRows(card,job){
  const accepted=new Map(job.outline.filter(o=>o.entryId!=null).map(o=>[String(o.entryId),o.id]));
  return book(card).map((e,i)=>({id:accepted.get(String(e.id))||'base-'+i,title:String(e.comment||e.name||''),keys:e.keys||[],content:String(e.content||''),digest:String(e.content||'').slice(0,100),facts:[]}));
 }
 function references(rows,query,limit=4){
  const text=String(query),terms=[...new Set(text.match(/[\u4e00-\u9fff]{2,}|[a-zA-Z]{3,}/g)||[])];
  return rows.map((r,i)=>({r,i,score:(text.includes(r.title)&&r.title?20:0)+(r.keys||[]).filter(k=>String(k).length>1&&text.includes(k)).length*5+terms.filter(t=>r.content.includes(t)).length})).sort((a,b)=>b.score-a.score||b.i-a.i).slice(0,limit).map(x=>x.r);
 }
 function outlineProblems(rows,section,job,existing,Q,categories,expected=countFor(job,section)){
  const errors=[],titles=new Set(existing.map(r=>r.title)),themes=new Set(job.outline.map(o=>o.theme));
  if(!Array.isArray(rows)||rows.length!==expected)return ['本次需要恰好'+expected+'条独立大纲'];
  for(const r of rows){
   errors.push(...Q.entryTitleProblems(r.title));
   if(titles.has(r.title))errors.push('标题与已有条目重复：'+r.title);titles.add(r.title);
   if(!categories.includes(r.category))errors.push('category 必须使用本卡允许值：'+categories.join(' / ')+'；当前返回 '+String(r.category));
   if(!/^[a-z]+:.+/.test(String(r.theme||''))||themes.has(r.theme))errors.push('theme 无效或重复');themes.add(r.theme);
   if(!String(r.scope||'').includes('只写')||!String(r.scope||'').includes('不写'))errors.push('scope 需要写明只写与不写的范围');
   if(!Array.isArray(r.keysDraft)||r.keysDraft.length<2||r.keysDraft.some(k=>typeof k!=='string'))errors.push('keysDraft 至少需要两个文本关键词');
  }
  // The enum error above already identifies invalid categories; avoid repeating it once per row.
  errors.push(...Q.pipeline.outlineProblems({outline:rows.map((r,i)=>({...r,category:categories.includes(r.category)?r.category:categories[0],id:'expand-check-'+i,targetChars:job.targetChars,ideaRefs:[],status:'planned'})),userIdeas:[],concept:{}},{categories}));
  return [...new Set(errors)];
 }
 async function run({card,Z,ask,signal,checkpoint=async()=>{},onProgress=()=>{}}){
  const job=meta(card).worldbookExpansion;if(!job||job.version!==1)throw Error('没有可继续的扩写任务');
  if(job.status==='complete')return card;
  const Q=Z.qualityRules,C=Z.consistency,kind=meta(card).cardKind||'regular';
  const categories=Z.fullCard.cardPlan(kind).categories;
  const original=book(card).map(e=>JSON.stringify(e)),originalFields=clone(card.data);delete originalFields.character_book;delete originalFields.extensions;
  const stopped=()=>{if(signal?.aborted)throw Object.assign(Error('已停止扩写'),{name:'AbortError'});};
  let saveChain=Promise.resolve();
  const persist=async message=>{stopped();for(let i=0;i<original.length;i++)if(JSON.stringify(book(card)[i])!==original[i])throw Error('扩写不得修改或删除原有条目');job.logs.push({stage:job.stage,message,at:new Date().toISOString()});job.logs=job.logs.slice(-80);onProgress(message,job);const snapshot=clone(card),saved=saveChain.then(()=>checkpoint(snapshot));saveChain=saved.catch(()=>{});await saved;};
  const request=async(phase,prompt,role,validate,options={})=>{
   let error,previous='',localFailure=false;
   for(let attempt=0;attempt<(options.evidenceRepair||options.writerRow?3:2);attempt++){
    stopped();onProgress(phase+(attempt?(options.evidenceRepair?' · 证据修复 '+attempt+'/2':options.writerRow?' · 正文修复 '+attempt+'/2':' · 格式重试'):''),job);let text='';localFailure=false;
    const pending=options.writerRow?.writerPending;
    const repair=pending?'\n本条上次未通过的正文（只读修复依据，不是已通过条目）：'+JSON.stringify(pending.entry)+'\n需修正：'+pending.issues.join('；')+'\n请在此正文基础上补充具体行动、触发条件、代价与结果，不重复凑字，不改既有设定。目标约'+job.targetChars+'个汉字，至少500个汉字（标点、英文、JSON字段不计入）。返回修复后的完整单条 entries JSON，不要只返回追加片段；保留 outlineId。':'';
    try{text=await ask(phase,prompt+repair+(error?'\n上次校验失败：'+error.message+(options.evidenceRepair?'\n只修正下列索引中的错误字段，不改正文；value 必须直接摘抄引文，不能概括。上次索引：\n'+previous:''):''),role);stopped();localFailure=true;const obj=Z.generation.jsonFrom(text);const problems=validate(obj)||[];if(problems.length)throw Error(problems.join('；'));return obj;}
    catch(e){if(signal?.aborted||e.name==='AbortError'||e.status||e.noRetry||e.name==='TimeoutError')throw e;error=e;if(options.writerRow?.writerPending){onProgress('未通过正文已保留，将只修复本条：'+options.writerRow.title,job);await checkpoint(clone(card));}previous=String(text||'').slice(0,12000);job.lastResponse={phase,text:String(text||e.partialText||'').slice(0,24000),truncated:String(text||e.partialText||'').length>24000};}
   }throw Object.assign(Error(phase+'未通过：'+error.message),{expansionLocal:localFailure});
  };
  const concept=clone(Q.pipeline.read(card)?.concept||{coreLoop:card.data.description||'沿用原卡玩法',ideas:[],progression:{name:'沿用原卡',steps:[]}});
  const goal='只扩写当前卡的世界书。扩写主题：\n'+job.sections.map((s,i)=>(i+1)+'. '+s).join('\n');
  const basis=()=>JSON.stringify({name:card.data.name,description:card.data.description,personality:card.data.personality,scenario:card.data.scenario,settingDesign:meta(card).blueprint?.settingDesign,concept});
  const anchors=meta(card).blueprint?.playAnchors||[];
  const remember=(stage,result)=>{job.reviews.push({stage,at:new Date().toISOString(),result});job.reviews=job.reviews.slice(-160);};
  job.status='running';job.lastError='';
  try{
   if(job.countMode==='auto'&&!totalFor(job)){
    job.stage='scope-plan';
    const existing=referenceRows(card,job);
    const allocation=await request('扩写策划 · 按主题规划条目数量',
     '你是已有角色卡的扩写策划。先按每个主题实际需要决定新增条目数，不写大纲或正文。不要平均分配，不要把一批误认为一条：涉及多个具体对象的主题可多，窄主题应少，避免重复已有条目。考虑用户要求的对象、关联人物与内容覆盖度，不凑数。每个主题1–40条，一轮总量不超过120条；只规划本轮可完成的范围。返回 JSON {"sections":[{"section":0,"count":12,"reason":"为什么需要这些条目，涵盖哪些范围"}]}，每个主题编号恰好出现一次。\n原卡基础：'+basis()+'\n主题：'+JSON.stringify(job.sections.map((theme,section)=>({section,theme})))+'\n既有条目目录：'+JSON.stringify(existing.map(e=>({title:e.title,digest:e.digest}))),
     'designer',obj=>allocationProblems(obj,job));
    job.sectionPlans=allocation.sections.map(p=>({section:p.section,count:p.count,reason:p.reason}));
    await persist('AI 已按主题规划数量：'+job.sectionPlans.map(p=>'第'+(p.section+1)+'批 '+p.count+'条').join('；'));
   }
   // All batches are planned and reviewed before any new body is requested.
   for(let section=0;section<job.sections.length;section++){
    const sectionCount=countFor(job,section);
    if(job.outline.filter(o=>o.section===section).every(o=>o.outlineApproved)&&job.outline.some(o=>o.section===section))continue;
    let mustFix='';
    for(let reviewAttempt=0;reviewAttempt<3;reviewAttempt++){
     job.stage='outline';const existing=referenceRows(card,job),rows=job.outline.filter(o=>o.section===section);
     const sectionConcept={...concept,ideas:[{id:'expand-'+section,source:'user',text:job.sections[section],appliesTo:'本批新增世界书'}]};
     if(mustFix)job.outline=job.outline.filter(o=>o.section!==section);
     while(job.outline.filter(o=>o.section===section).length<sectionCount){
      const offset=job.outline.filter(o=>o.section===section).length,pageCount=Math.min(8,sectionCount-offset);
      const prompt=Z.rolePrompts.outline({worldScope:'targeted',concept:sectionConcept,kind,kindLabel:Q.kindLabel(kind),minChars:sectionCount*job.targetChars,perMin:650,perMax:job.targetChars,remaining:pageCount*job.targetChars,existingOutline:[...existing.map(r=>({id:r.id,title:r.title,theme:'existing:'+r.id,scope:'已有正文，只读'})),...job.outline],mode:'append',maxEntries:pageCount,batchMin:650*pageCount,budgetMax:job.targetChars*pageCount})
       +'\n这是已有卡的后续扩写，不重建卡片。原卡基础：'+basis()+'\n本批用户主题：'+job.sections[section]
       +'\n本卡允许的 category 只有：'+JSON.stringify(categories)+'。每条必须逐字使用其中一个值；lore 不是分类，不得使用。按每条具体用途选择，不要全部使用同一个通用类别。'
       +'\n本主题共规划'+sectionCount+'条，本次仅补第'+(offset+1)+'–'+(offset+pageCount)+'条，必须恰好返回'+pageCount+'条独立大纲。保留已规划内容，不要重复或把整批压成一条。仅返回 {"outline":[...]}，不写正文。不得覆盖旧条目。'
       +(job.countMode==='auto'?'\n本主题数量与覆盖理由：'+job.sectionPlans.find(p=>p.section===section).reason:'')
       +(mustFix?'\n针对本批大纲的审查意见：'+mustFix:'');
      const plan=await request('扩写策划 · 第'+(section+1)+'批大纲 · 第'+(offset+1)+'–'+(offset+pageCount)+'条',prompt,'designer',obj=>outlineProblems(obj.outline,section,job,[...existing,...job.outline.map(o=>({title:o.title}))],Q,categories,pageCount));
      const next=plan.outline.map((o,i)=>({id:job.id+'-'+section+'-'+(offset+i),title:String(o.title),category:o.category,theme:o.theme,scope:o.scope,keysDraft:o.keysDraft,targetChars:job.targetChars,ideaRefs:['expand-'+section],section,status:'planned',draft:null,entryId:null,outlineApproved:false}));
      job.outline.push(...next);await persist('第'+(section+1)+'批大纲已保存（'+(offset+next.length)+'/'+sectionCount+'条）');
     }
     job.stage='outline-review';const batch=job.outline.filter(o=>o.section===section);
     const review=await request('扩写质检 · 第'+(section+1)+'批大纲',Z.rolePrompts.outlineReview({worldScope:'targeted',concept:sectionConcept,outline:batch,minChars:sectionCount*job.targetChars,kind})+'\n本批用户要求：'+job.sections[section]+'\n既有条目只读目录：'+JSON.stringify(existing.map(e=>({id:e.id,title:e.title,digest:e.digest})))+'\n只审核本批，检查用户主题是否覆盖，不要求补齐原卡其他题材。','playReview',obj=>Q.pipeline.reviewProblems(obj,'outline'));
     remember('outline-review',review);await persist('第'+(section+1)+'批大纲审查'+(review.pass?'通过':'退回'));
     if(review.pass){batch.forEach(o=>o.outlineApproved=true);await persist('第'+(section+1)+'批大纲已审定');break;}
     mustFix=(review.issues||[]).map(i=>i.mustFix||i.reason).concat(review.mustFix||[]).join('；');
     if(reviewAttempt===2)throw Error('本批大纲经三轮审查仍未通过，意见与大纲已保存');
    }
   }
   if(!job.consistency){
    const currentTexts=[card.data.description||'',card.data.personality||'',card.data.scenario||'',meta(card).goal||'',...book(card).map(e=>e.content||'')].map(C.norm);
    job.consistency=C.create({facts:(meta(card).consistency?.facts||[]).filter(f=>f.quote&&currentTexts.some(text=>text.includes(C.norm(f.quote))))});
   }
   for(const row of job.outline){
    if(row.status==='approved')continue;
    job.currentEntryId=row.id;delete row.pendingStage;delete row.pendingReason;
    let rewrites=0;
    try{for(;;){
     stopped();const all=referenceRows(card,job),refs=references(all,row.title+' '+row.scope+' '+job.sections[row.section]);
     if(!row.draft||row.status==='rewrite'){
      if(rewrites++>=2)throw Object.assign(Error('本条经有限修改仍未通过，草稿与审查意见已保留'),{expansionLocal:true});
      job.stage='writing';const role=Q.writerRoleFor(row.category);
      if(!row.writerPending&&job.lastResponse?.phase==='扩写执笔 · '+row.title){
       try{const failed=Z.generation.jsonFrom(job.lastResponse.text),e=failed.entries?.[0];if(failed.entries?.length===1&&String(e?.outlineId)===String(row.id)&&typeof e.content==='string'&&e.content.trim()&&JSON.stringify(e).length<=32000)row.writerPending={entry:clone(e),issues:Q.proEntryProblems([e],[row]).slice(0,12)};}catch(_error){}
      }
      const prompt=Z.rolePrompts.pro[role==='profileWriter'?'profileWriter':'sceneWriter']({goal,conceptSummary:JSON.stringify(concept),batch:[row],outline:job.outline,refs:refs.map(r=>({id:r.id,title:r.title,content:r.content.slice(0,2000)})),anchors,batchMax:1,skillContext:Z.fullCard.skillContext('lore',kind)})
       +'\n原卡基础：'+basis()+'\n本批用户要求：'+job.sections[row.section]+'\n原卡正文是只读依据，只输出当前新条目。\n共享事实：'+C.constraintText(job.consistency,[row],refs.map(r=>r.id))+(row.lastIssue?'\n只修正本条审查意见：'+row.lastIssue+'\n本条已有草稿：'+String(row.draft?.content||''):'');
      const obj=await request('扩写执笔 · '+row.title,prompt,role,obj=>{
       const errors=Q.proEntryProblems(obj.entries,[row]);
       if(!Array.isArray(obj.entries)||obj.entries.length!==1)errors.push('仅返回当前指定的一条');
       const e=obj.entries?.[0];if(e){const probe={...e,extensions:{rp_studio:{category:row.category}}};errors.push(...Z.keyPolicy.evaluate(probe,{firstMes:card.data.first_mes||''}).issues.filter(p=>p.severity==='error').map(p=>p.detail));for(const old of book(card))if(Q.entryOverlap(probe,old).duplicate)errors.push('与已有条目正文重复：'+old.comment);}
       if(errors.length&&e&&String(e.outlineId)===String(row.id)&&typeof e.content==='string'&&e.content.trim()&&JSON.stringify(e).length<=32000)row.writerPending={entry:clone(e),issues:errors.slice(0,12)};
       return errors;
      },{writerRow:row});
      delete row.writerPending;
      row.draft=obj.entries[0];row.status='draft';await persist('新条目草稿已保存：'+row.title);
     }
     if(row.status==='draft'){
      job.stage='fact-index';const source={id:row.id,content:row.draft.content};
      if(job.consistency){
       job.consistency.facts=(job.consistency.facts||[]).filter(f=>String(f.ownerId)!==String(row.id));
       if(job.consistency.valueReviews){for(const [vk,vr] of Object.entries(job.consistency.valueReviews)){if(String(vr?.actual?.ownerId)===String(row.id)||String(vr?.existing?.ownerId)===String(row.id))delete job.consistency.valueReviews[vk];}}
      }
      const quotes=String(source.content).split(/(?<=[。！？；\n])/u).map(t=>t.trim()).filter(Boolean);
      const index=await request('扩写事实索引 · '+row.title,'只从编号原文中提取最多6项可核对的客观事实。返回 {"facts":[{"entity":"全名","attribute":"稳定属性","value":"从原文连续摘抄的短语","time":"常态","condition":"无","perspective":"世界事实","quoteId":0}]}。quoteId 是下方原文句子的编号（从0开始），程序会自动引用对应原句。value 必须是该句中连续出现、500字以内的原话，禁止概括、拼接、改写或推断。不要提取整段剧情总结。没有明确事实可以 facts=[]，不得仅为逃避报错删掉已有可核验事实。也兼容直接返回 quote 原文。\n编号原文：\n'+quotes.map((text,i)=>'['+i+'] '+text).join('\n'),'loreCheck',obj=>{
       if(!Array.isArray(obj.facts)||obj.facts.length>6)return ['facts 必须为不超过6项的数组'];
       return obj.facts.flatMap((f,i)=>{
        if(f&&typeof f==='object'&&!Array.isArray(f)){
         if(Object.prototype.hasOwnProperty.call(f,'quoteId')){
          if(!Number.isInteger(f.quoteId)||f.quoteId<0||f.quoteId>=quotes.length)return ['facts['+i+'].quoteId 必须是有效原文编号'];
          f.quote=quotes[f.quoteId];delete f.quoteId;
         }else if(C.evidenceProblems(f,source).length){
          // Recover an incorrect citation only when the unchanged value and entity occur in one source sentence.
          const grounded=C.ground([f],source).facts[0];if(grounded&&!C.evidenceProblems(grounded,source).length)Object.assign(f,grounded);
         }
        }
        return C.evidenceProblems(f,source).map(error=>'facts['+i+'] '+error+'；value='+JSON.stringify(f?.value)+'；quote='+JSON.stringify(f?.quote));
       });
      },{evidenceRepair:true});
      row.extractedFacts=index.facts;row.status='indexed';await persist('事实索引已保存：'+row.title);
     }
     job.stage='entry-review';const draft=row.draft,batch=[{id:row.id,title:row.title,content:draft.content,digest:draft.digest,facts:draft.facts}],known=[...all,batch[0]],sources=Object.fromEntries(known.map(e=>[e.id,e.content]));
     const evidence=[...refs.map(r=>({id:r.id,content:r.content.slice(0,3000)})),{id:row.id,content:draft.content}];
     const cache=row.reviewCache||(row.reviewCache={}),route=Z.integrationHost?.getApiSettings?.()||{};
     const review=async(slot,phase,prompt,role,validate)=>{
      const execute=()=>request(phase,prompt,role,validate);
      const check=obj=>{const problems=validate(obj)||[];if(problems.length)throw Error(problems.join('；'));};
      const result=Z.generationPipeline?.memoReview?await Z.generationPipeline.memoReview({cache,slot,
        input:['expand-review-v1',phase,prompt,role,Z.proModels?.modelFor?.(role,'')||Z.models?.modelFor?.('reviewer','')||route.model||'',Z.generationPipeline.reviewConfig(route)],
        validate:check,execute,onReuse:()=>onProgress(phase+' · 复用输入未变的已完成审查',job)}):await execute();
      remember(slot,result);await persist('审查结果已保存：'+row.title+' · '+slot);return result;
     };
     const checks=[
      ()=>review('playReview','扩写玩法审查 · '+row.title,Z.rolePrompts.pro.playReview({batch,written:all,anchors,outline:job.outline}),'playReview',obj=>Q.playReviewProblems(obj,batch,anchors)),
      ()=>review('loreCheck','扩写设定校对 · '+row.title,Z.rolePrompts.pro.loreCheck({batch,known:all,outline:job.outline,evidence,constraints:C.constraintText(job.consistency,[row],refs.map(r=>r.id))}),'loreCheck',obj=>Q.loreCheckProblems(obj,known.map(r=>r.id)).concat((obj.contradictions||[]).flatMap(f=>C.verifyReview(f,sources,job.consistency))))
     ];
     // Both reviews see the same saved draft and evidence. No entry is committed
     // until both have settled and every existing check has passed.
     const width=Number(Z.models?.loreConcurrency?.()||2),settled=[];
     if(width<=1){for(const check of checks){try{settled.push({status:'fulfilled',value:await check()});}catch(reason){settled.push({status:'rejected',reason});if(!reason.expansionLocal)break;}}}
     else settled.push(...await Promise.allSettled(checks.map(check=>check())));
     const failure=settled.find(r=>r.status==='rejected'&&!r.reason.expansionLocal)||settled.find(r=>r.status==='rejected');if(failure)throw failure.reason;
     const [play,lore]=settled.map(r=>r.value),issues=play.reviews.filter(r=>!r.pass).map(r=>r.reason).concat((lore.contradictions||[]).filter(f=>f.severity==='error').map(f=>f.issue));
     if(!issues.length){
      if(job.consistency?.valueReviews){for(const [vk,vr] of Object.entries(job.consistency.valueReviews)){if(String(vr?.actual?.ownerId)===String(row.id))delete job.consistency.valueReviews[vk];}}
      C.accept(job.consistency,row.extractedFacts,{id:row.id,content:draft.content},{authority:'entry',reviewDifferences:true});
      await C.reviewValueDifferences(job.consistency,{sources,ids:[row.id],ask:(prompt,validate)=>request('扩写事实语义核对（不改正文）',prompt,'loreCheck',validate),onSave:()=>persist('已保存事实语义核对，正文草稿保留')});
      const reviews=Object.values(job.consistency.valueReviews||{}).filter(r=>r.actual.ownerId===row.id);
      issues.push(...reviews.filter(r=>r.status==='conflict').map(r=>r.exclusiveReason||r.reason));
      if(reviews.some(r=>['pending','uncertain'].includes(r.status))){row.lastIssue='事实差异待语义核对，正文草稿保留，不重写';await persist(row.lastIssue);throw Object.assign(Error(row.lastIssue),{expansionLocal:true});}
     }
     if(issues.length){row.lastIssue=issues.join('；');row.status='rewrite';await persist('审查未通过，保留草稿：'+row.title);continue;}
     const entry=Z.fullCard.normalizeGeneratedEntries([draft],row.category,kind,book(card),card)[0];
     book(card).push(entry);row.entryId=entry.id;row.status='approved';row.draft=null;delete row.extractedFacts;delete row.reviewCache;row.lastIssue='';
     await persist('审查通过并新增：'+row.title+'（'+job.outline.filter(o=>o.status==='approved').length+'/'+job.outline.length+'）');break;
    }}catch(error){
     if(signal?.aborted||error.name==='AbortError'||!error.expansionLocal)throw error;
     row.pendingStage=job.stage;row.pendingReason=String(error.message||error);
     if(!row.lastIssue)row.lastIssue=row.pendingReason;
     // An unapproved draft must not become a fact source for later entries.
     if(job.consistency){
      job.consistency.facts=(job.consistency.facts||[]).filter(f=>String(f.ownerId)!==String(row.id));
      if(job.consistency.valueReviews){for(const [vk,vr] of Object.entries(job.consistency.valueReviews)){if(String(vr?.actual?.ownerId)===String(row.id)||String(vr?.existing?.ownerId)===String(row.id))delete job.consistency.valueReviews[vk];}}
     }
     await persist('本条待处理，继续后续条目：'+row.title+' · '+row.pendingReason);
    }
   }
   delete job.currentEntryId;
   const now=clone(card.data);delete now.character_book;delete now.extensions;if(JSON.stringify(now)!==JSON.stringify(originalFields))throw Error('扩写意外修改了卡片基础字段');
   job.stage='final-audit';
   if(Z.audit&&Z.auditFix){
    const findings=Object.values(Z.auditFix.decorateFindings(card,Z.audit.runAll(card))).flat().filter(Q.isBlocking);
    const ids=new Set(job.outline.map(o=>String(o.entryId))),titles=new Set(job.outline.map(o=>o.title));
    const own=findings.filter(f=>ids.has(String(f.entryId??f.entry?.id??book(card)[f.entry?.index]?.id))||titles.has(f.entryTitle||f.entry?.title));
    job.localAudit={at:new Date().toISOString(),totalBlocking:findings.length,newEntryBlocking:own.map(f=>({rule:f.ruleId||f.code,title:f.title,entryId:f.entryId??f.entry?.id,detail:f.detail}))};
    await persist('扩写终检：新增条目待处理'+own.length+'项，整卡待处理'+findings.length+'项');
    if(own.length)throw Error('扩写正文已保存，但新增条目仍有'+own.length+'项本地体检问题。请到“检查与修复”处理后继续终检');
   }
   const pendingRows=job.outline.filter(o=>o.status!=='approved');
   if(pendingRows.length){
    job.stage='pending-review';job.status='pending';
    job.lastError='已处理全部'+job.outline.length+'条：审查通过并新增'+(job.outline.length-pendingRows.length)+'条，另有'+pendingRows.length+'条待处理；草稿与具体原因已保留。继续时仅重试待处理条目';
    await persist(job.lastError);return card;
   }
   job.stage='complete';job.status='complete';job.lastError='';await persist('本轮扩写完成：新增'+job.outline.length+'条，均已完成大纲审查、玩法审查与设定校对');return card;
  }catch(error){job.status=error.name==='AbortError'||signal?.aborted?'stopped':'pending';job.lastError=String(error.message||error);await checkpoint(clone(card));throw error;}
 }
 return {create,run,outlineProblems,references,countFor,totalFor,allocationProblems};
});