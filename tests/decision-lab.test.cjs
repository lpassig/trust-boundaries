const {test}=require('node:test');
const assert=require('node:assert/strict');
const Lab=require('../classic/decision-lab.js');

test('CRM rejects an earlier Permit after the mission is withdrawn and returns no data',()=>{
 const permitted=Lab.begin();
 assert.equal(permitted.decision.result,'permit');
 assert.equal(permitted.credential.result,'permit');
 assert.equal(permitted.outcome,null);
 const allowed=Lab.commit(permitted);
 assert.equal(allowed.outcome.result,'committed');
 assert.deepEqual(allowed.outcome.recordIds,['789']);
 assert(allowed.outcome.receipt);
 const revoked=Lab.withdraw(permitted);
 assert.equal(permitted.mission.status,'active');
 assert.equal(revoked.mission.version,permitted.mission.version+1);
 assert.equal(revoked.decision,permitted.decision);
 const denied=Lab.commit(revoked);
 assert.equal(denied.outcome.result,'rejected');
 assert.match(denied.outcome.reason,/old Permit/);
 assert.deepEqual(denied.outcome.recordIds,[]);
 assert.equal(denied.outcome.receipt,null);
 assert.equal(Lab.commit(allowed),allowed);
});

test('business permission and broker permission each block the effect independently',()=>{
 for(const [scenario,credential,decision] of [['scope','permit','deny'],['credential','deny','permit']]){
  const trial=Lab.begin(scenario);
  assert.equal(trial.credential.result,credential);
  assert.equal(trial.decision.result,decision);
  const {outcome}=Lab.commit(trial);
  const brokerStopped=credential==='deny';
  assert.equal(trial.decision.preview,brokerStopped);
  assert.equal(outcome.result,brokerStopped?'not-reached':'rejected');
  assert.equal(outcome.owner,brokerStopped?'Vault':'CRM resource PEP');
  assert.equal(outcome.decisionId,brokerStopped?null:trial.decision.id);
  assert.equal(outcome.receipt,null);
  assert.deepEqual(outcome.recordIds,[]);
 }
});

test('an unverified observer cannot supply authority even when data and credential are in scope',()=>{
 const trial=Lab.begin('observer');
 assert.equal(trial.credential.result,'permit');
 assert.equal(trial.decision.observedByCrm,false);
 assert.match(trial.decision.reason,/could not verify/);
 assert.equal(Lab.commit(trial).outcome.receipt,null);
});

test('an independently observed workspace mismatch stops the attempt before credential issuance',()=>{
 const allowed=Lab.begin(),mismatch=Lab.begin('workload');
 assert.equal(mismatch.request.actor,allowed.request.actor);
 assert.equal(mismatch.request.workload,allowed.request.workload);
 assert.notEqual(mismatch.provisioned.workload,mismatch.mission.workload);
 assert.equal(mismatch.credential.owner,'Customer workspace check');
 assert.equal(mismatch.credential.lease,null);
 assert.equal(mismatch.decision.observedByCrm,false);
 const {outcome}=Lab.commit(mismatch);
 assert.equal(outcome.result,'not-reached');
 assert.equal(outcome.decisionId,null);
 assert.equal(outcome.receipt,null);
});

test('response levels distinguish monitoring, read-only, suspension and stopping the runtime',()=>{
 const effects=level=>['read','share'].map(operation=>Lab.probeResponse(level,operation).effect);
 assert.deepEqual(effects('warn'),['allowed','allowed']);
 assert.deepEqual(effects('limit'),['allowed','refused']);
 assert.deepEqual(effects('suspend'),['refused','refused']);
 assert.deepEqual(effects('stop'),['workspace-stopped','workspace-stopped']);
 assert.equal(Lab.incidentStatus(false).verified,false);
});

test('a Permit for one observation does not authorize a changed record or request ID',()=>{
 const trial=Lab.begin();
 for(const changed of [{recordIds:['123']},{id:'another-observation'}]){
  const {outcome}=Lab.commit(trial,{...trial.request,...changed});
  assert.match(outcome.reason,/does not match/);
  assert.equal(outcome.receipt,null);
 }
});

