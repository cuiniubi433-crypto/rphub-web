/* Shared scoped facts and evidence lifecycle. No network, DOM or credential access. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(root){root.Zaojing=root.Zaojing||{};root.Zaojing.consistency=api;}})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const norm=value=>String(value??'').normalize('NFKC').replace(/\s+/g,' ').trim();
  const clone=value=>JSON.parse(JSON.stringify(value));
  const attribute=value=>({'材料':'材质','物理材质':'材质','所在位置':'位置','岁数':'年龄'}[norm(value)]||norm(value));
  const rank={user:4,design:3,existing:2,entry:2,plan:1};
  function version(text){const value=String(text??'');let a=2166136261,b=5381;for(let i=0;i<value.length;i++){a=Math.imul(a^value.charCodeAt(i),16777619);b=Math.imul(b,33)^value.charCodeAt(i);}return value.length+':'+(a>>>0).toString(16)+':'+(b>>>0).toString(16);}
  function create(raw={}){return {version:1,revision:Number(raw.revision)||0,facts:Array.isArray(raw.facts)?clone(raw.facts):[],indexed:{...(raw.indexed||{})},indexPending:{...(raw.indexPending||{})},declarations:{...(raw.declarations||{})},valueReviews:{...(raw.valueReviews||{})},history:(Array.isArray(raw.history)?clone(raw.history):[]).slice(-80)};}
  function scope(f){return [norm(f.time)||'常态',norm(f.condition)||'无',norm(f.perspective)||'世界事实'];}
  function factKey(f){return [norm(f.entity),attribute(f.attribute),...scope(f)].join('\u001f');}
  function chineseNumber(text){
    const digits={'零':0,'〇':0,'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9},units={'十':10,'百':100,'千':1000};
    if(!/[十百千]/.test(text))return [...text].map(c=>digits[c]).join('');
    let total=0,current=0;for(const c of text){if(c in digits)current=digits[c];else if(c in units){total+=(current||1)*units[c];current=0;}else return text;}return String(total+current);
  }
  function numericText(value){return norm(value).replace(/[零〇一二两三四五六七八九十百千]+/g,chineseNumber);}
  function canonicalFactValue(attr,value){
    const key=attribute(attr),v=numericText(value).replace(/\s+/g,'').replace(/[。.]$/,'');
    if(key==='年龄'){const m=v.match(/^(?:现年|今年|年龄为|年满)?(\d+)(?:周岁|岁)?$/);return m?'age:'+Number(m[1]):null;}
    if(/^(?:营业|开放|开门|工作)(?:时间|时段)$/.test(key)){
      const clock='((?:凌晨|清晨|早晨|早上|上午|中午|下午|傍晚|晚上|晚间|夜间)?)(\\d{1,2})(?::(\\d{1,2})|(?:点|时)(?:(\\d{1,2})分?|半)?)';
      const m=v.match(new RegExp('^(?:只在|仅在|每天)?'+clock+'(?:[-—–~～至到])'+clock+'(?:营业|开放)?$'));
      if(!m)return null;
      const parse=i=>{let hour=Number(m[i+1]),minute=Number(m[i+2]||m[i+3]||0);if(/(?:点|时)半/.test(m[0])&&!m[i+2]&&!m[i+3])return null;if(/下午|傍晚|晚上|晚间|夜间/.test(m[i])&&hour<12)hour+=12;if(/凌晨|晚上|晚间|夜间/.test(m[i])&&hour===12)hour=0;if(/中午/.test(m[i])&&hour<11)return null;if(hour>24||minute>59||hour===24&&minute!==0)return null;return hour*60+minute;};
      const a=parse(1),b=parse(5);return a===null||b===null?null:'hours:'+a+'-'+b;
    }
    return null;
  }
  function sameFactValue(attr,a,b){
    const left=norm(a),right=norm(b);if(left===right)return true;
    const l=canonicalFactValue(attr,left),r=canonicalFactValue(attr,right);if(l!==null&&r!==null)return l===r;
    // A generic job title can agree with the same title qualified by its employer.
    if(['职业','职务','职位'].includes(attribute(attr))){const [short,long]=left.length<right.length?[left,right]:[right,left];const prefix=long.slice(0,-short.length);if(short.length>=4&&long.endsWith(short)&&/(集团|公司|事务所|银行|学校|医院|组织|机构|部门)/.test(prefix)&&!/(副|代理|前任|助理|实习|临时|候任|退休)/.test(prefix)&&/(总监|经理|主管|工程师|医师|医生|律师|店主|教师|校长|会长|负责人|总裁|董事长|研究员|管理员)$/.test(short))return true;}
    return false;
  }
  function equivalentIssueCheck(row,check){
    const message=String(check.issue||'');if(!/^(?:已核对原文的)?共享事实冲突[：:]/.test(message))return false;
    let expected=check.expected,actual=check.actual;
    if(expected==null||actual==null){let m=message.match(/[，,]已采用 (.*?)[，,]当前原文为 (.*?)(?:[；;]保留原文待统一)?$/);if(m){expected=m[1];actual=m[2];}else{m=message.match(/[，,]当前 (.*?)[，,]共同约定 (.*)$/);if(m){actual=m[1];expected=m[2];}}}
    return expected!=null&&actual!=null&&sameFactValue(row.attribute,expected,actual);
  }
  function retireEquivalentIssues(board){
    let retired=0;for(const key of ['pending','deferred'])board[key]=(board[key]||[]).filter(row=>{
      if(row.from!=='loreCheck')return true;
      const checks=Array.isArray(row.checks)&&row.checks.length?row.checks:[row],kept=checks.filter(c=>!equivalentIssueCheck(row,c));
      if(kept.length===checks.length)return true;retired+=checks.length-kept.length;
      if(!kept.length)return false;
      row.checks=kept;row.issue=[...new Set(kept.map(c=>c.issue))].join('；');return true;
    });return retired;
  }
  function normalizeFact(f,source,options){const [time,condition,perspective]=scope(f);return {entity:norm(f.entity),attribute:attribute(f.attribute),value:norm(f.value),time,condition,perspective,quote:norm(f.quote),ownerId:String(source.id),bodyVersion:version(source.content),authority:options.authority||'entry',status:options.declaration?'planned':'grounded'};}
  function evidenceProblems(f,source,options={}){
    if(!f||typeof f!=='object'||Array.isArray(f))return ['事实必须是对象'];
    const errors=[];for(const key of ['entity','attribute','value'])if(typeof f[key]!=='string'||f[key].length>500)errors.push('事实 '+key+' 必须是500字以内的文本');
    if(!norm(f.entity)||!attribute(f.attribute)||!norm(f.value))errors.push('事实缺少实体、属性或取值');
    if(options.declaration)return errors;
    const quote=norm(f.quote),body=norm(source.content);
    if(!quote||quote.length<2||!body.includes(quote))errors.push('事实引文不在当前原文中');
    if(quote&&!quote.includes(norm(f.value)))errors.push('事实取值缺少对应引文证据');
    return errors;
  }
  function queueValueReview(state,expected,actual){
    state.valueReviews=state.valueReviews||{};
    const key=version(JSON.stringify([factKey(expected),expected.ownerId,expected.bodyVersion,expected.value,expected.quote,actual.ownerId,actual.bodyVersion,actual.value,actual.quote]));
    if(!state.valueReviews[key])state.valueReviews[key]={key,expected:clone(expected),actual:clone(actual),status:'pending',attempts:0};
    return state.valueReviews[key];
  }
  const VALUE_REVIEW_PROMPT='你是事实语义核对员，不是写手。文字不同仅为待核对线索，绝不自动等于冲突。逐对读取两份当前原文引文，判断同义表达、数值/单位/汉字数字等价、简称与详称、详略兼容、不同时间/条件/视角、真实互斥事实。不可靠逐字相等判错，不要求原文统一成一种措辞。不得改正文、事实取值或原始引文。relation仅用 equivalent/compatible/different_context/conflict/uncertain；conflict必须确认同一实体、同一属性、相同时间条件视角下两者无法同时成立，填写sameContext:true及具体exclusiveReason。证据不足或含义模糊选uncertain。aQuote与bQuote逐字照抄对应输入引文，reason解释判断依据；对于不同条件需在reason点明条件。只返回JSON {"decisions":[{"key":"输入key","relation":"...","aQuote":"...","bQuote":"...","reason":"...","sameContext":true,"exclusiveReason":"仅冲突时必填"}]}。';
  function valueReviewProblems(response,rows){
    if(!response||!Array.isArray(response.decisions)||response.decisions.length!==rows.length)return ['事实核对需要逐对返回且恰好一次'];
    const errors=[],seen=new Set();for(const d of response.decisions){const row=rows.find(r=>r.key===d.key);if(!row||seen.has(d.key)){errors.push('核对key未知或重复');continue;}seen.add(d.key);
      if(!['equivalent','compatible','different_context','conflict','uncertain'].includes(d.relation))errors.push('核对relation无效');
      if(!norm(d.reason))errors.push('核对缺少语义依据');
      if(norm(d.aQuote)!==norm(row.expected.quote)||norm(d.bQuote)!==norm(row.actual.quote))errors.push('核对引文必须对应原始双方证据，不得改写');
      if(d.relation==='conflict'&&(!norm(row.expected.quote)||!norm(row.actual.quote)||row.expected.status==='planned'||row.actual.status==='planned'||d.sameContext!==true||!norm(d.exclusiveReason)))errors.push('确认冲突需要相同条件及具体互斥依据');
    }return errors;
  }
  async function reviewValueDifferences(state,{ask,attempted=new Set(),onSave=async()=>{},ids=null,sources={}}={}){
    state.valueReviews=state.valueReviews||{};
    const selected=Object.values(state.valueReviews).filter(r=>r.status==='pending'&&!attempted.has(r.key)&&(!ids||ids.includes(r.actual.ownerId)||ids.includes(r.expected.ownerId)));
    for(let offset=0;offset<selected.length;offset+=12){const rows=selected.slice(offset,offset+12);for(const r of rows){attempted.add(r.key);r.attempts=(Number(r.attempts)||0)+1;}await onSave();
      try{const context=f=>{const text=String(sources[f.ownerId]||''),at=text.indexOf(f.quote);return at<0?'':text.slice(Math.max(0,at-600),at+f.quote.length+600);};const response=await ask(VALUE_REVIEW_PROMPT+'\n待核对原文证据：\n'+JSON.stringify(rows.map(r=>({key:r.key,expected:{...r.expected,context:context(r.expected)},actual:{...r.actual,context:context(r.actual)}}))),obj=>{const errors=valueReviewProblems(obj,rows);if(errors.length)throw Error(errors.join('；'));});
        const errors=valueReviewProblems(response,rows);if(errors.length)throw Error(errors.join('；'));
        for(const d of response.decisions){const r=state.valueReviews[d.key];r.status=d.relation;r.reason=norm(d.reason);r.sameContext=d.sameContext===true;r.exclusiveReason=norm(d.exclusiveReason);r.lastError='';r.checkedAt=new Date().toISOString();}
      }catch(error){if(error.name==='AbortError')throw error;for(const r of rows)r.lastError=String(error.message||error);}
      await onSave();
    }
    return Object.values(state.valueReviews);
  }
  function migrateValueIssues(state,board,sources){
    let migrated=0;for(const group of ['pending','deferred'])board[group]=(board[group]||[]).filter(p=>{
      if(p.semanticReviewId||p.from!=='loreCheck'||!/^((已核对原文的)?共享事实冲突)[：:]/.test(p.issue||''))return true;
      let expected=p.expected,actual=p.actual;const message=String(p.issue||'');if(expected==null||actual==null){let m=message.match(/[，,]已采用 (.*?)[，,]当前原文为 (.*?)(?:[；;]保留原文待统一)?$/);if(m){expected=m[1];actual=m[2];}else{m=message.match(/[，,]当前 (.*?)[，,]共同约定 (.*)$/);if(m){actual=m[1];expected=m[2];}}}
      const base=state.facts.find(f=>norm(f.entity)===norm(p.entity)&&attribute(f.attribute)===attribute(p.attribute)&&norm(f.value)===norm(expected)),ids=p.relatedIds||p.outlineIds||[],id=ids.find(id=>sources[id]&&norm(sources[id]).includes(norm(actual)));
      if(base&&id&&norm(actual)){const content=String(sources[id]),quote=findQuote(content,{entity:p.entity,value:actual})||content.split(/(?<=[。！？\n])/u).find(t=>norm(t).includes(norm(actual)))||'';if(quote&&base.quote){queueValueReview(state,base,normalizeFact({entity:p.entity,attribute:p.attribute,value:actual,time:p.time||base.time,condition:p.condition||base.condition,perspective:p.perspective||base.perspective,quote},{id,content},{authority:'entry'}));migrated++;return false;}}
      // Missing evidence is a review task, never an instruction to rewrite a body.
      p.reviewOnly=true;p.severity='warning';p.evidenceState='unverified';p.issue='旧事实差异待重新核对原文证据：'+message;return true;
    });return migrated;
  }
  function invalidateValueReviews(state,sources){
    for(const [key,r] of Object.entries(state.valueReviews||{}))if([r.expected,r.actual].some(f=>Object.hasOwn(sources,f.ownerId)&&version(sources[f.ownerId])!==f.bodyVersion)){
      delete state.valueReviews[key];state.history.push({kind:'stale-value-review',key});
      if([r.expected,r.actual].every(f=>!Object.hasOwn(sources,f.ownerId)||norm(sources[f.ownerId]).includes(norm(f.quote)))){
        const refresh=f=>({...f,bodyVersion:Object.hasOwn(sources,f.ownerId)?version(sources[f.ownerId]):f.bodyVersion});queueValueReview(state,refresh(r.expected),refresh(r.actual));
      }
    }state.history=state.history.slice(-80);
  }
  function syncValueReviewIssues(state,board,sources){
    for(const group of ['pending','deferred'])board[group]=(board[group]||[]).filter(p=>!p.semanticReviewId);
    for(const r of Object.values(state.valueReviews||{})){
      if(['equivalent','compatible','different_context'].includes(r.status))continue;
      const ids=[r.expected.ownerId,r.actual.ownerId].filter(id=>Object.hasOwn(sources,id)),conflict=r.status==='conflict';
      if(!ids.length)continue;
      const p=upsertIssue(board,{from:'loreCheck',semanticReviewId:r.key,reviewOnly:!conflict,outlineIds:ids,entity:r.actual.entity,attribute:r.actual.attribute,expected:r.expected.value,actual:r.actual.value,a:r.expected.ownerId,b:r.actual.ownerId,aQuote:r.expected.quote,bQuote:r.actual.quote,issue:(conflict?'已核对原文的实际冲突：':'事实差异待核对（不重写正文）：')+r.actual.entity+'/'+r.actual.attribute+'；'+(r.exclusiveReason||r.reason||r.lastError||'等待语义核对'),severity:conflict?'error':'warning'},sources);p.evidenceState=conflict?'current':'unverified';
    }
  }
  function accept(state,proposals,source,options={}){
    const working=create(state),accepted=[],conflicts=[];
    for(const raw of proposals||[]){
      const errors=evidenceProblems(raw,source,options);if(errors.length)throw Error(errors.join('；'));
      const f=normalizeFact(raw,source,options),key=factKey(f),old=working.facts.find(v=>factKey(v)===key);
      if(old&&(options.reviewDifferences?norm(old.value)!==f.value:!sameFactValue(f.attribute,old.value,f.value))){
        if(options.allowOverride&&(rank[f.authority]||0)>(rank[old.authority]||0)){working.history.push({kind:'superseded-fact',fact:old});working.facts=working.facts.filter(v=>factKey(v)!==key);}
        else if(options.reviewDifferences){if(!options.declaration)queueValueReview(working,old,f);continue;}
        else {conflicts.push({entity:f.entity,attribute:f.attribute,time:f.time,condition:f.condition,perspective:f.perspective,expected:old.value,actual:f.value,ownerId:old.ownerId,candidateId:f.ownerId,quote:old.quote,candidateQuote:f.quote});continue;}
      }
      const current=working.facts.find(v=>factKey(v)===key);
      if(!current)working.facts.push(f);
      else if(current.value===f.value&&((rank[f.authority]||0)>(rank[current.authority]||0)||current.ownerId===f.ownerId&&f.status==='grounded'))working.facts[working.facts.indexOf(current)]=f;
      accepted.push(f);
    }
    if(!conflicts.length){state.facts=working.facts;state.valueReviews=working.valueReviews;state.history=working.history.slice(-80);state.revision=(Number(state.revision)||0)+1;}
    return {accepted:conflicts.length?[]:accepted,conflicts};
  }
  function constraintText(state,rows=[],ids=[]){
    const text=rows.map(o=>[o.title,o.scope,...(o.keysDraft||[])].join(' ')).join(' '),related=new Set(ids.map(String));
    const facts=state.facts.filter(f=>['user','design'].includes(f.authority)||related.has(f.ownerId)||text.includes(f.entity));
    return (facts.length?facts:state.facts).slice(0,80).map(f=>'['+f.ownerId+'] '+f.entity+' / '+f.attribute+' = '+f.value+'；时间='+f.time+'；条件='+f.condition+'；视角='+f.perspective+'；来源='+f.authority).join('\n');
  }
  function findQuote(content,fact){const value=norm(fact.value),parts=String(content||'').split(/(?<=[。！？\n])/u);return parts.map(norm).find(p=>p.includes(value)&&(p.includes(norm(fact.entity))||parts.length===1))||'';}
  function ground(proposals,source){const facts=[],missing=[];for(const f of proposals||[]){const quote=findQuote(source.content,f);if(quote)facts.push({...f,quote});else missing.push(f);}return {facts,missing};}
  function verifyReview(review,sources,state){
    const errors=[];
    for(const side of ['a','b']){const id=String(review[side]||''),quote=norm(review[side+'Quote']);if(!Object.prototype.hasOwnProperty.call(sources,id))errors.push(side+' 未提供当前原文');else if(!quote||!norm(sources[id]).includes(quote))errors.push(side+' 引文不在对应条目的当前原文中');}
    if(state&&!errors.length){
      const match=side=>state.facts.filter(f=>f.ownerId===String(review[side])&&f.quote&&(norm(review[side+'Quote']).includes(norm(f.quote))||norm(f.quote).includes(norm(review[side+'Quote']))));
      for(const a of match('a'))for(const b of match('b'))if(a.entity===b.entity&&a.attribute===b.attribute&&JSON.stringify(scope(a))!==JSON.stringify(scope(b)))errors.push('不同时间、条件或叙述视角的事实不能直接判成同一状态矛盾');
    }
    return [...new Set(errors)];
  }
  function cleanIssue(value){return [...new Set(String(value||'').split(/[；\n]+/).map(norm).filter(Boolean))].slice(0,8).map(s=>s.slice(0,250)).join('；');}
  function issueKey(p){const ids=[...new Set((p.relatedIds||p.outlineIds||[p.a,p.b]).filter(Boolean).map(String))].sort();const kind=norm(p.attribute)||(/字数|少于.*字/.test(p.issue||'')?'length':/JSON|entries|格式/.test(p.issue||'')?'format':'review');return [p.from||'local',...ids,norm(p.entity),kind,...scope(p)].join('|');}
  function upsertIssue(board,finding,sources={}){
    board.pending=board.pending||[];board.deferred=board.deferred||[];
    const ids=[...new Set((finding.outlineIds||[finding.a,finding.b]).filter(Boolean).map(String))].sort(),key=issueKey({...finding,outlineIds:ids});
    const versions=Object.fromEntries(ids.filter(id=>Object.prototype.hasOwnProperty.call(sources,id)).map(id=>[id,version(sources[id])]));
    const prior=[...board.pending,...board.deferred].find(p=>(p.issueKey||issueKey(p))===key);
    const checkKey=version([finding.aQuote||'',finding.bQuote||'',finding.attribute||''].join('|'));
    const sameVersion=prior&&JSON.stringify(prior.sourceVersions||{})===JSON.stringify(versions);
    let checks=sameVersion&&Array.isArray(prior.checks)?clone(prior.checks):[];
    const check={key:checkKey,issue:cleanIssue(finding.issue),a:String(finding.a||ids[0]||''),b:String(finding.b||ids[1]||''),aQuote:norm(finding.aQuote),bQuote:norm(finding.bQuote),expected:finding.expected,actual:finding.actual};
    checks=checks.filter(c=>c.key!==checkKey);checks.push(check);checks=checks.slice(-6);
    const row={...prior,...finding,id:prior?.id||finding.id||'issue-'+version(key),outlineIds:ids,relatedIds:ids,issueKey:key,sourceVersions:versions,evidenceState:ids.every(id=>Object.prototype.hasOwnProperty.call(versions,id))?'current':'unverified',checks,issue:[...new Set(checks.map(c=>c.issue))].join('；').slice(0,1600),severity:finding.severity==='warning'?'warning':'error'};
    if(prior){const target=board.pending.includes(prior)?board.pending:board.deferred;target[target.indexOf(prior)]=row;}else board.pending.push(row);
    return row;
  }
  function invalidateIssues(board,sources){for(const p of [...(board.pending||[]),...(board.deferred||[])]){if(!p.sourceVersions){if(p.from==='loreCheck')p.evidenceState='unverified';continue;}if(Object.entries(p.sourceVersions).some(([id,v])=>!Object.prototype.hasOwnProperty.call(sources,id)||version(sources[id])!==v))p.evidenceState='stale';}return board;}
  function invalidateFacts(state,sources){state.facts=state.facts.filter(f=>{if(['user','design','plan'].includes(f.authority)||!Object.prototype.hasOwnProperty.call(sources,f.ownerId)||version(sources[f.ownerId])===f.bodyVersion)return true;if(f.quote&&norm(sources[f.ownerId]).includes(norm(f.quote))){f.bodyVersion=version(sources[f.ownerId]);return true;}state.history.push({kind:'stale-fact',fact:f});return false;});state.history=state.history.slice(-80);return state;}
  function compactIssues(board,sources){
    retireEquivalentIssues(board);
    const pending=board.pending||[],deferred=board.deferred||[];board.pending=[];board.deferred=[];
    const add=p=>{const row=upsertIssue(board,p,sources);if(p.sourceVersions){row.sourceVersions={...p.sourceVersions};if(Object.entries(p.sourceVersions).some(([id,v])=>!Object.prototype.hasOwnProperty.call(sources,id)||version(sources[id])!==v))row.evidenceState='stale';}else if(p.from==='loreCheck')row.evidenceState='unverified';if(['stale','unverified'].includes(p.evidenceState))row.evidenceState=p.evidenceState;return row;};
    for(const p of deferred){const row=add(p);if(board.pending.includes(row)){board.pending.splice(board.pending.indexOf(row),1);board.deferred.push(row);}}for(const p of pending)add(p);return board;
  }
  function isIndexIssue(issue){return issue?.from==='loreCheck'&&issue.attribute==='索引';}
  function clearIndexFailure(state,board,id){
    delete state.indexPending[id];
    for(const key of ['pending','deferred'])board[key]=(board[key]||[]).filter(p=>!isIndexIssue(p)||!(p.outlineIds||[]).map(String).includes(String(id)));
  }
  function recordIndexFailure(state,source,error){
    const bodyVersion=version(source.content),previous=state.indexPending[source.id];
    const raw=String(error?.partialText||''),message=String(error?.message||error).slice(0,500);
    state.indexPending[source.id]={bodyVersion,message,stage:'fact-index',attempts:previous?.bodyVersion===bodyVersion?(Number(previous.attempts)||0)+1:1,
      rawResponse:raw.slice(0,24000),responseChars:raw.length,responseTruncated:raw.length>24000};
    state.history.push({kind:'index-pending',id:source.id,bodyVersion,message});state.history=state.history.slice(-80);
    return state.indexPending[source.id];
  }
  function reconcileDeclarations(state,id,grounded,board){
    const confirmed=new Set((grounded||[]).map(factKey));
    const abandoned=state.facts.filter(f=>f.ownerId===String(id)&&f.status==='planned'&&!confirmed.has(factKey(f)));
    state.facts=state.facts.filter(f=>!abandoned.includes(f));
    let retired=0;
    if(board)for(const key of ['pending','deferred'])board[key]=(board[key]||[]).filter(p=>{
      if(p.from==='local'&&(p.outlineIds||[]).map(String).includes(String(id))&&/^本条尚未落实共享事实[：:]/.test(p.issue||'')){
        state.history.push({kind:'retired-plan-presence-check',id:String(id),issue:cleanIssue(p.issue)});retired++;return false;
      }return true;
    });
    state.history.push(...abandoned.map(f=>({kind:'unconfirmed-plan',fact:f})));state.history=state.history.slice(-80);
    return {abandoned:abandoned.length,retired};
  }
  function applyTextEdits(content,edits){
    const body=String(content||'');if(!Array.isArray(edits)||!edits.length||edits.length>8)throw Error('局部补丁需要1至8处改动');
    const spans=edits.map(e=>{if(!e||typeof e.old!=='string'||typeof e.new!=='string'||!e.old||e.old===e.new)throw Error('补丁没有有效改动');const at=body.indexOf(e.old);if(at<0||body.indexOf(e.old,at+1)>=0)throw Error('补丁原句必须在原文中唯一匹配');return {at,end:at+e.old.length,old:e.old,new:e.new};}).sort((a,b)=>a.at-b.at);
    for(let i=1;i<spans.length;i++)if(spans[i].at<spans[i-1].end)throw Error('补丁范围重叠，原文未修改');
    const removed=spans.reduce((n,e)=>n+e.old.length,0),inserted=spans.reduce((n,e)=>n+e.new.length,0);
    if(removed>Math.min(1500,Math.floor(body.length*.5))||inserted>Math.min(1800,removed+Math.max(180,Math.floor(body.length*.4))))throw Error('局部补丁范围过大，拒绝整条重写；原文未修改');
    let next=body;for(const e of [...spans].reverse())next=next.slice(0,e.at)+e.new+next.slice(e.end);
    return {content:next,edits:spans.length,changedChars:removed+inserted};
  }
  function assemble(row,content,metadata={}){return {outlineId:String(row.id),comment:String(row.title||''),content:String(content),keys:(Array.isArray(metadata.keys)&&metadata.keys.length?metadata.keys:Array.isArray(row.keysDraft)?row.keysDraft:[]).map(String),digest:String(metadata.digest||row.title||'正文已写').slice(0,120),facts:(metadata.facts||[]).map(f=>typeof f==='string'?f:f.entity+'：'+f.attribute+'='+f.value),constant:['runtime','protocol'].includes(row.category),position:['runtime','protocol'].includes(row.category)?'system_top':'after_char',scanDepth:8};}
  return {invalidateValueReviews,queueValueReview,valueReviewProblems,reviewValueDifferences,migrateValueIssues,syncValueReviewIssues,norm,canonicalFactValue,sameFactValue,retireEquivalentIssues,version,create,scope,factKey,evidenceProblems,accept,constraintText,findQuote,ground,verifyReview,cleanIssue,issueKey,upsertIssue,invalidateIssues,invalidateFacts,compactIssues,isIndexIssue,clearIndexFailure,recordIndexFailure,reconcileDeclarations,applyTextEdits,assemble};
});
