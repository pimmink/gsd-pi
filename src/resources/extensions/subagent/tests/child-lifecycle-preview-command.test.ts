import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import subagentExtension from "../index.js";

const ECHO_FIXTURE = fileURLToPath(new URL("./fixtures/echo-task.cjs", import.meta.url));

test("registered local preview follows actual persisted dispatch, never emits a notification, and clears on owner switch", async t => {
  const dir = mkdtempSync(join(tmpdir(),"gsd-feed-preview-command-"));
  const savedAgentDir=process.env.GSD_CODING_AGENT_DIR, savedBinPath=process.env.GSD_BIN_PATH;
  t.after(()=>{
    if(savedAgentDir===undefined)delete process.env.GSD_CODING_AGENT_DIR;else process.env.GSD_CODING_AGENT_DIR=savedAgentDir;
    if(savedBinPath===undefined)delete process.env.GSD_BIN_PATH;else process.env.GSD_BIN_PATH=savedBinPath;
    rmSync(dir,{recursive:true,force:true});
  });
  const agentsDir=join(dir,".gsd","agents");mkdirSync(agentsDir,{recursive:true});
  writeFileSync(join(agentsDir,"echo-feed.md"),"---\nname: echo-feed\ndescription: inert child fixture\n---\nFixture body.\n");
  process.env.GSD_CODING_AGENT_DIR=dir;process.env.GSD_BIN_PATH=ECHO_FIXTURE;

  type Widget={render(width:number):string[];handleInput(data:string):void};
  let tool:any,cmd:any;
  const hooks=new Map<string,(...args:any[])=>unknown>();
  const widgets:Widget[]=[],notifications:string[]=[],messages:unknown[]=[];
  subagentExtension({
    on:(event:string,handler:(...args:any[])=>unknown)=>{hooks.set(event,handler);return()=>{}},
    registerCommand:(name:string,def:any)=>{if(name==="subagent")cmd=def},
    registerTool:(def:any)=>{if(def.name==="subagent")tool=def},
    appendEntry:()=>{},
    sendMessage:(message:unknown)=>{messages.push(message);return Promise.resolve()},
  } as any);
  assert(cmd&&tool);
  for(const event of ["session_start","session_switch","session_tree","session_shutdown"])assert(hooks.has(event));
  const ctx={
    cwd:dir,mode:"tui",hasUI:true,isLocalInteractiveDesktop:true,sessionManager:{getSessionId:()=>"synthetic-owner-session"},
    ui:{
      notify:(message:string)=>notifications.push(message),
      custom:async(factory:any,opts:any)=>{
        assert.equal(opts.overlay,true);
        const widget=await factory({requestRender:()=>{}},{},{},()=>{});
        assert(widget&&typeof widget.render==="function");
        widgets.push(widget);
        assert(widget.render(100).length>0);
        widget.handleInput("\r");
      },
    },
  };
  await cmd.handler("feed-preview",ctx);
  assert.match(widgets.at(-1)!.render(100).join("\n"),/Off/);
  assert.equal(notifications.length,0);assert.equal(messages.length,0);
  await cmd.handler("feed-preview on",ctx);
  assert.match(widgets.at(-1)!.render(100).join("\n"),/Enabled/);
  const result=await tool.execute("synthetic-feed-tool",{agent:"echo-feed",task:"private-synthetic-task",agentScope:"project",background:false,context:"fresh"},undefined,undefined,ctx);
  assert.equal(result.isError,undefined);
  const storeDir=join(dir,"subagent-runs"),names=readdirSync(storeDir).filter(f=>f.endsWith(".json"));
  assert.equal(names.length,1);const recordPath=join(storeDir,names[0]!);
  const bytes=readFileSync(recordPath);assert.equal(JSON.parse(bytes.toString()).status,"succeeded");
  const baselineMessages=messages.length, baselineNotifications=notifications.length;
  await cmd.handler("feed-preview",ctx);
  const preview=widgets.at(-1)!;
  assert.match(preview.render(100).join("\n"),/succeeded/);
  assert.doesNotMatch(preview.render(100).join("\n"),/private-synthetic-task|echo-feed|synthetic-owner-session/);
  assert.deepEqual(readFileSync(recordPath),bytes);assert.deepEqual(readdirSync(storeDir).filter(f=>f.endsWith(".json")),names);
  assert.equal(messages.length,baselineMessages);assert.equal(notifications.length,baselineNotifications);
  await hooks.get("session_switch")!({},ctx);
  assert.match(preview.render(100).join("\n"),/owner changed/);
  assert.doesNotMatch(preview.render(100).join("\n"),/succeeded/);
  await cmd.handler("feed-preview",ctx);assert.match(widgets.at(-1)!.render(100).join("\n"),/Off/);
  const before=widgets.length;
  await cmd.handler("feed-preview on",{...ctx,mode:"rpc",isLocalInteractiveDesktop:false});
  assert.equal(widgets.length,before);
});
