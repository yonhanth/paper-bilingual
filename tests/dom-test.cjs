// Run with NODE_PATH pointing to a test-only installation of jsdom.
const {JSDOM}=require('jsdom');
const fs=require('fs'),path=require('path'),assert=require('node:assert/strict');
const source=fs.readFileSync(path.join(__dirname,'../extension/content.js'),'utf8');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

async function scenario(html,url,expected) {
  const dom=new JSDOM(html,{url,runScripts:'outside-only',pretendToBeVisual:true});
  const win=dom.window,submitted=[],jobs=new Map();
  const nativeTimer=win.setTimeout.bind(win);
  win.setTimeout=(fn,ms,...args)=>nativeTimer(fn,ms===1000?5:ms,...args);
  win.Element.prototype.getClientRects=function(){return [{top:100,bottom:120}];};
  win.Element.prototype.getBoundingClientRect=function(){return {top:100,bottom:120};};
  win.chrome={runtime:{sendMessage:async message=>{
    if(message.type==='config')return {ok:true,data:{enabled:true,configured:true}};
    if(message.type==='health')return {ok:true,data:{ok:true}};
    if(message.type==='submit'){
      submitted.push(message.text);
      const id=String(submitted.length).padStart(32,'0');
      jobs.set(id,{text:message.text,polls:0});
      return {ok:true,data:{status:'pending',job_id:id}};
    }
    if(message.type==='poll'){
      assert(jobs.has(message.job_id),'job id was lost during polling');
      const job=jobs.get(message.job_id);
      if(job.polls++===0)return {ok:true,data:{status:'pending'}};
      return {ok:true,data:{status:'done',translation:'日本語訳 '+job.text}};
    }
    throw Error('unexpected request');
  }}};
  const originals=[...win.document.querySelectorAll('math,img')];
  const texts=[...win.document.querySelectorAll('p')].map(n=>n.textContent);
  win.eval(source);
  for(let i=0;i<100;i++){await sleep(100);if(win.document.querySelectorAll('.pb-ja-block').length===expected)break;}
  const count=win.document.querySelectorAll('.pb-ja-block').length;
  assert.equal(count,expected,'some paragraph structures were not translated');
  assert(submitted.some(t=>t.includes('⟦PB0⟧')),'math was not protected');
  assert(submitted.every(t=>!t.includes('<math')&&!t.includes('data:image')),'math/images were transmitted');
  assert(originals.every(n=>n.isConnected),'original math/image removed');
  assert(submitted.every(t=>!t.includes('Reference-only text')),'references translated');
  assert(!win.document.querySelector('.pb-ja-block script'),'executable HTML inserted');
  win.document.querySelector('.pb-ja-block').append(' mutation');
  await sleep(500);
  assert.equal(win.document.querySelectorAll('.pb-ja-block').length,count,'duplicate/retranslated translations');
  for(const p of [...win.document.querySelectorAll('p')].filter(n=>!n.closest('.pb-ja-block')))assert(texts.includes(p.textContent),'original text changed');
  dom.window.close();
  return {url,paragraphs:count,math_preserved:true,duplicates:false};
}
async function dynamicPage(enabled) {
  const dom=new JSDOM('<article><div class="hlFld-Fulltext"><p>Original paragraph.</p></div></article><aside>More</aside>',
    {url:'https://www.tandfonline.com/doi/full/10.123/example',runScripts:'outside-only'});
  const w=dom.window,d=w.document;
  w.Element.prototype.getClientRects=()=>[{}];
  w.chrome={runtime:{sendMessage:async m=>({ok:true,data:{enabled,configured:true,status:'done',translation:'訳 '+m.text}})}};
  w.eval(source);
  await sleep(350);
  d.querySelector('p').firstChild.data='Updated paragraph.';
  await sleep(400);
  assert.deepEqual([...d.querySelectorAll('.pb-ja-block')].map(n=>n.textContent),enabled?['訳 Updated paragraph.']:[]);
  w.dispatchEvent(new w.Event('beforeprint'));
  assert.equal(Boolean(d.querySelector('#pb-print-head')),enabled);
  assert.equal(d.querySelector('aside').dataset.pbPrint,enabled?'hide':undefined);
  w.dispatchEvent(new w.Event('afterprint'));
  assert(!d.querySelector('#pb-print-head,[data-pb-print]'));
  w.close();
}
(async()=>{
 await Promise.all([dynamicPage(true),dynamicPage(false)]);

 const a=await scenario(`<article class="ltx_document"><h1 class="ltx_title_document">A study of shared mobility</h1><div class="ltx_para"><p class="ltx_p">We optimize the objective <math><mi>x</mi><mo>+</mo><mi>y</mi></math> subject to capacity constraints.</p></div><p class="ltx_p">Results show improved accessibility for underserved communities.</p><figure><img src="data:image/png;base64,AA"><figcaption class="ltx_caption">Figure one: the study area.</figcaption></figure><section class="ltx_bibliography"><p class="ltx_p">Reference-only text should remain unchanged.</p></section></article>`,'https://arxiv.org/html/2604.11732v1',4);
 const b=await scenario(`<div id="body"><h2>Introduction to shared mobility</h2><div class="para"><p>We estimate demand with <span class="math"><math><mi>d</mi></math></span> and station capacity.</p></div><p>The proposed model improves the service rate.</p><div class="references"><p>Reference-only text should remain unchanged.</p></div></div>`,'https://www.sciencedirect.com/science/article/pii/TEST',3);
 const c=await scenario(`<div class="Abstracts"><section class="abstract"><h2>Abstract</h2><div id="spar0005" class="u-margin-s-bottom">This abstract describes a model for shared mobility and equitable access.</div></section></div><div id="body"><section><h2>Highlights</h2><ul><li><span>We compare alternative station layouts.</span></li><li>We evaluate accessibility for each demand group.</li></ul></section><section><h2>Introduction</h2><div id="sp0005">We optimize <span class="math"><math><mi>x</mi></math></span> under capacity constraints.</div><div class="u-margin-s-bottom"><div class="para" id="sp0010">The proposed model balances efficiency and equitable access.</div></div></section><section id="bibliography"><div id="sp9999">Reference-only text should remain unchanged.</div></section></div>`,'https://www.sciencedirect.com/science/article/pii/DIV_PARAGRAPHS',8);
 console.log(JSON.stringify({passed:true,dynamicAndPrint:true,scenarios:[a,b,c]},null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
