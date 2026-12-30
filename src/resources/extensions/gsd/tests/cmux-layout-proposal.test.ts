import {test} from "node:test";
import assert from "node:assert/strict";
import {planLayout, type LayoutName} from "../../cmux/layout-plan.ts";
const caller="10000000-0000-4000-8000-000000000003", browser="10000000-0000-4000-8000-000000000004", helper="10000000-0000-4000-8000-000000000005", stale="10000000-0000-4000-8000-000000000006";
const topology={scope:{window:caller,workspace:caller,caller,session:"test"},surfaces:[{id:caller,type:"terminal"},{id:browser,type:"browser",url:"http://127.0.0.1/?secret=foo"},{id:helper,type:"terminal"}]};
test("deterministic replay, same type roles, no duplicate spawn",()=>{
 const a=planLayout(topology,"review",[helper,browser]);
 const b=planLayout({...topology,surfaces:[...topology.surfaces].reverse()},"review",[helper,browser]);
 assert.deepEqual(a,b); assert.deepEqual(a,{version:1,template:"review",status:"ready",slots:[{type:"terminal",status:"attached"},{type:"browser",status:"attached"}]});
 assert.doesNotMatch(JSON.stringify(a),/secret|10000000/);
});
test("missing and wrong-type surfaces are reported, not created or replaced",()=>{
 assert.equal(planLayout(topology,"review",[helper,stale]).status,"missing");
 assert.equal(planLayout(topology,"review",[browser,helper]).status,"missing");
 assert.equal(planLayout(topology,"review",[]).status,"missing");
});
test("reject caller, duplicates, alias, unknown template and too many bindings",()=>{
 const cases: [string, string[]][] = [["review",[caller,browser]],["review",[helper,helper]],["preview",["surface:1"]],["__proto__",[]],["preview",[helper,browser]]];
 for(const [name,ids] of cases) assert.equal(planLayout(topology,name as LayoutName,ids).status,"invalid");
 assert.equal(planLayout(null,"preview",[browser]).status,"unavailable");
});

test("layout preview roles attach only to canonical local-origin browsers", () => {
  const local = planLayout(topology,"preview",[browser]);
  assert.equal(local.status,"ready");
  for (const url of ["https://example.com","http://127.0.0.1@evil","file:///tmp/x",undefined]) {
    const changed = {...topology,surfaces:topology.surfaces.map(s=>s.id===browser?{...s,url}:s)};
    assert.equal(planLayout(changed,"preview",[browser]).status,"missing");
  }
});
