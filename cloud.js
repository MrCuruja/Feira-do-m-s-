/* Minha Feira — sincronização automática, com fila offline. */
(() => {
const KEY='feiraSyncV4:', OWNER='feiraCloudOwner';
const copy=x=>JSON.parse(JSON.stringify(x));
const read=(k,f)=>{try{return JSON.parse(localStorage.getItem(k))??f}catch{return f}};
const write=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v));return true}catch{return false}};
const panel=el('section','','panel');
panel.innerHTML='<div style="display:flex;align-items:center;justify-content:space-between;gap:8px"><strong>Sincronização na nuvem</strong><button id="cloudExit" hidden>Sair</button></div><p id="cloudStatus" role="status" aria-live="polite" style="font-size:13px;margin:8px 0;color:#66736b">Conectando…</p><small id="cloudAccount" hidden></small><div id="cloudLogin" class="fields" hidden><input id="cloudEmail" type="email" placeholder="E-mail" autocomplete="email" aria-label="E-mail"><input id="cloudPass" type="password" placeholder="Senha" autocomplete="current-password" aria-label="Senha"><button id="cloudEnter">Entrar</button><button id="cloudCreate">Criar conta</button></div><button id="cloudSync" hidden style="margin-top:8px">Tentar sincronizar agora</button><button id="cloudLegacy" hidden style="margin-top:8px">Exportar backup anterior</button>';
document.querySelector('header').after(panel);
const status=s=>$('cloudStatus').textContent=s;
const original=persist;
let owner=localStorage.getItem(OWNER)||'', session=null, rec=null, shown=copy(db), auth, fs, api;
let storageOK=true, busy=false, connected=false, unsub=null, timer=null, generation=0, retryDelay=1000;
const rows=d=>Object.entries(d||{}).flatMap(([month,items])=>Array.isArray(items)?items.filter(x=>x&&typeof x.id==='string').map(x=>({month,x})):[]);
const key=(m,id)=>JSON.stringify([m,id]);
function changes(before,after){
 const a=new Map(rows(before).map(({month,x})=>[key(month,x.id),{month,x}]));
 const b=new Map(rows(after).map(({month,x})=>[key(month,x.id),{month,x}]));
 const ops=[];
 for(const [k,{month,x}] of a)if(!b.has(k))ops.push({month,id:x.id,kind:'delete'});
 for(const [k,{month,x}] of b){
  const old=a.get(k)?.x;
  if(!old){ops.push({month,id:x.id,kind:'add',item:copy(x)});continue}
  const fields={},unset=[];
  for(const f of Object.keys(x))if(f!=='id'&&x[f]!==undefined&&JSON.stringify(x[f])!==JSON.stringify(old[f]))fields[f]=copy(x[f]);
  for(const f of Object.keys(old))if(f!=='id'&&(!Object.prototype.hasOwnProperty.call(x,f)||x[f]===undefined))unset.push(f);
  if(Object.keys(fields).length||unset.length)ops.push({month,id:x.id,kind:'patch',fields,unset});
 }
 return ops;
}
function apply(base,ops){
 const out=copy(base||{});
 for(const op of ops){
  if(!/^\d{4}-\d{2}$/.test(op.month))continue;
  const a=out[op.month]??=[],i=a.findIndex(x=>x.id===op.id);
  if(op.kind==='delete'){if(i>=0)a.splice(i,1)}
  else if(op.kind==='add'){if(i<0)a.push(copy(op.item));}
  else if(op.kind==='patch'&&i>=0){Object.assign(a[i],copy(op.fields));for(const f of op.unset||[])delete a[i][f]}
 }
 return out;
}
function loadRecord(uid,legacy){
 const saved=read(KEY+uid,null);
 return saved&&Array.isArray(saved.ops)&&saved.base&&typeof saved.version==='number'?saved:{base:copy(legacy||{}),ops:[],version:-1,migrate:true};
}
function saveRecord(){if(owner&&rec){storageOK=write(KEY+owner,rec);if(!storageOK)status('Armazenamento cheio. Exporte um backup antes de fechar.')}return storageOK}
function display(){db=rec?apply(rec.base,rec.ops):db;shown=copy(db);original()}
function updateStatus(){
 if(!storageOK)return status('Armazenamento cheio. Exporte um backup antes de fechar.');
 if(!session)return status(owner?'Modo offline · alterações guardadas neste aparelho.':'Modo local · entre para sincronizar.');
 if(!navigator.onLine||!connected)return status(rec?.ops.length?'Offline · '+rec.ops.length+' alterações aguardando envio.':'Aguardando conexão com a nuvem…');
 if(rec?.ops.length||busy)return status('Sincronizando alterações…');
 status('Sincronizado automaticamente · '+new Date().toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'}));
}
if(owner){rec=loadRecord(owner,db);db=apply(rec.base,rec.ops);shown=copy(db);saveRecord();original()}
else write(KEY+'guest',db);
persist=function(){
 const ops=changes(shown,db);
 if(owner&&rec){rec.ops.push(...ops);saveRecord()}else write(KEY+'guest',db);
 shown=copy(db);original();updateStatus();schedule(250);
};
function schedule(ms=0){clearTimeout(timer);if(session&&rec&&!rec.migrate&&rec.ops.length&&navigator.onLine)timer=setTimeout(flush,ms)}
async function flush(){
 if(busy||!session||!rec||rec.migrate||!rec.ops.length||!navigator.onLine)return;
 const current=session,token=generation,record=rec,count=record.ops.length,batch=copy(record.ops.slice(0,count));
 busy=true;updateStatus();
 try{
  const result=await api.runTransaction(fs,async t=>{
   const snap=await t.get(current.ref);
   const currentData=snap.exists()?snap.data():{};
   const version=(Number(currentData.version)||0)+1;
   const months=apply(currentData.months||{},batch);
   t.set(current.ref,{months,version,updatedAt:Date.now(),schemaVersion:1});
   return {months,version};
  });
  if(token!==generation||rec!==record)return;
  if(result.version>=rec.version){rec.base=result.months;rec.version=result.version}
  rec.ops.splice(0,count);saveRecord();display();connected=true;retryDelay=1000;
 }catch(e){
  if(token!==generation)return;
  connected=false;
  status(e.code==='permission-denied'?'Acesso ao banco negado. Confira as regras do Firestore.':'Não foi possível enviar. Alterações preservadas; tentando novamente.');
  retryDelay=Math.min(retryDelay*2,30000);
 }finally{
  if(token===generation){busy=false;if(connected)updateStatus();schedule(connected?0:retryDelay)}
 }
}
function showLegacy(){ $('cloudLegacy').hidden=!owner||!read(KEY+'legacyBackup:'+owner,null); }
$('cloudLegacy').onclick=()=>{const data=read(KEY+'legacyBackup:'+owner,null);if(data)download('minha-feira-antes-da-sincronizacao.json',JSON.stringify(data),'application/json')};
function migrate(remote){
 // The previous version did not record individual writes. Preserve its copy
 // and merge missing IDs, leaving the server's existing items intact.
 const legacy=copy(rec.base);
 if(rows(legacy).length){
  write(KEY+'legacyBackup:'+owner,legacy);
  const remoteIDs=new Set(rows(remote).map(({month,x})=>key(month,x.id)));
  const missing=rows(legacy).filter(({month,x})=>!remoteIDs.has(key(month,x.id)));
  rec.ops.unshift(...missing.map(({month,x})=>({month,id:x.id,kind:'add',item:copy(x)})));
 }
 rec.migrate=false;showLegacy();
}
function detach(){
 generation++;if(unsub)unsub();unsub=null;clearTimeout(timer);session=null;busy=false;connected=false;
}
function switchOwner(uid){
 if(owner===uid&&rec)return;
 if(owner&&rec)saveRecord();else write(KEY+'guest',db);
 const guest=owner?'':copy(db);
 owner=uid;localStorage.setItem(OWNER,uid);rec=loadRecord(uid,{});
 if(guest&&rows(guest).length&&confirm('Importar os itens locais para esta conta? Os registros da nuvem serão preservados.')){
  const additions=rows(guest).map(({month,x})=>({month,id:x.id,kind:'add',item:copy(x)}));
  rec.ops.push(...additions);
 }
 saveRecord();display();showLegacy();
}
function switchGuest(){
 if(owner&&rec)saveRecord();
 owner='';rec=null;localStorage.removeItem(OWNER);db=read(KEY+'guest',{});shown=copy(db);original();showLegacy();
}
function listen(user){
 detach();switchOwner(user.uid);showLegacy();
 const token=generation;
 session={ref:api.doc(fs,'users',user.uid,'feira','state')};
 $('cloudAccount').textContent=user.email||'Conta conectada';$('cloudAccount').hidden=false;
 $('cloudLogin').hidden=true;$('cloudExit').hidden=false;$('cloudSync').hidden=false;
 status('Carregando dados da nuvem…');
 unsub=api.onSnapshot(session.ref,{includeMetadataChanges:true},snap=>{
  if(token!==generation)return;
  if(snap.metadata.fromCache||snap.metadata.hasPendingWrites){connected=false;updateStatus();return}
  const data=snap.exists()?snap.data():{},version=Number(data.version)||0;
  if(rec.migrate)migrate(data.months||{});
  if(version>=rec.version){rec.base=copy(data.months||{});rec.version=version;saveRecord();display()}
  connected=true;retryDelay=1000;updateStatus();schedule(0);
 },e=>{if(token!==generation)return;connected=false;status('Não foi possível receber os dados: '+(e.code||'conexão indisponível'));schedule(retryDelay)});
}
window.addEventListener('online',()=>{if(session){updateStatus();schedule(0)}else if(!auth)start()});
window.addEventListener('offline',()=>{connected=false;updateStatus()});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')schedule(0)});
$('cloudSync').onclick=()=>{if(auth?.currentUser&&!busy)listen(auth.currentUser);else schedule(0)};
let starting=false;
async function start(){
 if(starting||auth)return;starting=true;
 try{
  const [appModule,authModule,firestoreModule]=await Promise.all([
   import('https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js'),
   import('https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js'),
   import('https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js')]);
  const res=await fetch('./firebase-config.json');if(!res.ok)throw Error('Configuração indisponível');
  const config=await res.json();const app=appModule.initializeApp(config);
  auth=authModule.getAuth(app);fs=firestoreModule.getFirestore(app);api=firestoreModule;
  const login=async create=>{
   $('cloudEnter').disabled=$('cloudCreate').disabled=true;
   try{const email=$('cloudEmail').value.trim(),pass=$('cloudPass').value;await(create?authModule.createUserWithEmailAndPassword:authModule.signInWithEmailAndPassword)(auth,email,pass);$('cloudPass').value=''}
   catch(e){status('Não foi possível entrar: '+(e.code||e.message))}
   finally{$('cloudEnter').disabled=$('cloudCreate').disabled=false}
  };
  $('cloudEnter').onclick=()=>login(false);$('cloudCreate').onclick=()=>login(true);
  $('cloudPass').onkeydown=e=>{if(e.key==='Enter')login(false)};
  $('cloudExit').onclick=async()=>{if(rec?.ops.length&&!confirm('Existem alterações aguardando envio. Elas serão mantidas neste aparelho para sincronizar no próximo acesso. Sair?'))return;try{await authModule.signOut(auth)}catch(e){status('Não foi possível sair: '+e.code)}};
  authModule.onAuthStateChanged(auth,user=>{
   if(user){listen(user);return}
   detach();if(owner)switchGuest();
   $('cloudAccount').hidden=true;$('cloudLogin').hidden=false;$('cloudExit').hidden=true;$('cloudSync').hidden=true;updateStatus();
  },()=>status('Não foi possível verificar a conta. Dados locais preservados.'));
 }catch(e){status(owner?'Modo offline · alterações guardadas neste aparelho.':'Nuvem indisponível · dados preservados localmente.');$('cloudSync').hidden=false;$('cloudSync').onclick=()=>{if(!auth)start();else if(auth.currentUser&&!busy)listen(auth.currentUser)}}
 finally{starting=false}
}
start();
})();