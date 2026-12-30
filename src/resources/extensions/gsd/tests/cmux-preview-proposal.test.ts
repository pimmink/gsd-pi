import { test } from "node:test";
import assert from "node:assert/strict";
import { previewEvidence, localOrigin } from "../../cmux/preview-evidence.ts";
const browser="10000000-0000-4000-8000-000000000004";
const scope = {window:browser,workspace:browser,caller:browser,session:"test"};
const top = (url: string) => ({scope,surfaces:[{id:browser,type:"browser",url}]});
test("canonical IPv4 and IPv6 loopback only",()=>{
  for(const value of ["http://127.0.0.1","https://127.0.0.1:8443/","http://[::1]:3000"]) assert.ok(localOrigin(value));
  for(const value of ["https://example.com","http://localhost:3000","http://127.1","http://0x7f000001","http://2130706433","http://127.0.0.01","http://127.0.0.1.evil","http://127.0.0.1@evil","http://user@127.0.0.1","http://127.0.0.1:99999","http://127.0.0.1/a","http://127.0.0.1/?secret=x","http://127.0.0.1/#x","file:///tmp/x","javascript:alert(1)","http://127.0.0.1\\evil"," http://127.0.0.1"]) assert.equal(localOrigin(value),null,value);
});
test("metadata-only proof does not expose path/query/ID/origin",()=>{
  const result = previewEvidence(top("http://127.0.0.1:3000/dashboard?secret=private"),browser,"http://127.0.0.1:3000");
  assert.deepEqual(result,{version:1,kind:"local-preview",status:"matched",checked:"surface-origin-only"});
  assert.doesNotMatch(JSON.stringify(result),/private|dashboard|127\.0\.0\.1|10000000/);
});
test("reject stale surface, wrong type, external/redirected different origin",()=>{
  for(const t of [top("https://example.com"),top("http://127.0.0.1:3001"),{scope,surfaces:[]},{scope,surfaces:[{id:browser,type:"terminal",url:"http://127.0.0.1:3000"}]}]) {
    assert.equal(previewEvidence(t,browser,"http://127.0.0.1:3000").status,"not-matched");
  }
  assert.equal(previewEvidence(null,browser,"http://127.0.0.1:3000").status,"unavailable");
  assert.equal(previewEvidence(top("http://127.0.0.1"),"surface:1","http://127.0.0.1").status,"invalid-target");
});
