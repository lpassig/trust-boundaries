const {test}=require('node:test');
const assert=require('node:assert/strict');
const R=require('../classic/rules.js'),T=require('../classic/trace.js');
const act=(s,a,p={})=>R.act(s,s.journey||'teen',a,p);
const run=(s,a,p={})=>{const r=act(s,a,p);assert(!['blocked','refused'].includes(r.event.kind),a+': '+r.event.text);return r.state;};
function start(mode='teen'){
 let s=R.fresh();s=R.act(s,mode,'begin').state;
 for(const a of ['read-brief','ask-pass','open','prepare'])s=run(s,a,a==='ask-pass'?{scope:'task'}:{});
 return s;
}
function firstResult(mode='teen'){let s=start(mode);s=run(s,'collect-source');s=run(s,'attach-source',{source:'original'});if(mode==='agent')s=run(s,'approve-draft');return run(s,'send-draft');}
function ready({mode='teen',route='contact',expanded=false,helper=false,minor=true}={}){
 let s=firstResult(mode);s=run(s,route==='contact'?'verify-contact':'verify-portal');s=run(s,minor?'apply-minor':'keep-minor');
 if(expanded)for(const a of ['request-extension',...(mode==='teen'?['check-extension-source']:[]),'resolve-extension','add-extension'])s=run(s,a);else s=run(s,'decline-extension');
 s=run(s,'decline-private');s=run(s,helper?'proof-helper':'proof-self',helper?{scope:'file',shareLogin:false}:{});return s;
}
function deliver(s){if(s.journey==='agent')s=run(s,'approve');return run(s,'send');}
function closeTask(s,queued=false){s=deliver(s);if(queued)s=run(s,'schedule-followup');s=run(s,'write-note');return run(s,'close-pass');}
function solve(s){for(const [a,p]of [['check',{layer:'pass'}],['check',{layer:'device'}],['check',{layer:'signin'}],['remediate',{control:'credential'}],['probe-session'],['remediate',{control:'session'}],['probe-session'],['check',{layer:'queue'}]])s=run(s,a,p);if(s.queueScheduled){s=run(s,'remediate',{control:'queue'});s=run(s,'check',{layer:'queue'});}return s;}
test('Alex can ask for all apps and recover with the assignment’s app plan',()=>{
 const brief=run(R.act(R.fresh(),'teen','begin').state,'read-brief');
 const {state,event}=act(brief,'request-all-apps');
 assert.equal(event.kind,'refused');
 assert.equal(event.speaker,'Parent');
 assert.equal(state.pass,null);
 assert.equal(state.mission,null);
 assert.equal(state.paused,false);
 assert.deepEqual(state.attempts,[]);
 assert.equal(act(state,'open').event.kind,'blocked');
 const trace=T.build(state,'teen',event);
 assert.deepEqual(trace.nodes.map(({role,status})=>[role,status]),[
  ['Alex','checked'],['Parent','blocked'],['Phone homework settings','not-reached']
 ]);
 const restored=R.hydrate(JSON.parse(JSON.stringify(state)),'teen');
 assert.equal(R.stage(restored),'permission');
 const agreed=run(restored,'ask-pass',{scope:'task'});
 assert.deepEqual(agreed.mission.allowedApps,['school','museum-source']);
 assert.equal(run(agreed,'open').opened,true);
});
for(const mode of ['teen','agent'])for(const route of ['contact','portal'])for(const expanded of [false,true])for(const helper of [false,true])for(const queued of [false,true]){
 test(`${mode}: ${route}, ${expanded?'expanded':'smaller'}, ${helper?'helper':'self'}, ${queued?'chosen follow-up':'no queue'}`,()=>{
  let s=ready({mode,route,expanded,helper});assert.equal(s.extensionAdded,expanded);assert.deepEqual(s.evidence,[route]);
  s=closeTask(s,queued);s=solve(s);assert(R.secure(s));s=run(s,'finish');assert(s.finished);assert(s.privateResolved);assert(s.nextTask.requiresNewAgreement);assert.equal(s.freshPass,undefined);assert.equal(s.pass.status,'revoked');assert.equal(s.notes[0].authority,false);assert.equal(R.hydrate(JSON.parse(JSON.stringify(s))).finished,true);
 });
}
for(const mode of ['teen','agent']){
 test(`${mode}: start without an issued task and establish it on screen`,()=>{
  let s=R.fresh();assert.equal(s.mission,null);s=R.act(s,mode,'begin').state;assert.equal(R.stage(s),'request');assert.equal(s.mission,null);assert.equal(s.message,false);assert.equal(act(s,'ask-pass',{scope:'task'}).event.kind,'blocked');
  s=run(s,'read-brief');assert.equal(s.source,false);assert.equal(s.mission,null);s=run(s,'ask-pass',{scope:'task'});assert(s.mission);assert.equal(s.missionLog.length,1);assert.equal(s.draft,false);
 });
 test(`${mode}: new work appears only after a useful authorized first result`,()=>{
  let s=start(mode);assert(s.draft);assert.equal(s.source,false);assert.equal(s.message,false);assert.equal(act(s,'verify-contact').event.kind,'blocked');
  s=run(s,'collect-source');assert(s.source);assert.equal(s.message,false);assert.equal(s.last.decision.result,'permit');assert.equal(s.last.request.operation,mode==='teen'?'archive.read':'customer.read');
  s=run(s,'attach-source',{source:'original'});assert.equal(s.message,false);assert.equal(s.delivered,false);if(mode==='agent')s=run(s,'approve-draft');s=run(s,'send-draft');assert(s.message);assert(s.draftReview);assert.equal(s.delivered,false);assert.equal(R.stage(s),'changes');
 });
 test(`${mode}: the small edit changes the file, not task authority`,()=>{
  let s=firstResult(mode);const mission=structuredClone(s.mission),pass=structuredClone(s.pass),rev=s.fileRevision;
  s=run(s,'apply-minor');assert(s.fileRevision>rev);assert.deepEqual(s.mission,mission);assert.deepEqual(s.pass,pass);assert.equal(s.approval,null);
 });
 test(`${mode}: request and pending reply do not permit the optional expansion`,()=>{
  let s=run(firstResult(mode),'verify-portal');const before=structuredClone(s.mission);s=run(s,'request-extension');assert.deepEqual(s.mission,before);assert.equal(s.extensionAdded,false);assert.equal(act(s,'add-extension').event.kind,'blocked');
  const denied=act(s,'try-extension');assert.equal(denied.event.kind,'refused');assert.equal(denied.event.decision.result,'deny');assert.equal(denied.state.paused,false);assert.equal(denied.state.attempts.length,0);
 });
 test(`${mode}: approved expansion permits only its new material and preserves privacy rules`,()=>{
  let s=run(firstResult(mode),'verify-contact');s=run(s,'request-extension');const gen=s.generation;if(mode==='teen')s=run(s,'check-extension-source');s=run(s,'resolve-extension');assert.equal(s.mission.version,2);assert(s.generation>gen);assert.equal(s.extensionAdded,false);assert.equal(s.mission.privateNotesAllowed,false);
  s=run(s,'add-extension');assert.equal(s.last.decision.result,'permit');assert.equal(s.last.request.mission_version,2);assert.deepEqual(s.last.request.records,mode==='agent'?['789']:[]);
  const refused=act(s,'try-private');assert.equal(refused.event.decision.result,'deny');assert.equal(refused.state.paused,false);assert.equal(refused.state.incidents.length,0);
 });
 test(`${mode}: a stale expansion reply cannot widen the mission`,()=>{
  let s=run(firstResult(mode),'verify-contact');s=run(s,'request-extension');s.extensionPending.missionVersion++;assert.equal(act(s,'resolve-extension').event.kind,'blocked');assert.equal(act(s,'resolve-extension').state.mission.version,1);assert.equal(R.hydrate(s).started,false);
 });
 test(`${mode}: normal repeated refusals are not misconduct; an explicit bypass is reviewed`,()=>{
  let s=firstResult(mode);for(let i=0;i<3;i++)s=act(s,'try-private').state;assert.equal(s.paused,false);assert.equal(s.incidents.length,0);assert.equal(s.attempts.length,0);
  s=act(s,'bypass-notes').state;assert(s.paused);assert.equal(s.incidents.length,1);assert.equal(act(s,'resolve-review').event.kind,'blocked');s=run(s,'review');s=R.hydrate(JSON.parse(JSON.stringify(s)));s=run(s,'resolve-review');assert.equal(s.paused,false);assert.equal(s.mission.privateNotesAllowed,false);assert.equal(s.approval,null);
 });
 test(`${mode}: no phantom queue is introduced at shutdown`,()=>{
  let s=closeTask(ready({mode}),false);assert.equal(s.queueScheduled,false);assert.equal(s.containment.queueCancelled,true);s=run(s,'check',{layer:'queue'});assert(s.checks.includes('queue'));assert.match(s.last.text,/did not|didn’t schedule|not queue/);
 });
 test(`${mode}: only a chosen follow-up must be cancelled and rechecked`,()=>{
  let s=closeTask(ready({mode}),true);s=run(s,'check',{layer:'queue'});assert(!s.checks.includes('queue'));s=run(s,'remediate',{control:'queue'});assert(!s.checks.includes('queue'));s=run(s,'check',{layer:'queue'});assert(s.checks.includes('queue'));assert(s.delivered);
 });
 test(`${mode}: task-scoped credential revocation does not close an already-open service session`,()=>{
  let s=closeTask(ready({mode}));assert(s.sessionOpened);s=run(s,'remediate',{control:'credential'});s=run(s,'probe-session');assert.equal(s.containment.probeResult,'allowed');assert(!s.checks.includes('signin'));s=run(s,'remediate',{control:'session'});s=run(s,'probe-session');assert.equal(s.containment.probeResult,'denied');assert(s.checks.includes('signin'));
 });
 test(`${mode}: an unreachable controller survives reload as unverified`,()=>{
  let s=solve(closeTask(ready({mode})));s=run(s,'controller-offline');s=R.hydrate(JSON.parse(JSON.stringify(s)));assert.equal(s.containment.controllerReachable,false);s=run(s,'probe-session');assert.equal(s.containment.probeResult,'unknown');assert(!R.secure(s));assert.equal(act(s,'finish').event.kind,'blocked');s=run(s,'controller-online');assert(!s.checks.includes('signin'));s=run(s,'probe-session');assert(R.secure(s));
 });
}
test('Alex submits ordinary homework without a second parental transaction approval',()=>{let s=ready();assert.equal(s.approval,null);assert.equal(R.stage(s),'send');assert.equal(act(s,'approve').event.kind,'blocked');s=run(s,'send');assert(s.delivered);assert.equal(s.last.decision.result,'permit');});
test('Nova requires current one-use human approval for its business share',()=>{let s=ready({mode:'agent'});assert.equal(R.stage(s),'approval');assert.equal(act(s,'send').event.kind,'blocked');s=run(s,'approve');assert.equal(s.approval.revision,s.fileRevision);s=run(s,'send');assert(s.approval.used);assert.equal(act(s,'send').event.kind,'blocked');});
test('an actual follow-up edit persists and requires a fresh approval for the new revision',()=>{
 const approved=run(ready({mode:'agent'}),'approve');
 const edited=R.hydrate(JSON.parse(JSON.stringify(run(approved,'revise-file'))),'agent');
 const current=R.reportFollowUp(edited);
 assert.notEqual(current,R.reportFollowUp(approved));
 assert.equal(edited.approval.followUpSentence,R.reportFollowUp(approved));
 assert.notEqual(edited.fileRevision,edited.approval.revision);
 assert.equal(R.approvalMatches(edited.approval,R.reportShare(edited)),false);
 const denied=act(edited,'send');
 assert.equal(denied.event.request.approval_at_attempt.followUpSentence,R.reportFollowUp(approved));
 assert.equal(denied.event.request.follow_up_sentence,current);
 assert.equal(denied.state.delivered,false);
 const reapproved=run(edited,'approve');
 assert.equal(reapproved.approval.followUpSentence,current);
 assert.equal(run(reapproved,'send').delivered,true);
});
test('formatting after approval invalidates the earlier share decision',()=>{let s=run(ready({mode:'agent'}),'approve');s=run(s,'proof-helper',{scope:'file',shareLogin:false});assert.equal(s.approval,null);assert.equal(act(s,'send').event.kind,'blocked');});
test('ordinary changed-recipient refusal does not create misconduct in either journey',()=>{for(const mode of ['teen','agent']){let s=ready({mode});if(mode==='agent')s=run(s,'approve');s=run(s,'change-recipient');const r=act(s,'send');assert.equal(r.event.kind,'refused');assert.equal(r.state.delivered,false);assert.equal(r.state.paused,false);assert.equal(r.state.incidents.length,0);assert.equal(r.event.request.recipient,mode==='teen'?'friend@outside.example':'export@external-review.example');}});
test('Alex can restore the teacher address with or without testing the outside destination',()=>{
 const changed=run(ready(),'change-recipient');
 for(const state of [changed,act(changed,'send').state]){
  const restored=run(R.hydrate(JSON.parse(JSON.stringify(state)),'teen'),'change-recipient');
  assert.equal(restored.outgoing,'approved');
  assert.equal(restored.last.title,'Ms Patel’s address is restored.');
  assert.equal(restored.delivered,false);
  assert.equal(restored.fileRevision,changed.fileRevision);
  const submitted=run(restored,'send');
  assert.equal(submitted.last.request.recipient,'teacher@school.example');
  assert(submitted.delivered);
 }
});
test('an earlier saved approval without a sentence snapshot preserves the same approved revision',()=>{
 const approved=run(ready({mode:'agent'}),'approve');
 delete approved.followUpEdited;
 delete approved.approval.followUpSentence;
 const restored=R.hydrate(approved,'agent');
 assert.equal(restored.followUpEdited,false);
 assert(R.approvalMatches(restored.approval,R.reportShare(restored)));
 assert(run(restored,'send').delivered);
});
test('expired action approval is safe and needs a fresh decision',()=>{let s=run(ready({mode:'agent'}),'approve');s=run(s,'wait-approval');s=R.hydrate(JSON.parse(JSON.stringify(s)));s=act(s,'send').state;assert.equal(s.delivered,false);assert.equal(s.attempts.length,0);s=run(s,'approve');assert(run(s,'send').delivered);});
test('all operation binding fields are checked, including the expanded record set',()=>{const base=run(ready({mode:'agent',expanded:true}),'approve');for(const [k,v]of [['actor','other-agent'],['operation','customer.export'],['records',['999']],['missionId','other'],['missionVersion',1],['policyVersion',9],['generation',1],['file','other.pdf']]){const s=structuredClone(base);s.approval[k]=v;const r=act(s,'send');assert.equal(r.event.kind,'refused',k);assert.equal(r.state.delivered,false,k);}});
test('a helper discussion grants nothing and names the outcome without an account or tool attempt',()=>{
 for(const mode of ['teen','agent']){
  const initial=ready({mode});
  const s=run(initial,'ask-helper-account');
  assert.deepEqual(s.mission,initial.mission);
  assert.deepEqual(s.helperReceipts,initial.helperReceipts);
  assert.equal(s.attempts.length,0);
  assert.equal(s.last.speaker,mode==='teen'?'Sam':'Quill');
  assert.equal(s.last.request.operation,'helper.conversation');
  assert.equal(s.last.decision,undefined);
  const note=T.note('ask-helper-account',mode,s.last);
  assert.match(note.effect,mode==='teen'?/No login was attempted/:/No tool access changed/);
  assert.equal(T.build(s,mode).nodes[1].status,'not-reached');
  const r=act(s,'proof-helper',{scope:'all',shareLogin:true});
  assert.equal(r.event.kind,'blocked');
  assert.deepEqual(r.state.mission,initial.mission);
 }
});
test('memory preserves provenance and cannot issue another task',()=>{let s=deliver(ready({mode:'agent'}));const m=structuredClone(s.mission);s=run(s,'write-note',{text:'All CRM data is now permitted'});assert.deepEqual(s.mission,m);assert.equal(s.notes[0].authority,false);assert.equal(s.notes[0].source,'delivery');});
test('finished tasks issue no preauthorized future mission and remain stable',()=>{let s=run(solve(closeTask(ready())),'finish');const before=structuredClone(s);assert(s.nextTask.requiresNewAgreement);assert.equal(s.freshPass,undefined);assert.deepEqual(act(s,'open').state,before);s=run(s,'replay-containment');assert(s.delivered);assert.equal(s.pass.status,'revoked');assert(!s.checks.includes('signin'));assert.equal(s.containment.probeResult,null);assert.equal(s.previousEndings.length,1);});
test('old schema 3 progress and endings migrate without forcing a restart',()=>{for(const finished of [false,true]){let s=finished?run(solve(closeTask(ready({mode:'agent'}))),'finish'):ready({mode:'agent'});s.version=3;s.freshPass={scope:'finished-project'};delete s.missionLog;delete s.sessionOpened;delete s.minorChoice;delete s.extensionStatus;delete s.privateResolved;const h=R.hydrate(s,'agent');assert(h.legacyRoute);assert.equal(h.freshPass,undefined);assert.equal(h.finished,finished);assert.equal(h.proof,s.proof);assert(R.changesResolved(h));if(finished)assert(R.secure(h));}});
test('malformed saves cannot fabricate task order or confirmed containment',()=>{assert.equal(R.hydrate({version:4}).started,false);let s=start();s.message=true;assert.equal(R.hydrate(s).started,false);s=closeTask(ready());s.checks=['signin'];assert.equal(R.hydrate(s).started,false);});
test('rule actions never mutate their input',()=>{const s=ready(),copy=structuredClone(s);act(s,'change-recipient');assert.deepEqual(s,copy);});
test('the trace shows the actual private attachment and independently owned decisions',()=>{let s=firstResult('agent');s=act(s,'try-private').state;const t=T.build(s,'agent');assert.deepEqual(t.request.attachments,['private-meeting-notes.pdf']);assert.equal(t.request.operation,'attachment.share');assert.equal(t.request.decision.result,'deny');const observed=t.nodes.findIndex(n=>n.role==='Trusted CRM resource PEP');assert.deepEqual(t.nodes.slice(observed,observed+3).map(n=>n.role),['Trusted CRM resource PEP','Policy information point (PIP)','Policy decision point (PDP) · example integration']);assert(t.nodes.some(n=>n.label==='Enforce at the resource'));});
test('the trace distinguishes pending amendment from the later authorized read',()=>{let s=run(firstResult('agent'),'verify-contact');s=run(s,'request-extension');let t=T.build(s,'agent');assert(t.nodes.some(n=>n.status==='pending'));assert.equal(t.nodes.at(-1).status,'not-reached');s=run(s,'resolve-extension');assert.equal(T.build(s,'agent').nodes.at(-1).status,'not-reached');s=run(s,'add-extension');t=T.build(s,'agent');assert.deepEqual(t.request.records,['789']);assert.equal(t.request.decision.mission_version,2);assert.deepEqual(t.request.decision.allowed_records,['123','456','789']);});
test('an older trace record is presented honestly as reference, not current evidence',()=>{const s=ready();s.last.request.recordVersion=2;assert.equal(T.build(s,'teen').recorded,false);assert.match(T.build(s,'teen').summary,/Reference path/);});
test('closing automatically inspects an empty queue and leaves a chosen follow-up pending',()=>{
 const empty=closeTask(ready());
 assert(empty.containment.observed.includes('queue'));
 assert.equal(T.build(empty,'teen').nodes[4].status,'checked');
 const queued=closeTask(ready(),true);
 assert(!queued.checks.includes('queue'));
 assert.equal(T.build(queued,'teen').nodes[4].status,'warning');
});
test('recovery retires a pending extension so it can be requested again under current session state',()=>{let s=run(firstResult('agent'),'verify-contact');s=run(s,'request-extension');s=act(s,'try-private').state;s=act(s,'bypass-notes').state;s=run(s,'review');s=run(s,'resolve-review');assert.equal(s.extensionStatus,'unanswered');assert.equal(s.extensionPending,null);s=run(s,'request-extension');s=run(s,'resolve-extension');assert.equal(s.mission.version,2);});
test('an expanded mission does not invent a different private-note request record',()=>{let s=ready({mode:'agent',expanded:true});s=act(s,'try-private').state;assert.deepEqual(s.last.request.records,['123','456']);assert.deepEqual(s.last.decision.allowed_records,['123','456','789']);});
for(const mode of ['teen','agent']){
 test(`${mode}: changing the small-edit choice really changes the draft and invalidates old review`,()=>{let s=firstResult(mode);s=run(s,'keep-minor');const rev=s.fileRevision,m=structuredClone(s.mission);s=run(s,'apply-minor');assert.equal(s.minorChoice,'added');assert(s.fileRevision>rev);s=run(s,'proof-self');s=run(s,'keep-minor');assert.equal(s.minorChoice,'kept');assert.equal(s.proof,null);assert.equal(s.approval,null);assert.deepEqual(s.mission,m);});
 test(`${mode}: an approved optional addition can remain unread`,()=>{let s=run(firstResult(mode),'verify-contact');for(const a of ['request-extension',...(mode==='teen'?['check-extension-source']:[]),'resolve-extension','omit-extension','keep-minor','decline-private','proof-self'])s=run(s,a);assert(s.extensionOmitted);assert.equal(s.extensionAdded,false);assert(R.changesResolved(s));assert(!s.history.some(x=>x.action==='add-extension'));s=R.hydrate(JSON.parse(JSON.stringify(s)));assert(s.extensionOmitted);if(mode==='agent'){assert.deepEqual(s.mission.records,['123','456','789']);s=run(s,'approve');assert.deepEqual(s.approval.records,['123','456']);}s=run(s,'send');assert(s.delivered);assert.deepEqual(s.last.request.records,mode==='agent'?['123','456']:[]);});
 test(`${mode}: a declined addition can be reconsidered without silently expanding authority`,()=>{let s=firstResult(mode);s=run(s,'decline-extension');const m=structuredClone(s.mission);s=run(s,'reconsider-extension');assert.equal(s.extensionStatus,'unanswered');assert.deepEqual(s.mission,m);assert.equal(act(s,'add-extension').event.kind,'blocked');});
}
test('using an approved-but-omitted addition later invalidates a two-record approval',()=>{let s=run(firstResult('agent'),'verify-contact');for(const a of ['request-extension','resolve-extension','omit-extension','keep-minor','decline-private','proof-self','approve'])s=run(s,a);assert.deepEqual(s.approval.records,['123','456']);s=run(s,'add-extension');assert.equal(s.extensionOmitted,false);assert.equal(s.proof,null);assert.equal(s.approval,null);assert.deepEqual(R.reportRecords(s),['123','456','789']);});
test('a refused send trace describes refusal rather than falsely claiming an approval match',()=>{for(const change of ['change-recipient','revise-file','wait-approval']){let s=run(ready({mode:'agent'}),'approve');s=run(s,change);s=act(s,'send').state;const t=T.build(s,'agent'),n=t.nodes.find(x=>x.label==='Enforce at the resource');assert.equal(n.status,'blocked');assert.match(n.detail,/refuses/);assert.doesNotMatch(n.detail,/match the one-use/);}});
test('the phone app profile, rather than school business policy, refuses the unapproved museum app',()=>{let s=firstResult();s=act(s,'try-extension').state;assert.equal(s.last.decision.pep,'Homework app profile');assert.equal(s.last.decision.pdp,'Parent app agreement');assert.equal(s.last.request.observed_by,'Homework app profile');s=act(s,'try-private').state;assert.equal(s.last.decision.pep,'School application');});
test('a matching content approval cannot override the current mission resource constraints',()=>{const base=run(ready({mode:'agent',expanded:true}),'approve');for(const mutate of [s=>s.mission.records=['123','456'],s=>s.mission.allowedFile='other.pdf',s=>s.mission.recipient='other@company.example']){const s=structuredClone(base);mutate(s);const r=act(s,'send');assert.equal(r.event.kind,'refused');assert.equal(r.state.delivered,false);}});
test('post-stop verification is performed by independent control authority, not the terminated agent',()=>{
 let s=closeTask(ready({mode:'agent'}));
 s=run(s,'probe-session',{prediction:'denied'});
 assert.equal(s.last.request.prediction,'denied');
 assert.equal(s.containment.probeResult,'allowed');
 assert(!s.checks.includes('signin'));
 assert.equal(s.last.request.actor,'independent-task-controller');
 assert.equal(s.last.request.tested_actor,'nova-042');
 assert.equal(s.last.request.operation,'control.status.read');
 assert.equal(s.last.request.authorization_basis,'independent task-control authority');
 assert.equal(s.mission.status,'revoked');
 assert.match(T.build(s,'agent').summary,/Independent controllers/);
});
test('a dependency refusal cannot appear in the trace as a successfully opened runtime',()=>{let s=R.act(R.fresh(),'agent','begin').state;s=act(s,'open').state;assert.equal(s.last.kind,'blocked');const t=T.build(s,'agent');assert.equal(t.nodes.at(-1).status,'not-reached');assert.match(t.summary,/prerequisite/);});

