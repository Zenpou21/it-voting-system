{
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const DEF_CFG={title:'Botohan',maxContestants:20,cuts:[5,3,1],finalThreshold:5,finalVoters:'jury',liveScores:false,publicScores:false,roundSeconds:120};
const DEF_ST={phase:'registration',round:0,open:false};
let sb=null,token=null,off=0;
try{token=localStorage.getItem('bt-admin-token')}catch(e){}
const S={cfg:{...DEF_CFG},st:{...DEF_ST},cons:[],votes:[],results:[],tallies:[],codes:{},hasPin:true,loaded:false,cfgLoaded:false};
const photos={};
const isAdmin=()=>!!token;
const nowMs=()=>Date.now()+off;

/* ---------- helpers ---------- */
const byId=id=>S.cons.find(c=>c.id===id);
const nameOf=id=>(byId(id)||{}).name||'?';
const active=()=>S.cons.filter(c=>c.status!=='eliminated');
const out=()=>S.cons.filter(c=>c.status==='eliminated');
const normName=n=>n.normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const safeImg=u=>typeof u==='string'&&/^data:image\/(jpeg|png|webp);base64,/.test(u)?u:'';
function photo(c){const u=safeImg(c&&photos[c.id]);return u?`<img src="${esc(u)}" alt="">`:`<div class="ph">${esc((c&&c.name||'?').trim().charAt(0).toUpperCase())}</div>`}
function H(id,html){const el=$(id);if(el._h!==html){el._h=html;el.innerHTML=html}}
const $h=id=>({set html(v){H(id,v)}});
function msg(el,text,kind='err'){$(el).innerHTML=text?`<div class="msg ${kind}">${esc(text)}</div>`:''}
function ask(h,p){return new Promise(res=>{$('dlg-h').textContent=h;$('dlg-p').textContent=p;$('dlg').classList.remove('hide');$('dlg-y').focus();
  const done=v=>{$('dlg').classList.add('hide');$('dlg-y').onclick=$('dlg-n').onclick=null;res(v)};$('dlg-y').onclick=()=>done(true);$('dlg-n').onclick=()=>done(false)})}
const fmtT=ms=>{const s=Math.max(0,Math.ceil(ms/1000));return Math.floor(s/60)+':'+String(s%60).padStart(2,'0')};
const REASON={no_voting:'Voting is not open right now.',closed:'Voting for this round is closed.',eliminated:'You have been eliminated, so you can no longer vote.',
  finalist:'You are a finalist, so you cannot vote in this round. The jury (eliminated contestants) votes.',voted:'You already voted this round.',
  bad_code:'That code is not valid.',too_many:'Too many wrong tries from this network. Please wait 2 minutes.',session_expired:'Your session expired. Enter your code again.',
  round_changed:'The round changed. Enter your code again.',bad_target:'You cannot vote for that person.',not_admin:'Admin login expired. Please log in again.',
  bad_pin:'Wrong PIN.',bad_pin_format:'PIN must be 4 to 12 digits.',reg_closed:'Registration is closed.',full:'All slots are full.',
  duplicate:'This name is already registered. Each person can register only once.',bad_photo:'That photo was not accepted.',no_codes:'No 3-digit codes left.',already_done:'This round was already eliminated.'};
const errText=e=>{const m=(e&&e.message)||String(e);return REASON[m]||m};
async function rpc(fn,args){const {data,error}=await sb.rpc(fn,args||{});if(error){if(error.message==='not_admin')logout();throw error}return data}

/* ---------- game logic ---------- */
const totalCuts=()=>S.cfg.cuts.length;
const keepFor=r=>S.cfg.cuts[r-1];
function finalStage(){return active().length<=S.cfg.finalThreshold}
function isOpenNow(){const st=S.st;return st.phase==='voting'&&st.open&&(!st.endsAt||nowMs()<st.endsAt)}
function curTB(){const st=S.st;return st.tb&&st.tbs?st.tbs[st.tb-1]:null}
function curKey(){const t=curTB();return t?t.key:S.st.mainKey}
function pool(){const t=curTB();return t?t.ids.map(byId).filter(Boolean):active()}
function canVoteAs(c){const a=c.status!=='eliminated',fs=finalStage(),fv=S.cfg.finalVoters;if(!fs)return a;return fv==='jury'?!a:fv==='finalists'?a:true}
function eligibleVoters(){return S.st.phase==='voting'?S.cons.filter(canVoteAs):[]}
function validBallots(key,ids){const allowed=new Set(ids),seen=new Set(),okv=[];
  for(const v of S.votes)if(v.key===key&&allowed.has(v.target)&&v.target!==v.cid&&!seen.has(v.cid)){seen.add(v.cid);okv.push(v)}return okv}
function tallyKey(key,ids){const t={};for(const v of validBallots(key,ids))t[v.target]=(t[v.target]||0)+1;return t}
function resolveRound(){const st=S.st,keep=keepFor(st.round),act=active();
  const main=tallyKey(st.mainKey,act.map(c=>c.id));
  const rk=act.map(c=>({c,n:main[c.id]||0})).sort((a,b)=>b.n-a.n||(a.c.createdAt||0)-(b.c.createdAt||0));
  let sure=[],tied=[],slots=0,tbTallies=[];
  if(rk.length<=keep)sure=rk.map(x=>x.c.id);
  else{const cutN=rk[keep-1].n;
    if(rk[keep].n!==cutN)sure=rk.slice(0,keep).map(x=>x.c.id);
    else{sure=rk.filter(x=>x.n>cutN).map(x=>x.c.id);tied=rk.filter(x=>x.n===cutN).map(x=>x.c.id);slots=keep-sure.length;
      for(const tb of st.tbs||[]){if(!tied.length)break;
        const t=tallyKey(tb.key,tb.ids);tbTallies.push({ids:tb.ids,slots:tb.slots,tally:t});
        if(st.tb&&tb===curTB()&&st.open)break;
        const r2=tied.map(id=>({id,n:t[id]||0})).sort((a,b)=>b.n-a.n);
        const c2=r2[slots-1].n;
        if(r2.length>slots&&r2[slots].n===c2){const up=r2.filter(x=>x.n>c2).map(x=>x.id);sure=sure.concat(up);slots-=up.length;tied=r2.filter(x=>x.n===c2).map(x=>x.id)}
        else{sure=sure.concat(r2.slice(0,slots).map(x=>x.id));tied=[];slots=0}}}}
  return{keep,main,rk,sure,tied,slots,tbTallies,resolved:!tied.length}}
function resTally(r){const t=S.tallies.find(x=>x.round===r.round);return t?t.main:(r.tally||null)}
function liveVisible(){const st=S.st;return isAdmin()&&st.phase==='voting'&&(S.cfg.liveScores||!st.open)}
function totalVotes(id){let n=0,any=false;for(const r of S.results){const t=resTally(r);if(t){any=true;n+=t[id]||0}}return any?n:null}
const CROWN='<svg class="crown" viewBox="0 0 64 40" aria-hidden="true"><path d="M4 34 L8 8 L22 22 L32 4 L42 22 L56 8 L60 34 Z" fill="currentColor"/><rect x="4" y="34" width="56" height="5" rx="2" fill="currentColor"/></svg>';
function winnerHTML(w){const t=totalVotes(w.id),u=safeImg(photos[w.id]),rounds=S.results.length;
  return`<div class="champ"><div class="confetti" aria-hidden="true">${Array.from({length:24},(_,i)=>`<i style="left:${(i*41)%100}%;animation-delay:${(i%8)*0.5}s;animation-duration:${3.5+(i%5)*0.4}s"></i>`).join('')}</div>
  ${CROWN}<div class="champ-photo">${u?`<img src="${esc(u)}" alt="">`:`<div class="ph">${esc(w.name.charAt(0).toUpperCase())}</div>`}</div>
  <p class="champ-label">Champion</p><h2 class="champ-name">${esc(w.name)}</h2>
  <div class="champ-rule">★</div><p class="champ-sub">${esc(S.cfg.title)} · Top 1</p>
  <div class="champ-stats">${t!=null?`<div><b>${t}</b><span>Total votes</span></div>`:''}<div><b>${rounds}</b><span>Rounds survived</span></div><div><b>${S.cons.length}</b><span>Contestants</span></div></div></div>`}

/* ---------- routing ---------- */
const VIEWS=['dashboard','register','vote','reveal','admin'];
function route(){let v=location.hash.slice(1);if(!VIEWS.includes(v))v='dashboard';if(v==='register'&&!isAdmin())v='admin';
  for(const x of VIEWS)$('v-'+x).classList.toggle('hide',x!==v);
  for(const a of document.querySelectorAll('#nav a'))a.classList.toggle('on',a.dataset.v===v||(v==='register'&&a.dataset.v==='admin'));
  if(v!=='register')stopCam();
  document.body.classList.toggle('focus',v==='vote');
  render();}
window.addEventListener('hashchange',route);

/* ---------- render ---------- */
function render(){
  $('brand').textContent=S.cfg.title||'Botohan';document.title=S.cfg.title||'Botohan';
  renderDash();renderRegStatus();renderVoteStatus();renderReveal();renderAdmin();tick();checkPopup();
}
function statusLine(){const st=S.st,t=curTB();
  if(!S.loaded)return'Loading…';
  if(st.phase==='registration')return'Registration open · '+S.cons.length+' of '+S.cfg.maxContestants+' registered';
  if(st.phase==='voting'){const what=t?'Tie-break round':'Round '+st.round+' of '+totalCuts()+' → Top '+keepFor(st.round);
    return what+' · '+(isOpenNow()?'Voting open':'Voting closed, waiting for results')}
  if(st.phase==='results')return'Round '+st.round+' finished · next: Round '+(st.round+1);
  if(st.phase==='finished')return'Game over · we have a winner';return''}
function setStatus(id){$(id).classList.toggle('live',isOpenNow())}
let lastTimer='';
function tick(){const st=S.st;let h='',end=false;if(st.phase==='voting'&&st.open&&st.endsAt){const left=st.endsAt-nowMs();h=left>0?fmtT(left):'Time is up';end=left<=0}
  const key=h+end;if(key!==lastTimer){lastTimer=key;for(const id of ['d-timer','vt-timer','a-timer']){$(id).textContent=h;$(id).classList.toggle('end',end)}}}
let autoClosing=false,wasOpen=null;
setInterval(()=>{tick();const o=isOpenNow();if(wasOpen!==null&&o!==wasOpen)render();wasOpen=o;
  const st=S.st;if(isAdmin()&&sb&&st.phase==='voting'&&st.open&&st.endsAt&&nowMs()>st.endsAt+1500&&!autoClosing){autoClosing=true;
    rpc('bt_admin_set_state',{p_token:token,p_state:{...st,open:false},p_seconds:null}).then(refresh).catch(()=>{}).finally(()=>autoClosing=false)}},500);

function card(c,extra='',badge=''){return`<div class="card">${badge?`<span class="badge">${esc(badge)}</span>`:''}${photo(c)}<div class="body"><div class="nm">${esc(c.name)}</div>${extra}</div></div>`}
function renderDash(){
  const st=S.st,act=active(),t=curTB();
  $('d-title').textContent=st.phase==='finished'?'Winner':st.phase==='registration'?'Contestants':t?'Tie-break round':'Top '+act.length;
  $('d-sub').textContent=statusLine();setStatus('d-status');
  const cur=st.phase==='registration'?0:st.phase==='finished'?99:st.round;
  $h('d-steps').html=['Registration'].concat(S.cfg.cuts.map(n=>'Top '+n)).map((l,k)=>`<span class="${k<cur||(k===cur&&st.phase==='results')?'done':k===cur?'now':''}">${esc(l)}</span>`).join('<span>›</span>');
  const w=st.phase==='finished'&&st.winner&&byId(st.winner),wt=w&&totalVotes(w.id);
  $h('d-win').html=w?winnerHTML(w):'';
  $('d-head').textContent=(st.phase==='registration'?'Registered':'Remaining')+' ('+act.length+')';
  $('d-scnote').textContent=st.phase==='voting'?'Vote counts show after the elimination':'';
  $('d-actwrap').classList.toggle('hide',st.phase==='finished');
  const tbIds=new Set(t?t.ids:[]);
  let list=act.map(c=>({c,t:totalVotes(c.id)}));const sc=list.some(x=>x.t!=null)&&st.phase!=='registration';
  if(sc)list.sort((a,b)=>(b.t||0)-(a.t||0));else list.sort((a,b)=>(a.c.createdAt||0)-(b.c.createdAt||0));
  $h('d-active').html=list.length?list.map(x=>card(x.c,sc?`<div class="meta"><span>Votes</span><b>${x.t??0}</b></div>`:'',tbIds.has(x.c.id)?'Tie-break':'')).join(''):`<div class="empty">${S.loaded?'No contestants yet.':'Loading…'}</div>`;
  const o=out().sort((a,b)=>(b.outRound||0)-(a.outRound||0));
  $('d-outwrap').classList.toggle('hide',!o.length);
  $h('d-out').html=o.map(c=>card(c,`<div class="meta"><span>Out in round ${esc(c.outRound)}</span></div>`)).join('');
}

/* ---------- registration (admin) ---------- */
let stream=null,shot='';
function renderRegStatus(){const st=S.st,full=S.cons.length>=S.cfg.maxContestants;
  const open=st.phase==='registration'&&!full;
  $('r-status').textContent=st.phase!=='registration'?'Registration is closed because voting has started.':full?'All '+S.cfg.maxContestants+' slots are full.':S.cons.length+' of '+S.cfg.maxContestants+' registered. One registration per person.';
  $('r-save').disabled=!open||!sb;}
function stopCam(){if(stream){for(const t of stream.getTracks())t.stop();stream=null}$('r-snap').classList.add('hide');$('r-flip').classList.add('hide')}
function showShot(u){shot=u;$('r-shot').innerHTML=u?`<img src="${esc(u)}" alt="Contestant photo">`:'<span>No photo yet</span>';$('r-retake').classList.toggle('hide',!u);$('r-camon').classList.toggle('hide',!!u);$('r-pick').classList.toggle('hide',!!u)}
function toJpeg(src,w,h,mirror){const c=document.createElement('canvas'),Z=320;c.width=c.height=Z;const s=Math.min(w,h);const g=c.getContext('2d');if(mirror){g.translate(Z,0);g.scale(-1,1)}
  g.drawImage(src,(w-s)/2,(h-s)/2,s,s,0,0,Z,Z);return c.toDataURL('image/jpeg',.75)}
let facing='user';
async function startCam(){stopCam();
  stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:facing}},audio:false});
  const v=document.createElement('video');v.autoplay=true;v.playsInline=true;v.muted=true;v.srcObject=stream;if(facing==='user')v.style.transform='scaleX(-1)';
  $('r-shot').innerHTML='';$('r-shot').appendChild(v);
  for(const id of ['r-snap','r-flip'])$(id).classList.remove('hide');for(const id of ['r-camon','r-pick'])$(id).classList.add('hide')}
