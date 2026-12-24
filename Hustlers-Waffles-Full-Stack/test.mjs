import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const dir=await mkdtemp(join(tmpdir(),'hustlers-test-')),db=join(dir,'test.sqlite'),port=await new Promise(async resolve=>{const net=await import('node:net');const s=net.createServer().listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})}),base='http://127.0.0.1:'+port;
let child;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function start(){child=spawn(process.execPath,['server.mjs'],{env:{...process.env,DEMO_MODE:'1',PORT:String(port),HOST:'127.0.0.1',BASE_URL:base,DB_PATH:db},stdio:['ignore','pipe','pipe']});child.stderr.on('data',x=>process.stderr.write(x));for(let i=0;i<70;i++){try{if((await fetch(base+'/api/public')).ok)return}catch{}await delay(100)}throw Error('Server did not start')}
async function stop(){if(!child||child.exitCode!==null)return;child.kill();await new Promise(r=>child.once('exit',r))}
function client(){let cookie='';return async(path,body,expected=200)=>{const r=await fetch(base+'/api/'+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:body===undefined?undefined:JSON.stringify(body)});if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];const b=await r.json();assert.equal(r.status,expected,path+' returned '+r.status+': '+JSON.stringify(b));return b}}
let guest=client(),owner=client(),a=client(),b=client();
try{
 await start();const p=await guest('public');assert.equal(p.locations[0].collection_cap,20);assert.equal(p.locations[0].delivery_cap,5);assert.deepEqual(p.locations[0].weekdays,[0,4,5,6]);assert.equal(p.leadDays,14);assert.equal(p.locations[0].delivery_fee,500);
 const loc=p.locations[0],dates=(await guest('calendar?location='+loc.id)).dates;assert.ok(dates.length>10);assert.ok(dates.every(d=>[0,4,5,6].includes(new Date(d.date+'T12:00:00Z').getUTCDay())));assert.ok((new Date(dates[0].date)-new Date(p.today))/86400000>=14);
 const date=dates[0].date, date2=dates[1].date, id=()=>crypto.randomUUID();
 await guest('admin/state',undefined,401);
 await a('register',{name:'Test customer A',email:'customer-a@example.test',password:'OnlyTestPass2027'},201);
 await b('register',{name:'Test customer B',email:'customer-b@example.test',password:'OnlyTestPass2027'},201);
 await a('admin/state',undefined,403);
 await owner('login',{email:'owner@hustlers.demo',password:'HustlersDemo!2027'});
 const make=(n,f='collection',d=date,extra={})=>({location:loc.id,date:d,fulfil:f,slot:loc[f+'_slots'][0],items:[{id:'classy',variant:'Original Hustler',qty:n}],idempotency:id(),phone:'07000000000',address:'Test road',postcode:'CR7 7AA',...extra});
 const payload=make(2),o=(await a('orders',payload,201)).order;assert.equal(o.meals,2);assert.equal(o.total,6000);assert.equal((await a('orders',payload,201)).order.ref,o.ref);
 let cal=()=>guest('calendar?location='+loc.id),d=(await cal()).dates.find(x=>x.date===date);assert.equal(d.collection_remaining,18);assert.equal(d.delivery_remaining,5);
 const del=(await b('orders',make(5,'delivery'),201)).order;assert.equal(del.total,15500);
 await a('orders',make(1,'delivery'),409);d=(await cal()).dates.find(x=>x.date===date);assert.equal(d.delivery_remaining,0);assert.equal(d.collection_remaining,18);
 await b('orders',make(18),201);await a('orders',make(1),409);d=(await cal()).dates.find(x=>x.date===date);assert.equal(d.collection_remaining,0);assert.equal(d.delivery_remaining,0);
 await owner('admin/calendar',{location:loc.id,date,collection_cap:19,delivery_cap:5,closed:false},400);
 await owner('admin/calendar',{location:loc.id,date:dates[2].date,collection_cap:20,delivery_cap:5,closed:true});
 await a('orders',make(1,'collection',dates[2].date),400);
 for(const status of ['preparing','ready','completed'])await owner('admin/order',{ref:o.ref,status});
 assert.equal((await a('account')).loyalty.available,1);
 const reward=(await a('orders',make(2,'collection',date2,{reward:true,items:[{id:'royal',variant:'The GOAT',qty:2}]}),201)).order;
 assert.equal(reward.discount,400);assert.equal(reward.total,7600);assert.equal((await a('account')).loyalty.available,0);
 await a('orders',make(1,'collection',date2,{reward:true}),400);
 await b('order-status?ref='+o.ref,undefined,404);
 const old=p.menu[0];await owner('admin/menu',{...old,price:3100,active:true});assert.equal((await guest('public')).menu.find(x=>x.id===old.id).price,3100);
 await b('orders',make(1,'delivery',date2,{postcode:'SW1A 1AA'}),400);
 let race=dates[3].date;const pair=await Promise.allSettled([a('orders',make(5,'delivery',race),201),b('orders',make(5,'delivery',race),201)]);assert.equal(pair.filter(x=>x.status==='fulfilled').length,1);assert.equal((await cal()).dates.find(x=>x.date===race).delivery_remaining,0);
 const before=(await owner('admin/state?date='+date+'&location='+loc.id)).orders.length;
 assert.ok((await fetch(base+'/')).ok);assert.ok((await fetch(base+'/admin')).ok);
 await stop();await start();const re=client();await re('login',{email:'owner@hustlers.demo',password:'HustlersDemo!2027'});assert.equal((await re('admin/state')).orders.length,before);assert.equal((await cal()).dates.find(x=>x.date===date).collection_remaining,0);
 console.log('PASS: booking windows, individual meal quotas, independent delivery/collection caps, concurrent booking, idempotency, owner authorization, persistent shared data, calendar controls, menu updates, delivery area check, completion and one-meal loyalty reward.');
}finally{await stop();await rm(dir,{recursive:true,force:true})}
