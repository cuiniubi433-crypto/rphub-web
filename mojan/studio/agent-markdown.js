/* Render presentation only; stored messages remain unchanged. Raw HTML is disabled. */
(()=>{
 'use strict';
 const md=window.markdownit({html:false,breaks:true,linkify:false,maxNesting:20});
 // Accept only a bare line break, including in table cells, never arbitrary HTML.
 md.inline.ruler.before('text','mojan-break',(state,silent)=>{
  const match=state.src.slice(state.pos).match(/^<br\s*\/?\s*>/i);
  if(!match)return false;
  if(!silent)state.push('hardbreak','br',0);
  state.pos+=match[0].length;return true;
 });
 const link=md.renderer.rules.link_open||((tokens,i,options,env,self)=>self.renderToken(tokens,i,options));
 md.renderer.rules.link_open=(tokens,i,options,env,self)=>{
  tokens[i].attrSet('target','_blank');tokens[i].attrSet('rel','noopener noreferrer');
  return link(tokens,i,options,env,self);
 };
 // Model-supplied images should not silently load tracking URLs.
 md.renderer.rules.image=(tokens,i)=>md.utils.escapeHtml(tokens[i].content||'[图片]');
 md.renderer.rules.table_open=()=>'<div class="ag-table-scroll" tabindex="0" role="region" aria-label="表格（可横向滚动）"><table>\n';
 md.renderer.rules.table_close=()=>'</table></div>\n';
 window.MojanMarkdown={render:text=>md.render(String(text??''))};
})();
