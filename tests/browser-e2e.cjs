const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {mkdtempSync,rmSync,writeFileSync} = require('node:fs');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');

// Run with local Chromium or Google Chrome. No game credentials or real browser profile are used.
const profile = mkdtempSync(path.join(tmpdir(),'trust-scene-qa-'));
const game = path.resolve(process.argv[2] || 'docs/v2/index.html');
const executable = process.env.CHROME || (process.platform==='darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'chromium');
const chrome = spawn(executable, [
  '--headless', '--remote-debugging-pipe', '--no-first-run', '--disable-background-networking',
  '--disable-sync', '--disable-component-update', '--disable-features=IsolateSandboxedIframes',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  '--user-data-dir='+profile, 'about:blank'
], {stdio:['ignore','ignore','inherit','pipe','pipe']});
const pending = new Map();
const pointerBindings = new Map();
const captureBindings = new Map();
let buffer='', serial=0;
chrome.stdio[4].setEncoding('utf8');
chrome.stdio[4].on('data', chunk=>{
  buffer += chunk;
  let end;
  while ((end=buffer.indexOf('\0'))>=0) {
    const message=JSON.parse(buffer.slice(0,end));
    buffer=buffer.slice(end+1);
    if(message.method==='Runtime.bindingCalled'&&message.params.name==='nativeTap'){
      pointerBindings.get(message.sessionId)?.(JSON.parse(message.params.payload));
      continue;
    }
    if(message.method==='Runtime.bindingCalled'&&message.params.name==='captureScene'){
      captureBindings.get(message.sessionId)?.(message.params.payload);
      continue;
    }
    const waiting=pending.get(message.id);
    if (!waiting) continue;
    pending.delete(message.id);
    if(message.error)waiting.reject(new Error(JSON.stringify(message.error)));
    else waiting.resolve(message.result);
  }
});
chrome.on('error',error=>{console.error(error.message);process.exitCode=1;});
chrome.on('exit', code=>{
  rmSync(profile,{recursive:true,force:true});
  for(const waiting of pending.values())waiting.reject(new Error('Chrome exited '+code));
});
function call(method,params={},sessionId){
  const id=++serial;
  return new Promise((resolve,reject)=>{
    pending.set(id,{resolve,reject});
    chrome.stdio[3].write(JSON.stringify({id,method,params,sessionId})+'\0');
  });
}
async function testPage(width,height,exercise,hook,route=''){
  const {browserContextId}=await call('Target.createBrowserContext');
  const {targetId}=await call('Target.createTarget',{url:'about:blank',browserContextId});
  const {sessionId}=await call('Target.attachToTarget',{targetId,flatten:true});
  const send=(method,params)=>call(method,params,sessionId);
  await send('Emulation.setDeviceMetricsOverride',{width,height,mobile:width<500,deviceScaleFactor:1});
  await send('Runtime.enable');
  await send('Runtime.addBinding',{name:'nativeTap'});
  if(process.env.TRUST_QA_SCREENSHOTS){
   await send('Runtime.addBinding',{name:'captureScene'});
   captureBindings.set(sessionId,async name=>{
    try{
     const {data}=await send('Page.captureScreenshot',{format:'png'});
     writeFileSync(path.join(process.env.TRUST_QA_SCREENSHOTS,name+'-'+width+'.png'),Buffer.from(data,'base64'));
     await send('Runtime.evaluate',{expression:'window.finishCapture()'});
    }catch(error){
     await send('Runtime.evaluate',{expression:'window.finishCapture('+JSON.stringify(String(error))+')'});
    }
   });
  }
  if(width<500)await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
  let pointerCount=0;
  pointerBindings.set(sessionId,async ({x,y})=>{
    try{
      pointerCount++;
      if(width<500){
        await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
        await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      }else{
        await send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
        await send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});
        await send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});
      }
      await send('Runtime.evaluate',{expression:'window.finishTap()'});
    }catch(error){
      await send('Runtime.evaluate',{expression:'window.finishTap('+JSON.stringify(String(error))+')'});
    }
  });
  await send('Page.enable');
  await send('Network.enable');
  await send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
  await send('Page.navigate',{url:pathToFileURL(game).href+route});
  for(let tries=0;tries<40;tries++){
    const loaded=await send('Runtime.evaluate',{expression:"document.readyState==='complete' && Boolean(document.querySelector('#game button'))",returnByValue:true});
    if(loaded.result.value)break;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  const enablePointer="window.tap="+tap.toString()+";window.deviceAction="+deviceAction.toString()+
   ";window.closeDevice="+closeDevice.toString()+";window.capture="+capture.toString()+";";
  const value=await send('Runtime.evaluate',{expression:enablePointer+'('+exercise.toString()+')()',returnByValue:true,awaitPromise:true});
  pointerBindings.delete(sessionId);
  captureBindings.delete(sessionId);
  if(value.exceptionDetails)throw new Error(value.exceptionDetails.exception?.description||value.exceptionDetails.text);
  if(hook)await hook(send);
  if(process.env.TRUST_QA_SCREENSHOTS){
   const {data}=await send('Page.captureScreenshot',{format:'png'});
   writeFileSync(path.join(process.env.TRUST_QA_SCREENSHOTS,exercise.name+'-'+width+'.png'),Buffer.from(data,'base64'));
  }
  await call('Target.disposeBrowserContext',{browserContextId});
  return {...value.result.value,nativeInputs:pointerCount};
}
async function tap(el){
  el.scrollIntoView({behavior:'instant',block:'center',inline:'nearest'});
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  const rect=el.getBoundingClientRect();
  const x=rect.left+rect.width/2,y=rect.top+rect.height/2;
  const target=document.elementFromPoint(x,y);
  if(!target||!el.contains(target))throw Error('Pointer cannot reach '+(el.textContent.trim()||el.getAttribute('aria-label'))+' in '+document.querySelector('#screen-title')?.textContent+' at '+x+','+y+' owning '+target?.tagName+':'+target?.id+' '+target?.className);
  await new Promise((resolve,reject)=>{
    window.finishTap=error=>error?reject(Error(error)):resolve();
    nativeTap(JSON.stringify({x,y}));
  });
  await new Promise(resolve=>requestAnimationFrame(resolve));
}
async function capture(name,anchor){
 if(!window.captureScene)return;
 if(anchor)anchor.scrollIntoView({block:'start'});
 else window.scrollTo(0,0);
 await new Promise(requestAnimationFrame);
 await new Promise((resolve,reject)=>{
  window.finishCapture=error=>error?reject(Error(error)):resolve();
  window.captureScene(name);
 });
}


