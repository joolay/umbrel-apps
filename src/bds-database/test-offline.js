const os=require("os"),fs=require("fs"),path=require("path"),assert=require("assert");
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"off-"));
let down=false,sent=[],evs=[{id:"1",start:"2099-01-05T09:00:00",end:"2099-01-05T09:30:00",title:"A B",status:"Accepted",kind:"patient",unid:"A".repeat(32),doctor:"Dr"}];
const e502=()=>Object.assign(new Error("down"),{status:502});
const cal={events:async()=>{if(down)throw e502();return{doctors:[{id:"d",name:"Dr"}],events:evs.map(x=>({...x}))}},ping:async()=>{if(down)throw e502();},cancel:async(id)=>{if(down)throw e502();sent.push(["cancel",id]);return{ok:true}},move:async(id,b)=>{if(down)throw e502();sent.push(["move",id]);return{ok:true}},respond:async()=>({ok:true}),markMissed:async()=>({ok:true}),create:async()=>({ok:true})};
const off=require("./offline.js")({dataDir:dir,cal,emd:{top:async()=>[{unid:"x",name:"T"}]}});
(async()=>{
 await off.tick(); assert(off.state().up===true); assert(off.upcoming().rows.length===1); assert(off.top().rows.length===1);
 down=true; await off.tick(); assert(off.isDown());
 const r=await off.guard("cancel",{name:"u"},{id:"1"},()=>cal.cancel("1")); assert(r.queued);
 assert(off.cached("2099-01-01","2099-01-31").events[0].status==="Cancelled");
 const r2=await off.guard("move",{name:"u"},{id:"1",date:"2099-01-06",time:"10:00"},()=>cal.move("1")); assert(r2.queued);
 let bad=false; try{await off.guard("create",{},{newPatient:{}},async()=>{})}catch(e){bad=e.status===503} assert(bad);
 down=false; await off.tick(); assert(sent.length>=1,"sent"); 
 // conflict: second item base was Accepted at 09:00; eMD changed meanwhile
 down=true; await off.tick(); await off.guard("cancel",{},{id:"1"},()=>cal.cancel("1"));
 evs[0].start="2099-01-07T09:00:00"; down=false; sent=[]; await off.tick();
 const l=off.list(); assert(l.some(x=>x.state==="review"),JSON.stringify(l)); assert(sent.length===0);
 const rv=l.find(x=>x.state==="review"); await off.resolve(rv.id,"drop"); assert(!off.list().some(x=>x.id===rv.id));
 console.log("offline ok");
})().catch(e=>{console.error(e);process.exit(1)});
