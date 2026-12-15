import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {randomUUID} from "node:crypto";

const origin="http://localhost:8080";
// The container is replaced between requests. A session must survive on a fresh TCP connection.
const headers={Origin:origin,"Content-Type":"application/json",Connection:"close"};
const post=(path,value)=>fetch(origin+path,{method:"POST",headers,body:JSON.stringify(value)});
const signup=()=>post("/api/auth/sign-up/email",{name:"Owner",email:randomUUID()+"@example.org",password:randomUUID()});
const endpoint="/api/atlas/setup";
assert.equal((await fetch(origin+endpoint,{headers})).status,403);
const first=await signup();
assert.ok(first.ok);
assert.equal((await signup()).status,403);
headers.Cookie=first.headers.getSetCookie().map(c=>c.split(";")[0]).join("; ");
const key=randomUUID();
const saved=await post(endpoint,{action:"save",name:"assistant",value:{origin:"https://example.org/v1",detail:"demo",key}});
assert.equal(saved.status,200);
assert.ok(!(await saved.text()).includes(key));
assert.equal((await fetch(origin+"/admin/setup",{headers})).status,200);
execFileSync("docker",["compose","up","--force-recreate","-d","--wait"],{stdio:"inherit"});
const current=await fetch(origin+endpoint,{headers});
assert.equal(current.status,200);
assert.deepEqual(await current.json(),{assistant:{origin:"https://example.org/v1",detail:"demo"}});
assert.equal((await post(endpoint,{action:"remove",name:"assistant"})).status,200);
assert.equal((await signup()).status,403);
console.log("Compose owner, settings, session and registration lock survived recreation.");
const sample={requestId:randomUUID(),source:"Manual",text:"Saved for a recovery drill",createdAt:"2026-01-01T00:00:00.000Z"};
assert.equal((await post(endpoint,{action:"restore",records:[sample]})).status,200);
const backup=await post("/api/v1/backups",{});
assert.equal(backup.status,201);
const {id}=await backup.json();
const url=origin+"/api/v1/backups/"+id;
let status="pending";
for(let i=0;i<60&&status==="pending";i++){
  await new Promise(resolve=>setTimeout(resolve,1500));
  status=(await(await fetch(url,{headers})).json()).status;
}
assert.equal(status,"success");
const zip=await fetch(url+"/download",{headers});
assert.equal(zip.status,200);
const line=execFileSync("python3",["-c","import io,sys,zipfile;sys.stdout.buffer.write(zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())).read('denatlas-captures.jsonl'))"],{input:Buffer.from(await zip.arrayBuffer())});
assert.deepEqual(JSON.parse(line.toString()),sample);
console.log("Worker ZIP contains the recovered capture and original observation date.");
