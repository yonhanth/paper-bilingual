const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('node:assert/strict');
const code=fs.readFileSync(path.join(__dirname,'../extension/background.js'),'utf8');
let listener,endpoint='http://127.0.0.1:18787',calls=[];
const config={endpoint,token:'a-test-token-not-a-real-secret',enabled:true};
const context={URL,AbortSignal,Set,Error,JSON,chrome:{
  runtime:{id:'test-extension',getURL:name=>'chrome-extension://test-extension/'+name,onMessage:{addListener:fn=>listener=fn},openOptionsPage:async()=>{}},
  storage:{local:{get:async()=>({...config,endpoint})}}
},fetch:async(url,options)=>{
  if(url.startsWith('chrome-extension:'))return {json:async()=>config};
  calls.push({url,options});return {ok:true,json:async()=>({ok:true,status:'pending',job_id:'a'.repeat(32)})};
}};
vm.runInNewContext(code,context);
const sender={id:'test-extension',url:'https://arxiv.org/html/2604.11732v1',tab:{id:1}};
const send=(message,from=sender)=>new Promise(resolve=>listener(message,from,resolve));
(async()=>{
 let r=await send({type:'submit',text:'English paragraph for translation.'});
 assert(r.ok);assert.equal(calls.length,1);assert.equal(calls[0].options.credentials,'omit');
 assert(calls[0].options.headers.Authorization.startsWith('Bearer '));
 r=await send({type:'submit',text:'English paragraph.'},{...sender,url:'https://unrelated.example/'});
 assert(!r.ok);assert.equal(calls.length,1);
 r=await send({type:'poll',job_id:'../../health'});assert(!r.ok);assert.equal(calls.length,1);
 const options={...sender,url:'chrome-extension://test-extension/options.html'};
 for (const from of [options, {...options,tab:undefined}]) {
   assert((await send({type:'health'},from)).ok);
   assert(!(await send({type:'submit',text:'Test sentence.'},from)).ok);
 }
 endpoint='http://unrelated.example:18787';
 assert((await send({type:'health'})).ok);
 assert(calls.every(c=>c.url.startsWith('http://127.0.0.1:18787/') && c.options.redirect==='error'));
 config.enabled=false;
 assert(!(await send({type:'submit',text:'Test sentence.'})).ok);
 assert((await send({type:'health'},options)).ok);
 config.enabled=true;
 r=await send({type:'submit',text:'x'.repeat(16001)});assert(!r.ok);
 console.log(JSON.stringify({passed:true,checks:['authenticated fetch','cookies omitted','unsupported page rejected','job path validation','endpoint restriction','body limit','settings tab and popup','disabled mode']}));
})().catch(e=>{console.error(e);process.exitCode=1;});