$('r-camon').onclick=async()=>{msg('r-msg','');try{await startCam()}catch(e){stopCam();$('r-capture').click()}};
$('r-flip').onclick=async()=>{facing=facing==='user'?'environment':'user';try{await startCam()}catch(e){facing=facing==='user'?'environment':'user';msg('r-msg','Could not switch camera on this device.');try{await startCam()}catch(e2){}}};
$('r-pick').onclick=()=>$('r-file').click();
$('r-snap').onclick=()=>{const v=$('r-shot').querySelector('video');if(!v||!v.videoWidth)return;const u=toJpeg(v,v.videoWidth,v.videoHeight,facing==='user');stopCam();showShot(u)};
$('r-retake').onclick=()=>{showShot('');$('r-file').value='';$('r-capture').value=''};
$('r-file').onchange=$('r-capture').onchange=e=>{const f=e.target.files[0];if(!f)return;const url=URL.createObjectURL(f),im=new Image();
  im.onload=()=>{stopCam();showShot(toJpeg(im,im.naturalWidth,im.naturalHeight));URL.revokeObjectURL(url)};im.onerror=()=>msg('r-msg','Could not read this picture.');im.src=url};
let saving=false;
$('r-f').onsubmit=async e=>{e.preventDefault();if(saving)return;msg('r-msg','');
  const name=$('r-name').value.trim().replace(/\s+/g,' ');
  if(S.st.phase!=='registration')return msg('r-msg',REASON.reg_closed);
  if(S.cons.length>=S.cfg.maxContestants)return msg('r-msg',REASON.full);
  if(!shot)return msg('r-msg','Add a photo first.');
  if(name.length<2)return msg('r-msg','Enter the full name.');
  const key=normName(name);const dup=S.cons.find(c=>normName(c.name)===key);
  if(dup)return msg('r-msg',dup.name+' is already registered. Each person can register only once.');
  saving=true;$('r-save').disabled=true;
  try{const r=await rpc('bt_admin_register',{p_token:token,p_name:name,p_name_key:key,p_photo:shot});photos[r.cid]=shot;
    $('r-dname').textContent=name;$('r-dshot').innerHTML=`<img src="${esc(shot)}" alt="">`;$('r-dcode').textContent=r.code;
    $('r-form').classList.add('hide');$('r-done').classList.remove('hide');refresh()}
  catch(err){msg('r-msg',errText(err))}
  saving=false;renderRegStatus()};
