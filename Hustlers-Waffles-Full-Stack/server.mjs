import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scryptSync, createHash, timingSafeEqual, createHmac } from 'node:crypto';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve, extname, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT=dirname(fileURLToPath(import.meta.url)), PUB=resolve(ROOT,'public');
const demo=process.env.DEMO_MODE==='1', port=Number(process.env.PORT||4173), HOST=process.env.HOST||(demo?'127.0.0.1':'0.0.0.0');
const baseURL=(process.env.BASE_URL||`http://localhost:${port}`).replace(/\/$/,'');
const mode=demo?'demo':(process.env.PAYMENT_MODE||'disabled');
const stripeKey=process.env.STRIPE_SECRET_KEY||'', webhookSecret=process.env.STRIPE_WEBHOOK_SECRET||'';
if(!['demo','disabled','stripe_test','stripe_live'].includes(mode))throw Error('Invalid PAYMENT_MODE');
if(!demo&&mode.startsWith('stripe')&&(!stripeKey||!webhookSecret||!/^https:\/\//.test(baseURL)))throw Error('Stripe mode requires HTTPS BASE_URL and secured Stripe keys');
if(mode==='stripe_live'&&!stripeKey.startsWith('sk_live_'))throw Error('Stripe live key required');
if(mode==='stripe_test'&&!stripeKey.startsWith('sk_test_'))throw Error('Stripe test key required');
const dbPath=resolve(process.env.DB_PATH||resolve(ROOT,demo?'data/demo.sqlite':'data/hustlers.sqlite'));mkdirSync(dirname(dbPath),{recursive:true});
const db=new DatabaseSync(dbPath); db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
db.exec(`
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'customer', password TEXT NOT NULL, created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id),expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS locations(id TEXT PRIMARY KEY,name TEXT NOT NULL,area TEXT NOT NULL,active INTEGER NOT NULL,collection_cap INTEGER NOT NULL,delivery_cap INTEGER NOT NULL,weekdays TEXT NOT NULL,delivery_fee INTEGER NOT NULL,postcodes TEXT NOT NULL,collection_slots TEXT NOT NULL,delivery_slots TEXT NOT NULL,collection_notes TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS menu(id TEXT PRIMARY KEY,name TEXT NOT NULL,price INTEGER NOT NULL,description TEXT NOT NULL,variants TEXT NOT NULL,allergens TEXT NOT NULL,image TEXT NOT NULL,active INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS calendar(location TEXT NOT NULL REFERENCES locations(id),date TEXT NOT NULL,collection_cap INTEGER NOT NULL,delivery_cap INTEGER NOT NULL,closed INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(location,date));
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS orders(ref TEXT PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id),idempotency TEXT NOT NULL,location TEXT NOT NULL REFERENCES locations(id),date TEXT NOT NULL,fulfil TEXT NOT NULL,slot TEXT NOT NULL,meals INTEGER NOT NULL,subtotal INTEGER NOT NULL,delivery_fee INTEGER NOT NULL,discount INTEGER NOT NULL,total INTEGER NOT NULL,reward INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL,payment TEXT NOT NULL,customer_name TEXT NOT NULL,customer_email TEXT NOT NULL,phone TEXT NOT NULL,address TEXT NOT NULL,postcode TEXT NOT NULL,notes TEXT NOT NULL,stripe_session TEXT,stripe_intent TEXT,refund_id TEXT,created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(user_id,idempotency));
CREATE TABLE IF NOT EXISTS order_items(ref TEXT NOT NULL REFERENCES orders(ref),product TEXT NOT NULL,name TEXT NOT NULL,variant TEXT NOT NULL,qty INTEGER NOT NULL,unit_price INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS stripe_events(id TEXT PRIMARY KEY,created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,actor INTEGER,action TEXT NOT NULL,details TEXT NOT NULL,created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS order_slots ON orders(location,date,fulfil,status);
CREATE INDEX IF NOT EXISTS order_user ON orders(user_id,status);
`);
const one=(sql,...p)=>db.prepare(sql).get(...p), all=(sql,...p)=>db.prepare(sql).all(...p), run=(sql,...p)=>db.prepare(sql).run(...p);
const json=x=>JSON.stringify(x), parse=x=>JSON.parse(x);
const setting=k=>one('SELECT value FROM settings WHERE key=?',k)?.value;
const saveSetting=(k,v)=>run('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',k,String(v));
function tx(fn){db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}
function hash(s){const salt=randomBytes(16).toString('hex');return salt+':'+scryptSync(s,salt,64).toString('hex')}
function verify(s,p){try{const [salt,digest]=p.split(':');return timingSafeEqual(Buffer.from(digest,'hex'),scryptSync(s,salt,64))}catch{return false}}
const sha=s=>createHash('sha256').update(s).digest('hex');
const audit=(u,action,details)=>run('INSERT INTO audit(actor,action,details) VALUES(?,?,?)',u?.id||null,action,json(details));
function seed(){
 if(!one('SELECT id FROM locations LIMIT 1'))run('INSERT INTO locations VALUES(?,?,?,?,?,?,?,?,?,?,?,?)','thornton-heath','Thornton Heath','Croydon, London',1,20,5,json([0,4,5,6]),500,json(['CR7','CR0','CR2','CR4','CR5','CR6','CR8','CR9','SE19','SE20','SE25','SW16']),json(['8:00–8:30 pm','8:30–9:00 pm','9:00–9:30 pm','9:30–10:00 pm']),json(['5:00–5:30 pm','5:30–6:00 pm','6:00–6:30 pm','6:30–7:00 pm']),'Collection address and instructions to confirm before launch.');
 const variants=json(['Original Hustler','Big Boss','The GOAT']);
 const products=[['classy','Classy Meal',3000,'Signature waffle sandwich and golden fries.',variants,'', 'assets/food-10.jpg',1],['luxury','Luxury Meal',3500,'Signature waffle sandwich, golden fries and chicken wings.',variants,'','assets/food-7.jpg',1],['royal','Royal Meal',4000,'Signature waffle sandwich, fries, wings, apple crumble and custard.',variants,'','assets/food-8.jpg',1]];
 for(const p of products)run('INSERT OR IGNORE INTO menu VALUES(?,?,?,?,?,?,?,?)',...p);
 for(const [k,v] of Object.entries({booking_open:demo?'1':'0',lead_days:14,advance_days:90,loyalty_enabled:demo?'1':'0',loyalty_threshold:demo?'2':'5',loyalty_discount:10}))if(setting(k)===undefined)saveSetting(k,v);
 const adminEmail=(process.env.ADMIN_EMAIL||(demo?'owner@hustlers.demo':'')).trim().toLowerCase();
 const adminPass=process.env.ADMIN_PASSWORD||(demo?'HustlersDemo!2027':'');
 if(adminEmail&&adminPass){if(!demo&&adminPass.length<16)throw Error('ADMIN_PASSWORD must be at least 16 characters');if(!one('SELECT id FROM users WHERE role=\'admin\''))run('INSERT INTO users(email,name,role,password) VALUES(?,?,?,?)',adminEmail,'Hustlers Owner','admin',hash(adminPass));}
 if(!one("SELECT id FROM users WHERE role='admin'"))throw Error('Set ADMIN_EMAIL and ADMIN_PASSWORD to create the initial owner account.');
}
const dbEnvironment=setting('database_environment');
if(dbEnvironment&&dbEnvironment!==(demo?'demo':mode==='stripe_test'?'test':'production'))throw Error('Database belongs to a different environment. Use a fresh, separate DB_PATH.');
if(!dbEnvironment)saveSetting('database_environment',demo?'demo':mode==='stripe_test'?'test':'production');
seed();
const activeStates="'pending','confirmed','preparing','ready','completed','refund_pending'";
const Http=(status,message)=>Object.assign(new Error(message),{status});
const need=(v,msg)=>{if(!v)throw Http(400,msg);return v};
const clean=(v,max=120)=>String(v??'').trim().slice(0,max);
const int=(v,min,max,msg)=>{const n=Number(v);if(!Number.isInteger(n)||n<min||n>max)throw Http(400,msg||'Invalid number');return n};
function londonToday(){const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());const p=Object.fromEntries(parts.map(x=>[x.type,x.value]));return p.year+'-'+p.month+'-'+p.day}
function plusDate(s,n){const d=new Date(s+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)}
function validDate(s){try{return /^\d{4}-\d{2}-\d{2}$/.test(s)&&plusDate(s,0)===s}catch{return false}}
function locView(l,admin=false){return {...l,weekdays:parse(l.weekdays),postcodes:parse(l.postcodes),collection_slots:parse(l.collection_slots),delivery_slots:parse(l.delivery_slots),collection_notes:admin?l.collection_notes:undefined}}
function productView(p){return {...p,variants:parse(p.variants)}}
function slots(l,date){
 const o=one('SELECT * FROM calendar WHERE location=? AND date=?',l.id,date);
 const open=!!l.active && parse(l.weekdays).includes(new Date(date+'T12:00:00Z').getUTCDay())&&!o?.closed;
 const cc=o?.collection_cap??l.collection_cap,dc=o?.delivery_cap??l.delivery_cap;
 const used=all(`SELECT fulfil,COALESCE(SUM(meals),0) n FROM orders WHERE location=? AND date=? AND status IN (${activeStates}) GROUP BY fulfil`,l.id,date);
 const u=Object.fromEntries(used.map(x=>[x.fulfil,x.n]));
 return {date,open,collection_cap:cc,delivery_cap:dc,collection_used:u.collection||0,delivery_used:u.delivery||0,collection_remaining:open?Math.max(0,cc-(u.collection||0)):0,delivery_remaining:open?Math.max(0,dc-(u.delivery||0)):0}
}
function calendar(l,start,end){const out=[];for(let s=start;s<=end;s=plusDate(s,1))out.push(slots(l,s));return out}
function loyalty(u){if(!u)return {enabled:false,available:0,completedMeals:0,threshold:Number(setting('loyalty_threshold')),discountPercent:Number(setting('loyalty_discount'))};
 const completed=one("SELECT COALESCE(SUM(meals),0) n FROM orders WHERE user_id=? AND status='completed'",u.id).n;
 const used=one(`SELECT COALESCE(SUM(reward),0) n FROM orders WHERE user_id=? AND status IN (${activeStates})`,u.id).n;
 const enabled=setting('loyalty_enabled')==='1',threshold=Number(setting('loyalty_threshold')),discountPercent=Number(setting('loyalty_discount'));
 return {enabled,threshold,discountPercent,completedMeals:completed,rewardsEarned:Math.floor(completed/threshold),rewardsUsed:used,available:enabled?Math.max(0,Math.floor(completed/threshold)-used):0}
}
function orderView(o,admin=false){const l=one('SELECT name,collection_notes FROM locations WHERE id=?',o.location);return {...o,stripe_session:undefined,stripe_intent:undefined,idempotency:undefined,user_id:admin?o.user_id:undefined,location_name:l?.name,collection_instructions:(o.fulfil==='collection'&&['confirmed','preparing','ready','completed'].includes(o.status))?l?.collection_notes:undefined,items:all('SELECT product,name,variant,qty,unit_price FROM order_items WHERE ref=?',o.ref)}}
const loginLimits=new Map(); function limit(key,max,ms){let n=loginLimits.get(key);if(!n||n.until<Date.now()){n={count:0,until:Date.now()+ms};loginLimits.set(key,n)}if(++n.count>max)throw Http(429,'Too many attempts. Please try again later.')}
setInterval(()=>{for(const [k,v] of loginLimits)if(v.until<Date.now())loginLimits.delete(k);run('DELETE FROM sessions WHERE expires<?',Date.now())},60000).unref();
function session(req){const token=req.headers.cookie?.match(/(?:^|;\s*)hw_session=([^;]+)/)?.[1];return token?one('SELECT u.id,u.email,u.name,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>?',sha(token),Date.now()):null}
function cookie(res,token,maxAge=604800){res.setHeader('Set-Cookie',`hw_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${demo?'':'; Secure'}`)}
function newSession(res,u){const t=randomBytes(32).toString('base64url');run('INSERT INTO sessions VALUES(?,?,?)',sha(t),u.id,Date.now()+604800000);cookie(res,t)}
const requireUser=(u)=>{if(!u)throw Http(401,'Sign in to continue.');return u};
const requireAdmin=u=>{requireUser(u);if(u.role!=='admin')throw Http(403,'Owner access required.');return u};
function response(res,status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(json(data))}
async function raw(req){let a=[],size=0;for await(const chunk of req){size+=chunk.length;if(size>1000000)throw Http(413,'Request too large.');a.push(chunk)}return Buffer.concat(a)}
async function body(req){try{return JSON.parse((await raw(req)).toString()||'{}')}catch(e){if(e.status)throw e;throw Http(400,'Invalid JSON')}}
function checkOrigin(req){const o=req.headers.origin;if(o){const allowed=new Set([baseURL]);if(demo){allowed.add('http://127.0.0.1:'+port);allowed.add('http://localhost:'+port)}if(!allowed.has(o))throw Http(403,'Invalid request origin');}if(req.headers['sec-fetch-site']==='cross-site')throw Http(403,'Invalid request origin')}
async function stripe(path,params,idem,method='POST'){
 const headers={Authorization:'Bearer '+stripeKey};let data;
 if(method==='POST'){headers['Content-Type']='application/x-www-form-urlencoded';data=new URLSearchParams(params||{});if(idem)headers['Idempotency-Key']=idem}
 const r=await fetch('https://api.stripe.com/v1/'+path,{method,headers,body:data,signal:AbortSignal.timeout(20000)});const result=await r.json();
 if(!r.ok){const e=Http(502,'Payment provider could not complete the request. Contact Hustlers HQ if this repeats.');e.definite=r.status<500&&r.status!==429;e.code=result.error?.code;throw e}
 return result
}
function verifyWebhook(buffer,header){if(!webhookSecret||!header)return false;const parts=header.split(',').map(x=>x.split('='));const t=parts.find(x=>x[0]==='t')?.[1];if(!t||Math.abs(Date.now()/1000-Number(t))>300)return false;
 const expected=createHmac('sha256',webhookSecret).update(t+'.').update(buffer).digest();return parts.filter(x=>x[0]==='v1').some(x=>{try{return timingSafeEqual(expected,Buffer.from(x[1],'hex'))}catch{return false}})}
function applyStripeEvent(evt){tx(()=>{
 if(one('SELECT id FROM stripe_events WHERE id=?',evt.id))return;
 const s=evt.data?.object||{};const ref=s.metadata?.order_ref||s.client_reference_id;const o=ref?one('SELECT * FROM orders WHERE ref=?',ref):null;
 if(o&&['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(evt.type)){
   if(s.payment_status==='paid'&&s.amount_total===o.total&&s.currency==='gbp'&&(!o.stripe_session||o.stripe_session===s.id)&&o.status==='pending')run("UPDATE orders SET status='confirmed',payment='paid',stripe_session=?,stripe_intent=? WHERE ref=?",s.id,s.payment_intent,ref);
 }else if(o&&['checkout.session.expired','checkout.session.async_payment_failed'].includes(evt.type)&&o.status==='pending'&&(!o.stripe_session||o.stripe_session===s.id))run("UPDATE orders SET status='cancelled',payment='expired' WHERE ref=?",ref);
 if(evt.type==='charge.refunded'&&s.refunded&&s.payment_intent)run("UPDATE orders SET status='refunded',payment='refunded' WHERE stripe_intent=?",s.payment_intent);
 run('INSERT INTO stripe_events(id) VALUES(?)',evt.id)
})}
function makeOrder(u,b){
 if(setting('booking_open')!=='1'||mode==='disabled')throw Http(409,'Reservations are not open yet.');
 const l=one('SELECT * FROM locations WHERE id=?',clean(b.location,80));need(l&&l.active,'Choose an active location.');
 const f=clean(b.fulfil,20);need(['collection','delivery'].includes(f),'Choose collection or delivery.');
 const date=clean(b.date,12),slot=clean(b.slot,40);
 need(validDate(date)&&date>=plusDate(londonToday(),Number(setting('lead_days')))&&date<=plusDate(londonToday(),Number(setting('advance_days'))),'Date must be within the advance reservation window.');
 need(parse(l[f+'_slots']).includes(slot),'Choose a valid service slot.');
 const phone=clean(b.phone,35),address=clean(b.address,300),postcode=clean(b.postcode,12).toUpperCase(),notes=clean(b.notes,500);
 if(f==='delivery'){need(address&&postcode&&phone,'Delivery requires address, postcode and telephone.');const outward=postcode.replace(/\s/g,'').slice(0,-3);need(parse(l.postcodes).some(p=>p===outward),'This postcode is outside the configured delivery area.')}
 const idem=clean(b.idempotency,100);need(/^[a-zA-Z0-9_-]{12,100}$/.test(idem),'Invalid order token.');
 return tx(()=>{
   const existing=one('SELECT * FROM orders WHERE user_id=? AND idempotency=?',u.id,idem);if(existing)return existing;
   need(Array.isArray(b.items)&&b.items.length>0&&b.items.length<=35,'Choose one or more meals.');
   let n=0,sub=0;const items=b.items.map(x=>{const p=one('SELECT * FROM menu WHERE id=? AND active=1',clean(x.id,60));need(p,'A menu item is no longer available.');if(!demo)need(p.allergens.trim(),'Allergen information must be verified before this item can be sold.');const qty=int(x.qty,1,100),variant=clean(x.variant,60);need(parse(p.variants).includes(variant),'Choose a valid waffle option.');n+=qty;sub+=qty*p.price;return {id:p.id,name:p.name,qty,variant,price:p.price}});
   const cap=slots(l,date);need(cap.open,'This evening is closed.');if(n>cap[f+'_remaining'])throw Http(409,'Not enough '+f+' meal slots. Choose another date or reduce meals.');
   let reward=0,disc=0;if(b.reward){const r=loyalty(u);need(r.available>0,'No loyalty reward is currently available.');reward=1;disc=Math.round(Math.max(...items.map(x=>x.price))*r.discountPercent/100)}
   const fee=f==='delivery'?l.delivery_fee:0,ref='HW-'+randomBytes(5).toString('hex').toUpperCase(),status=demo?'confirmed':'pending',pay=demo?'demo':'pending';
   run('INSERT INTO orders(ref,user_id,idempotency,location,date,fulfil,slot,meals,subtotal,delivery_fee,discount,total,reward,status,payment,customer_name,customer_email,phone,address,postcode,notes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',ref,u.id,idem,l.id,date,f,slot,n,sub,fee,disc,sub+fee-disc,reward,status,pay,u.name,u.email,phone,address,postcode,notes);
   for(const item of items)run('INSERT INTO order_items VALUES(?,?,?,?,?,?)',ref,item.id,item.name,item.variant,item.qty,item.price);return one('SELECT * FROM orders WHERE ref=?',ref)
 })
}
async function openStripe(o){
 if(o.status!=='pending')return {order:orderView(o)};
 if(o.stripe_session){const s=await stripe('checkout/sessions/'+encodeURIComponent(o.stripe_session),null,null,'GET');if(s.status==='open'&&s.url)return {order:orderView(o),checkoutUrl:s.url};return {order:orderView(o),message:'Payment state is being verified.'}}
 const p={mode:'payment',success_url:baseURL+'/?payment=returned&order='+encodeURIComponent(o.ref),cancel_url:baseURL+'/?payment=cancelled&order='+encodeURIComponent(o.ref),client_reference_id:o.ref,customer_email:o.customer_email,'metadata[order_ref]':o.ref,'payment_intent_data[metadata][order_ref]':o.ref,'payment_method_types[0]':'card','line_items[0][price_data][currency]':'gbp','line_items[0][price_data][unit_amount]':String(o.total),'line_items[0][price_data][product_data][name]':'Hustlers Waffles reservation '+o.ref,'line_items[0][quantity]':'1'};
 try{const s=await stripe('checkout/sessions',p,'checkout-'+o.ref);run('UPDATE orders SET stripe_session=? WHERE ref=?',s.id,o.ref);return {order:orderView(one('SELECT * FROM orders WHERE ref=?',o.ref)),checkoutUrl:s.url}}
 catch(e){if(e.definite)run("UPDATE orders SET status='cancelled',payment='failed' WHERE ref=? AND status='pending' AND stripe_session IS NULL",o.ref);throw e}
}
const typeMap={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.jpg':'image/jpeg','.png':'image/png','.svg':'image/svg+xml','.ttf':'font/ttf'};
function staticFile(req,res,url){let p=url.pathname==='/'?'/index.html':url.pathname==='/admin'?'/admin.html':decodeURIComponent(url.pathname);const path=resolve(PUB,'.'+p);if(!path.startsWith(PUB+sep)||!existsSync(path)||!typeMap[extname(path)])throw Http(404,'Not found');res.writeHead(200,{'Content-Type':typeMap[extname(path)],'Cache-Control':p.startsWith('/assets/')?'public, max-age=86400':'no-cache'});res.end(readFileSync(path))}
const server=http.createServer(async(req,res)=>{
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');res.setHeader('X-Frame-Options','DENY');res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; style-src 'self'; font-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");if(!demo)res.setHeader('Strict-Transport-Security','max-age=31536000');
 try{
 const url=new URL(req.url,'http://localhost'),path=url.pathname,m=req.method,u=session(req);
 if(path==='/api/stripe/webhook'&&m==='POST'){const b=await raw(req);if(demo||!mode.startsWith('stripe')||!verifyWebhook(b,req.headers['stripe-signature']))throw Http(400,'Invalid webhook signature');const evt=JSON.parse(b.toString());if(Boolean(evt.livemode)!==(mode==='stripe_live'))throw Http(400,'Wrong Stripe environment');applyStripeEvent(evt);return response(res,200,{received:true})}
 if(!path.startsWith('/api/')){if(m!=='GET')throw Http(405,'Method not allowed');return staticFile(req,res,url)}
 if(m!=='GET')checkOrigin(req);
 if(path==='/api/public'&&m==='GET')return response(res,200,{demo,mode,bookingOpen:setting('booking_open')==='1'&&mode!=='disabled',leadDays:Number(setting('lead_days')),advanceDays:Number(setting('advance_days')),today:londonToday(),locations:all('SELECT * FROM locations WHERE active=1').map(x=>locView(x)),menu:all('SELECT * FROM menu WHERE active=1').map(productView),user:u,loyalty:loyalty(u)});
 if(path==='/api/calendar'&&m==='GET'){const l=one('SELECT * FROM locations WHERE id=? AND active=1',url.searchParams.get('location'));if(!l)throw Http(404,'Location unavailable');const start=plusDate(londonToday(),Number(setting('lead_days'))),end=plusDate(londonToday(),Number(setting('advance_days')));return response(res,200,{dates:calendar(l,start,end).filter(x=>parse(l.weekdays).includes(new Date(x.date+'T12:00:00Z').getUTCDay()))})}
 if(path==='/api/register'&&m==='POST'){limit('reg:'+req.socket.remoteAddress,15,600000);const b=await body(req),email=clean(b.email,150).toLowerCase(),name=clean(b.name),pass=String(b.password||'');need(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)&&name,'Enter name and a valid email.');need(pass.length>=10&&pass.length<=128,'Password must be 10–128 characters.');if(one('SELECT id FROM users WHERE email=?',email))throw Http(409,'Account already exists. Please sign in.');const r=run('INSERT INTO users(email,name,password) VALUES(?,?,?)',email,name,hash(pass));const a=one('SELECT id,email,name,role FROM users WHERE id=?',r.lastInsertRowid);newSession(res,a);return response(res,201,{user:a,loyalty:loyalty(a)})}
 if(path==='/api/login'&&m==='POST'){const b=await body(req),email=clean(b.email,150).toLowerCase();limit('login:'+req.socket.remoteAddress,50,600000);limit('login-email:'+email,10,600000);const a=one('SELECT * FROM users WHERE email=?',email);if(!a||!verify(String(b.password||'').slice(0,128),a.password))throw Http(401,'Email or password is incorrect.');newSession(res,a);return response(res,200,{user:{id:a.id,email:a.email,name:a.name,role:a.role},loyalty:loyalty(a)})}
 if(path==='/api/logout'&&m==='POST'){const token=req.headers.cookie?.match(/(?:^|;\s*)hw_session=([^;]+)/)?.[1];if(token)run('DELETE FROM sessions WHERE token=?',sha(token));cookie(res,'',0);return response(res,200,{ok:true})}
 if(path==='/api/account'&&m==='GET'){requireUser(u);return response(res,200,{user:u,loyalty:loyalty(u),orders:all('SELECT * FROM orders WHERE user_id=? ORDER BY created DESC,ref DESC',u.id).map(x=>orderView(x))})}
 if(path==='/api/orders'&&m==='POST'){requireUser(u);if(u.role!=='customer')throw Http(403,'Use a customer account to book.');limit('orders:'+u.id,15,600000);const b=await body(req),o=makeOrder(u,b);return response(res,201,demo?{order:orderView(o)}:await openStripe(o))}
 if(path==='/api/order-status'&&m==='GET'){requireUser(u);const o=one('SELECT * FROM orders WHERE ref=? AND user_id=?',url.searchParams.get('ref'),u.id);if(!o)throw Http(404,'Reservation not found');return response(res,200,{order:orderView(o)})}
 if(path.startsWith('/api/admin/')){requireAdmin(u);
 if(path==='/api/admin/state'&&m==='GET'){const date=url.searchParams.get('date')||londonToday(),location=url.searchParams.get('location')||'thornton-heath';need(validDate(date),'Invalid date');const orders=all('SELECT * FROM orders ORDER BY date ASC,created DESC LIMIT 3000').map(x=>orderView(x,true));return response(res,200,{demo,mode,locations:all('SELECT * FROM locations').map(x=>locView(x,true)),menu:all('SELECT * FROM menu').map(productView),orders,customers:all("SELECT id,name,email,created FROM users WHERE role='customer' ORDER BY created DESC").map(x=>({...x,loyalty:loyalty(x)})),settings:Object.fromEntries(all('SELECT * FROM settings').map(x=>[x.key,x.value])),calendar:all('SELECT * FROM calendar ORDER BY date'),capacity:one('SELECT * FROM locations WHERE id=?',location)?slots(one('SELECT * FROM locations WHERE id=?',location),date):null})}
 if(path==='/api/admin/order'&&m==='POST'){const b=await body(req),o=one('SELECT * FROM orders WHERE ref=?',clean(b.ref,40));if(!o)throw Http(404,'Order not found');const status=clean(b.status,30);const transitions={confirmed:['preparing','cancelled'],preparing:['ready'],ready:['completed'],pending:['cancelled']};need(transitions[o.status]?.includes(status),'Invalid order status transition.');
 if(status==='cancelled'&&!demo){if(o.payment==='paid')throw Http(409,'Refund paid orders through Stripe and wait for the verified refund event.');if(o.stripe_session){const s=await stripe('checkout/sessions/'+encodeURIComponent(o.stripe_session)+'/expire',{},'expire-'+o.ref);if(s.status!=='expired')throw Http(409,'Payment is not safely expired.');}else throw Http(409,'Check the Stripe session before releasing this hold.')}
 run('UPDATE orders SET status=?, payment=CASE WHEN ?=\'cancelled\' THEN \'cancelled\' ELSE payment END WHERE ref=? AND status=?',status,status,o.ref,o.status);audit(u,'order_status',{ref:o.ref,status});return response(res,200,{ok:true})}
 if(path==='/api/admin/menu'&&m==='POST'){const b=await body(req),id=clean(b.id,60);need(/^[a-z0-9-]{1,60}$/.test(id),'Use a simple menu ID.');const name=clean(b.name),desc=clean(b.description,400),price=int(b.price,100,50000),variants=Array.from(new Set((b.variants||[]).map(x=>clean(x,60)).filter(Boolean))).slice(0,12),allergens=clean(b.allergens,500),image=clean(b.image,100);need(name&&desc&&variants.length,'Name, description and variants required.');need(/^assets\/[a-z0-9-]+\.jpg$/.test(image)&&existsSync(resolve(PUB,image)),'Select an existing food image.');if(!demo&&b.active&&!allergens)throw Http(400,'Verified allergen information is required before activation.');run('INSERT INTO menu VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,price=excluded.price,description=excluded.description,variants=excluded.variants,allergens=excluded.allergens,image=excluded.image,active=excluded.active',id,name,price,desc,json(variants),allergens,image,b.active?1:0);audit(u,'menu_update',{id});return response(res,200,{ok:true})}
 if(path==='/api/admin/location'&&m==='POST'){const b=await body(req),id=clean(b.id,60),name=clean(b.name),area=clean(b.area);need(/^[a-z0-9-]{1,60}$/.test(id)&&name&&area,'Valid location ID, name and area required.');const cc=int(b.collection_cap,0,1000),dc=int(b.delivery_cap,0,1000),fee=int(b.delivery_fee,0,5000),days=(b.weekdays||[]).map(Number);need(days.length&&days.every(x=>Number.isInteger(x)&&x>=0&&x<=6),'Select trading weekdays.');const cs=(b.collection_slots||[]).map(x=>clean(x,40)).filter(Boolean),ds=(b.delivery_slots||[]).map(x=>clean(x,40)).filter(Boolean),pc=(b.postcodes||[]).map(x=>clean(x,8).toUpperCase()).filter(Boolean);need((!cc||cs.length)&&(!dc||ds.length&&pc.length),'Set collection/delivery times and allowed delivery postcode prefixes.');
 const booked=all(`SELECT date,fulfil,SUM(meals) n FROM orders WHERE location=? AND date>=? AND status IN (${activeStates}) GROUP BY date,fulfil`,id,londonToday());for(const a of booked){const o=one('SELECT * FROM calendar WHERE location=? AND date=?',id,a.date);need(a.n<=(a.fulfil==='collection'?(o?.collection_cap??cc):(o?.delivery_cap??dc)),'New capacity is below booked meals for '+a.date);}
 run('INSERT INTO locations VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,area=excluded.area,active=excluded.active,collection_cap=excluded.collection_cap,delivery_cap=excluded.delivery_cap,weekdays=excluded.weekdays,delivery_fee=excluded.delivery_fee,postcodes=excluded.postcodes,collection_slots=excluded.collection_slots,delivery_slots=excluded.delivery_slots,collection_notes=excluded.collection_notes',id,name,area,b.active?1:0,cc,dc,json(days),fee,json(pc),json(cs),json(ds),clean(b.collection_notes,400));audit(u,'location_update',{id});return response(res,200,{ok:true})}
 if(path==='/api/admin/calendar'&&m==='POST'){const b=await body(req),l=one('SELECT * FROM locations WHERE id=?',clean(b.location,60)),date=clean(b.date,12);need(l&&validDate(date)&&date>=londonToday(),'Choose a future date and valid location.');const cc=int(b.collection_cap,0,1000),dc=int(b.delivery_cap,0,1000),s=slots(l,date);need(cc>=s.collection_used&&dc>=s.delivery_used,'Cannot reduce capacity below booked meals.');run('INSERT INTO calendar VALUES(?,?,?,?,?) ON CONFLICT(location,date) DO UPDATE SET collection_cap=excluded.collection_cap,delivery_cap=excluded.delivery_cap,closed=excluded.closed',l.id,date,cc,dc,b.closed?1:0);audit(u,'calendar_update',{location:l.id,date});return response(res,200,{ok:true})}
 if(path==='/api/admin/settings'&&m==='POST'){const b=await body(req);const lead=int(b.lead_days,14,45),adv=int(b.advance_days,lead+1,180),threshold=int(b.loyalty_threshold,1,200),pct=int(b.loyalty_discount,1,100);if(b.booking_open&&!demo){need(mode.startsWith('stripe'),'Set up Stripe before opening bookings.');need(one("SELECT COUNT(*) n FROM menu WHERE active=1 AND TRIM(allergens)=''").n===0,'Every active menu item needs verified allergen details.');need(one("SELECT COUNT(*) n FROM locations WHERE active=1 AND (TRIM(collection_notes)='' OR collection_notes LIKE '%confirm before launch%')").n===0,'Provide confirmed collection instructions.')}
 tx(()=>{for(const [k,v] of Object.entries({lead_days:lead,advance_days:adv,loyalty_threshold:threshold,loyalty_discount:pct,booking_open:b.booking_open?1:0,loyalty_enabled:b.loyalty_enabled?1:0}))saveSetting(k,v);audit(u,'settings_update',{})});return response(res,200,{ok:true})}
 }
 throw Http(404,'Not found');
 }catch(e){if(res.headersSent){res.end();return}if(!e.status)console.error('Server error:',e.message);response(res,e.status||500,{error:e.status?e.message:'Something went wrong. Please try again.'})}
});
server.listen(port,HOST,()=>console.log('Hustlers Waffles '+mode+' at '+baseURL+' (database '+dbPath+')'));
