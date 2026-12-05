(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(root){root.Zaojing=root.Zaojing||{};root.Zaojing.entryProgress=api;}})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const names={planned:'待写',writing:'正在写',checking:'质检中',draft:'草稿已保存，待质检',written:'已完成',flagged:'待处理',rejected:'已移除'};
 function rows(card,requests=[]){const m=card?.data?.extensions?.rp_studio||{},p=m.pipeline||{},entries=card?.data?.character_book?.entries||[],byId=new Map(entries.map(e=>[String(e.id),e]));
  return (p.outline||[]).map(o=>{const b=p.board?.entries?.[o.id],body=o.entryId!=null?byId.get(String(o.entryId)):null;
   const pattern=new RegExp('(^|[^a-zA-Z0-9_])'+String(o.id).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'([^a-zA-Z0-9_]|$)');
   const active=requests.filter(r=>pattern.test(r.phase)),writing=active.find(r=>/执笔|写手|重写|写作|补写/.test(r.phase)),checking=active.find(r=>/质检|审查|校对|索引/.test(r.phase));
   const saved=b?.status||o.status;let status=saved==='written'?'written':saved==='flagged'||saved==='blocked'?'flagged':saved==='rejected'?'rejected':m.simpleDrafts?.[o.id]||body?'draft':'planned';
   if(checking)status='checking';if(writing)status='writing';
   const detail=writing?.detail||checking?.detail||b?.lastIssue||'';
   return {id:o.id,title:o.title,scope:o.scope,category:o.category,status,statusLabel:names[status],targetChars:o.targetChars,chars:String(body?.content||m.simpleDrafts?.[o.id]?.raw?.content||'').length,detail,constant:body?.constant,extensions:body?.extensions};
  });
 }
 function mount(){const Z=globalThis.Zaojing,B=Z.entryBrowser,element=document.createElement('section');element.className='ag-entry-progress';let browser,last='';
  element.innerHTML='<h3>世界书制作清单</h3><p data-entry-totals></p><p data-entry-current></p><div data-entry-progress-browser></div>';
  return {element,update(card,requests){const list=rows(card,requests);element.hidden=!list.length;if(!list.length)return;
   // Request byte counters update elsewhere; avoid rebuilding the directory on every token.
   const signature=JSON.stringify(list.map(({detail,...row})=>row));if(signature===last)return;last=signature;
   const count=status=>list.filter(r=>r.status===status).length;
   element.querySelector('[data-entry-totals]').textContent='共 '+list.length+' 条 · 已完成 '+count('written')+' · 待写 '+count('planned')+' · 写作中 '+count('writing')+' · 质检中 '+count('checking')+' · 草稿待检 '+count('draft')+' · 待处理 '+count('flagged');
   const active=list.filter(r=>['writing','checking'].includes(r.status));element.querySelector('[data-entry-current]').textContent=active.length?'当前：'+active.map(r=>r.title+'（'+r.statusLabel+'）').join('、'):'当前没有已定位到具体条目的请求；以保存的条目状态为准。';
   if(browser){browser.update(list);return;}
   browser=B.mount(element.querySelector('[data-entry-progress-browser]'),list,(row,i)=>'<details class="rp-entry-detail" data-entry-key="'+i+'"><summary><span class="rp-entry-number">'+B.esc(row.id)+'</span><strong>'+B.esc(row.title)+'</strong><small class="ag-entry-state" data-state="'+row.status+'">'+row.statusLabel+'</small></summary><div class="rp-entry-editor"><p>已保存 '+row.chars+' 字 / 目标 '+row.targetChars+' 字</p><p>'+B.esc(row.scope||'')+'</p><p>'+B.esc(row.detail||'')+'</p></div></details>',{readOnly:true});
  }};
 }
 return {rows,mount};
});