$('r-next').onclick=()=>{$('r-name').value='';showShot('');$('r-file').value='';$('r-capture').value='';msg('r-msg','');$('r-done').classList.add('hide');$('r-form').classList.remove('hide');$('r-dcode').textContent=''};

/* ---------- voting ---------- */
let voter=null,pick=null,thxTimer=0;
function renderVoteStatus(){const st=S.st;let s;
  if(!S.loaded)s='Loading…';
  else if(st.phase!=='voting')s=st.phase==='finished'?'The game is over.':'Voting is not open right now.';
  else if(!isOpenNow())s='Voting is closed.';
  else s=(curTB()?'Tie-break round':'Round '+st.round)+' · Voting open'+(finalStage()?' · '+(S.cfg.finalVoters==='jury'?'jury votes':S.cfg.finalVoters==='both'?'everyone votes':'finalists vote'):'');
  $('vt-status').textContent=s;setStatus('vt-st');
  if(voter&&!$('vt-ballot').classList.contains('hide')&&(!isOpenNow()||voter.key!==curKey())){resetVote();msg('vt-msg',isOpenNow()?REASON.round_changed:REASON.closed)}}
function resetVote(){voter=null;pick=null;$('vt-ballot').classList.add('hide');$('vt-thanks').classList.add('hide');$('vt-codef').classList.remove('hide');$('vt-code').value='';msg('vt-msg2','')}
$('vt-codef').onsubmit=async e=>{e.preventDefault();msg('vt-msg','');
  const code=$('vt-code').value.replace(/\D/g,'');if(code.length!==3)return msg('vt-msg','The code has 3 digits.');
  if(!sb)return msg('vt-msg','Not connected to the database.');
  $('vt-go').disabled=true;let r;
  try{r=await rpc('bt_voter_login',{p_code:code})}catch(err){$('vt-go').disabled=false;return msg('vt-msg',errText(err))}
  $('vt-go').disabled=false;
  if(!r.ok)return msg('vt-msg',(r.name?r.name+': ':'')+(REASON[r.reason]||r.reason));
  await refresh();
  const c=byId(r.cid)||{id:r.cid,name:r.name};
  voter={id:r.cid,key:r.key,token:r.token};pick=null;$('vt-me').textContent='Voting as '+r.name;
  $('vt-meinfo').textContent=(c.status==='eliminated'?'Jury vote · ':'')+(curTB()?'Tie-break round':'Round '+S.st.round);
  const targets=(r.targets||[]).map(byId).filter(Boolean);
  $('vt-cands').innerHTML=targets.map(t=>`<button type="button" class="pick card" data-id="${esc(t.id)}">${photo(t)}<div class="body"><div class="nm">${esc(t.name)}</div></div></button>`).join('');
  $('vt-codef').classList.add('hide');$('vt-ballot').classList.remove('hide');$('vt-confirm').disabled=true;$('vt-pickinfo').textContent='Tap a contestant to choose.'};
