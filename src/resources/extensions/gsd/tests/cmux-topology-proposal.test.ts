import { test } from "node:test";
import assert from "node:assert/strict";
import { readOwnedTopology, createOwnedReader, canInspectLocalCmux } from "../../cmux/readonly-topology.ts";
const ids = Array.from({length:6}, (_, i) => `10000000-0000-4000-8000-${String(i+1).padStart(12,"0")}`);
export const [window, workspace, caller, browser, helper, outside] = ids;
export const config = { enabled: true, available: true, cliAvailable: true, workspaceId: workspace, surfaceId: caller, socketPath: "/tmp/nonexistent.sock" };
export function identify(overrides: Record<string, unknown> = {}) { return { caller: { window_id: window, workspace_id: workspace, surface_id: caller, surface_type: "terminal", ...overrides }, focused: { surface_id: outside } }; }
type FixtureSurface = { id: string; type: string; url?: string };
type FixturePane = { dock_scope?: string; surfaces: FixtureSurface[] };
export function tree(surfaces: FixtureSurface[] = [{id:caller,type:"terminal"},{id:browser,type:"browser",url:"http://127.0.0.1:3000/dashboard?secret=private"}, {id:helper,type:"terminal"}]) { return {windows:[{id:window,workspaces:[{id:workspace,panes:[{surfaces}] as FixturePane[]}]}]}; }
function mock(replies: unknown[], observed: string[][] = []) { return (args: string[]) => { observed.push(args); return replies.shift(); }; }
test("read-only commands exact workspace and caller, not focused surface", () => {
  const calls: string[][] = [];
  const top = readOwnedTopology(config,()=>"session",mock([identify(),tree(),identify()],calls));
  assert.ok(top);
  assert.equal(top.scope.caller,caller);
  assert.equal(top.surfaces.length,3);
  assert.deepEqual(calls, [
    ["--json","--id-format","both","identify"],
    ["--json","--id-format","both","tree","--workspace",workspace],
    ["--json","--id-format","both","identify"],
  ]);
});
test("disabled/missing CLI/availability/invalid ID makes zero calls", () => {
  for(const delta of [{enabled:false},{available:false},{cliAvailable:false},{workspaceId:"workspace:1"},{surfaceId:"surface:1"}]) {
    const calls: string[][] = [];
    assert.equal(readOwnedTopology({...config,...delta},()=>"session",mock([],calls)),null);
    assert.deepEqual(calls,[]);
  }
});
test("stale, moved or nonterminal caller refuses", () => {
  for(const delta of [{surface_id:outside},{workspace_id:outside},{window_id:"window:1"},{surface_type:"browser"}]){
    assert.equal(readOwnedTopology(config,()=>"session",mock([identify(delta)])),null);
  }
  assert.equal(readOwnedTopology(config,()=>"session",mock([identify(),tree(),identify({workspace_id:outside})])),null);
});
test("GSD runtime session change refuses and absent session refuses", () => {
  let n=0;
  assert.equal(readOwnedTopology(config,()=>++n===1?"before":"after",mock([identify(),tree(),identify()])),null);
  assert.equal(readOwnedTopology(config,()=>"",mock([identify()])),null);
});
test("duplicate surface, missing caller, malformed and stale tree fail closed", () => {
  for(const t of [tree([{id:caller,type:"terminal"},{id:caller,type:"terminal"}]),tree([{id:browser,type:"browser"}]),tree([{id:"surface:2",type:"terminal"}]),{},null]) {
    assert.equal(readOwnedTopology(config,()=>"session",mock([identify(),t,identify()])),null);
  }
});
test("no ambient fallback or stale/non-socket path", () => {
  for(const env of [{},{CMUX_SOCKET_PATH:"/tmp/another.sock"},{CMUX_SOCKET_PATH:config.socketPath}]) {
    assert.equal(createOwnedReader(config,()=>"session",()=>true,env)(),null);
  }
});
test("socket command failure returns no raw error", () => {
  assert.equal(readOwnedTopology(config,()=>"session",()=>{throw new Error("private secret");}),null);
});
test("global/shared Dock panes are never accepted as caller-owned surfaces", () => {
  const t = tree();
  t.windows[0].workspaces[0].panes.push({dock_scope:"global",surfaces:[{id:outside,type:"browser",url:"http://127.0.0.1:3000"}]});
  const result=readOwnedTopology(config,()=>"session",mock([identify(),t,identify()]));
  assert.ok(result);
  assert.equal(result.surfaces.some(s=>s.id===outside),false);
});

test("local desktop admission rejects RPC, headless, child, remote, embedded and missing TTY before socket access", () => {
  const local = {hasUI:true,isLocalInteractiveDesktop:true};
  const argv = ["node","gsd"];
  assert.equal(canInspectLocalCmux(local,{},argv,"darwin",true,true),true);
  for (const context of [{hasUI:false,isLocalInteractiveDesktop:true},{hasUI:true,isLocalInteractiveDesktop:false}]) {
    assert.equal(canInspectLocalCmux(context,{},argv,"darwin",true,true),false);
  }
  for(const env of [{GSD_SUBAGENT_CHILD:"1"},{GSD_PARALLEL_WORKER:"1"},{GSD_HEADLESS:"1"},{SSH_CONNECTION:"dummy"},{SSH_CLIENT:"dummy"},{SSH_TTY:"dummy"},{CMUX_REMOTE_WORKSPACE_ID:"dummy"}]){
    assert.equal(canInspectLocalCmux(local,env,argv,"darwin",true,true),false);
  }
  for(const flags of [["--mode","rpc"],["--mode=rpc"],["--print"],["headless"]]){
    assert.equal(canInspectLocalCmux(local,{},[...argv,...flags],"darwin",true,true),false);
  }
  assert.equal(canInspectLocalCmux(local,{},argv,"linux",true,true),false);
  assert.equal(canInspectLocalCmux(local,{},argv,"darwin",false,true),false);
  assert.equal(canInspectLocalCmux(local,{},argv,"darwin",true,undefined),false);
  let environmentRead = false;
  const env = new Proxy({}, {get(){environmentRead=true; throw new Error("must not access environment");}});
  assert.equal(createOwnedReader(config,()=>"session",()=>false,env)(),null);
  assert.equal(environmentRead,false);
});

test("missing session authority makes no CLI calls", () => {
  const calls: string[][] = [];
  assert.equal(readOwnedTopology(config,()=>"",(args) => { calls.push(args); return null; }),null);
  assert.deepEqual(calls,[]);
});
