(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(root){root.Zaojing=root.Zaojing||{};root.Zaojing.worldbookReview=api;}})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const entries=card=>{const list=card?.data?.character_book?.entries;return Array.isArray(list)?list:[];};
 // Imported cards may store keys as a comma string; one odd entry used to throw and blank the whole worldbook panel.
 const keyText=keys=>(Array.isArray(keys)?keys:String(keys??'').split(/[,，\n]/)).map(k=>String(k??'').trim()).filter(Boolean).join('、');
 const signature=card=>JSON.stringify(entries(card));
 const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 function orderControls(index,total){return '<div class="wb-order-controls" role="group" aria-label="条目排序"><button type="button" data-book-move="-1" '+(index===0?'disabled':'')+'>上移</button><button type="button" data-book-move="1" '+(index===total-1?'disabled':'')+'>下移</button><span class="wb-order-target"><span>移至</span><input type="number" data-book-position aria-label="目标条目位置" min="1" max="'+total+'" value="'+(index+1)+'"><button type="button" data-book-to>移动</button></span></div>';}
 function renumber(card){
  const rows=entries(card);
  card.data.extensions=card.data.extensions||{};
  const meta=card.data.extensions.rp_studio=card.data.extensions.rp_studio||{};
  const groups=new Map();
  let nextNum=1;
  const newIds=rows.map(row=>{const idStr=String(row.id??'');return idStr.startsWith('rp-studio-')?idStr:nextNum++;});
  rows.forEach((row,index)=>{
   const newId=newIds[index];
   for(const raw of [row.id,row.uid]){
    if(raw===undefined||raw===null||raw==='')continue;
    const key=String(raw);
    const list=groups.get(key)||[];
    if(!list.includes(newId))list.push(newId);
    groups.set(key,list);
   }
  });
  const map=id=>{const matches=groups.get(String(id));if(!matches)throw Error('大纲引用了不存在的条目 ID '+id+'，请先修正引用');if(matches.length!==1)throw Error('重复 ID '+id+' 被设定账本或大纲引用，无法确定归属；本次未保存，请先明确对应条目');return matches[0];};
  for(const row of meta.pipeline?.outline||[])if(row.entryId!=null)row.entryId=map(row.entryId);
  if(meta.agentLedger){meta.agentLedger.facts=(meta.agentLedger.facts||[]).filter(fact=>groups.has(String(fact.ownerId)));for(const fact of meta.agentLedger.facts)fact.ownerId=String(map(fact.ownerId));const indexed={};for(const [id,value] of Object.entries(meta.agentLedger.indexed||{})){const matches=groups.get(id);if(matches?.length===1)indexed[String(matches[0])]=value;}meta.agentLedger.indexed=indexed;}
  if(meta.consistency?.facts){meta.consistency.facts=meta.consistency.facts.filter(fact=>groups.has(String(fact.ownerId)));for(const fact of meta.consistency.facts)fact.ownerId=String(map(fact.ownerId));}
  if(meta.consistency?.valueReviews){for(const rv of Object.values(meta.consistency.valueReviews)){if(rv?.expected?.ownerId!=null&&groups.has(String(rv.expected.ownerId)))rv.expected.ownerId=String(map(rv.expected.ownerId));if(rv?.actual?.ownerId!=null&&groups.has(String(rv.actual.ownerId)))rv.actual.ownerId=String(map(rv.actual.ownerId));}}
  if(meta.worldbookExpansion?.outline){for(const row of meta.worldbookExpansion.outline)if(row.entryId!=null&&groups.has(String(row.entryId)))row.entryId=map(row.entryId);}
  rows.forEach((row,index)=>{const nid=newIds[index];row.id=nid;if('uid' in row)row.uid=nid;});
 }
 function apply(card,edit,normalize){
  if(signature(card)!==edit.expected)throw Error('世界书已发生变化，请重新打开预览后操作。');
  const copy=JSON.parse(JSON.stringify(card)),book=copy.data.character_book;
  const drop=new Set(edit.drop||[]),removed=book.entries.filter((e,i)=>drop.has(i));
  const order=edit.order||book.entries.map((_,index)=>index);
  if(!Array.isArray(order)||order.length!==book.entries.length||new Set(order).size!==order.length||order.some(index=>!Number.isInteger(index)||index<0||index>=book.entries.length))throw Error('排序列表无效，请重新打开预览');
  book.entries=order.filter(index=>!drop.has(index)).map(index=>book.entries[index]);
  let nextId=Math.max(0,...entries(card).map(e=>Number(e.id)||0),...entries(card).map(e=>Number(e.uid)||0))+1;
  for(const item of edit.add||[]){
   if(!String(item.title||'').trim()||!String(item.content||'').trim())throw Error('新增条目需要填写标题和正文。');
   book.entries.push(normalize({id:nextId++,comment:item.title.trim(),content:item.content.trim(),keys:String(item.keys||'').split(/[,，\n]/).map(s=>s.trim()).filter(Boolean),enabled:true,extensions:{rp_studio:{category:item.category||'world'}}}));
  }
  copy.data.extensions=copy.data.extensions||{};copy.data.extensions.rp_studio=copy.data.extensions.rp_studio||{};
  const meta=copy.data.extensions.rp_studio,state=meta.pipeline||{};
  const ids=new Set(removed.map(e=>String(e.id??e.uid??'')));
  const removedOutlines=(state.outline||[]).filter(o=>o.entryId!=null&&ids.has(String(o.entryId))).map(o=>o.id);
  state.outline=(state.outline||[]).filter(o=>!removedOutlines.includes(o.id));
  if(state.board){for(const id of removedOutlines)delete state.board.entries?.[id];for(const key of ['pending','deferred'])if(Array.isArray(state.board[key]))state.board[key]=state.board[key].flatMap(row=>{if(!Array.isArray(row.outlineIds)||!row.outlineIds.length)return [row];const outlineIds=row.outlineIds.filter(id=>!removedOutlines.includes(id));return outlineIds.length?[{...row,outlineIds}]:[];});}
  if(edit.renumber===true)renumber(copy);
  if(edit.sortValues===true)book.entries.forEach((entry,index)=>{entry.insertion_order=index+1;if('order' in entry)entry.order=index+1;if(entry.extensions&&'order' in entry.extensions)entry.extensions.order=index+1;if(entry.extensions&&'insertion_order' in entry.extensions)entry.extensions.insertion_order=index+1;});
  const orderChanged=Array.isArray(edit.order)&&edit.order.some((idx,pos)=>idx!==pos);
  if(removed.length||(edit.add||[]).length||orderChanged||edit.renumber||edit.sortValues)meta.worldbookReviewEdited=true;
  return copy;
 }
 function gate(card,onConfirm,opts={}){
  const Z=globalThis.Zaojing,list=entries(card),project=Z.integrationHost.projectId();
  const categories=Z.fullCard.cardPlan(Z.fullCard.meta(card).cardKind||'regular').categories;
  const render=text=>globalThis.MojanMarkdown?globalThis.MojanMarkdown.render(text):'<pre>'+esc(text)+'</pre>';
  const html='<section class="rp-gate rp-book-review"><h2>'+(opts.free?'':'确认点 3 · ')+'世界书预览</h2><p>已保存 '+list.length+' 条世界书。展开查看正文；上移、下移或输入目标位置调整顺序，跨页位置按完整列表计算。保存调整后仍会留在预览，确认后才继续制作。</p><div data-book-list>'
   +'</div><div data-book-additions></div><div class="wb-organize-options"><label><input type="checkbox" data-book-sort-values><span>同步排序值<small>按列表顺序排列同一插入位置的条目，不改放置位置。</small></span></label><label><input type="checkbox" data-book-renumber><span>重新连续编号<small>同步账本和大纲；正文中自写的编号引用需自行核对。</small></span></label></div><div class="rp-control-row"><button type="button" data-book-add>手动新增条目</button>'+(opts.free?'':'<button type="button" data-book-ai>用 AI 扩写新条目</button>')+'</div><p>删减可能影响原定字数目标；后续检查会提示，不会因在此删减而自动恢复原条目。</p><div class="rp-control-row"><button type="button" data-book-save>保存调整，继续预览</button><button type="button" class="primary" data-book-confirm>'+(opts.doneLabel||'确认世界书，继续制作')+'</button></div><p data-book-status role="status"></p></section>';
  return {html,wire(root){
   let current=card,busy=false;
   const browser=Z.entryBrowser.mount(root.querySelector('[data-book-list]'),list.map((e,i)=>({...e,sourceIndex:i,title:e.comment||e.name||'未命名条目',category:e.extensions?.rp_studio?.category||'',drop:false})),(entry,i)=>
    '<section class="rp-book-entry" data-entry-key="'+i+'">'+orderControls(i,list.length)+'<label class="rp-book-remove"><input type="checkbox" data-field="drop" '+(entry.drop?'checked':'')+'>删除</label><details class="rp-entry-detail"><summary><span class="rp-entry-number">'+(i+1)+'</span><strong>'+esc(entry.title)+'</strong><small>'+esc(Z.entryBrowser.label(entry.category))+' · '+String(entry.content||'').length+' 字</small></summary><div class="rp-entry-editor"><p class="rp-book-keys">ID '+esc(entry.id)+' · 排序值 '+esc(entry.insertion_order??entry.order??0)+' · 关键词：'+esc(keyText(entry.keys)||'未设置')+'</p><div class="ag-text ag-markdown">'+render(String(entry.content||'')||'（空正文）')+'</div></div></details></section>');
   const status=root.querySelector('[data-book-status]');
   root.onclick=event=>{const button=event.target.closest('[data-book-move],[data-book-to]');if(!button||busy)return;const row=button.closest('[data-entry-key]'),from=Number(row.dataset.entryKey),to=button.hasAttribute('data-book-to')?Number(row.querySelector('[data-book-position]').value)-1:from+Number(button.dataset.bookMove);if(browser.move(from,to))status.textContent='顺序已调整，点击保存后生效；内部 ID 不变。';else status.textContent='目标位置无效，请输入 1 到 '+list.length+'。';};
   function additions(){return [...root.querySelectorAll('[data-book-new]')].map(row=>({title:row.querySelector('[name=title]').value,content:row.querySelector('[name=content]').value,keys:row.querySelector('[name=keys]').value,category:row.querySelector('[name=category]').value}));}
   async function save(action){if(busy)return;busy=true;try{
    const edit={expected:signature(current),drop:browser.values().filter(entry=>entry.drop).map(entry=>entry.sourceIndex),order:browser.values().map(entry=>entry.sourceIndex),renumber:root.querySelector('[data-book-renumber]').checked,sortValues:root.querySelector('[data-book-sort-values]').checked,add:additions()};
    current=await (opts.save?opts.save(edit):Z.integrationHost.saveWorldbookReview(edit,project));
    if(action==='confirm'){onConfirm();return;}
    root.innerHTML=gate(current,onConfirm,opts).html;gate(current,onConfirm,opts).wire(root);
    root.querySelector('[data-book-status]').textContent='调整已保存，原版本可在版本历史中找回。';
    if(action==='ai')Z.integrationHost.openWorldbookReviewExpansion();
   }catch(error){status.textContent=error.message;}finally{busy=false;}}
   root.querySelector('[data-book-add]').onclick=()=>{const row=document.createElement('section');row.className='rp-outline-item';row.dataset.bookNew='';row.innerHTML='<h3>新增世界书条目</h3><label>标题<input name="title" type="text"></label><label>类目<select name="category">'+categories.map(c=>'<option value="'+esc(c)+'">'+esc(Z.entryBrowser.label(c))+'</option>').join('')+'</select></label><label>关键词（用逗号分隔）<input name="keys" type="text"></label><label>正文<textarea name="content" rows="7"></textarea></label><button type="button" data-book-cancel>取消新增</button>';row.querySelector('[data-book-cancel]').onclick=()=>row.remove();root.querySelector('[data-book-additions]').append(row);row.querySelector('input').focus();};
   root.querySelector('[data-book-save]').onclick=()=>save('preview');root.querySelector('[data-book-confirm]').onclick=()=>save('confirm');const ai=root.querySelector('[data-book-ai]');if(ai)ai.onclick=()=>save('ai');
  }};
 }
 return {signature,apply,gate,orderControls};
});