$('vt-cands').onclick=e=>{const b=e.target.closest('.pick');if(!b)return;pick=b.dataset.id;
  for(const x of $('vt-cands').children)x.classList.toggle('sel',x===b);
  $('vt-pickinfo').textContent='Your vote: '+nameOf(pick);$('vt-confirm').disabled=false};
$('vt-cancel').onclick=resetVote;
$('vt-confirm').onclick=async()=>{if(!voter||!pick)return;$('vt-confirm').disabled=true;
  try{await rpc('bt_cast_vote',{p_token:voter.token,p_target:pick,p_key:voter.key});
    $('vt-ballot').classList.add('hide');$('vt-thanks').classList.remove('hide');
    voter=null;pick=null;clearTimeout(thxTimer);thxTimer=setTimeout(resetVote,4000);refresh()}
  catch(err){const m=errText(err);if(/voted|closed|round_changed|session_expired|eliminated|finalist|no_voting/.test(err.message||'')){resetVote();msg('vt-msg',m)}else{$('vt-confirm').disabled=false;msg('vt-msg2',m)}}};
$('vt-code').oninput=e=>{e.target.value=e.target.value.replace(/\D/g,'').slice(0,3)};

/* ---------- results / reveal ---------- */
let rvShown=0,rvRound=null;
function rvResult(){const rs=[...S.results].sort((a,b)=>a.round-b.round);if(!rs.length)return null;return rs.find(r=>r.round===rvRound)||rs[rs.length-1]}
function renderReveal(){const rs=[...S.results].sort((a,b)=>a.round-b.round);
  const sel=$('rv-round');const opts=rs.map(r=>`<option value="${r.round}">Round ${r.round}</option>`).join('');if(sel.dataset.o!==opts){sel.innerHTML=opts;sel.dataset.o=opts}
  const r=rvResult();
  for(const id of ['rv-round','rv-ctl','rv-safewrap','d-histwrap'])$(id).classList.toggle('hide',!r);
  if(!r){$('rv-title').textContent='No results yet';$('rv-sub').textContent='Results appear here after the first elimination.';$h('rv-win').html='';$('rv-outwrap').classList.add('hide');return}
  if(rvRound==null)rvRound=r.round;sel.value=r.round;
  const isFinal=S.st.phase==='finished'&&S.st.winner&&r.round===Math.max(...rs.map(x=>x.round));
  $('rv-title').textContent=isFinal?'Final result':'Round '+r.round+' · Top '+r.keep;
  const surv=(r.survivors||[]).map(byId).filter(Boolean),gone=(r.eliminated||[]).map(byId).filter(Boolean);
  const order=[...surv].reverse();const n=Math.min(rvShown,order.length);
  $('rv-sub').textContent=n<order.length?'Revealed '+n+' of '+order.length:'All revealed';
  $('rv-safe-h').textContent='Safe';
  const t=resTally(r);const sc=c=>t?`<div class="meta"><span>Votes</span><b>${t[c.id]||0}</b></div>`:'';
  $h('rv-safe').html=order.slice(0,n).reverse().map(c=>card(c,sc(c))).join('')||'<div class="empty">Press "Reveal next".</div>';
  const all=n>=order.length;
  $('rv-outwrap').classList.toggle('hide',!all||!gone.length);
  $h('rv-out').html=all?gone.map(c=>card(c,sc(c))).join(''):'';
  const w=isFinal&&all&&byId(S.st.winner);
  $h('rv-win').html=w?winnerHTML(w):'';
  if(w)$('rv-safewrap').classList.add('hide');
  $('rv-next').disabled=all;
  $h('d-hist').html=rs.map(r=>{const tl=resTally(r),tt=S.tallies.find(x=>x.round===r.round),max=Math.max(1,...Object.values(tl||{}));
    const ids=(r.survivors||[]).concat(r.eliminated||[]);
    let h=`<div class="box"><h3>Round ${esc(r.round)} · Top ${esc(r.keep)}${r.tieRounds?' <span class="tag">'+esc(r.tieRounds)+' tie-break</span>':''}</h3>`;
    h+=ids.map(id=>{const inn=(r.survivors||[]).includes(id),n=tl?(tl[id]||0):null;
      return`<div style="margin-top:10px"><div class="row" style="gap:6px;align-items:center"><span style="flex:1 1 auto">${esc(nameOf(id))} <span class="tag ${inn?'in':'out'}">${inn?'Safe':'Out'}</span></span>${n!=null?`<b style="flex:0 0 auto">${n}</b>`:''}</div>${n!=null?`<div class="hbar"><i style="width:${n/max*100}%"></i></div>`:''}</div>`}).join('');
    if(tt&&tt.tbs&&tt.tbs.length)h+=tt.tbs.map((b,i)=>`<p class="note" style="margin-top:10px">Tie-break ${i+1} (${esc(b.slots)} spot): `+b.ids.map(id=>esc(nameOf(id))+' '+((b.tally||{})[id]||0)).join(', ')+'</p>').join('');
    return h+'</div>'}).join('');}