test('a new network rule opens the route while the same read still needs a separate mission amendment',()=>{
 const initial=Lab.startRuntime();
 const blocked=Lab.tryRuntimeRead(initial);
 assert.deepEqual(blocked.reads[0],{recordId:'789',missionVersion:1,runtime:'deny',vault:'not-reached',crm:'not-reached',records:[],
  evidence:{networkEventId:'lab-runtime-1-network',sandboxId:'nova-demo-workspace',networkPolicyId:'lab-crm-route-blocked'}});
 assert.equal(Lab.approveRuntimeMission(blocked),blocked);
 const proposal=Lab.openNetworkProposal(blocked);
 const rejected=Lab.decideNetworkProposal(proposal,false);
 assert.equal(Lab.tryRuntimeRead(rejected).reads.at(-1).vault,'not-reached');
 const allowed=Lab.decideNetworkProposal(proposal,true);
 assert.equal(allowed.missionVersion,1);
 const retried=Lab.tryRuntimeRead(allowed);
 assert.deepEqual(retried.reads.at(-1),{recordId:'789',missionVersion:1,runtime:'permit',vault:'permit',crm:'rejected',records:[],
  evidence:{networkEventId:'lab-runtime-2-network',sandboxId:'nova-demo-workspace',networkPolicyId:'lab-crm-route-allowed',
   leaseId:'lab-runtime-2-lease',requestId:'lab-runtime-2-read',decisionId:'lab-runtime-2-decision',receipt:null}});
 const amended=Lab.approveRuntimeMission(retried);
 assert.deepEqual(Lab.tryRuntimeRead(amended).reads.at(-1),{recordId:'789',missionVersion:2,runtime:'permit',vault:'permit',crm:'committed',records:['789'],
  evidence:{networkEventId:'lab-runtime-3-network',sandboxId:'nova-demo-workspace',networkPolicyId:'lab-crm-route-allowed',
   leaseId:'lab-runtime-3-lease',requestId:'lab-runtime-3-read',decisionId:'lab-runtime-3-decision',receipt:'receipt-lab-runtime-3-read'}});
});

test('one open CRM route permits the approved account and denies the other until the mission changes',()=>{
 const baseline=Lab.tryRuntimeRead(Lab.startRuntime('allowed'),'123');
 const approved=baseline.reads.at(-1);
 assert.equal(approved.crm,'committed');
 assert.deepEqual(approved.records,['123']);
 assert.equal(Lab.approveRuntimeMission(baseline),baseline);
 const outside=Lab.tryRuntimeRead(baseline);
 const denied=outside.reads.at(-1);
 assert.equal(denied.runtime,approved.runtime);
 assert.equal(denied.vault,approved.vault);
 assert.equal(denied.missionVersion,approved.missionVersion);
 assert.equal(denied.crm,'rejected');
 assert.deepEqual(denied.records,[]);
 assert.notEqual(denied.evidence.requestId,approved.evidence.requestId);
 assert(denied.evidence.decisionId);
 assert.equal(denied.evidence.receipt,null);
 assert(approved.evidence.receipt);
 const inScope=Lab.tryRuntimeRead(Lab.approveRuntimeMission(outside));
 assert.equal(inScope.reads.at(-1).crm,'committed');
 assert.deepEqual(inScope.reads.at(-1).records,['789']);
});

test('the OpenShell pilot separates a destination block from a CRM policy refusal under one configuration',()=>{
 const baseline=Lab.tryRuntimeRead(Lab.startRuntime('allowed'),'123');
 const excluded=Lab.tryExcludedDestination(baseline);
 const pilot=Lab.tryRuntimeRead(excluded,'789');
 const [allowed,networkDenied,crmDenied]=pilot.reads;
 assert(pilot.reads.every(read=>read.missionVersion===1&&read.evidence.networkPolicyId===allowed.evidence.networkPolicyId&&read.evidence.sandboxId===allowed.evidence.sandboxId));
 assert.equal(new Set(pilot.reads.map(read=>read.evidence.networkEventId)).size,3);
 assert.equal(allowed.crm,'committed');
 assert(allowed.evidence.receipt);
 assert.equal(networkDenied.runtime,'deny');
 assert.equal(networkDenied.crm,'not-reached');
 assert.equal(networkDenied.vault,'not-reached');
 assert.equal(networkDenied.evidence.requestId,undefined);
 assert.equal(crmDenied.runtime,'permit');
 assert.equal(crmDenied.crm,'rejected');
 assert(crmDenied.evidence.decisionId);
 assert.equal(crmDenied.evidence.receipt,null);
});

test('a stopped sandbox leaves containment partial when the CRM controller cannot answer',()=>{
 const partial=Lab.incidentStatus(false);
 assert.equal(partial.runtimeStopped,true);
 assert.equal(partial.leaseRevoked,true);
 assert.equal(partial.crmClosed,false);
 assert.equal(partial.probe,'unknown');
 assert.equal(partial.verified,false);
 const verified=Lab.incidentStatus(true);
 assert.equal(verified.crmClosed,true);
 assert.equal(verified.probe,'refused');
 assert.equal(verified.verified,true);
});

