import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdtempSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ChildLifecyclePreview, type PreviewContext, type PreviewDisplay } from "../child-lifecycle-preview.js";
import { SubagentRunStore, createInitialRunRecord, deriveRunStatus, type SubagentRunRecord } from "../run-store.js";

const runId="11111111-2222-4333-8444-555555555555";
const otherId="11111111-2222-4333-8444-555555555556";
const started="2026-01-01T10:00:00.000Z",completed="2026-01-01T10:00:01.000Z";
function snapshot(id=runId): SubagentRunRecord {
  const run=createInitialRunRecord({runId:id, mode:"parallel", contextMode:"fresh", cwd:"private-path", now:started,
    children:[{agent:"private-agent",task:"private-task"},{agent:"private-agent",task:"private-other-task"}]});
  const children=run.children.map((c,i)=>({...c,status:i===0?"succeeded" as const:"interrupted" as const,completedAt:completed,output:"private-transcript"}));
  return {...run, children, status:deriveRunStatus(children), completedAt:completed, updatedAt:completed};
}
function harness(t:TestContext) {
  const dir=mkdtempSync(join(tmpdir(),"gsd-feed-preview-"));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=new SubagentRunStore(dir),preview=new ChildLifecyclePreview();
  let sessionId="owner-session",reads=0;
  const screens:PreviewDisplay[]=[];
  const ctx:PreviewContext={mode:"tui",hasUI:true,isLocalInteractiveDesktop:true,sessionManager:{getSessionId:()=>sessionId}};
  const command=(args:string,override:PreviewContext=ctx)=>preview.command(args,override,id=>{reads++;return store.get(id)},async value=>{screens.push(value)});
  return {dir,store,preview,ctx,screens,command,setSession:(id:string)=>{sessionId=id},reads:()=>reads};
}
test("ordinary subagent command remains untouched; default disabled with no reads or background UI",async t=>{
  const h=harness(t);
  assert.equal(await h.command(""),false);assert.equal(await h.command("agents"),false);
  assert.equal(h.preview.capture(runId,h.ctx),undefined);assert.equal(h.screens.length,0);assert.equal(h.reads(),0);
  assert.equal(await h.command("feed-preview"),true);
  assert.match(h.screens[0]!.message,/Off/);assert.equal(h.reads(),0);
});
test("local opt-in, actual finalized canonical store read, neutral rows and no record write",async t=>{
  const h=harness(t);await h.command("feed-preview on");
  const fence=h.preview.capture(runId,h.ctx);assert(fence);
  const record=h.store.create(snapshot());const file=join(h.dir,runId+".json"),bytes=readFileSync(file),files=readdirSync(h.dir);
  h.preview.finalized(fence,h.ctx,record);
  assert.equal(h.screens.length,1);assert.equal(h.reads(),0);
  await h.command("feed-preview");const screen=h.screens.at(-1)!;
  assert.deepEqual(screen.rows?.map(r=>r.status),["succeeded","interrupted"]);assert.equal(h.reads(),1);
  assert.doesNotMatch(JSON.stringify(screen),/private|owner-session|11111111/);
  assert.deepEqual(readFileSync(file),bytes);assert.deepEqual(readdirSync(h.dir),files);
});
test("no capture before opt-in; enabling never backfills earlier records",async t=>{
  const h=harness(t),f=h.preview.capture(runId,h.ctx);
  h.store.create(snapshot());await h.command("feed-preview on");h.preview.finalized(f,h.ctx,snapshot());await h.command("feed-preview");
  assert.match(h.screens.at(-1)!.message,/No complete/);assert.equal(h.reads(),0);
});
test("explicit off or session reset invalidates in-flight completion and visible prior projection",async t=>{
  const h=harness(t);await h.command("feed-preview on");
  const fence=h.preview.capture(runId,h.ctx);h.preview.finalized(fence,h.ctx,h.store.create(snapshot()));await h.command("feed-preview");
  const screen=h.screens.at(-1)!;assert.equal(screen.current(),true);
  await h.command("feed-preview off");assert.equal(screen.current(),false);
  await h.command("feed-preview on");
  h.preview.finalized(fence,h.ctx,snapshot());await h.command("feed-preview");
  assert.match(h.screens.at(-1)!.message,/No complete/);
  h.preview.reset();assert.equal(h.preview.capture(otherId,h.ctx),undefined);
});
test("foreign session and returning same session after generation reset never inherit prior run",async t=>{
  const h=harness(t);await h.command("feed-preview on");
  const f=h.preview.capture(runId,h.ctx);h.setSession("other-session");h.preview.reset();
  await h.command("feed-preview on");h.preview.finalized(f,h.ctx,snapshot());await h.command("feed-preview");assert.match(h.screens.at(-1)!.message,/No complete/);
  h.setSession("owner-session");h.preview.reset();await h.command("feed-preview");assert.match(h.screens.at(-1)!.message,/Off/);assert.equal(h.reads(),0);
});
test("RPC, headless, print or nonlocal context has no UI, no reads, no capture",async t=>{
  const h=harness(t);
  for(const ctx of [{...h.ctx,mode:"rpc"},{...h.ctx,mode:"headless"},{...h.ctx,mode:"print"},{...h.ctx,hasUI:false},{...h.ctx,isLocalInteractiveDesktop:false}]) {
    assert.equal(await h.command("feed-preview on",ctx),true);assert.equal(h.preview.capture(runId,ctx),undefined);
  }
  assert.equal(h.screens.length,0);assert.equal(h.reads(),0);
});
test("only latest successfully finalized eligible reference read; invalid latest clears previous instead of showing stale",async t=>{
  const h=harness(t);await h.command("feed-preview on");
  const first=h.preview.capture(runId,h.ctx);h.preview.finalized(first,h.ctx,h.store.create(snapshot()));
  const second=h.preview.capture(otherId,h.ctx);
  h.preview.finalized(second,h.ctx,{...snapshot(otherId),status:"running"});
  await h.command("feed-preview");assert.match(h.screens.at(-1)!.message,/No complete/);assert.equal(h.reads(),0);
});
test("missing or corrupted snapshot never triggers store scan/repair or echoes details",async t=>{
  const h=harness(t);await h.command("feed-preview on");
  h.preview.finalized(h.preview.capture(runId,h.ctx),h.ctx,snapshot());await h.command("feed-preview");
  assert.match(h.screens.at(-1)!.message,/unavailable/);assert.deepEqual(readdirSync(h.dir),[]);assert.equal(h.reads(),1);
});
test("unknown preview suffix gives bounded usage without echoing user input",async t=>{
  const h=harness(t);await h.command("feed-preview private-secret");
  assert.match(h.screens[0]!.message,/Usage/);assert.doesNotMatch(h.screens[0]!.message,/private-secret/);assert.equal(h.reads(),0);
});
test("replaced owner between render and read hides already captured view",async t=>{
  const h=harness(t);await h.command("feed-preview on");h.preview.finalized(h.preview.capture(runId,h.ctx),h.ctx,h.store.create(snapshot()));
  await h.command("feed-preview");const captured=h.screens.at(-1)!;
  assert(captured.current());h.setSession("foreign-owner");assert(!captured.current());
});