$('rv-next').onclick=()=>{rvShown++;renderReveal()};
$('rv-all').onclick=()=>{rvShown=999;renderReveal()};
$('rv-reset').onclick=()=>{rvShown=0;renderReveal()};
$('rv-round').onchange=e=>{rvRound=+e.target.value;rvShown=0;renderReveal()};

/* ---------- result popup ---------- */
let seenRound=null;
function checkPopup(){const rs=S.results;if(!S.loaded)return;const max=rs.reduce((m,r)=>Math.max(m,r.round),0);
  if(seenRound===null){seenRound=max;return}
  if(max<seenRound){seenRound=max;$('pop').classList.add('hide');return}
  if(max===seenRound)return;seenRound=max;
  const v=location.hash.slice(1);if(v==='admin'||v==='register'||v==='reveal')return;
  showPopup(rs.find(r=>r.round===max))}
function showPopup(r){if(!r)return;const fin=S.st.phase==='finished'&&S.st.winner;
  const surv=(r.survivors||[]).map(byId).filter(Boolean),gone=(r.eliminated||[]).map(byId).filter(Boolean);
  $('pop-h').textContent=fin?'We have a winner':'Round '+r.round+' results · Top '+r.keep;
  const w=fin&&byId(S.st.winner);
  $('pop-win').innerHTML=w?winnerHTML(w):'';$('pop-win').classList.toggle('hide',!w);
  $('pop-safewrap').classList.toggle('hide',!!w);
  $('pop-safe').innerHTML=surv.map(c=>card(c)).join('');
  $('pop-outwrap').classList.toggle('hide',!gone.length);
  $('pop-out').innerHTML=gone.map(c=>card(c)).join('');
  const vis=['pop-win','pop-safewrap','pop-outwrap'].filter(id=>!$(id).classList.contains('hide')).length;
  document.querySelector('.popbody').classList.toggle('one',vis<2);
  $('pop').classList.remove('hide');$('pop-x').focus()}
$('pop-x').onclick=()=>$('pop').classList.add('hide');
$('pop').onclick=e=>{if(e.target.id==='pop')$('pop').classList.add('hide')};
document.addEventListener('keydown',e=>{if(e.key==='Escape')$('pop').classList.add('hide')});

/* ---------- admin ---------- */
let showCodes=false,busy=false;
function logout(){token=null;try{localStorage.removeItem('bt-admin-token')}catch(e){}S.votes=[];S.tallies=[];S.codes={};route()}
function renderLock(){const has=S.hasPin;
  $('a-lock').classList.toggle('hide',isAdmin());$('a-main').classList.toggle('hide',!isAdmin());
  $('a-lockh').textContent=has?'Admin login':'Create an admin PIN';
  $('a-pinl').textContent=has?'Admin PIN':'New admin PIN (6 or more digits recommended)';
  $('a-pinb').textContent=has?'Log in':'Save PIN';}
$('a-pinf').onsubmit=async e=>{e.preventDefault();const p=$('a-pin').value.trim();msg('a-pinmsg','');
  if(!sb)return msg('a-pinmsg','Not connected to the database.');
  if(!/^\d{4,12}$/.test(p))return msg('a-pinmsg',REASON.bad_pin_format);
  try{const r=await rpc('bt_admin_login',{p_pin:p});token=r.token;try{localStorage.setItem('bt-admin-token',token)}catch(e){}$('a-pin').value='';await refresh();route()}
  catch(err){msg('a-pinmsg',errText(err))}};
$('a-lockb').onclick=logout;
$('a-newpinb').onclick=async()=>{const p=$('a-newpin').value.trim();if(!/^\d{4,12}$/.test(p))return msg('a-rmsg',REASON.bad_pin_format);
  try{await rpc('bt_admin_change_pin',{p_token:token,p_pin:p});$('a-newpin').value='';msg('a-rmsg','PIN changed. Other admin devices were logged out.','ok')}catch(err){msg('a-rmsg',errText(err))}};

