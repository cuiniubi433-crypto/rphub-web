
document.addEventListener('DOMContentLoaded',()=>{
 const panel=document.querySelector('#home-workspace-prep'),prompt=document.querySelector('.prompt-panel');
 if(panel&&prompt){const details=document.createElement('details');details.className='free-reference-options';const summary=document.createElement('summary');summary.textContent='可选：参考已有卡片或本地资料';details.append(summary,panel);prompt.after(details);}
});
