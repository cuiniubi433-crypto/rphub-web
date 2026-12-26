
(()=>{
  'use strict';
  const q=(selector,root=document)=>root.querySelector(selector);
  const qa=(selector,root=document)=>[...root.querySelectorAll(selector)];
  const trimText=value=>String(value??'').trim();
  const textLength=value=>trimText(value).length;
  const formatCount=value=>new Intl.NumberFormat('zh-CN').format(value);
  const setText=(node,value)=>{if(node&&node.textContent!==value)node.textContent=value};
  const textDelta=(before,after)=>{
    const beforeCount=textLength(before),afterCount=textLength(after),delta=afterCount-beforeCount;
    const percent=beforeCount?delta/beforeCount*100:null;
    return{beforeCount,afterCount,delta,percent,destructive:beforeCount>=200&&delta<0&&Math.abs(percent)>=30};
  };

  let deleteArm=null;
  let deleteArmTimer=0;
  let loreSelectionMode=false;
  const selectedLoreIndexes=new Set();
  let enhanceScheduled=false;
  let lastDiffRequirement='';
  let restorePromptTimer=0;
  const openNewest={regex:false,ui:false};

  function cancelDeleteArm(){
    clearTimeout(deleteArmTimer);
    if(deleteArm?.button?.isConnected){
      deleteArm.button.classList.remove('is-confirming-delete');
      deleteArm.button.textContent=deleteArm.originalText;
      deleteArm.guide?.remove();
      deleteArm.button.removeAttribute('aria-describedby');
    }
    deleteArm=null;
  }

  function armDelete(button,key){
    cancelDeleteArm();
    const guide=document.createElement('span');
    const guideId='delete-guide-'+Math.random().toString(36).slice(2);
    guide.id=guideId;
    guide.className='delete-confirm-guide';
    guide.setAttribute('role','status');
    guide.setAttribute('aria-live','polite');
    guide.textContent='5 秒内再次点击确认删除；点击其他位置可取消。';
    button.insertAdjacentElement('afterend',guide);
    deleteArm={button,key,guide,originalText:button.textContent,expiresAt:Date.now()+5000};
    button.classList.add('is-confirming-delete');
    button.textContent='再次点击确认删除';
    button.setAttribute('aria-describedby',guideId);
    deleteArmTimer=setTimeout(cancelDeleteArm,5000);
    button.focus({preventScroll:true});
  }

  function moduleText(item){
    if(item.classList.contains('lore-item'))return q('[data-field="content"]',item)?.value||'';
    if(item.classList.contains('regex-item'))return q('[data-field="replacement"]',item)?.value||'';
    if(item.classList.contains('ui-item'))return qa('textarea',item).map(field=>field.value).join('\n');
    return'';
  }

  const shellRow=item=>item.classList.contains('lore-item')&&item.dataset.loreBuilt!=='1'?globalThis.Zaojing?.integrationHost?.getLoreRows?.()[Number(item.dataset.loreSourceIndex)]:null;
  function moduleName(item){
    const row=shellRow(item);if(row)return trimText(row.comment)||'未命名条目';
    const selector=item.classList.contains('regex-item')?'[data-field="name"]':item.classList.contains('ui-item')?'[data-field="name"]':'[data-field="comment"]';
    return trimText(q(selector,item)?.value)||'未命名条目';
  }

  function updateModuleMeasurement(item){
    const count=formatCount(textLength(moduleText(item)));
    qa('.live-char-count',item).forEach(node=>setText(node,`${count} 字`));
    const title=q('.module-collapse-title strong',item);
    setText(title,moduleName(item));
    const enabled=q('[data-field="enabled"]',item);
    const status=q('.module-status-chip',item);
    if(status&&enabled){
      const on=enabled.checked;
      setText(status,on?'已启用':'已停用');
      status.classList.toggle('is-enabled',on);
    }
  }

  function makeCollapse(item,type,index){
    if(item.tagName==='DETAILS'||item.dataset.collapseEnhanced==='true')return item;
    const details=document.createElement('details');
    [...item.attributes].forEach(attribute=>details.setAttribute(attribute.name,attribute.value));
    details.dataset.collapseEnhanced='true';
    if(openNewest[type]&&index===qa(type==='regex'?'.regex-item':'.ui-item',item.parentElement).length-1){
      details.open=true;
      openNewest[type]=false;
    }
    const enabled=q('[data-field="enabled"]',item)?.checked!==false;
    const name=moduleName(item);
    const descriptor=type==='regex'?'匹配与替换规则':'RP-Hub UI 模板';
    const summary=document.createElement('summary');
    summary.className='module-collapse-summary';
    summary.innerHTML=`<span class="module-collapse-title"><strong></strong><small>${descriptor} · 第 ${index+1} 项</small></span><span class="module-collapse-meta"><span class="module-status-chip${enabled?' is-enabled':''}">${enabled?'已启用':'已停用'}</span><span class="module-char-count live-char-count"></span></span><span class="module-collapse-chevron" aria-hidden="true">⌄</span>`;
    q('.module-collapse-title strong',summary).textContent=name;
    const body=document.createElement('div');
    body.className='module-collapse-body';
    while(item.firstChild)body.append(item.firstChild);
    details.append(summary,body);
    item.replaceWith(details);
    updateModuleMeasurement(details);
    return details;
  }

  document.addEventListener('rp-lore-built',()=>enhanceLoreItems());
  function enhanceLoreItems(){
    qa('.lore-item').forEach((item,index)=>{
      const summary=q('.lore-summary',item);
      if(!summary)return;
      if(!q('.live-char-count',summary)){
        const small=q('.lore-summary-title small',summary);
        const dot=document.createElement('span');dot.textContent='·';dot.setAttribute('aria-hidden','true');
        const count=document.createElement('span');count.className='live-char-count';
        small?.append(dot,count);
      }
      if(!q('.lore-select-wrap',summary)){
        const wrap=document.createElement('span');wrap.className='lore-select-wrap';
        const box=document.createElement('input');box.type='checkbox';box.dataset.loreSelect=String(item.dataset.loreSourceIndex??index);box.setAttribute('aria-label',`选择${moduleName(item)}`);box.checked=selectedLoreIndexes.has(Number(box.dataset.loreSelect));
        box.addEventListener('click',event=>event.stopPropagation());
        box.addEventListener('change',()=>{const sourceIndex=Number(box.dataset.loreSelect);box.checked?selectedLoreIndexes.add(sourceIndex):selectedLoreIndexes.delete(sourceIndex);item.classList.toggle('is-selected',box.checked);renderLoreBulkBar()});
        wrap.append(box);summary.prepend(wrap);
      }
      item.classList.toggle('is-selected',selectedLoreIndexes.has(Number(item.dataset.loreSourceIndex)));
      updateModuleMeasurement(item);
    });
  }

  function ensureLoreBulkControls(){
    const panel=q('[data-creator-panel="worldbook"]');
    if(!panel)return;
    const actions=q('.panel-title .stack',panel);
    if(actions&&!q('[data-lore-selection-toggle]',actions)){
      const button=document.createElement('button');button.type='button';button.className='secondary';button.dataset.loreSelectionToggle='true';button.textContent='多选条目';
      button.addEventListener('click',()=>{cancelDeleteArm();loreSelectionMode=!loreSelectionMode;if(!loreSelectionMode)selectedLoreIndexes.clear();renderLoreBulkBar()});
      actions.prepend(button);
    }
    if(!q('.lore-bulk-toolbar',panel)){
      const bar=document.createElement('section');bar.className='lore-bulk-toolbar';bar.setAttribute('aria-label','世界书批量操作');
      bar.innerHTML='<span class="lore-bulk-status" role="status" aria-live="polite"></span><button type="button" class="secondary" data-lore-select-visible>选择当前可见</button><button type="button" class="secondary" data-lore-clear-selection>清空选择</button><button type="button" class="text-button bulk-delete-button" data-lore-bulk-delete disabled>删除已选</button>';
      q('.lore-filter-bar',panel)?.insertAdjacentElement('beforebegin',bar);
      q('[data-lore-select-visible]',bar).addEventListener('click',()=>{qa('.lore-item:not([hidden])',panel).forEach(item=>selectedLoreIndexes.add(Number(item.dataset.loreSourceIndex)));renderLoreBulkBar()});
      q('[data-lore-clear-selection]',bar).addEventListener('click',()=>{selectedLoreIndexes.clear();renderLoreBulkBar()});
      q('[data-lore-bulk-delete]',bar).addEventListener('click',async event=>{
        const button=event.currentTarget;if(!selectedLoreIndexes.size)return;
        const key='lore:bulk:'+qa([...selectedLoreIndexes].map(i=>`.lore-item[data-lore-source-index="${i}"]`).join(',')).length;
        if(deleteArm?.key!==key||deleteArm.expiresAt<Date.now()){armDelete(button,key);return}
        cancelDeleteArm();
        const indexes=[...selectedLoreIndexes].sort((a,b)=>b-a);
        const names=indexes.map(index=>moduleName(q(`.lore-item[data-lore-source-index="${index}"]`))).filter(Boolean);
        const preview=names.slice(0,5).join('、')+(names.length>5?` 等 ${names.length} 条`:'');
        if(!await (globalThis.Zaojing?.uiDialog?.confirm?globalThis.Zaojing.uiDialog.confirm(`最后确认：删除 ${indexes.length} 条世界书？\n${preview}\n此操作会立即从当前编辑内容中移除这些条目。`,{title:'删除世界书',okText:'确认删除',danger:true}):Promise.resolve(window.confirm(`最后确认：删除 ${indexes.length} 条世界书？\n${preview}\n此操作会立即从当前编辑内容中移除这些条目。`))))return;
        globalThis.Zaojing.integrationHost.removeLore(indexes);
        selectedLoreIndexes.clear();loreSelectionMode=false;setTimeout(enhanceAll,0);
      });
    }
    renderLoreBulkBar();
  }

  function renderLoreBulkBar(){
    const panel=q('[data-creator-panel="worldbook"]');if(!panel)return;
    panel.classList.toggle('lore-selection-mode',loreSelectionMode);
    const toggle=q('[data-lore-selection-toggle]',panel);setText(toggle,loreSelectionMode?'退出多选':'多选条目');
    const bar=q('.lore-bulk-toolbar',panel);if(bar){bar.classList.toggle('is-active',loreSelectionMode);setText(q('.lore-bulk-status',bar),`已选择 ${selectedLoreIndexes.size} 条；筛选隐藏项不会被自动选择。`);q('[data-lore-bulk-delete]',bar).disabled=!selectedLoreIndexes.size}
    qa('.lore-item',panel).forEach(item=>{const index=Number(item.dataset.loreSourceIndex),box=q('[data-lore-select]',item);if(box)box.checked=selectedLoreIndexes.has(index);item.classList.toggle('is-selected',selectedLoreIndexes.has(index))});
  }

  function addDiffMeasurements(){
    qa('.diff-entry-pair').forEach(pair=>{
      if(pair.dataset.lengthEnhanced==='true')return;
      const before=q('.diff-before pre',pair)?.textContent||'';
      const after=q('.diff-after pre',pair)?.textContent||'';
      const stats=textDelta(before,after);
      const summary=document.createElement('div');summary.className='diff-length-summary';
      const direction=stats.delta>0?'增加':stats.delta<0?'减少':'无变化';
      const signed=Math.abs(stats.delta);
      const percent=stats.percent===null?'':`（${stats.percent>0?'+':''}${stats.percent.toFixed(1)}%）`;
      summary.innerHTML=`<span>对比内容（含字段结构）：原 <strong>${formatCount(stats.beforeCount)}</strong> 字符 → 新 <strong>${formatCount(stats.afterCount)}</strong> 字符</span><span class="${stats.delta<0?'is-negative':stats.delta>0?'is-positive':''}">${direction} ${formatCount(signed)} 字符${percent}</span>`;
      pair.insertBefore(summary,q('.diff-columns',pair));
      if(stats.destructive){const warning=document.createElement('p');warning.className='diff-destructive-warning';warning.textContent='防误删提醒：AI 提议的对比内容减少了 '+Math.abs(stats.percent).toFixed(1)+'%，尚未应用。这不是要求你删减；如果没有要求缩写，请取消勾选这一项。';summary.insertAdjacentElement('afterend',warning)}
      pair.dataset.lengthEnhanced='true';
    });
  }

  function isSummaryTask(requirement){return/(参考|参照|按照|以.+为模板|统一.+格式|重构)/i.test(requirement)&&!/(新增|新建|添加)/.test(requirement)}
  function validateDiffCoverage(){
    const preview=q('#diff-preview');if(!preview||!q('.diff-review-list',preview)||q('.diff-coverage',preview))return;
    const cards=qa('.diff-card',preview),paths=cards.map(card=>q('b',card)?.textContent||'');
    const missing=[];
    if(/(UI|界面|模板|布局)/i.test(lastDiffRequirement)&&!paths.some(path=>path.includes('data.uiTemplates')))missing.push('要求涉及 UI/界面布局，但本次没有 UI 模板修改');
    if(/(正则|regex)/i.test(lastDiffRequirement)&&!paths.some(path=>path.includes('regex_scripts')))missing.push('要求涉及正则，但本次没有正则修改');
    if(/(世界书|角色档案|条目)/i.test(lastDiffRequirement)&&!paths.some(path=>path.includes('character_book.entries')))missing.push('要求涉及世界书条目，但本次没有世界书修改');
    let suspicious=0;
    if(isSummaryTask(lastDiffRequirement))cards.forEach(card=>{
      const before=q('.diff-before pre',card)?.textContent||'',after=q('.diff-after pre',card)?.textContent||'';
      const looksNew=before.includes('新增条目')||before.trim()==='';
      const looksGeneric=/(统一|重构|整理|规范).{0,8}(角色档案|格式|模板)/.test(after);
      if(looksNew&&looksGeneric){suspicious++;card.classList.add('is-suspicious');const checkbox=q('[data-diff-index]',card);if(checkbox)checkbox.checked=false;const note=document.createElement('p');note.className='diff-suspicious-note';note.textContent='已取消默认勾选：这像是新建任务概括条目，而不是原位更新目标档案。';card.append(note)}
    });
    if(isSummaryTask(lastDiffRequirement)&&paths.some(path=>path.includes('character_book.entries'))&&cards.every(card=>(q('.diff-before pre',card)?.textContent||'').includes('新增条目')))missing.push('原位重构请求只产生了新增条目，没有识别到目标条目的原位更新');
    const coverage=document.createElement('section');coverage.className='diff-coverage'+(missing.length||suspicious?' is-partial':'');coverage.setAttribute('role','status');coverage.innerHTML=`<h4>${missing.length||suspicious?'要求覆盖情况 · 部分完成':'要求覆盖情况 · 已覆盖'}</h4><p>${missing.length?missing.join('；'):'已找到与要求对应的修改路径'}${suspicious?`；另有 ${suspicious} 项可疑新增已取消默认勾选`:''}</p>`;
    q('.diff-summary',preview)?.insertAdjacentElement('afterend',coverage);
  }

  function extractReferenceContext(requirement){
    const patterns=[/参考\s*[“"《]?([^”"》\n，。；]{1,24}?)[”"》]?(?:的|中|里)/,/按照\s*[“"《]?([^”"》\n，。；]{1,24}?)[”"》]?(?:的|格式)/,/以\s*[“"《]?([^”"》\n，。；]{1,24}?)[”"》]?\s*为模板/];
    const match=patterns.map(pattern=>requirement.match(pattern)).find(Boolean);if(!match)return'';
    const ref=trimText(match[1]);
    const hits=qa('.lore-item').filter(item=>moduleName(item).includes(ref)||trimText(shellRow(item)?(shellRow(item).keys||[]).join(', '):q('[data-field="keys"]',item)?.value).includes(ref));
    if(hits.length!==1)return`\n【参考对象定位】用户点名“${ref}”，当前世界书匹配 ${hits.length} 条。不得猜测；如果无法唯一定位，必须在摘要中明确说明未覆盖，不得新建替代条目。`;
    const item=hits[0],content=shellRow(item)?String(shellRow(item).content||''):q('[data-field="content"]',item)?.value||'';
    return`\n【锁定参考条目】参考对象“${ref}”唯一匹配“${moduleName(item)}”。以下完整内容只用于提取档案结构与字段顺序，不是新增目标：\n${content}\n【原位修改硬约束】必须按稳定 id 或唯一名称更新用户指定的其他既有条目；除非用户明确要求新增，否则禁止创建“统一角色档案”“角色档案重构”“统一格式”等任务概括条目。`;
  }

  function strengthenDiffPrompt(event){
    const trigger=event.target.closest('[data-action="generate-diff"],[data-quick-diff]');if(!trigger)return;
    const prompt=q('#diff-prompt');
    const requirement=trigger.dataset.quickDiff||prompt?.value||'';
    lastDiffRequirement=trimText(requirement);
    if(!prompt||trigger.dataset.quickDiff||!trimText(requirement))return;
    const original=prompt.value;
    const reference=extractReferenceContext(original);
    const locked=isSummaryTask(original)?'\n【修改类型】这是参照既有内容进行原位重构的任务。参考项是模板，目标项是被修改对象；没有明确新增要求时，changes 中不得出现新的概括性条目。':'';
    prompt.value=original+locked+reference+'\n【完整性自检】逐项核对用户要求中的界面/布局、内容补充、目标对象和参考对象；没有产生对应修改的要求必须在 summary 中明确列为“未覆盖”，不得宣称完整完成。';
    clearTimeout(restorePromptTimer);restorePromptTimer=setTimeout(()=>{if(prompt.isConnected)prompt.value=original},0);
  }

  function enhanceAll(){
    if(enhanceScheduled)return;enhanceScheduled=true;
    requestAnimationFrame(()=>{
      enhanceScheduled=false;
      ensureLoreBulkControls();enhanceLoreItems();
      qa('.regex-item').forEach((item,index)=>makeCollapse(item,'regex',index));
      qa('.ui-item').forEach((item,index)=>makeCollapse(item,'ui',index));
      addDiffMeasurements();validateDiffCoverage();renderLoreBulkBar();
    });
  }

  document.addEventListener('click',event=>{
    strengthenDiffPrompt(event);
    const add=event.target.closest('[data-action="add-regex"],[data-action="add-ui"]');if(add)openNewest[add.dataset.action==='add-regex'?'regex':'ui']=true;
    const remove=event.target.closest('[data-remove]');
    if(remove){
      const key=`${remove.dataset.remove}:${remove.dataset.index}`;
      if(deleteArm?.key===key&&deleteArm.expiresAt>=Date.now()){cancelDeleteArm();return}
      event.preventDefault();event.stopImmediatePropagation();armDelete(remove,key);return;
    }
    if(deleteArm&&!event.target.closest('.delete-confirm-guide')&&!event.target.closest('.is-confirming-delete'))cancelDeleteArm();
  },true);

  document.addEventListener('input',event=>{const item=event.target.closest('.lore-item,.regex-item,.ui-item');if(item)updateModuleMeasurement(item)});
  document.addEventListener('change',event=>{const item=event.target.closest('.lore-item,.regex-item,.ui-item');if(item)updateModuleMeasurement(item)});
  // The chat and progress text redraw constantly and contain no editor items, so they must not re-measure the whole worldbook.
  const editorChange=r=>{const e=r.target;if(!e.closest)return true;if(e.closest('#rp-generation-progress,#rp-token-usage'))return false;return !e.closest('#lh-agent')||!!e.closest('.ag-editor');};
  const observer=new MutationObserver(records=>{if(records.some(editorChange))enhanceAll();});observer.observe(document.body,{childList:true,subtree:true});
  enhanceAll();
})();