function renderAdmin(){renderLock();if(!isAdmin())return;const st=S.st,t=curTB();
  $('a-phasenote').textContent=statusLine();setStatus('a-st');
  let R=null;if(st.phase==='voting')R=resolveRound();
  const A=[];
  if(st.phase==='registration')A.push(['start','Start round 1']);
  if(st.phase==='voting'&&st.open){A.push(['close','Close voting now']);if(st.endsAt)A.push(['plus','+30 seconds','alt'])}
  if(st.phase==='voting'&&!st.open){
    if(R.resolved)A.push(['elim','Run elimination']);
    else A.push(['tb','Start tie-break round'],['auto','Use automatic tie-break','alt']);
    A.push(['reopen','Reopen voting','alt'])}
  if(st.phase==='voting')A.push(['restart',t?'Restart tie-break':'Restart this round','alt']);
  if(st.phase==='results')A.push(['next','Start round '+(st.round+1)],['goreveal','Show results','alt'],['undo','Undo elimination','alt']);
  if(st.phase==='finished')A.push(['goreveal','Show results'],['undo','Undo last elimination','alt']);
  if(st.phase!=='registration')A.push(['restartgame','Restart game (keep contestants)','alt']);
  const html=A.map(([k,l,c])=>`<button type="button" data-a="${k}" class="${c||''}">${esc(l)}</button>`).join('');
  if($('a-actions').dataset.h!==html){$('a-actions').innerHTML=html;$('a-actions').dataset.h=html}
  for(const b of $('a-actions').children)b.disabled=busy;
  let h='';
  if(st.phase==='voting'){const ev=eligibleVoters(),vb=validBallots(curKey(),pool().map(c=>c.id)),voted=new Set(vb.map(v=>v.cid)),keep=R.keep;
    const missing=ev.filter(c=>!voted.has(c.id));
    h+=`<p style="margin-top:16px"><b>${voted.size} of ${ev.length}</b> voted${t?' in the tie-break':''}.${missing.length?' <span class="note">Not yet: '+missing.map(c=>esc(c.name)).join(', ')+'</span>':''}</p>`;
    if(!R.resolved&&!st.open)h+=`<div class="msg err">Tie for the last ${R.slots} spot${R.slots>1?'s':''} in the Top ${keep}: ${R.tied.map(id=>esc(nameOf(id))).join(', ')}. Start a tie-break round: only they can be voted for, and it is counted separately.</div>`;
    if(R.resolved&&!st.open)h+=`<div class="msg ok">The Top ${keep} is clear. You can run the elimination.</div>`;
    if(!st.open||S.cfg.liveScores){const sure=new Set(R.sure),tied=new Set(R.tied);
      h+=`<div class="scroll" style="margin-top:12px"><table><thead><tr><th>#</th><th></th><th>Name</th><th>Votes</th>${R.tbTallies.map((x,i)=>`<th>Tie-break ${i+1}</th>`).join('')}<th></th></tr></thead><tbody>`+
        R.rk.map((x,i)=>`<tr class="${i===keep-1&&R.rk.length>keep?'cut':''}"><td>${i+1}</td><td>${photo(x.c)}</td><td>${esc(x.c.name)}</td><td><b>${x.n}</b></td>${R.tbTallies.map(tb=>`<td>${tb.ids.includes(x.c.id)?(tb.tally[x.c.id]||0):''}</td>`).join('')}<td>${sure.has(x.c.id)?'<span class="tag in">Safe</span>':tied.has(x.c.id)?'<span class="tag">Tied</span>':'<span class="tag out">Out</span>'}</td></tr>`).join('')+'</tbody></table></div>';
      h+=`<p class="note" style="margin-top:8px">The red line marks the Top ${keep} cut. Only admins see these numbers.</p>`}
    else h+='<p class="note" style="margin-top:8px">Vote counts appear here after you close voting.</p>'}
  $h('a-tally').html=h;
  fillSettings();
  const lock=st.phase!=='registration';
  $h('a-list').html=S.cons.map(c=>{const tv=totalVotes(c.id),cd=S.codes[c.id];return`<tr><td>${photo(c)}</td><td>${esc(c.name)}</td><td>${c.status==='eliminated'?'<span class="tag out">Out R'+esc(c.outRound)+'</span>':'<span class="tag in">Active</span>'}</td><td>${cd?(showCodes?'<b>'+esc(cd)+'</b>':'•••'):'—'}</td><td>${tv??0}</td><td style="white-space:nowrap"><button type="button" class="alt" data-nc="${esc(c.id)}">New code</button> ${lock?'':`<button type="button" class="danger" data-del="${esc(c.id)}">Remove</button>`}</td></tr>`}).join('')||'<tr><td colspan="6" class="note">No contestants yet.</td></tr>';
  $('a-showcodes').textContent=showCodes?'Hide codes':'Show codes';
  $('a-reg').classList.toggle('hide',lock);
}
let sDirty=false;
function fillSettings(){if(sDirty||!S.cfgLoaded)return;const c=S.cfg,lock=S.st.phase!=='registration';
  $('s-title').value=c.title;$('s-max').value=c.maxContestants;$('s-thr').value=c.finalThreshold;$('s-live').checked=!!c.liveScores;$('s-pub').checked=!!c.publicScores;$('s-sec').value=c.roundSeconds;
  for(const r of document.querySelectorAll('[name=s-fv]'))r.checked=r.value===c.finalVoters;
  $('s-rounds').innerHTML=[1,2,3,4,5,6,7,8].map(i=>`<option ${i===c.cuts.length?'selected':''}>${i}</option>`).join('');
  drawCuts(c.cuts);for(const el of [$('s-max'),$('s-rounds'),...$('s-cuts').querySelectorAll('input')])el.disabled=lock}
function drawCuts(cuts){$('s-cuts').innerHTML=cuts.map((n,i)=>`<div><label for="s-c${i}">Round ${i+1} keeps Top</label><input id="s-c${i}" type="number" min="1" value="${+n||1}"></div>`).join('')}
$('s-f').oninput=e=>{sDirty=true;if(e.target.id==='s-rounds'){const k=+e.target.value,cur=[...$('s-cuts').querySelectorAll('input')].map(i=>+i.value);
  const cuts=[];for(let i=0;i<k;i++)cuts.push(cur[i]||1);cuts[k-1]=1;drawCuts(cuts)}};
