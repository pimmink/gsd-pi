import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdtempSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectChildLifecycleSnapshot as project, type ChildLifecycleScope, type ChildTerminalStatus } from "../child-lifecycle-projection.js";
import { SubagentRunStore, createInitialRunRecord, deriveRunStatus, type SubagentRunRecord } from "../run-store.js";

const runId = "11111111-2222-4333-8444-555555555555";
const otherRun = "11111111-2222-4333-8444-555555555556";
const started = "2026-01-01T10:00:00.000Z";
const completed = "2026-01-01T10:00:01.000Z";
const updated = "2026-01-01T10:00:02.000Z";
const owner = { sessionId: "owner-session", generation: 7 };
const scope = (id = runId): ChildLifecycleScope => ({enabled:true,interactiveRoot:true,dispatch:{...owner,runId:id},currentOwner:{...owner}});

function snapshot(statuses: ChildTerminalStatus[] = ["succeeded","failed","interrupted"], id = runId): SubagentRunRecord {
  const run = createInitialRunRecord({runId:id, mode:"parallel", contextMode:"fork", cwd:"/private/prompt-secret", now:started,
    children:statuses.map((_,i)=>({agent:"private-agent",task:"private-task",trackingName:"private-name",cwd:"/private/worktree"}))});
  const children = run.children.map((c,i)=>({...c,status:statuses[i]!,completedAt:completed,output:"private-transcript",stderr:"private-key",sessionFile:"/private/session.jsonl",model:"private-model",usage:{input:1,output:2,cacheRead:3,cacheWrite:4,cost:5,contextTokens:6,turns:7}}));
  return {...run, children, status:deriveRunStatus(children), completedAt:completed, updatedAt:updated, failure:{type:"interrupted",message:"private-error"}};
}