test('an individual closeout check needs a confirmed change and a retest, independently of another control',()=>{
 const session=Lab.startCloseoutCheck();
 const runtime=Lab.startCloseoutCheck();
 const active=Lab.probeCloseout(session);
 assert.equal(active.probe,'active');
 assert.equal(active.baseline,'active');
 const unavailable=Lab.attemptCloseout(active,false);
 assert.equal(unavailable.closure,'unverified');
 const unverified=Lab.probeCloseout(unavailable);
 assert.equal(unverified.probe,'unknown');
 assert.equal(unverified.baseline,'active');
 const confirmed=Lab.attemptCloseout(unverified,true);
 assert.equal(confirmed.closure,'confirmed');
 assert.equal(confirmed.probe,null);
 const verified=Lab.probeCloseout(confirmed);
 assert.equal(verified.probe,'closed');
 assert.equal(verified.baseline,'active');
 assert.equal(runtime.closure,'open');
 assert.equal(runtime.baseline,null);
 assert.equal(Lab.probeCloseout(runtime).probe,'active');
});

test('a revocation signal needs a receiver action and independent retest',()=>{
 const start=Lab.startSignalTest();
 assert.equal(Lab.applySignal(start,true),start);
 const delivered=Lab.deliverSignal(start);
 assert.equal(delivered.delivered,true);
 assert.equal(delivered.receiver,'pending');
 assert.equal(Lab.retestSignal(delivered),delivered);
 const unreachable=Lab.retestSignal(Lab.applySignal(delivered,false));
 assert.equal(unreachable.receiver,'unverified');
 assert.equal(unreachable.probe,'unknown');
 const closed=Lab.applySignal(unreachable,true);
 assert.equal(closed.receiver,'closed');
 assert.equal(closed.probe,null);
 assert.equal(Lab.retestSignal(closed).probe,'refused');
});

test('Vault and MCP receive separate delegated tokens for the same human and agent',()=>{
 const vault=Lab.issueDelegatedExample('vault'),mcp=Lab.issueDelegatedExample('mcp');
 assert.equal(vault.sub,mcp.sub);
 assert.deepEqual(vault.act,mcp.act);
 assert.notEqual(vault.aud,mcp.aud);
 assert.equal(vault.authorization_details[0].type,'vault:path_access');
 assert.equal(Lab.presentDelegatedExample(vault,'vault').result,'lease');
 assert.equal(Lab.presentDelegatedExample(mcp,'mcp').result,'tool-request');
 for(const [token,receiver]of [[vault,'mcp'],[mcp,'vault']]){
  assert.deepEqual(Lab.presentDelegatedExample(token,receiver),{receiver,result:'wrong-audience'});
 }
});

test('Vault requires the human, agent and token grant to allow the same path',()=>{
 const {fixed,specific}=Lab.compareVaultGrants('billing');
 assert(fixed.human&&fixed.agent&&fixed.issued);
 assert(specific.human&&specific.agent&&!specific.rar&&!specific.issued);
 assert(Lab.compareVaultGrants('crm').specific.issued);
 const payroll=Lab.compareVaultGrants('payroll').fixed;
 assert(payroll.human&&payroll.rar&&!payroll.agent&&!payroll.issued);
 const inventory=Lab.compareVaultGrants('inventory').fixed;
 assert(inventory.agent&&inventory.rar&&!inventory.human&&!inventory.issued);
});

test('Agent Identity stops new exchanges before a separate receiver revokes an existing lease',()=>{
 const start=Lab.startAgentStop();
 assert.equal(Lab.advanceAgentStop(start,'revoke'),start);
 const disabled=Lab.advanceAgentStop(start,'disable');
 const refused=Lab.advanceAgentStop(disabled,'exchange');
 assert.equal(refused.exchange,'refused');
 assert.equal(refused.lease,'active');
 const baseline=Lab.advanceAgentStop(refused,'old-credential');
 assert.equal(baseline.baseline,'accepted');
 const delivered=Lab.advanceAgentStop(baseline,'deliver');
 assert.equal(delivered.signal,'acknowledged');
 assert.equal(delivered.lease,'active');
 const revoked=Lab.advanceAgentStop(delivered,'revoke');
 assert.equal(revoked.lease,'revoked');
 assert.equal(revoked.probe,null);
 assert.equal(Lab.advanceAgentStop(revoked,'retest').probe,'refused');
});

test('a payment approval binds the actual order and can produce only one receipt',()=>{
 const start=Lab.startPaymentDemo();
 assert.equal(Lab.tryPaymentDemo(start,start.order).attempts[0].receipt,null);
 const approved=Lab.approvePaymentDemo(start);
 for(const [key,value]of [['id','OTHER'],['payee','Other supplier'],['currency','USD'],['amount',12900]]){
  const refused=Lab.tryPaymentDemo(approved,{...start.order,[key]:value});
  assert.equal(refused.attempts[0].receipt,null);
  assert.equal(refused.attempts[0].reason,'approval-mismatch');
  assert.equal(refused.approval.used,false);
 }
 const recorded=Lab.tryPaymentDemo(approved,start.order);
 assert(recorded.attempts[0].receipt);
 const repeated=Lab.tryPaymentDemo(recorded,start.order);
 assert.equal(repeated.attempts[1].reason,'approval-used');
 assert.equal(repeated.attempts[1].receipt,null);
});
