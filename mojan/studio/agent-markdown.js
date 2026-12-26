/* Render presentation only; stored messages remain unchanged. Raw HTML is disabled. */
(()=>{
 'use strict';
 const md=window.markdownit({html:false,breaks:true,linkify:false,maxNesting:20});
 const TEX_CMD_MAP={
  times:'×',sim:'∼',cdot:'·',div:'÷',pm:'±',mp:'∓',approx:'≈',cong:'≅',
  le:'≤',leq:'≤',ge:'≥',geq:'≥',ne:'≠',neq:'≠',equiv:'≡',propto:'∝',ll:'≪',gg:'≫',
  to:'→',rightarrow:'→',leftarrow:'←',leftrightarrow:'↔',Rightarrow:'⇒',Leftarrow:'⇐',Leftrightarrow:'⇔',mapsto:'↦',
  infty:'∞',deg:'°',circ:'°',prime:'′',partial:'∂',nabla:'∇',
  sum:'∑',prod:'∏',int:'∫',oint:'∮',in:'∈',notin:'∉',ni:'∋',
  subset:'⊂',supset:'⊃',subseteq:'⊆',supseteq:'⊇',cup:'∪',cap:'∩',emptyset:'∅',varnothing:'∅',
  forall:'∀',exists:'∃',neg:'¬',land:'∧',lor:'∨',therefore:'∴',because:'∵',
  ldots:'…',cdots:'⋯',dots:'…',vdots:'⋮',
  alpha:'α',beta:'β',gamma:'γ',delta:'δ',epsilon:'ε',varepsilon:'ε',zeta:'ζ',eta:'η',
  theta:'θ',vartheta:'θ',iota:'ι',kappa:'κ',lambda:'λ',mu:'μ',nu:'ν',xi:'ξ',
  pi:'π',varpi:'ϖ',rho:'ρ',sigma:'σ',varsigma:'ς',tau:'τ',upsilon:'υ',
  phi:'φ',varphi:'φ',chi:'χ',psi:'ψ',omega:'ω',
  Gamma:'Γ',Delta:'Δ',Theta:'Θ',Lambda:'Λ',Xi:'Ξ',Pi:'Π',Sigma:'Σ',Upsilon:'Υ',Phi:'Φ',Psi:'Ψ',Omega:'Ω',
  quad:' ',qquad:'  ',hbar:'ℏ',ell:'ℓ',Re:'ℜ',Im:'ℑ',aleph:'ℵ'
 };
 const TEX_TEXT_WRAPPERS=new Set(['text','mathrm','mathbf','mathit','mathsf','mathtt','mathcal','mathbb','operatorname','boldsymbol','bm']);
 const TEX_IGNORE_CMDS=new Set(['left','right','big','Big','bigg','Bigg','displaystyle','textstyle','scriptstyle','limits','nolimits']);
 const looksLikeMath=(body)=>{
  if(!body||body.length>600||/^\s|\s$/.test(body)||body.includes('\n'))return false;
  if(/[\\^_]/.test(body))return true;
  if(/^\d+(?:[.,]\d+)?$/.test(body.trim()))return false;
  return /(?:[a-zA-Z\u0370-\u03ff]\s*[=+\-*/<>]|^[\-+±]?\s*[a-zA-Z0-9.)]+\s*[=<>])/.test(body);
 };
 const isEscapedAt=(src,idx)=>{
  let count=0;
  for(let i=idx-1;i>=0&&src[i]==='\\';i--)count++;
  return count%2===1;
 };
 const findClosingDollar=(src,start,doubleDollar)=>{
  const delim=doubleDollar?'$$':'$';
  let pos=start;
  while(pos<src.length){
   const hit=src.indexOf(delim,pos);
   if(hit<0)return -1;
   if(isEscapedAt(src,hit)){pos=hit+1;continue;}
   if(!doubleDollar&&src[hit+1]==='$'){pos=hit+2;continue;}
   return hit;
  }
  return -1;
 };
 const findClosingEscaped=(src,start,closeSeq)=>{
  let pos=start;
  while(pos<src.length){
   const hit=src.indexOf(closeSeq,pos);
   if(hit<0)return -1;
   if(isEscapedAt(src,hit)){pos=hit+1;continue;}
   return hit;
  }
  return -1;
 };
 const readBraceGroup=(src,pos)=>{
  while(pos<src.length&&src[pos]===' ')pos++;
  if(pos>=src.length||src[pos]!=='{')return null;
  let depth=1,i=pos+1;
  while(i<src.length&&depth>0){
   if(src[i]==='\\'&&i+1<src.length){i+=2;continue;}
   if(src[i]==='{')depth++;
   else if(src[i]==='}')depth--;
   i++;
  }
  if(depth!==0)return null;
  return {content:src.slice(pos+1,i-1),next:i};
 };
 const readScriptArg=(src,pos)=>{
  while(pos<src.length&&src[pos]===' ')pos++;
  if(pos>=src.length)return {html:'',next:pos};
  if(src[pos]==='{'){
   const grp=readBraceGroup(src,pos);
   if(grp)return {html:renderLatexInner(grp.content),next:grp.next};
  }
  if(src[pos]==='\\'){
   const m=src.slice(pos+1).match(/^([a-zA-Z]+|.)/);
   if(m){
    const cmd=m[1];
    return {html:renderCommand(cmd),next:pos+1+cmd.length};
   }
  }
  return {html:md.utils.escapeHtml(src[pos]),next:pos+1};
 };
 const renderCommand=(cmd)=>{
  if(cmd===','||cmd===';'||cmd===':'||cmd===' '||cmd==='!')return cmd==='!'?'':' ';
  if(cmd==='%'||cmd==='{'||cmd==='}'||cmd==='_'||cmd==='$'||cmd==='#'||cmd==='&')return md.utils.escapeHtml(cmd);
  if(cmd==='\\')return '<br>';
  if(TEX_CMD_MAP[cmd]!==undefined)return md.utils.escapeHtml(TEX_CMD_MAP[cmd]);
  if(TEX_IGNORE_CMDS.has(cmd))return '';
  return md.utils.escapeHtml(cmd);
 };
 const renderLatexInner=(raw,depth=0)=>{
  if(depth>16)return md.utils.escapeHtml(raw);
  const src=String(raw??'');
  let out='',i=0;
  while(i<src.length){
   const ch=src[i];
   if(ch==='\\'){
    const m=src.slice(i+1).match(/^([a-zA-Z]+|[^a-zA-Z])/);
    if(!m){out+=md.utils.escapeHtml('\\');i++;continue;}
    const cmd=m[1];
    i+=1+cmd.length;
    if(TEX_TEXT_WRAPPERS.has(cmd)){
     const grp=readBraceGroup(src,i);
     if(grp){out+=md.utils.escapeHtml(grp.content);i=grp.next;continue;}
    }
    if(cmd==='frac'||cmd==='dfrac'||cmd==='tfrac'){
     const num=readBraceGroup(src,i);
     const den=num?readBraceGroup(src,num.next):null;
     if(num&&den){
      out+=`<span class="ag-frac"><span class="ag-frac-num">${renderLatexInner(num.content,depth+1)}</span><span class="ag-frac-den">${renderLatexInner(den.content,depth+1)}</span></span>`;
      i=den.next;
      continue;
     }
    }
    if(cmd==='sqrt'){
     if(src[i]==='['){
      const endOpt=src.indexOf(']',i+1);
      if(endOpt>i){
       const root=src.slice(i+1,endOpt);
       out+=`<sup>${renderLatexInner(root,depth+1)}</sup>`;
       i=endOpt+1;
      }
     }
     const grp=readBraceGroup(src,i);
     if(grp){
      out+=`√(${renderLatexInner(grp.content,depth+1)})`;
      i=grp.next;
      continue;
     }
     out+='√';
     continue;
    }
    if(cmd==='overline'||cmd==='hat'||cmd==='vec'||cmd==='bar'){
     const grp=readBraceGroup(src,i);
     if(grp){out+=`<span class="ag-math-accent">${renderLatexInner(grp.content,depth+1)}</span>`;i=grp.next;continue;}
    }
    out+=renderCommand(cmd);
    continue;
   }
   if(ch==='^'||ch==='_'){
    const arg=readScriptArg(src,i+1);
    const tag=ch==='^'?'sup':'sub';
    out+=`<${tag}>${arg.html}</${tag}>`;
    i=arg.next;
    continue;
   }
   if(ch==='{'){
    const grp=readBraceGroup(src,i);
    if(grp){out+=renderLatexInner(grp.content,depth+1);i=grp.next;continue;}
   }
   if(ch==='}'){i++;continue;}
   out+=md.utils.escapeHtml(ch);
   i++;
  }
  return out;
 };
 md.inline.ruler.before('escape','mojan-math',(state,silent)=>{
  const src=state.src,pos=state.pos;
  if(isEscapedAt(src,pos))return false;
  let body='',endPos=-1,isBlock=false;
  if(src[pos]==='$'){
   if(src[pos+1]==='$'){
    const close=findClosingDollar(src,pos+2,true);
    if(close<0)return false;
    body=src.slice(pos+2,close).trim();
    if(!body||body.length>2000)return false;
    isBlock=true;
    endPos=close+2;
   }else{
    const close=findClosingDollar(src,pos+1,false);
    if(close<0)return false;
    body=src.slice(pos+1,close);
    if(!looksLikeMath(body))return false;
    if(close+1<src.length&&/\d/.test(src[close+1]))return false;
    endPos=close+1;
   }
  }else if(src[pos]==='\\'&&(src[pos+1]==='('||src[pos+1]==='[')){
   const isBracket=src[pos+1]==='[';
   const close=findClosingEscaped(src,pos+2,isBracket?'\\]':'\\)');
   if(close<0)return false;
   body=src.slice(pos+2,close).trim();
   if(!body||body.length>2000)return false;
   isBlock=isBracket;
   endPos=close+2;
  }else{
   return false;
  }
  if(!silent){
   const token=state.push('mojan_math','',0);
   token.content=body;
   token.meta={block:isBlock};
  }
  state.pos=endPos;
  return true;
 });
 md.renderer.rules.mojan_math=(tokens,i)=>{
  const tok=tokens[i];
  const inner=renderLatexInner(tok?.content||'');
  return tok?.meta?.block?`<span class="ag-math ag-math-block">${inner}</span>`:`<span class="ag-math">${inner}</span>`;
 };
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
 const renderCodeBox=(rawCode,rawLang)=>{
  const lang=String(rawLang||'').trim().split(/\s+/)[0]||'text';
  const safeLang=md.utils.escapeHtml(lang);
  const codeHtml=md.utils.escapeHtml(String(rawCode??''));
  return `<div class="ag-code-block" data-lang="${safeLang}"><div class="ag-code-head"><span class="ag-code-lang">${safeLang}</span><button type="button" class="ag-code-copy" data-ag="copy-code">复制</button></div><pre><code class="language-${safeLang}">${codeHtml}</code></pre></div>\n`;
 };
 md.renderer.rules.fence=(tokens,i)=>renderCodeBox(tokens[i]?.content,tokens[i]?.info);
 md.renderer.rules.code_block=(tokens,i)=>renderCodeBox(tokens[i]?.content,'text');
 window.MojanMarkdown={render:text=>md.render(String(text??''))};
})();