test("default off and explicit current interactive-root owner required",()=>{
  const run=snapshot();assert.equal(project(run),null);assert.equal(project(run,{}),null);
  for(const s of [{...scope(),enabled:false},{...scope(),interactiveRoot:false},{...scope(),dispatch:undefined},{...scope(),currentOwner:undefined},{...scope(),currentOwner:{...owner,sessionId:"foreign-owner"}},{...scope(),currentOwner:{...owner,generation:8}},{...scope(),dispatch:{...owner,runId:otherRun}}])assert.equal(project(run,s),null);
});
test("bounded neutral schema preserves all three typed terminal statuses without any private fields",()=>{
  const out=project(snapshot(),scope())!;assert(out);
  assert.deepEqual(Object.keys(out),["schemaVersion","source","kind","audience","rows"]);
  assert.equal(out.audience,"local-only");assert.deepEqual(out.rows.map(r=>r.status),["succeeded","failed","interrupted"]);
  assert(out.rows.every(r=>Object.keys(r).join(",")==="occurrenceId,status"&&/^[a-f0-9]{64}$/.test(r.occurrenceId)));
  assert.doesNotMatch(JSON.stringify(out),/private|owner-session|11111111|cost|sessionFile|prompt/);
});
test("repeat snapshot yields exactly the same slot identities",()=>{
  const first=project(snapshot(["succeeded","succeeded"]),scope())!,second=project(snapshot(["succeeded","succeeded"]),scope())!;
  assert.deepEqual(first,second);assert.notEqual(first.rows[0]!.occurrenceId,first.rows[1]!.occurrenceId);
});
test("distinct dispatch with equal statuses remains distinct",()=>{
  const a=project(snapshot(["failed"]),scope())!,b=project(snapshot(["failed"],otherRun),scope(otherRun))!;
  assert.notEqual(a.rows[0]!.occurrenceId,b.rows[0]!.occurrenceId);
});
test("canonical writer can restamp completion time; identity remains unchanged",()=>{
  const a=snapshot(["succeeded"]),b={...a,updatedAt:"2026-01-01T10:00:04.000Z",completedAt:"2026-01-01T10:00:03.000Z",children:a.children.map(c=>({...c,completedAt:"2026-01-01T10:00:03.000Z"}))};
  assert.deepEqual(project(a,scope()),project(b,scope()));
});
test("corrected liveness failure retains the same slot identity with different status",()=>{
  const failed=project(snapshot(["failed"]),scope())!,succeeded=project(snapshot(["succeeded"]),scope())!;
  assert.equal(failed.rows[0]!.occurrenceId,succeeded.rows[0]!.occurrenceId);assert.notEqual(failed.rows[0]!.status,succeeded.rows[0]!.status);
});
test("unfinished run or child, absent completion, inconsistent aggregate and unknown states are refused",()=>{
  const r=snapshot(["succeeded","failed"]);
  for(const bad of [{...r,status:"running"},{...r,status:"succeeded"},{...r,completedAt:undefined},{...r,children:[r.children[0],{...r.children[1],status:"running"}]},{...r,children:[r.children[0],{...r.children[1],status:"invented"}]},{...r,children:[r.children[0],{...r.children[1],completedAt:undefined}]}])assert.equal(project(bad,scope()),null);
});
test("malformed schema/runId, array, missing children and foreign modes are refused",()=>{
  const r=snapshot(["succeeded"]);
  for(const bad of [null,[],{}, {...r,schemaVersion:2},{...r,runId:"raw/path"},{...r,mode:"unknown"},{...r,contextMode:"unknown"},{...r,children:[]},{...r,children:{}}])assert.equal(project(bad,scope()),null);
});
test("slot index must match canonical array position and cannot be duplicated or guessed",()=>{
  const r=snapshot(["succeeded","succeeded"]);
  for(const children of [[r.children[1],r.children[0]],[r.children[0],{...r.children[1],index:0}],[r.children[0],{...r.children[1],index:-1}],[r.children[0],{...r.children[1],index:1.2}]])assert.equal(project({...r,children},scope()),null);
});
test("timestamp syntax and chronology checked without exposing any timestamp",()=>{
  const r=snapshot(["succeeded"]);
  for(const bad of [{...r,updatedAt:"private-free-text"},{...r,startedAt:"2026-01-01T10:00:05.000Z"},{...r,completedAt:"2026-01-01T10:00:20.000Z"},{...r,children:[{...r.children[0],completedAt:"private"}]},{...r,children:[{...r.children[0],completedAt:updated}]}])assert.equal(project(bad,scope()),null)
});
test("128 row limit is deterministic and larger runs are refused, not silently truncated",()=>{
  const max=snapshot(Array.from({length:128},()=>"succeeded"));assert.equal(project(max,scope())!.rows.length,128);assert(JSON.stringify(project(max,scope())).length<16384);
  assert.equal(project(snapshot(Array.from({length:129},()=>"succeeded")),scope()),null);
});
test("interrupted status precedence remains canonical and is never promoted to success",()=>{
  const r=snapshot(["interrupted","failed"]);assert.equal(r.status,"interrupted");assert(project(r,scope()));assert.equal(project({...r,status:"failed"},scope()),null);
});
test("owner fences reject malformed or stale generation and do not infer owner from stored private data",()=>{
  const r=snapshot(["succeeded"]);
  for(const generation of [-1,NaN,0.2,Infinity])assert.equal(project(r,{...scope(),dispatch:{...owner,generation,runId},currentOwner:{...owner,generation}}),null);
  assert.equal(project({...r,owner:owner,sessionId:owner.sessionId,generation:owner.generation},{...scope(),dispatch:undefined}),null);
});
function storeFixture(t:TestContext){
  const dir=mkdtempSync(join(tmpdir(),"gsd-feed-test-"));t.after(()=>rmSync(dir,{recursive:true,force:true}));return {dir,store:new SubagentRunStore(dir)};
}
test("actual canonical run store read and projection never mutate stored bytes or create files",t=>{
  const {dir,store}=storeFixture(t);store.create(snapshot(["succeeded","failed"]));const path=join(dir,runId+".json");
  const original=readFileSync(path);const files=readdirSync(dir);assert(project(store.get(runId),scope()));
  assert.deepEqual(readFileSync(path),original);assert.deepEqual(readdirSync(dir),files);
});
test("actual store reload preserves slot keys across timestamp rewrite but requires fresh authorized owner",t=>{
  const {dir,store}=storeFixture(t);store.create(snapshot(["failed"]));const first=project(store.get(runId),scope())!;
  store.update(runId,r=>({...r,completedAt:"2026-01-01T10:00:03.000Z",children:r.children.map(c=>({...c,completedAt:"2026-01-01T10:00:03.000Z"}))}));
  const loaded=new SubagentRunStore(dir).get(runId);assert.equal(project(loaded),null);assert.deepEqual(project(loaded,scope()),first);
});
