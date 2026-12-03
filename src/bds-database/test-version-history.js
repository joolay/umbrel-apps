const fs=require("fs"),os=require("os"),path=require("path"),assert=require("assert");
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"vh-"));
fs.writeFileSync(path.join(dir,"version.json"),JSON.stringify({version:"0.1.11",since:5,history:Array.from({length:12},(_,i)=>({version:"0.1."+i,since:i+1}))}));
const yml='id: joolay-x\nversion: "0.1.11"\nreleaseNotes: "Hello update."\n';
const v=require("./version")({dataDir:dir,version:"0.1.11",id:"joolay-x",fetchImpl:async u=>/api\.github/.test(u)?{ok:false}:{ok:true,text:async()=>yml}});
(async()=>{await v.refresh();const i=v.info();assert.strictEqual(i.history.length,10);assert.strictEqual(i.history[i.history.length-1].notes,"Hello update.");assert.strictEqual(i.history[0].version,"0.1.2");console.log("version history ok");process.exit(0)})().catch(e=>{console.error(e);process.exit(1)});