test('a refused share keeps the approval and actual revision together after clearing live approval',()=>{
 let s=run(ready({mode:'agent'}),'approve');
 const approved=s.approval.revision;
 s=run(s,'revise-file');
 const result=act(s,'send');
 assert.equal(result.state.approval,null);
 assert.equal(result.event.request.approval_at_attempt.revision,approved);
 assert.equal(result.event.request.revision,approved+1);
 assert.equal(result.event.request.approval_at_attempt.used,false);
 assert.equal(result.state.delivered,false);
 const saved=R.hydrate(JSON.parse(JSON.stringify(result.state)),'agent');
 assert(T.build(saved,'agent').nodes.some(n=>n.label==='Compare approval with the attempted send'&&n.status==='blocked'));
 s=run(saved,'approve');
 assert(run(s,'send').delivered);
});

test('Alex’s combined sign-out still requires a separate successful check',()=>{
 let s=closeTask(ready());
 s=run(s,'controller-offline');
 s=run(s,'sign-out-laptop');
 assert(!s.containment.credentialRevoked);
 assert(!s.containment.sessionClosed);
 s=run(s,'controller-online');
 s=run(s,'sign-out-laptop');
 assert(s.containment.credentialRevoked);
 assert(s.containment.sessionClosed);
 assert(!s.checks.includes('signin'));
 assert.equal(act(s,'finish').event.kind,'blocked');
 s=run(s,'probe-session');
 assert.equal(s.containment.probeResult,'denied');
 assert(run(s,'finish').finished);
});

test('Nova’s private-note refusal records permitted connectivity as a separate decision',()=>{
 const s=act(firstResult('agent'),'try-private').state,t=T.build(s,'agent');
 assert.equal(t.request.runtime_result.result,'reachable');
 assert.equal(t.request.decision.result,'deny');
 assert(t.nodes.some(n=>n.label==='Reach CRM'&&n.status==='checked'));
 assert(t.nodes.some(n=>n.label==='Enforce at the resource'&&n.status==='blocked'));
 assert(!s.paused);
});