$('s-f').onsubmit=async e=>{e.preventDefault();msg('s-msg','');const lock=S.st.phase!=='registration';
  const c={title:$('s-title').value.trim()||'Botohan',maxContestants:+$('s-max').value,finalThreshold:+$('s-thr').value,roundSeconds:Math.floor(+$('s-sec').value),
    finalVoters:(document.querySelector('[name=s-fv]:checked')||{}).value||'jury',liveScores:$('s-live').checked,publicScores:$('s-pub').checked,
    cuts:[...$('s-cuts').querySelectorAll('input')].map(i=>Math.floor(+i.value))};
  if(lock){c.cuts=S.cfg.cuts;c.maxContestants=S.cfg.maxContestants}
  if(!(c.maxContestants>=2&&c.maxContestants<=1000))return msg('s-msg','Max contestants must be 2 to 1000.');
  if(!(c.finalThreshold>=1))return msg('s-msg','Final stage must be 1 or more.');
  if(!(c.roundSeconds>=0))return msg('s-msg','Voting time must be 0 or more seconds.');
  for(let i=0;i<c.cuts.length;i++){const prev=i?c.cuts[i-1]:c.maxContestants;if(!(c.cuts[i]>=1)||c.cuts[i]>=prev)return msg('s-msg','Round '+(i+1)+' must keep fewer than '+prev+'.')}
  if(c.cuts[c.cuts.length-1]!==1)return msg('s-msg','The last round must keep Top 1, so there is a winner.');
  if(!lock&&S.cons.length>c.maxContestants)return msg('s-msg',S.cons.length+' are already registered, so max cannot be lower.');
  try{await rpc('bt_admin_save_config',{p_token:token,p_cfg:c});sDirty=false;await refresh();msg('s-msg','Settings saved.','ok')}catch(err){msg('s-msg',errText(err))}};

const secs=()=>S.cfg.roundSeconds>0?S.cfg.roundSeconds:0;
async function setState(o,seconds){await rpc('bt_admin_set_state',{p_token:token,p_state:o,p_seconds:seconds===undefined?null:seconds})}
let seq=0;const newKey=(r,tb)=>'r'+r+(tb?'t'+tb:'')+'a'+Date.now().toString(36)+(seq++);
$('a-actions').onclick=async e=>{const b=e.target.closest('button');if(!b||busy)return;const a=b.dataset.a,st=S.st;msg('a-amsg','');
  if(a==='goreg'){location.hash='register';return}
  if(a==='goreveal'){rvRound=st.round;rvShown=0;location.hash='reveal';return}
  busy=true;renderAdmin();
  try{
    if(a==='start'){const n=S.cons.length;
      if(n<2)throw new Error('You need at least 2 contestants.');
      if(n<=S.cfg.cuts[0]&&!await ask('Not enough contestants','Only '+n+' registered but round 1 keeps Top '+S.cfg.cuts[0]+', so nobody is eliminated. Continue anyway?'))return;
      if(!await ask('Start round 1?','Registration will close'+(secs()?' and the '+fmtT(secs()*1000)+' timer starts.':'.')))return;
      await setState({phase:'voting',round:1,open:true,mainKey:newKey(1),tbs:[],tb:0},secs())}
    if(a==='close'){const s={...st,open:false};delete s.endsAt;await setState(s)}
    if(a==='plus')await setState({...st,endsAt:Math.max(st.endsAt||0,nowMs())+30000});
    if(a==='reopen')await setState({...st,open:true},secs()?Math.max(30,Math.round(secs()/2)):0);
    if(a==='next')await setState({phase:'voting',round:st.round+1,open:true,mainKey:newKey(st.round+1),tbs:[],tb:0},secs());
    if(a==='restart'){const t=curTB();
      if(!await ask(t?'Restart the tie-break?':'Restart this round?','All votes'+(t?' in this tie-break':' in this round')+' will be discarded and everyone votes again'+(secs()?' with a new timer.':'.')))return;
      if(t){const tbs=st.tbs.map((x,i)=>i===st.tb-1?{...x,key:newKey(st.round,st.tb)}:x);await setState({...st,tbs,open:true},secs())}
      else await setState({...st,mainKey:newKey(st.round),tbs:[],tb:0,open:true},secs())}
    if(a==='tb'){const R=resolveRound();if(R.resolved)return;
      if(!await ask('Start a tie-break round?','Only these can be voted for: '+R.tied.map(nameOf).join(', ')+'. '+R.slots+' of them will make the Top '+R.keep+'.'))return;
      const tbs=[...(st.tbs||[]),{ids:R.tied,slots:R.slots,key:newKey(st.round,(st.tbs||[]).length+1)}];
      await setState({...st,tbs,tb:tbs.length,open:true},secs())}
    if(a==='elim')await runElim(false);
    if(a==='auto')await runElim(true);
    if(a==='undo')await undoElim();
    if(a==='restartgame')await restartGame('a-amsg');
    await refresh()}
  catch(err){msg('a-amsg',errText(err))}
  finally{busy=false;renderAdmin()}};
async function runElim(auto){const st=S.st,r=st.round,R=resolveRound();
  let surv=R.sure.slice();
  if(!R.resolved){if(!auto)throw new Error('There is still a tie. Run a tie-break round first.');
    const prev=id=>{let n=0;for(const t of S.tallies)if(t.round<r)n+=(t.main||{})[id]||0;return n};
    surv=surv.concat([...R.tied].sort((a,b)=>prev(b)-prev(a)||((byId(a)||{}).createdAt||0)-((byId(b)||{}).createdAt||0)).slice(0,R.slots))}
  const gone=R.rk.map(x=>x.c.id).filter(id=>!surv.includes(id));
  if(!await ask('Run elimination?','Round '+r+' keeps the Top '+R.keep+(auto&&!R.resolved?' (automatic tie-break: more votes in earlier rounds wins)':'')+'. '+gone.length+' will be eliminated.'))return;
  const pub={keep:R.keep,survivors:surv,eliminated:gone,tieRounds:(st.tbs||[]).length,at:nowMs()};
  if(S.cfg.publicScores)pub.tally=R.main;
  const done=r>=totalCuts()||surv.length<=1;
  const prev={mainKey:st.mainKey,tbs:st.tbs||[]};
  const ns=done?{phase:'finished',round:r,open:false,winner:surv[0],prev}:{phase:'results',round:r,open:false,prev};
  await rpc('bt_admin_eliminate',{p_token:token,p_round:r,p_public:pub,p_tally:{main:R.main,tbs:R.tbTallies,auto:!!(auto&&!R.resolved)},p_eliminated:gone,p_state:ns});
  rvRound=r;rvShown=0;msg('a-amsg','Elimination done. Press "Show results" to reveal who is safe.','ok')}
