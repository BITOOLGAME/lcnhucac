// NOVA LC79 Mathematical Engine | Node.js 18+ | npm
// Run: npm install && npm start
"use strict";
const express=require("express"),https=require("https"),fs=require("fs"),path=require("path");
const app=express(),PORT=Number(process.env.PORT||3000);
const API=process.env.LC79_MD5_API||"https://wtxmd52.tele68.com/v1/txmd5/sessions";
const FILE=path.join(__dirname,"predictions.json");
app.use(express.json({limit:"1mb"}));app.use(express.static(__dirname));
fs.mkdirSync(path.dirname(FILE),{recursive:true});if(!fs.existsSync(FILE))fs.writeFileSync(FILE,"[]");
let cache={at:0,rows:[],error:null};
const read=()=>{try{return JSON.parse(fs.readFileSync(FILE,"utf8"))}catch{return[]}};
const write=x=>fs.writeFileSync(FILE,JSON.stringify(x.slice(-5000),null,2));
function fetchJSON(url){return new Promise((resolve,reject)=>{const q=https.get(url,{headers:{accept:"application/json","user-agent":"NOVA-LC79/1.0"},timeout:12000},r=>{let b="";r.setEncoding("utf8");r.on("data",x=>b+=x);r.on("end",()=>{if(r.statusCode<200||r.statusCode>=300)return reject(Error("API HTTP "+r.statusCode));try{resolve(JSON.parse(b))}catch{reject(Error("API không trả JSON hợp lệ"))}})});q.on("timeout",()=>q.destroy(Error("API timeout")));q.on("error",reject)})}
function unwrap(x){
 // API LC79 thực tế trả về: { "list": [{ id, _id, resultTruyenThong, dices, point }] }
 if(Array.isArray(x))return x;
 if(!x||typeof x!=="object")return[];
 if(Array.isArray(x.list))return x.list;
 for(const k of ["data","sessions","items","result","rows"]){
  if(Array.isArray(x[k]))return x[k];
  if(x[k]&&typeof x[k]==="object"){
   if(Array.isArray(x[k].list))return x[k].list;
   for(const n of ["data","sessions","items","rows"])
    if(Array.isArray(x[k][n]))return x[k][n];
  }
 }
 return[];
}
function normalize(x,i){
 const d0=x.dices??x.dice??x.xuc_xac??x.xucXac??x.dice_values,d=Array.isArray(d0)?d0.map(Number):[];
 const sum=Number(x.point??x.total??x.tong??(d.length===3?d.reduce((a,b)=>a+b,0):NaN));
 const id=String(x.id??x._id??x.session??x.phien??x.round??i);
 if(d.length!==3||d.some(v=>!Number.isInteger(v)||v<1||v>6)||!Number.isInteger(sum)||sum!==d.reduce((a,b)=>a+b,0))return null;
 const triple=d[0]===d[1]&&d[1]===d[2];if(triple)return{id,dice:d,total:sum,outcome:null,excluded:true};
 if(sum<4||sum>17)return null;
 const calc=sum>=11?"T":"X",raw=String(x.resultTruyenThong??x.result??x.ket_qua??"").toUpperCase();
 const supplied=raw.includes("TAI")||raw==="T"?"T":raw.includes("XIU")||raw==="X"?"X":null;
 return{id,dice:d,total:sum,outcome:calc,excluded:false,sourceResult:supplied,mismatch:supplied!==null&&supplied!==calc};
}
function sortRows(a){return a.sort((x,y)=>{let n=Number(x.id),m=Number(y.id);return Number.isFinite(n)&&Number.isFinite(m)?n-m:String(x.id).localeCompare(String(y.id))})}
async function history(force=false){if(!force&&Date.now()-cache.at<5000&&cache.rows.length)return cache;try{let raw=unwrap(await fetchJSON(API)),rows=sortRows(raw.map(normalize).filter(Boolean));if(!rows.length)throw Error("Không tìm thấy phiên hợp lệ; cần kiểm tra cấu trúc JSON API");cache={at:Date.now(),rows:rows.slice(-5000),error:null}}catch(e){cache={...cache,at:Date.now(),error:e.message};if(!cache.rows.length)throw e}return cache}
const clamp=(x,l=.001,h=.999)=>Math.max(l,Math.min(h,x)),mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:.5;
const beta=(s,f,a=1,b=1)=>(s+a)/(s+f+a+b),H=p=>{p=clamp(p);return-p*Math.log2(p)-(1-p)*Math.log2(1-p)};
function runs(s){let a=[];for(const v of s){let z=a[a.length-1];if(z&&z.v===v)z.n++;else a.push({v,n:1})}return a}
function trans(s){let c={TT:0,TX:0,XT:0,XX:0};for(let i=1;i<s.length;i++)c[s[i-1]+s[i]]++;return c}
function pstats(s,p){let n=0,t=0,x=0;for(let i=0;i+p.length<s.length;i++)if(s.slice(i,i+p.length).join("")===p){n++;s[i+p.length]==="T"?t++:x++}return{total:n,nextT:t,nextX:x,pT:beta(t,x)}}
function models(s){
 const recent=s.slice(-100),t=recent.filter(v=>v==="T").length,x=recent.length-t,last=s[s.length-1],tr=trans(s),pat=s.slice(-Math.min(4,s.length)).join(""),ps=pstats(s,pat);
 const alpha=2/(Math.min(20,recent.length)+1);let ema=.5;for(const v of recent)ema=alpha*(v==="T"?1:0)+(1-alpha)*ema;
 const r20=s.slice(-20).map(v=>v==="T"?1:0),o20=s.slice(-40,-20).map(v=>v==="T"?1:0),freq=beta(t,x);
 const ent=H(freq),trend=clamp(.5+(mean(r20)-mean(o20))*.25),vol=clamp(.5+(freq-.5)*(1-Math.abs(ent-1))*.5);
 return {list:[
 {id:"M1",name:"Tần suất",pT:freq,note:recent.length+" phiên gần nhất"},
 {id:"M2",name:"Markov",pT:last?beta(tr[last+"T"],tr[last+"X"]):.5,note:"Điều kiện theo "+(last||"—")},
 {id:"M3",name:"Nhận diện cầu",pT:ps.pT,note:"Mẫu "+(pat||"—")+" · "+ps.total+" lần"},
 {id:"M4",name:"Xác suất điều kiện",pT:last?beta(tr[last+"T"],tr[last+"X"]):.5,note:"Theo kết quả liền trước"},
 {id:"M5",name:"Bayesian",pT:beta(t,x,2,2),note:"Prior Beta(2,2)"},
 {id:"M6",name:"EMA",pT:ema,note:"α="+alpha.toFixed(3)},
 {id:"M7",name:"Biến động",pT:vol,note:"Entropy "+ent.toFixed(3)+" bit"},
 {id:"M8",name:"Xu hướng",pT:trend,note:"So sánh hai cửa sổ 20 phiên"}
 ],pat,ps,tr,ent,runs:runs(s),freq}
}
function brier(a){return a.length?mean(a.map(p=>(p.pT-(p.y==="T"?1:0))**2)):null}
function backtest(rows,limit=100){
 const a=rows.filter(r=>!r.excluded&&r.outcome),test=a.slice(-limit),out=[];
 for(let i=0;i<test.length;i++){let idx=a.indexOf(test[i]);if(idx<20)continue;let prior=a.slice(0,idx),m=models(prior.map(r=>r.outcome));out.push({session:test[i].id,pT:mean(m.list.map(v=>v.pT)),y:test[i].outcome})}
 const bs=brier(out),base=out.length?mean(out.map(p=>(.5-(p.y==="T"?1:0))**2)):null;
 return{requested:limit,evaluated:out.length,brier:bs,baselineBrier:base,accuracy:out.length?out.filter(p=>(p.pT>=.5?"T":"X")===p.y).length/out.length:null,beatsBaseline:bs!==null&&base!==null&&bs<base};
}
function analyze(rows){
 const valid=rows.filter(r=>!r.excluded&&r.outcome),s=valid.map(r=>r.outcome);if(!s.length)throw Error("Không có phiên hợp lệ sau khi loại bộ ba");
 const m=models(s),pT=mean(m.list.map(x=>x.pT)),pX=1-pT,b=backtest(rows,100),run=m.runs[m.runs.length-1],n=s.length,t=s.filter(x=>x==="T").length,x=n-t;
 const decision=b.evaluated>=20&&b.beatsBaseline&&Math.abs(pT-.5)>=.05?(pT>.5?"TAI":"XIU"):"NO_BET";
 return{generatedAt:new Date().toISOString(),validSessions:n,excludedTriples:rows.filter(r=>r.excluded).length,latest:valid[valid.length-1],sequence:s.slice(-100).join(""),counts:{tai:t,xiu:x},frequency:{tai:t/n,xiu:x/n},pattern:m.pat,patternStats:m.ps,run:{value:run.v,length:run.n},transitions:m.tr,entropy:m.ent,zScore:(t/n-.5)/Math.sqrt(.25/n),chiSquare:((t-n/2)**2/(n/2))+((x-n/2)**2/(n/2)),models:m.list,ensemble:{tai:pT,xiu:pX,weights:"1/8 mỗi mô hình; chưa tối ưu"},backtest:b,decision,note:"Xác suất mô hình là thống kê mô tả, không phải xác suất thắng đã được chứng minh."}
}
app.get("/api/health",(_,r)=>r.json({ok:true,service:"NOVA LC79",source:"MD5",api:API}));
app.get("/api/history",async(q,r)=>{try{let h=await history(q.query.refresh==="1");r.json({ok:true,source:API,error:h.error,rows:h.rows,updatedAt:new Date(h.at).toISOString()})}catch(e){r.status(502).json({ok:false,error:e.message})}});
app.get("/api/analyze",async(q,r)=>{try{let h=await history(q.query.refresh==="1");r.json({ok:true,source:API,...analyze(h.rows),apiError:h.error})}catch(e){r.status(502).json({ok:false,error:e.message})}});
app.get("/api/backtest",async(q,r)=>{try{let h=await history(q.query.refresh==="1");r.json({ok:true,...backtest(h.rows,Math.max(1,Math.min(5000,Number(q.query.limit||100))))})}catch(e){r.status(502).json({ok:false,error:e.message})}});
app.get("/api/predictions",(_,r)=>r.json({ok:true,items:read().slice(-100).reverse()}));
app.post("/api/predictions",async(q,r)=>{try{let h=await history(),a=analyze(h.rows),v={id:Date.now(),session:String(a.latest.id),pT:a.ensemble.tai,pX:a.ensemble.xiu,decision:a.decision,createdAt:new Date().toISOString(),evaluated:false,actual:null};let z=read();z.push(v);write(z);r.json({ok:true,item:v})}catch(e){r.status(502).json({ok:false,error:e.message})}});
app.post("/api/predictions/evaluate",(q,r)=>{let {id,actual}=q.body||{};if(!["T","X"].includes(actual))return r.status(400).json({ok:false,error:"actual phải là T hoặc X"});let z=read(),v=z.find(x=>String(x.id)===String(id));if(!v)return r.status(404).json({ok:false,error:"Không tìm thấy dự báo"});v.actual=actual;v.evaluated=true;v.win=v.decision==="NO_BET"?null:v.decision===actual;write(z);r.json({ok:true,item:v})});
app.get("*",(_,r)=>r.sendFile(path.join(__dirname,"index.html")));
app.listen(PORT,()=>console.log("NOVA LC79 tại http://localhost:"+PORT));