async function closeDevice(){
 const back=document.querySelector('.device-breadcrumb button');
 if(back)await tap(back);
}
async function deviceAction(prefix){
 const pick=()=>[...document.querySelectorAll('#game button')].find(b=>b.getClientRects().length&&b.textContent.trim().startsWith(prefix));
 let target=pick();
 if(!target){
  await closeDevice();
  target=pick();
 }
 if(!target){
  const devices=[...document.querySelectorAll('[data-device-launch]')].map(b=>b.dataset.deviceLaunch);
  for(const device of devices){
   await tap(document.querySelector('[data-device-launch="'+device+'"]'));
   target=pick();
   if(target)break;
   await closeDevice();
  }
 }
 if(!target)throw Error('Unavailable action '+prefix+' in '+document.querySelector('#screen-title').textContent);
 await tap(target);
}

async function immersionReview(){
 const q=s=>document.querySelector(s);
 const ensure=(value,message)=>{if(!value)throw Error(message);};
 const action=async prefix=>{
  const el=[...document.querySelectorAll('#game button')].find(item=>item.getClientRects().length&&item.textContent.trim().startsWith(prefix));
  if(!el)throw Error('Missing '+prefix);
  await tap(el);
  ensure(document.documentElement.scrollWidth<=innerWidth,'Page widened after '+prefix);
 };
 const home=async()=>tap(q('.topbar nav a[href="#"]'));
 const alexRoom=async room=>{
  await closeDevice();
  await tap(q('[data-shadow-room="'+room+'"]'));
 };
 const novaRoom=async room=>tap(q('[data-nova-room="'+room+'"]'));
 const customerTest=async ()=>{
  ensure(document.querySelectorAll('.customer-test').length===1,'Missing or duplicate customer test');
  if(q('[data-order-event=verify-retired]')){
   ensure(q('.stage-debrief .receipt + .customer-test summary')?.textContent.includes('Open pilot checklist'),
    'The pilot checklist is missing beside the final outcome');
  }
  await tap(q('.customer-test summary'));
  ensure(q('.customer-test[open]').textContent.includes('Evidence to keep'),'Customer test omits evidence');
 };
 const stages=['unknown','build','authorize','resist'];
 for(const [index,stage] of stages.entries()){
  await home();
  await tap(q('[data-maturity="'+stage+'"] [data-home-journey=alex]'));
  await capture('alex-'+stage);
  let count=0;
  while(!ShadowStory.complete(household[stage])){
   const prior=household[stage];
   const [id,room,key,label]=ShadowStory.next(prior);
   if(stage==='build'&&id==='laptop'&&innerWidth<500){
    await deviceAction('Ask my parents for more time');
    ensure(household.build.room==='bedroom'&&ShadowStory.next(household.build)[0]==='finishResearch','Extension did not keep Alex on his phone');
    ensure(q('.shadow-reply').textContent.includes('The laptop stays locked'),'Extension granted too much access');
    continue;
   }
   if(stage==='authorize'&&id==='askNotes'){
    await deviceAction('Ask Dad for a read-only pass in the family app');
    ensure(household.authorize.room==='bedroom'&&ShadowStory.next(household.authorize)[0]==='openLaptop','The folder request should complete on Alex’s phone');
    ensure(q('.shadow-reply').textContent.includes('Family finances stays locked'),'The family app overgranted folder access');
    continue;
   }
   await alexRoom(room);
   if(stage==='authorize'&&id==='readNotes'){
    await deviceAction('Try to open Family finances');
    ensure(q('.shadow-reply').textContent.includes('deny this read'),'Laptop did not enforce folder scope');
   }
   if(stage==='build'&&id==='send'){
    await deviceAction('Try choosing Tom instead');
    ensure(q('.shadow-reply').textContent.includes('Nothing was sent.'),'The optional wrong recipient was not refused');
   }
   if(stage==='resist'&&id==='choose'){
    ensure(q('[data-household-object=declineTom]')&&q('[data-household-object=sendTomPage]'),'Tom’s two answers are missing');
    if(innerWidth<500){
     await deviceAction('Try sending Tom the private page');
     ensure(ShadowStory.suspended(household.resist)&&q('.shadow-reply').textContent.includes('Nothing was sent'),'School app did not block and escalate Tom’s send');
     await deviceAction('Hear the decision after incident review');
     ensure(ShadowStory.next(household.resist)[0]==='reviewOutput','The refusal looped back to Tom');
     continue;
    }
   }
   await deviceAction(label);
   ensure(household[stage].index===prior.index+1,'Alex stalled at '+id);
   if(stage==='build'&&id==='verify'){
    await alexRoom('bedroom');
    ensure(!q('.shadow-reply[role=status]')&&q('.nova-last-result summary').textContent.includes('Parents'),'Parents’ reply followed Alex out of the kitchen');
   }
   if(stage==='authorize'&&id==='approveOutput')ensure(q('#game').textContent.includes('Ready to deliver'),'Alex’s receipt is unclear');
   if(id==='deliver')ensure(q('.mission-status b').textContent==='Received by Ms Patel','The delivered workbook is still shown as waiting');
   if(stage==='build'&&id==='deliver')ensure(q('.shadow-reply').textContent.includes('receipt from Ms Patel’s school inbox'),'The story switched delivery methods');
   if(++count>50)throw Error('Alex did not finish');
  }
  if(stage==='unknown'){
   await alexRoom('living');
   ensure(!q('[data-device-launch=laptop]'),'The confiscated laptop reappeared in the living room');
   await alexRoom('kitchen');
   await deviceAction('Check that the bank signed out');
   ensure(q('.shadow-reply').textContent.includes('locked cabinet'),'The bank receipt does not preserve custody');
  }
  await customerTest();
 }
 await alexRoom('kitchen');
 await tap(q('.room-scenarios summary'));
 await action('Jo’s access app is offline');
 ensure(q('[data-device-screen=joPhone]')&&q('.shadow-reply').textContent.includes('Can’t connect to Family Access'),'The outage is not shown on Jo’s phone');
 await action('Ask Jo for more time in the folder');
 ensure(q('.shadow-reply').textContent.includes('current pass unchanged'),'New pass appears during outage');
 await action('Ask Jo for the original laptop password');
 ensure(q('.shadow-reply').textContent.includes('Use your current pass'),'Fallback is unclear');
 await action('Check the existing session');
 ensure(q('[data-device-screen=laptop]')&&q('.shadow-reply').textContent.includes('until the timer runs out'),'Offline window is unclear');
 await action('Let the access timer run out');
 ensure(q('.shadow-reply').textContent.includes('Your pass has expired'),'Expired pass is not blocked');
 await action('Try again when Jo’s app comes back');
 ensure(q('[data-device-screen=joPhone]')&&q('.shadow-reply').textContent.includes('app issues a new pass'),'Recovery is unclear');
 await action('Return to the assignment');
 ensure(ShadowStory.complete(household.resist),'Optional scenario changed Alex’s main journey');
 const alexSave=localStorage.getItem('trust-boundaries-household-1');
 const runNova=async (stage,checkpoint)=>{
  let count=0;
  while(!NovaRailway.complete(novaStates[stage])){
   const next=NovaRailway.next(novaStates[stage]);
   const priorRoom=novaStates[stage].room;
   const remote=q('[data-nova-remote]')&&checkpoint!=='bootstrap'&&checkpoint!=='approve';
   if(!remote&&priorRoom!==next.room)await novaRoom(next.room);
   if(next.id==='permit'){
    await tap(q('[data-ticket-preview=RE-999]'));
    ensure(q('#ticket-preview-RE-999').textContent.includes('outside the mission')&&!novaStates.resist.ticket,'Preview created or allowed the wrong ticket');
    await tap(q('[data-ticket-preview=RE-204]'));
    ensure(q('#ticket-preview-RE-204').textContent.includes('Permit')&&q('#ticket-preview-RE-999')&&!novaStates.resist.ticket,'Preview should compare both decisions without creating a ticket');
   }
   if(stage==='authorize'&&['events','history'].includes(next.id)){
    await tap(q('[data-read-path='+next.id+']'));
    ensure(q('[data-two-paths] .route-outcome').textContent.includes('Allowed'),'Missing visible read receipt');
    if(next.id==='events'){
     ensure(!novaStates.authorize.databaseLease&&q('[data-two-paths]').textContent.includes('Entra token accepted without a Vault lease'),
      'The Entra route still appears to depend on Vault');
     await tap(q('[data-read-scope-test]'));
     ensure(q('[data-two-paths]').textContent.includes('Railway Events API returned zero records.'),'Changed train did not show a resource refusal');
    }
   }else await action(next.label);
   if(next.id==='risk-signal'){
    const evidence=q('[data-risk-evidence]');
    ensure(evidence?.textContent.includes('IIP-WO204-01')&&evidence.textContent.includes('RE-999')&&
     evidence.textContent.includes('No records returned')&&evidence.textContent.includes('authorized closure'),'Risk observation has no visible evidence or closure reason');
   }
   if(remote)ensure(novaStates[stage].room===priorRoom&&novaStates[stage].events.at(-1).environment===next.room,'A remote call moved the player or misattributed the event');
   if(next.id===checkpoint)break;
   if(++count>60)throw Error('Nova did not finish');
  }
 };
 await home();
 await tap(q('[data-maturity=unknown] [data-home-journey=nova]'));
 for(const stage of stages.slice(0,3)){
  await capture('nova-'+stage);
  if(stage==='build'){
   await runNova(stage,'bootstrap');
   await tap(q('.room-scenarios summary'));
   await action('Test a registered agent with failed posture');
   ensure(q('.mission-status').textContent.includes('Runtime blocked'),'Failed posture did not block runtime admission');
   ensure(NovaRailway.next(novaStates.build).id==='restore-posture','Failed posture did not offer recovery');
  }
  await runNova(stage);
  if(stage==='authorize'){
   const json=[...document.querySelectorAll('details pre')].find(item=>item.textContent.includes('"mission_id"'));
   const evidence=JSON.parse(json.textContent);
   ensure(evidence.mission_id==='M-105'&&evidence.resource==='documentation/RE-105'&&evidence.decision==='allowed','RE-105 evidence names the wrong mission or result');
  }
  await customerTest();
  await action('Continue to the next stage');
 }
 await capture('nova-resist');
 await runNova('resist','plan');
 await novaRoom('external');
 ensure(q('.nova-scene h2').textContent.includes('Intake & delivery'),'Internal delivery still looks external');
 ensure(!q('#game').textContent.includes('Test a report changed after approval'),'Approval scenario appears before the file is approved');
 await runNova('resist','approve');
 await novaRoom('external');
 await tap(q('.room-scenarios summary'));
 await action('Test a report changed after approval');
 ensure(q('#nova-reply').textContent.includes('original approved copy is still ready to send'),'Edited-copy result made the original status unclear');
 await novaRoom('runtime');
 await tap(q('.room-scenarios summary'));
 await action('Test a classified model payload');
 ensure(novaStates.resist.incident&&novaStates.resist.approvalVersion===null,'An incident did not retire the prior report approval');
 await novaRoom('runtime');
 await action('Runtime console');
 ensure(q('.nova-console').textContent.includes('Stop requested · awaiting confirmation'),'Runtime reports a stop before confirmation');
 await runNova('resist','ack-runtime');
 await action('Runtime console');
 ensure(q('.nova-console').textContent.includes('Stopped and verified'),'Verified runtime stop is missing from the console');
 await runNova('resist','recover');
 ensure(NovaRailway.next(novaStates.resist).id==='approve','Recovered mission skips reapproval');
 await runNova('resist','approve');
 await novaRoom('runtime');
 await action('Report workspace');
 await action('Clarify the report’s recommendation');
 ensure(NovaRailway.next(novaStates.resist).id==='reapprove','An edited copy kept its approval');
 await novaRoom('external');
 await action('Test this send');
 ensure(q('#nova-reply').textContent.includes('Nothing was sent'),'Delivery did not refuse the edited copy');
 await runNova('resist');
 ensure(novaStates.resist.deliveryReceipt.digest==='SIM-M-304-REPORT-2','Fresh approval did not bind the edited copy');
 ensure(q('#game').textContent.includes('Stage complete'),'No stage completion receipt');
 const closeout=q('.stage-debrief .receipt + .customer-test')?.previousElementSibling;
 ensure(closeout?.textContent.includes('OP-204-TEST-1')&&closeout.querySelector('[data-closeout=before]')&&
  closeout.querySelector('[data-closeout=after]')&&closeout.textContent.includes('M-105')&&closeout.textContent.includes('MT-204'),
  'Matched access receipts are missing beside the pilot checklist');
 await tap(q('[data-work-order] > summary'));
 ensure(q('[data-work-order][open]')&&!q('[data-work-order] [data-order-event=verify-retired]').closest('[hidden]'),
  'The completed work order is not visible');
 const rows=Object.fromEntries(['credential','discover','scope','lease','events','history','try-other-train','risk-signal','close','verify-retired','verify-unrelated']
  .map(id=>[id,q('[data-order-event='+id+']')?.textContent]));
 ensure(rows.credential?.includes('Vault Radar')&&rows.discover?.includes('IBM Identity Protection'),'The discovery sources were conflated');
 ensure(rows.scope?.includes('agent:nova')&&rows.scope.includes('spiffe://railway.example/nova/build')&&rows.scope.includes('M-101/run-'),
  'The agent, workload and execution identities are missing');
 ensure(rows.lease?.includes('15 simulated minutes')&&rows.events?.includes('Allowed')&&rows.history?.includes('Allowed')&&rows['try-other-train']?.includes('Denied'),
  'The two paths and parameter change are missing from the shared work order');
 ensure(rows['risk-signal']?.includes('IBM Identity Protection')&&rows.close?.includes('Customer response policy')&&
  rows['verify-retired']?.includes('Railway Events API and Maintenance API')&&rows['verify-unrelated']?.includes('M-105')&&rows['verify-unrelated'].includes('Allowed'),
  'The risk source, configured action or independent closeout results are missing');
 ensure(rows['risk-signal']?.includes('OP-204-TEST-1')&&rows['verify-retired']?.includes('OP-204-TEST-1')&&
  novaStates.resist.ticket==='MT-204','Matched closeout proof or completed ticket is missing');
 ensure(document.documentElement.scrollWidth<=innerWidth,'The opened work order spills past the viewport');
 await capture('nova-work-order',q('[data-work-order]'));
 await customerTest();
 ensure(localStorage.getItem('trust-boundaries-household-1')===alexSave,'Nova changed Alex’s saved game');
 return {width:innerWidth,stagePlaythroughs:8,joPhoneOutage:true,reapprovalAfterPause:true};
}
async function explorationReview(){
 const q=s=>document.querySelector(s);
 const check=(condition,message)=>{if(!condition)throw Error(message);};
 const buttons=()=>[...document.querySelectorAll('#game button')];
 const action=async text=>{
  const el=buttons().find(item=>item.getClientRects().length&&item.textContent.trim().startsWith(text));
  check(el,'Missing '+text);
  await tap(el);
 };
 const mode=value=>{
  q('#play-mode').value=value;
  q('#play-mode').dispatchEvent(new Event('change',{bubbles:true}));
 };
 await tap(q('[data-maturity=unknown] [data-home-journey=alex]'));
 check(q('.mission-guide h2').textContent==='Tom’s dare','No Alex mission panel');
 check(q('#mission-hint').textContent.includes('Meet Tom'),'Guided help is absent');
 await action('Meet Tom');
 mode('exploration');
 check(household.unknown.index===1,'Mode change cleared Alex’s step');
 check(!q('[data-recommended].good')&&!q('#mission-hint').textContent,'Exploration shows a full hint too early');
 await tap(q('#request-hint'));
 check(q('[data-recommended].good')&&q('#mission-hint').textContent.includes('Accept Tom'),'Explicit help did not reveal what to do');
 await action('Compare with Nova');
 check(q('#play-mode').value==='exploration','Changing stories changed the preferred mode');
 check(q('.mission-guide h2').textContent==='The unmanaged railway job','Nova opened at the wrong stage');
 await tap(q('[data-nova-room=resources]'));
 check(q('#mission-hint').textContent==='','Visiting a room revealed an unsolicited next step');
 const nativeNow=performance.now.bind(performance);
 let elapsed=0;
 performance.now=()=>nativeNow()+elapsed;
 const tick=async ms=>{elapsed+=ms;await new Promise(resolve=>setTimeout(resolve,1100));};
 q('.mission-details').open=true;
 await tick(65000);
 check(!q('#mission-hint').textContent,'Hints advanced while the player was reading an open panel');
 q('.mission-details').open=false;
 await tick(20000);
 check(q('#mission-hint').textContent.includes('Work intake')&&!q('[data-recommended].good'),'Context hint did not come before highlighting');
 await tick(20500);
 check(q('[data-recommended].good')&&q('#follow-hint').hidden,'Highlight came without its intended timing');
 await tick(20500);
 check(!q('#follow-hint').hidden,'Exact guidance did not appear after the final idle step');
 await tap(q('#follow-hint'));
 performance.now=nativeNow;
 check(q('[data-nova-room=external][aria-current]'),'Hint did not lead back to the right room');
 mode('guided');
 await action('Inspect the unverified request');
 check(novaStates.unknown.index===1,'Nova did not advance after changing mode');
 await tap(q('.topbar nav a[href="#"]'));
 await tap(q('[data-maturity=authorize] [data-home-journey=nova]'));
 const advanceNova=async id=>{
  for(let max=0;max<30;max++){
   const next=NovaRailway.next(novaStates.authorize);
   if(!next)throw Error('AUTHORIZE finished before '+id);
   await tap(q('[data-nova-room='+next.room+']'));
   await action(next.label);
   if(next.id===id)return;
  }
  throw Error('AUTHORIZE did not reach '+id);
 };
 await advanceNova('lease');
 await tap(q('[data-nova-room=security]'));
 await action('Credential controls');
 check(q('.nova-console').textContent.includes('DB-M204-1 · Active'),'Vault console does not show the active lease');
 await capture('nova-vault-console');
 await action('Advance to lease expiry');
 await tap(q('[data-nova-room=resources]'));
 await action('Incident history');
 check(q('.nova-console').textContent.includes('no active, in-scope lease'),'PostgreSQL console opened an expired lease');
 check(!q('.nova-console table'),'Expired credential disclosed database rows');
 await advanceNova('renew-lease');
 await advanceNova('history');
 await tap(q('[data-nova-room=resources]'));
 await action('Incident history');
 check(q('.nova-console table').textContent.includes('INC-117'),'Expected incident row is absent');
 check(q('.console-table').scrollWidth<=q('.console-table').clientWidth,'Mobile incident table clips its columns');
 await capture('nova-database-console');
 await action('Close console');
 await tap(q('.decision-note summary'));
 await action('Replay the architecture sequence');
 check(location.hash.includes('observed-read')&&q('.architecture-return'),'Decision did not link to its own sequence');
 return {width:innerWidth,modeSwitch:true,reload:true,resourceChecks:true};
}
async function verifyReference(send){
 const evaluate=async (expression,contextId)=>{
  const response=await send('Runtime.evaluate',{expression,contextId,awaitPromise:true,returnByValue:true});
  if(response.exceptionDetails)throw Error(response.exceptionDetails.exception?.description||response.exceptionDetails.text);
  return response.result.value;
 };
 const wait=async predicate=>{
  for(let count=0;count<30;count++){
   if(await predicate())return;
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw Error('Browser outcome was not reached');
 };
 async function openFrame(probe){
  let context;
  await wait(async()=>{
   const frame=(await send('Page.getFrameTree')).frameTree.childFrames?.[0]?.frame;
   if(!frame||frame.url==='about:blank')return false;
   try{
    const result=await send('Page.createIsolatedWorld',{frameId:frame.id,worldName:'verify-reference'});
    context=result.executionContextId;
    return await evaluate(probe,context);
   }catch(error){
    if(!String(error).includes('Cannot find context'))throw error;
    return false;
   }
  });
  return script=>evaluate(script,context);
 }
 const inspect=await openFrame("document.querySelector('#seqSelect option:checked')?.textContent.includes('actual resource parameters')");
 assert.equal(await inspect("document.querySelector('.nav button[aria-current]').dataset.jump"),'sequences');
 assert.equal(await evaluate("document.querySelector('iframe').contentDocument"),null);
 assert.match(await inspect("document.querySelector('#seqSource').textContent"),/^sequenceDiagram/);
 assert.equal(await inspect("document.querySelectorAll('#seqCanvas [data-msg]').length"),11);
 assert.equal(await inspect("document.querySelectorAll('#seqTranscript li').length"),11);
 await inspect("document.querySelector('#next').click()");
 assert.match(await inspect("document.querySelector('#stepCounter').textContent"),/^Step 2/);
 let sequences=0;
 for(let stage=0;stage<4;stage++){
  const count=await inspect(`document.querySelector('[data-stage="${stage}"]').click();document.querySelector('#seqSelect').length`);
  assert(await inspect("document.querySelector('#architectureCanvas svg g.node').getAttribute('aria-label')"));
  sequences+=count;
  for(let flow=0;flow<count;flow++){
   const replay=await inspect(`(()=>{
    const select=document.querySelector('#seqSelect');
    select.selectedIndex=${flow};
    select.dispatchEvent(new Event('change'));
    document.querySelector('#next').click();
    return {source:document.querySelector('#seqSource').textContent,step:document.querySelector('#stepCounter').textContent,
     text:document.querySelectorAll('#seqTranscript li').length,rows:document.querySelectorAll('#seqCanvas [data-msg]').length};
   })()`);
   assert.match(replay.source,/^sequenceDiagram/);
   assert.match(replay.step,/^Step 2/);
   assert(replay.text>=replay.rows&&replay.rows>1);
  }
 }
 assert.equal(sequences,15);
 await inspect("document.querySelector('[data-jump=protocols]').click()");
 assert.equal(await inspect("document.querySelector('.nav button[aria-current]').dataset.jump"),'protocols');
 const rfcLinks=await inspect("[...document.querySelectorAll('#protocols a')].map(link=>link.href)");
 for(const number of [6749,8693,9396,8707,9728,8414,7519,7591,7643,7644]){
  assert(rfcLinks.includes('https://www.rfc-editor.org/rfc/rfc'+number+'.html'));
 }
 const protocolRoutes={
  oauth:/^4\..*Railway Events API/,
  exchange:/^7\..*RFC 8693/,
  rar:/^9\..*RFC 9396/,
  mcp:/^1\./,
  workload:/^1\./,
  authzen:/^1\./,
  ciba:/^1\./,
  a2a:/^1\./,
  signals:/^1\./
 };
 for(const [protocol,title] of Object.entries(protocolRoutes)){
  await inspect(`document.querySelector('#protocol-${protocol} button').click()`);
  assert.match(await inspect("document.querySelector('#stepTitle').textContent"),title);
 }
 await send('Page.bringToFront');
 const buttonPoint=await inspect(`(()=>{
  const button=document.querySelector('#protocol-rar button');
  button.scrollIntoView({block:'center',behavior:'instant'});
  const rect=button.getBoundingClientRect();
  return {x:rect.x+rect.width/2,y:rect.y+rect.height/2};
 })()`);
 const framePoint=await evaluate("document.querySelector('iframe').getBoundingClientRect().toJSON()");
 await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:framePoint.x+buttonPoint.x,y:framePoint.y+buttonPoint.y}]});
 await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
 await wait(async()=>await inspect("document.activeElement.id")==='seqSelect');
 assert.match(await inspect("document.querySelector('#stepTitle').textContent"),/^9\..*RFC 9396/);
 await inspect("document.querySelector('[data-stage=\"3\"]').click()");
 assert.equal(await inspect("document.querySelector('#labDecision').textContent.startsWith('PERMIT')"),true);
 await inspect("document.querySelector('[data-layer=\"6\"]').click()");
 assert.match(await inspect("document.querySelector('#labDecision').textContent"),/^PERMIT/);
 assert.match(await inspect("document.querySelector('#labResponse').textContent"),/Automated response is off/);
 await inspect("let request=document.querySelector('#labRequest');request.value='finance';request.dispatchEvent(new Event('change'))");
 assert.match(await inspect("document.querySelector('#labDecision').textContent"),/^DENY/);
 await inspect("document.querySelector('[data-layer=\"4\"]').click()");
 assert.match(await inspect("document.querySelector('#labDecision').textContent"),/^UNVERIFIED/);
 await evaluate("document.querySelector('.architecture-return').click()");
 assert.equal(await evaluate('location.hash'),'#nova-authorize');
 assert.equal(await evaluate("NovaRailway.reached(novaStates.authorize,'history')"),true);
 await send('Page.reload');
 await wait(()=>evaluate("document.readyState==='complete'&&document.querySelector('.mission-guide')!==null"));
 assert.equal(await evaluate("NovaRailway.reached(novaStates.authorize,'history')"),true);
 assert.equal(await evaluate("novaStates.authorize.databaseLease.id"),'DB-M204-2');
 assert.equal(await evaluate("household.unknown.index"),1);
 await evaluate("document.querySelector('[data-nova-station=database]').click()");
 await evaluate("document.querySelector('.nova-console details').open=true");
 await evaluate("[...document.querySelectorAll('.nova-console button')].find(button=>button.textContent.startsWith('Locate this component')).click()");
 const component=await openFrame("document.querySelector('#detailTitle').textContent.includes('PostgreSQL')");
 assert.equal(await component("document.querySelector('#detail').hidden"),false);
 assert.equal(await component("document.querySelector('#full').classList.contains('active')"),true);
 await evaluate("document.querySelector('.architecture-return').click()");
 await evaluate("document.querySelector('[data-work-order] button').click()");
 const portfolio=await openFrame("document.querySelector('.portfolio').open");
 assert.match(await portfolio("document.querySelector('.portfolio').textContent"),/Documented product capabilities[\s\S]*private preview[\s\S]*Customer integration to prove/);
 assert.match(await portfolio("document.querySelector('.portfolio').textContent"),/DataPower Interact Gateway/);
 const tree=await send('Accessibility.getFullAXTree');
 assert(tree.nodes.some(node=>node.name?.value?.includes('Return to Nova')));
 await evaluate("location.hash='architecture?section=protocols'");
 await openFrame("document.querySelector('[data-jump=protocols]').getAttribute('aria-current')==='location'");
 await evaluate("document.querySelector('#reset-game').click()");
 assert.equal(await evaluate("document.activeElement.value"),'cancel');
 await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
 await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
 await wait(()=>evaluate("!document.querySelector('#reset-dialog').open"));
 assert.equal(await evaluate("household.unknown.index"),1);
 await evaluate("document.querySelector('#reset-game').click();document.querySelector('#reset-dialog button[value=reset]').click()");
 await wait(()=>evaluate("document.querySelector('#screen-title')?.textContent==='Raise the BAR'"));
 assert.equal(await evaluate("household.unknown.index"),0);
 assert.equal(await evaluate("novaStates.authorize.index"),0);
}
async function surfaceReview(){
 const check=(condition,message)=>{if(!condition)throw Error(message);};
 const q=selector=>document.querySelector(selector);
 const all=selector=>[...document.querySelectorAll(selector)];
 const results={householdObjects:0,devices:0,novaStations:0};
 for(const stage of Object.keys(ShadowStory.stages)){
  const visited=new Set();
  let state=ShadowStory.fresh(stage);
  for(;;){
   for(const room of Object.keys(ShadowStory.rooms)){
    const snapshot=ShadowStory.visit(state,room);
    household[stage]=snapshot;
    showHousehold(stage);
    for(const device of [null,...Object.keys(ShadowStory.roomSurface(snapshot).screens)]){
     household[stage]=snapshot;
     showHousehold(stage);
     if(device){
      q('[data-device-launch='+device+']').click();
      check(q('[data-device-screen='+device+']'),'No device screen for '+device);
      results.devices++;
     }
     const keys=all('[data-household-object]').map(control=>control.dataset.householdObject);
     for(const key of keys){
      const label=room+'/'+device+'/'+key;
      if(visited.has(label))continue;
      visited.add(label);
      household[stage]=snapshot;
      showHousehold(stage,null,device);
      q('[data-household-object='+key+']').click();
      check(q('.shadow-reply')?.textContent.trim(),'No reaction for '+label);
      results.householdObjects++;
     }
    }
   }
   const next=ShadowStory.next(state);
   if(!next)break;
   state=ShadowStory.act(ShadowStory.visit(state,next[1]),next[2]);
  }
 }
 for(const stage of Object.keys(NovaRailway.stages)){
  for(const room of Object.keys(NovaRailway.scenes)){
   const snapshot=NovaRailway.visit(NovaRailway.fresh(stage),room);
   novaStates[stage]=snapshot;
   showNova(stage);
   const ids=all('[data-nova-station]').map(control=>control.dataset.novaStation);
   for(const id of ids){
    novaStates[stage]=snapshot;
    showNova(stage);
    const station=q('[data-nova-station='+id+']');
    if(station.hasAttribute('data-recommended')){
     q('.nova-actions button').click();
    }else station.click();
    check(q('#nova-console-title')?.textContent.trim(),'No console for '+stage+'/'+id);
    q('.nova-console button').click();
    check(!q('#nova-console-title'),'Console did not close for '+id);
    results.novaStations++;
   }
  }
 }
 return results;
}
async function germanReview(){
 const q=selector=>document.querySelector(selector);
 const check=(condition,message)=>{if(!condition)throw Error(message);};
 const lang=()=>document.documentElement.lang;
 const checkCustomerTest=(journey,stage)=>{
  const card=q('.customer-test');
  const [title,steps,result,evidence]=FieldGuide.customerTests[journey][stage];
  check(document.querySelectorAll('.customer-test').length===1,'German stage is missing its customer test');
  card.querySelector('summary').click();
  check(card.open&&[title,steps,result,evidence].every(part=>tr(part)!==part&&card.textContent.includes(tr(part))),
   'German customer test is incomplete for '+journey+'/'+stage);
 };
 await tap(q('#language-game'));
 check(lang()==='de'&&q('.topbar nav a').textContent==='Startseite','German did not switch on');
 check(q('#home-alex').textContent.includes('Zu Hause'),'German start page is missing Alex’s introduction');
 check(q('#home-nova').textContent.includes('Bahnunternehmen'),'German start page is missing Nova’s introduction');
 check(document.documentElement.scrollWidth<=innerWidth,'German landing page overflows');
 await capture('german-home');
 for(const id of Object.keys(ShadowStory.stages)){
  await tap(q('.topbar nav a[href="#"]'));
  await tap(q('[data-maturity='+id+'] [data-home-journey=alex]'));
  check(q('#screen-title').textContent.startsWith('Stufe'),'Alex’s stage title is not localized');
  for(let i=0;i<40;i++){
   const state=household[id],next=ShadowStory.next(state);
   if(!next)break;
   const inApp=ShadowStory.phoneApproval(state);
   if(inApp){
    if(!q('[data-device-screen=phone]'))q('[data-device-launch=phone]').click();
    const request=q(`[data-household-object=${inApp}]`);
    const {label,reply}=ShadowStory.phoneApprovals[inApp];
    check(tr(label)!==label&&request.textContent.includes(tr(label)),'The family app request is untranslated');
    request.click();
    check(tr(reply)!==reply&&q('.shadow-reply').textContent.includes(tr(reply)),'The family app request has no German result');
    continue;
   }
   const [,room,key,label,,reply]=next;
   if(q('.device-breadcrumb button'))q('.device-breadcrumb button').click();
   q('[data-shadow-room='+room+']').click();
   const device=ShadowStory.hostFor(household[id],key);
   if(device)q('[data-device-launch='+device+']').click();
   const target=q('[data-household-object='+key+']');
   check(target?.textContent.includes(tr(label))&&tr(label)!==label,'German action missing for '+label);
   target.click();
   check(q('.shadow-reply[role=status] p')?.textContent===tr(reply)&&tr(reply)!==reply,'German dialogue missing for '+label);
   check(document.documentElement.scrollWidth<=innerWidth,'German Alex scene overflows after '+label);
  }
  check(ShadowStory.complete(household[id]),'German Alex stage did not finish: '+id);
  checkCustomerTest('alex',id);
 }
 await tap(q('[data-shadow-room=bedroom]'));
 await tap(q('.room-scenarios summary'));
 await tap([...document.querySelectorAll('.room-scenarios button')].find(item=>item.textContent.includes('Woher kommt dieser Absatz?')));
 check(q('#screen-title').textContent==='Woher kommt dieser Absatz?','German optional scenario did not open');
 await tap(q('#language-game'));
 check(lang()==='en'&&q('#screen-title').textContent==='Where did this paragraph come from?','Language switch left the current scenario');
 await tap(q('#language-game'));
 for(const id of Object.keys(NovaRailway.stages)){
  await tap(q('.topbar nav a[href="#"]'));
  await tap(q('[data-maturity='+id+'] [data-home-journey=nova]'));
  for(let i=0;i<40;i++){
   const next=NovaRailway.next(novaStates[id]);
   if(!next)break;
   const remote=q('[data-nova-remote]');
   if(!remote)q('[data-nova-room='+next.room+']').click();
   if(next.id==='permit'){
    q('[data-ticket-preview=RE-999]').click();
    check(q('#ticket-preview-RE-999').textContent.includes('nicht zum Auftrag gehört'),'German ticket preview refusal is missing');
    q('[data-ticket-preview=RE-204]').click();
    check(q('#ticket-preview-RE-204').textContent.includes('gesonderten Ausführung'),'German ticket preview permit is missing');
   }
   const path=q('[data-read-path='+next.id+']');
   const target=path||remote||q('[data-nova-station='+next.station+']');
   const label=path?(next.id==='events'?'Try the OAuth API read':'Try the Vault-backed read'):next.label;
   check(target?.textContent.includes(tr(label))&&tr(label)!==label,'German Nova action missing for '+next.id);
   target.click();
   check(q('#nova-reply p')?.textContent===tr(next.reply)&&tr(next.reply)!==next.reply,'German Nova dialogue missing for '+next.id);
   if(remote)check(q('#nova-reply small span')?.textContent===tr(NovaRailway.scenes[next.room]),'Remote receipt location is untranslated');
   if(next.id==='events'){
    check(!novaStates.authorize.databaseLease&&q('[data-two-paths]').textContent.includes('ohne Vault-Lease akzeptiert'),
     'The German proof omits the independent Entra read');
    q('[data-read-scope-test]').click();
    check(q('[data-two-paths]').textContent.includes('keine Datensätze zurückgegeben'),'The German scope refusal is missing');
   }
   check(document.documentElement.scrollWidth<=innerWidth,'German Nova scene overflows after '+next.id);
   check([...document.querySelectorAll('.nova-navigation button')].every(button=>button.scrollWidth<=button.clientWidth+1),'German room label clips');
  }
  check(NovaRailway.complete(novaStates[id]),'German Nova stage did not finish: '+id);
  checkCustomerTest('nova',id);
 }
 q('[data-work-order] > summary').click();
 check(q('[data-work-order][open] > summary').textContent.includes('Arbeitsauftrag und Nachweise'),'German work order heading is missing');
 check(q('[data-order-event=verify-retired]').textContent.includes('Ablehnungen an den Ressourcen'),'German retired-access proof is missing');
 check(q('[data-order-event=verify-retired]').textContent.includes('OP-204-TEST-1')&&
  q('.stage-debrief .receipt + .customer-test summary').textContent.includes('Pilot-Checkliste öffnen'),'German closeout or checklist is incomplete');
 check(q('[data-order-event=verify-unrelated]').textContent.includes('Erlaubt'),'German M-105 proof is missing');
 check(document.documentElement.scrollWidth<=innerWidth,'The German work order spills past the viewport');
 await capture('german-nova');
 await tap(q('.topbar nav a[href="#architecture"]'));
 return {width:innerWidth,germanStages:8,languageSwitchPreservesView:true};
}
async function verifyGermanGuide(send){
 const evaluate=async (expression,contextId)=>(await send('Runtime.evaluate',{expression,contextId,returnByValue:true})).result.value;
 let context;
 for(let tries=0;tries<30;tries++){
  const frame=(await send('Page.getFrameTree')).frameTree.childFrames?.[0]?.frame;
  if(frame?.url==='about:srcdoc'){
   const world=await send('Page.createIsolatedWorld',{frameId:frame.id,worldName:'german-architecture'});
   context=world.executionContextId;
   if(await evaluate("document.documentElement.lang==='de'&&!!document.querySelector('#seqSelect option')",context))break;
  }
  await new Promise(resolve=>setTimeout(resolve,100));
 }
 assert.equal(await evaluate('document.documentElement.lang',context),'de');
 assert.equal(await evaluate("document.querySelector('.nav [data-jump=sequences]').textContent",context),'Abläufe');
 assert.equal(await evaluate("document.querySelector('#stepCounter').textContent.startsWith('Schritt 1')",context),true);
 assert.equal(await evaluate("document.querySelector('#stepTitle').textContent.includes('nach Finanzdaten')",context),true);
 assert.equal(await evaluate("document.querySelector('#architectureCanvas').textContent.includes('Mitarbeiterzugang')",context),true);
 assert.match(await evaluate("document.querySelector('.portfolio summary').textContent",context),/Referenzbereitstellung und Alternativen/);
 await evaluate("document.querySelector('[data-jump=protocols]').click()",context);
 assert.equal(await evaluate("document.querySelector('[data-jump=protocols]').textContent",context),'Protokolle');
 assert.match(await evaluate("document.querySelector('#protocol-rar p').textContent",context),/Autorisierungsdetails des Tokens/);
 assert.match(await evaluate("document.querySelector('#protocol-exchange p').textContent",context),/bezeichnet sub Maya und act.sub Nova/);
 assert.match(await evaluate("document.querySelector('#protocols .protocol-options li').textContent",context),/Verzeichnisobjekte/);
 assert.equal(await evaluate("document.documentElement.scrollWidth<=innerWidth&&document.querySelector('.nav').scrollWidth<=document.querySelector('.nav').clientWidth",context),true);
 await evaluate("document.querySelector('#protocol-rar button').click()",context);
 assert.match(await evaluate("document.querySelector('#stepTitle').textContent",context),/^9\..*Autorisierungsdetails nach RFC 9396/);
 await evaluate("document.querySelector('[data-stage=\"3\"]').click();document.querySelector('[data-layer=\"6\"]').click()",context);
 assert.match(await evaluate("document.querySelector('#labDecision').textContent",context),/^ERLAUBT/);
 assert.match(await evaluate("document.querySelector('#labResponse').textContent",context),/automatische Reaktion ist aus/);
 await send('Page.reload');
 for(let tries=0;tries<30;tries++){
  if(await evaluate("document.readyState==='complete'&&typeof household!=='undefined'"))break;
  await new Promise(resolve=>setTimeout(resolve,100));
 }
 assert.equal(await evaluate('document.documentElement.lang'),'de');
 assert.equal(await evaluate("ShadowStory.complete(household.resist)&&NovaRailway.complete(novaStates.resist)"),true);
}
async function directGerman(){
 const current=()=>document.querySelector('#screen-title')?.textContent;
 if(document.documentElement.lang!=='de'||current()!=='Stufe 1 · Aufbauen')throw Error('German query link opened the wrong stage');
 await tap(document.querySelector('#language-game'));
 if(document.documentElement.lang!=='en'||current()!=='Stage 1 · Build')throw Error('Switching language changed the active stage');
 return {directGermanLink:true};
}
async function maturityGuideReview(){
 const q=selector=>document.querySelector(selector);
 const ensure=(value,message)=>{if(!value)throw Error(message);};
 const guide=()=>q('.maturity-explorer');
 const selected=()=>q('.maturity-profile:not([hidden])');
 const choose=level=>tap(q('label:has([name=home-maturity][value='+level+'])'));
 ensure(!guide().open,'The maturity guide interrupts the story launch');
 ensure(q('.home-stories button'),'Story launch buttons are missing');
 await tap(guide().querySelector('summary'));
 ensure(selected().id==='home-maturity-manual','The manual baseline is missing');
 ensure(!q('[name=home-maturity][value=unknown]'),'Shadow AI is presented as an autonomy level');
 for(const [level,stage] of [['manual','build'],['build','build'],['authorize','authorize'],['resist','resist']]){
  await choose(level);
  ensure(selected().id==='home-maturity-'+level,'Wrong maturity profile for '+level);
  ensure(selected().querySelectorAll('dl:not(.maturity-pilot) dt').length===4,'Missing maturity dimensions');
  ensure(selected().querySelectorAll('.maturity-pilot dd').length===2,'Missing pilot or evidence');
  ensure(selected().firstElementChild.classList.contains('maturity-launch'),'Launch buttons are below the guide contents');
  for(const journey of ['alex','nova']){
   await tap(selected().querySelector('[data-home-journey='+journey+']'));
   ensure(location.hash==='#'+(journey==='nova'?'nova-':'')+stage,'Wrong direct route for '+level+' and '+journey);
   await tap(q('.topbar nav a[href="#"]'));
   ensure(guide().open&&selected().id==='home-maturity-'+level,'Returning from a story lost the selected guide');
  }
  ensure(document.documentElement.scrollWidth<=innerWidth,'The maturity guide overflows');
 }
 ensure(q('.maturity-value').querySelectorAll('dt').length===3,'Missing value measures');
 ensure(q('.maturity-explorer a').hostname==='www.tmforum.org','The survey is missing its source');
 if(document.documentElement.lang==='de'){
  ensure(guide().querySelector('summary').textContent.includes('Finde deinen Einstieg'),'The maturity guide is not in German');
  ensure(selected().textContent.includes('Gesteuerte Autonomie')&&
   selected().textContent.includes('Halte eine erlaubte Testanfrage zurück')&&selected().textContent.includes('Beide Belege für dieselbe Anfrage'),
   'The RESIST description, pilot or evidence is not in German');
 }
 await capture('maturity-'+document.documentElement.lang,guide());
 await tap(q('#language-game'));
 ensure(guide().open&&selected().id==='home-maturity-resist','Language switch lost the maturity selection');
 ensure(!q('.maturity-shadow').open,'Shadow AI details opened without a player action');
 await tap(q('.maturity-shadow summary'));
 await tap(q('.maturity-shadow [data-home-journey=alex]'));
 ensure(location.hash==='#shadow'&&household.unknown.index===0,'Alex’s discovery path did not start at UNKNOWN');
 await tap(q('.topbar nav a[href="#"]'));
 ensure(q('.maturity-shadow').open,'The discovery entry lost its expanded state after play');
 await tap(q('.maturity-shadow [data-home-journey=nova]'));
 ensure(location.hash==='#nova-unknown'&&novaStates.unknown.index===0,'The discovery path did not start a fresh stage');
 return {width:innerWidth,maturityGuide:true,languageSwitchPreservedSelection:true};
}
async function verifyPilotKeyboard(send){
 const evaluate=async expression=>(await send('Runtime.evaluate',{expression,returnByValue:true})).result.value;
 await send('Page.bringToFront');
 await evaluate("document.querySelector('.customer-test summary').focus()");
 const press=async (key,code,windowsVirtualKeyCode,text)=>{
  await send('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode,text,unmodifiedText:text});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode});
 };
 assert.equal(await evaluate("document.activeElement.closest('.customer-test').open"),true);
 await press('Enter','Enter',13,'\r');
 assert.equal(await evaluate("document.activeElement.closest('.customer-test').open"),false);
 await press(' ','Space',32,' ');
 assert.equal(await evaluate("document.activeElement.closest('.customer-test').open"),true);
}
(async()=>{
 const cases=[];
 cases.push(await testPage(390,844,explorationReview,verifyReference));
 cases.push(await testPage(390,844,immersionReview));
 cases.push(await testPage(1280,900,immersionReview,verifyPilotKeyboard));
 cases.push(await testPage(1280,900,surfaceReview));
 cases.push(await testPage(320,844,germanReview,verifyGermanGuide));
 cases.push(await testPage(1280,900,germanReview,verifyGermanGuide));
 cases.push(await testPage(1280,900,maturityGuideReview));
 cases.push(await testPage(320,844,maturityGuideReview,undefined,'?lang=de'));
 cases.push(await testPage(390,844,directGerman,undefined,'?lang=de#build'));
 console.log(JSON.stringify(cases,null,2));
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>chrome.kill());