async function undoElim(){const r=S.st.round;if(!S.results.find(x=>x.round===r))throw new Error('Nothing to undo.');
  if(!await ask('Undo round '+r+' elimination?','Eliminated contestants come back and the round goes back to "voting closed".'))return;
  const prev=S.st.prev||{};
  await rpc('bt_admin_undo',{p_token:token,p_round:r,p_state:{phase:'voting',round:r,open:false,mainKey:prev.mainKey||newKey(r),tbs:prev.tbs||[],tb:0}})}
$('a-list').onclick=async e=>{const b=e.target.closest('button');if(!b)return;msg('a-lmsg','');
  try{if(b.dataset.del){const c=byId(b.dataset.del);if(!await ask('Remove '+c.name+'?','Their registration and code will be deleted.'))return;
      await rpc('bt_admin_delete',{p_token:token,p_cid:c.id})}
    if(b.dataset.nc){const c=byId(b.dataset.nc);if(!await ask('New code for '+c.name+'?','Their old code will stop working.'))return;
      const code=await rpc('bt_admin_new_code',{p_token:token,p_cid:c.id});showCodes=true;msg('a-lmsg','New code for '+c.name+': '+code,'ok')}
    await refresh()}
  catch(err){msg('a-lmsg',errText(err))}};
$('a-reg').onclick=()=>{location.hash='register'};
$('a-showcodes').onclick=()=>{showCodes=!showCodes;renderAdmin()};
$('a-copy').onclick=async()=>{const lines=[S.cfg.title+' results'];for(const r of [...S.results].sort((a,b)=>a.round-b.round)){const t=resTally(r)||{};lines.push('','Round '+r.round+' (Top '+r.keep+')');
  for(const id of (r.survivors||[]).concat(r.eliminated||[]))lines.push(' '+nameOf(id)+': '+(t[id]||0)+((r.survivors||[]).includes(id)?' - safe':' - out'))}
  if(S.st.winner&&byId(S.st.winner))lines.push('','Winner: '+nameOf(S.st.winner));
  try{await navigator.clipboard.writeText(lines.join('\n'));msg('a-lmsg','Results copied.','ok')}catch(e){msg('a-lmsg','Could not copy here.')}};
async function restartGame(box){
  if(!await ask('Restart the game?','All votes, rounds, results and tie-breaks will be cleared and everyone becomes active again. Contestants, photos and codes are kept.'))return false;
  try{await rpc('bt_admin_restart',{p_token:token})}
  catch(err){if(err.code!=='PGRST202'&&!/bt_admin_restart/.test(err.message||''))throw err;
    // database not updated yet: undo every round, then go back to registration
    for(const r of [...S.results].map(x=>x.round).sort((a,b)=>b-a))await rpc('bt_admin_undo',{p_token:token,p_round:r,p_state:{phase:'registration',round:0,open:false}});
    await setState({phase:'registration',round:0,open:false},0)}
  rvRound=null;rvShown=0;seenRound=null;await refresh();msg(box,'Game restarted. Contestants and codes are kept. Press "Start round 1" when ready.','ok');return true}
$('a-restartb').onclick=async()=>{msg('a-rmsg','');try{await restartGame('a-rmsg')}catch(err){msg('a-rmsg',errText(err))}};
$('a-rstb').onclick=async()=>{if($('a-rst').value.trim()!=='RESET')return msg('a-rmsg','Type RESET first.');
  if(!await ask('Delete everything?','All contestants, codes, votes and results will be deleted. Settings and PIN are kept.'))return;
  try{await rpc('bt_admin_reset',{p_token:token});$('a-rst').value='';rvRound=null;rvShown=0;for(const k in photos)delete photos[k];await refresh();msg('a-rmsg','Everything was deleted. You can register again.','ok')}
  catch(err){msg('a-rmsg',errText(err))}};

/* ---------- data ---------- */
function sys(t){$('sys').innerHTML=t?`<div class="msg err">${esc(t)}</div>`:''}
let refreshing=null,failCount=0,lastSig='',changed=true;
async function refresh(){if(!sb)return;if(refreshing)return refreshing;
  refreshing=(async()=>{try{
    const t0=Date.now();const p=await rpc('bt_public');off=p.now-Math.round((t0+Date.now())/2);
    const d=p.config||{};S.cfg={...DEF_CFG,...d,cuts:Array.isArray(d.cuts)&&d.cuts.length?d.cuts.map(Number):DEF_CFG.cuts};S.cfgLoaded=true;
    S.st={...DEF_ST,...(p.state||{})};S.cons=p.contestants||[];S.results=p.results||[];S.hasPin=!!p.hasPin;S.loaded=true;
    const need=S.cons.filter(c=>!(c.id in photos)).map(c=>c.id);
    for(let i=0;i<need.length;i+=20){const ph=await rpc('bt_photos',{p_ids:need.slice(i,i+20)});for(const id of need.slice(i,i+20))photos[id]=ph[id]||''}
    if(token){try{const a=await rpc('bt_admin_data',{p_token:token});S.codes=a.codes||{};S.votes=a.ballots||[];S.tallies=a.tallies||[]}catch(e){}}
    const sig=JSON.stringify([p.config,p.state,p.contestants,p.results,p.hasPin,S.codes,S.votes,S.tallies,need.length]);changed=changed||sig!==lastSig;lastSig=sig;
    failCount=0;sys('')}
  catch(e){if(++failCount>=3)sys('Cannot reach the database. Check your internet connection.')}
  finally{refreshing=null}if(changed){changed=false;render()}})();return refreshing}
function init(){
  route();
  const C=window.BOTOHAN_CONFIG||{};
  if(!window.supabase||!C.supabaseUrl||!C.supabaseKey||/YOUR_/.test(C.supabaseUrl+C.supabaseKey)){sys('The database is not set up. Add the Supabase URL and key to config.js.');return}
  sb=window.supabase.createClient(C.supabaseUrl,C.supabaseKey,{auth:{persistSession:false,autoRefreshToken:false}});
  refresh();
  setInterval(()=>{if(!document.hidden)refresh()},2500);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});
}
init();
}
