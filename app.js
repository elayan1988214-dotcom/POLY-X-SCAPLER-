(function(){'use strict';
const{C,R,Chart,Draw,TOOLS,Feeds}=window.PX;
const $=id=>document.getElementById(id);
const ls={get(k,d){try{const v=JSON.parse(localStorage.getItem(k));return v??d;}catch(_){return d;}},set(k,v){try{localStorage.setItem(k,JSON.stringify(v));}catch(_){note('Storage is full or blocked: changes are not being saved');}}};

/* ---------- settings (migrates V2 'pxcfg'; old keys are never deleted) ---------- */
const CHART_DEF={tf:30,bg:'#0b111b',grid:'#1a2436',up:'#22c99a',down:'#ef5350',upWick:'#22c99a',downWick:'#ef5350',upBorder:'#22c99a',downBorder:'#ef5350',hollow:false,body:.7,
  hull:true,hullN:88,hullColor:'#eeb552',hullW:2,ema:false,emaN:21,bb:false,ghost:false,pane:'none'};
const APP_DEF={duration:5,side:'UP',src:'bid',sync:true,split:.5,tools:true,magnet:true,refMode:'coinbase',bidVisible:true,refWindow:'auto',manual:'',
  shares:20,feeRate:.05,latency:700,slip:0,useHistory:true};
const old=ls.get('pxcfg',null);
const stored=ls.get('px4cfg',null);
const cfg={app:Object.assign({},APP_DEF,stored&&stored.app),chart:[0,1].map(i=>{const o=old&&old[i]||{},m={};
  if(!stored){if(o.tf)m.tf=o.tf;if(o.hull)m.hullN=o.hull;if(o.show===false)m.hull=false;if(o.up)m.up=m.upWick=m.upBorder=o.up;if(o.down)m.down=m.downWick=m.downBorder=o.down;}
  return Object.assign({},CHART_DEF,m,stored&&stored.chart[i]);})};
const saveCfg=()=>ls.set('px4cfg',cfg);
const A=cfg.app; A.refMode="coinbase";
let creds=ls.get('px3creds',{});

/* ---------- drawings ---------- */
const drawings=ls.get('px3draw',{});
if(old&&!stored&&old[0]&&old[0].lines){ /* V2 reference lines; V2 contract lines had no market label, so they stay in the old key only */
  drawings.ref=(old[0].lines||[]).filter(l=>l.length===2).map((l,i)=>({id:'v2-'+i,type:'trend',color:'#59aaff',width:1.5,pts:l.map(([t,p])=>({t,p}))}));ls.set('px3draw',drawings);}
const store={get:k=>drawings[k]||[],set:(k,v)=>{drawings[k]=v;ls.set('px3draw',drawings);}};

/* ---------- IndexedDB ---------- */
const DB={db:null,
  open(){return new Promise(res=>{let r;try{r=indexedDB.open('polyx',1);}catch(_){return res();}
    r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('ticks',{autoIncrement:true}).createIndex('t','t');d.createObjectStore('kv');};
    r.onsuccess=()=>{this.db=r.result;res();};r.onerror=()=>res();});},
  tx(s,mode){return this.db.transaction(s,mode).objectStore(s);},
  put(k,v){if(this.db)try{this.tx('kv','readwrite').put(v,k);}catch(e){note('Save failed: '+e.message);}},
  get(k){return new Promise(res=>{if(!this.db)return res();const r=this.tx('kv','readonly').get(k);r.onsuccess=()=>res(r.result);r.onerror=()=>res();});},
  buf:[],flush(){if(!this.db||!this.buf.length)return;const t=this.db.transaction('ticks','readwrite'),s=t.objectStore('ticks');for(const x of this.buf)s.add(x);this.buf=[];},
  since(t0){return new Promise(res=>{if(!this.db)return res([]);const out=[],r=this.tx('ticks','readonly').index('t').openCursor(IDBKeyRange.lowerBound(t0));
    r.onsuccess=()=>{const c=r.result;if(c){out.push(c.value);c.continue();}else res(out);};r.onerror=()=>res(out);});},
  prune(t0){if(!this.db)return;const r=this.tx('ticks','readwrite').index('t').openCursor(IDBKeyRange.upperBound(t0));r.onsuccess=()=>{const c=r.result;if(c){c.delete();c.continue();}};}
};

/* ---------- state ---------- */
const S={ref:{},  /* feed kind -> [[t,v]] ; TWAP and spot are never mixed */
  quotes:{},      /* slug|SIDE -> [[t,bid,ask]] ; one series per contract */
  vol:{},history:{},markets:{},strikes:{},refState:'',refBad:true,bookState:'',marketError:'',marketErrors:{},cbBars:[],cbTrades:[],cbHistoryState:'loading',view:null};
let market=null,reference=null,engine=null,dirtyResearch=false,refReceived=0;
const winStart=(m,off=0)=>C.windowStart(Date.now(),m)+off*m*60000;
const current=(m=A.duration)=>S.markets[C.slug(m,winStart(m))];
const refWindow=()=>{if(A.refWindow!=='auto')return+A.refWindow;const m=current();return m&&m.window!==null?m.window:60;};
const refKind=()=> 'coinbase:spot';
const refSeries=()=>S.ref[refKind()]||(S.ref[refKind()]=[]);
const key=(m,side)=>m.slug+'|'+side;
const quotes=k=>S.quotes[k]||(S.quotes[k]=[]);
let noteT;function note(s){const el=$('st0');if(el){el.textContent=s;el.classList.add('bad');noteT=Date.now();}}

/* ---------- feeds ---------- */
let tokenKey={};
function startMarketFeed(){
  market=new Feeds.Market({
    state:s=>{S.bookState=s;},
    quote:(token,t)=>{const k=tokenKey[token];if(!k)return;const b=market.book(token),q=C.best(b);
      if(!Number.isFinite(q.bid)||!Number.isFinite(q.ask)||q.ask<q.bid)return;
      const a=quotes(k),last=a[a.length-1];
      if(!last||last[1]!==q.bid||last[2]!==q.ask||t-last[0]>=1000){a.push([t,q.bid,q.ask]);DB.buf.push({t,k,b:q.bid,a:q.ask});if(a.length>C.MAX_TICKS)a.splice(0,10000);}
      dirty();},
    trade:(token,t,p,size)=>{const k=tokenKey[token];if(!k||!(size>0))return;(S.vol[k]||(S.vol[k]=[])).push([t,size]);DB.buf.push({t,k,v:size});}
  });
}
function startReference(){
  if(reference)reference.close();
  S.refState='connecting';S.refBad=true;const kind=refKind(),w=refWindow();
  reference=new Feeds.Reference({mode:A.refMode,window:w,creds,
    state:(s,bad)=>{S.refState=s;S.refBad=!!bad;refReceived=0;},
    tick:(t,v)=>{if(Math.abs(Date.now()-t)>10000)return;refReceived=Date.now();S.refState='live';S.refBad=false;const a=S.ref[kind]||(S.ref[kind]=[]);if(C.insertTick(a,t,v)){DB.buf.push({t,r:kind,v});S.refState='live';S.refBad=false;dirty();}}});
  reference.kind=kind;
}
function strike(minutes,off=0){
  const m=S.markets[C.slug(minutes,winStart(minutes,off))];
  if(m&&Number.isFinite(m.priceToBeat)&&m.priceToBeat>0)return{v:m.priceToBeat,src:'market'};
  
  return null;
}
const effectiveStrike=m=>{const s=strike(m);if(s)return s.v;return m===A.duration&&+A.manual>0?+A.manual:NaN;};

const looking={};
async function ensureMarket(minutes,start){
  const slug=C.slug(minutes,start);if(looking[slug]>Date.now()||(S.markets[slug]&&(S.markets[slug].priceToBeat!==null||start+minutes*60000<Date.now())))return;
  looking[slug]=Date.now()+(S.markets[slug]?45000:15000);
  try{const oldMarket=S.markets[slug];const m=await Feeds.lookupMarket(minutes,start);if(oldMarket&&oldMarket.priceToBeat!==null&&m.priceToBeat===null)m.priceToBeat=oldMarket.priceToBeat;S.markets[slug]=m;delete S.marketErrors[slug];
    for(const side of['UP','DOWN'])tokenKey[m.tokens[side]]=key(m,side);
    subscribe();
    if(!oldMarket&&A.useHistory&&start<=Date.now())for(const side of['UP','DOWN'])Feeds.history(m.tokens[side]).then(h=>{S.history[key(m,side)]=h;dirty();}).catch(()=>{});
    if(minutes===A.duration&&reference&&reference.kind!==refKind())startReference();
  }catch(e){S.marketErrors[slug]=e.message;}
}
function subscribe(){ /* both lengths, both sides; the next market is pre-subscribed 20 s early */
  const ids=[];for(const m of[5,15])for(const off of[0,1]){const mk=S.markets[C.slug(m,winStart(m,off))];
    if(mk&&(off===0||mk.start-Date.now()<20000))ids.push(mk.tokens.UP,mk.tokens.DOWN);}
  if(ids.join()!==[...market.tokens].join())market.set(ids);
}

/* ---------- research ---------- */
function research(token,k,t){
  if(!engine)return;const m=Object.values(S.markets).find(m=>k.startsWith(m.slug+'|'));if(!m||t<m.start||t>=m.end)return;
  const side=k.split('|')[1],other=S.markets[C.slug(m.minutes===5?15:5,winStart(m.minutes===5?15:5))];
  const ref=refSeries(),refOk=ref.length&&Math.abs(t-ref[ref.length-1][0])<10000&&t-refReceived<10000&&refReceived>0,connected=S.bookState==='connected',book=market.book(token),bookOk=book.ready&&t-book.t<=10000;
  const o=other&&quotes(key(other,side)),ol=o&&o[o.length-1];
  engine.step({t,key:k,slug:m.slug,minutes:m.minutes,side,end:m.end,ticks:quotes(k),book,ref,strike:strike(m.minutes)?.v??NaN,feeRate:m.feeRate??A.feeRate,
    otherMid:ol&&t-ol[0]<10000?(ol[1]+ol[2])/2:NaN,quality:{ok:!!(connected&&bookOk&&refOk&&!S.refBad)}});
}
/* open positions must be managed even when a book is quiet */
function tickResearch(){
  if(!engine)return;const now=Date.now();
  for(const m of Object.values(S.markets))if(now>=m.start&&now<m.end)for(const side of['UP','DOWN']){
    research(m.tokens[side],key(m,side),now);
    engine.leadlag(refSeries(),quotes(key(m,side)).slice(-4000),side,'BTC→'+m.minutes+'m '+side);}
  engine.expire(now);
}
const saveResearch=()=>{if(engine){DB.put('researchCoinbaseV5',engine.s);dirtyResearch=false;}};

/* ---------- charts ---------- */
const charts=[],draws=[];let activeDraw=null;
const contractKey=()=>{const m=current();return S.view||(m?key(m,A.side):'');};
const keyFns=[()=>'ref',all=>all?'contract:all':'contract:'+contractKey()];
const cache=[{},{}];
function candlesFor(i,a,tf,f,tag){const l=a[a.length-1],k=[tag,tf,a.length,l&&l.join()].join('|'),c=cache[i];if(c.k!==k){c.k=k;c.v=C.candles(a,tf,f);}return c.v;}
function series(i){
  const st=cfg.chart[i];
  if(i===0){const live=refSeries(),first=live.length?live[0][0]:Infinity,a=S.cbTrades.filter(x=>x[0]<first).concat(live);return{candles:C.mergeHistory(S.cbBars,candlesFor(0,a,st.tf,undefined,refKind()),st.tf),minPad:2,volume:null,
    empty:S.refBad?'No reference data — '+S.refState:'Waiting for Coinbase trades'};}
  const k=contractKey(),a=quotes(k),f=A.src==='bid'?x=>x[1]:A.src==='ask'?x=>x[2]:x=>(x[1]+x[2])/2,candles=candlesFor(1,a,st.tf,f,k+A.src);
  const first=candles.length?candles[0].t:Infinity;
  return{candles,minPad:.01,volume:S.vol[k]||null,line:(S.history[k]||[]).filter(p=>p[0]<first),empty:(current()?null:S.marketErrors[C.slug(A.duration,winStart(A.duration))])||'Waiting for the order book'};
}
function overlay(i,x,chart){
  if(i===0){
    const lines=[];for(const m of[5,15])for(const off of[0,-1]){const s=strike(m,off);if(s)lines.push([s.v,(off?'prev ':'')+m+'m strike',m===5?'#4fc3f7':'#ce93d8',off]);}
    if(+A.manual>0)lines.push([+A.manual,'manual strike','#ffffff',0]);
    for(const[v,label,col,off]of lines){const y=chart.y(v);x.strokeStyle=x.fillStyle=col;x.globalAlpha=off?.45:.85;x.setLineDash([6,4]);x.beginPath();x.moveTo(0,y);x.lineTo(chart.pw,y);x.stroke();x.setLineDash([]);x.textAlign='right';x.fillText(label+' '+v.toFixed(2),chart.pw-6,y-7);x.textAlign='left';x.globalAlpha=1;}
  }else if(engine){ /* paper fills of the AI and nothing else, to keep candles readable */
    const k=contractKey();
    for(const t of engine.s.trades.slice(-300))if(t.strategy.startsWith('ai:')&&t.slug+'|'+t.side===k){
      for(const[time,p,ch,col]of[[t.entryT,t.entry,'▲','#4ea1ff'],[t.t,t.exit,'▼','#ffd166']]){x.fillStyle=col;x.fillText(ch,chart.x(time)-4,chart.y(p));}}
  }
}
const fmt=[(v,step)=>v.toLocaleString('en-US',{minimumFractionDigits:step&&step>=1?0:2,maximumFractionDigits:2}),(v,step)=>(v*100).toFixed(step&&step>=.01?0:1)+'¢'];
function mkChart(i){
  const panel=$('p'+i);
  const draw=new Draw(store,keyFns[i],{
    active:d=>{activeDraw=d;},select:d=>{activeDraw=d;selbar();},
    tool:t=>{for(const d of draws)if(d.tool!==t){d.tool=t;d.pending=null;}toolUI(t);},
    askText:cb=>ask('Note text','',cb)});
  draw.magnet=A.magnet;draws[i]=draw;
  const chart=new Chart(panel.querySelector('.chart'),{
    settings:()=>cfg.chart[i],series:()=>series(i),fmt:fmt[i],overlay:(x,c)=>overlay(i,x,c),draw,
    onView:c=>{if(A.sync){const o=charts[1-i];if(o){Object.assign(o.view,{right:c.view.right,mspp:c.view.mspp,follow:c.view.follow,space:c.view.space});o.request();}}},
    onCross:(c,t)=>{const o=charts[1-i];if(o){o.cross=t==null?null:{t,own:false};o.request();}}});
  charts[i]=chart;
  const tf=panel.querySelector('.tf');
  const fill=()=>{const list=[...new Set([1,5,10,15,30,45,60,300,900,cfg.chart[i].tf])].sort((a,b)=>a-b);
    tf.innerHTML=list.map(s=>`<option value="${s}">${s<60||s%60?s+'s':s/60+'m'}</option>`).join('')+'<option value="custom">Custom…</option>';tf.value=cfg.chart[i].tf;};
  fill();
  const setTf=v=>{cfg.chart[i].tf=v;saveCfg();fill();chart.changed();};
  tf.onchange=()=>{if(tf.value!=='custom')return setTf(+tf.value);tf.value=cfg.chart[i].tf;ask('Candle length in seconds (1–3600)','',v=>{v=Math.round(+v);if(v>=1&&v<=3600)setTf(v);});};
  panel.querySelector('.livebtn').onclick=()=>chart.live();
  panel.querySelector('.max').onclick=()=>{const other=$('p'+(1-i)),on=!other.classList.contains('hide');other.classList.toggle('hide',on);$('splitter').classList.toggle('hide',on);};
  panel.querySelector('.cfg').onclick=()=>openSettings(i);
}
let drawQueued=false;
function dirty(){if(drawQueued)return;drawQueued=true;setTimeout(()=>{drawQueued=false;charts.forEach(c=>c.request());},200);}

/* ---------- UI ---------- */
function ask(label,value,cb){$('mlabel').textContent=label;$('minput').value=value;$('modal').hidden=false;$('minput').focus();
  const done=v=>{$('modal').hidden=true;cb(v);};
  $('mform').onsubmit=e=>{e.preventDefault();done($('minput').value.trim());};$('mcancel').onclick=()=>done('');}
function toolUI(t){for(const b of $('tools').querySelectorAll('[data-t]'))b.classList.toggle('on',b.dataset.t===t);}
function selbar(){const d=activeDraw&&activeDraw.selected();$('selbar').hidden=!d;if(!d)return;$('selColor').value=d.color;$('selWidth').value=d.width;
  $('selbar').querySelector('[data-a=lock]').textContent=d.locked?'Unlock':'Lock';}
function buildTools(){
  const extra=[['magnet','🧲','Magnet'],['undo','↶','Undo'],['redo','↷','Redo'],['show','👁','Show hidden']];
  $('tools').innerHTML=TOOLS.map(([t,i,n])=>`<button data-t="${t}" title="${n}" aria-label="${n}">${i}</button>`).join('')+extra.map(([a,i,n])=>`<button data-x="${a}" title="${n}" aria-label="${n}">${i}</button>`).join('');
  $('tools').onclick=e=>{const b=e.target.closest('button');if(!b)return;const d=activeDraw||draws[0];
    if(b.dataset.t){draws.forEach(x=>{x.tool=b.dataset.t;x.pending=null;});toolUI(b.dataset.t);}
    else if(b.dataset.x==='magnet'){A.magnet=!A.magnet;draws.forEach(x=>x.magnet=A.magnet);b.classList.toggle('on',A.magnet);saveCfg();}
    else if(b.dataset.x==='show')draws.forEach(x=>x.showAll());
    else d[b.dataset.x]();
    selbar();charts.forEach(c=>c.request());};
  $('tools').querySelector('[data-x=magnet]').classList.toggle('on',A.magnet);toolUI('cursor');
  $('toolbar').classList.toggle('closed',!A.tools);
  $('toggleTools').onclick=()=>{A.tools=!A.tools;saveCfg();$('toolbar').classList.toggle('closed',!A.tools);};
  $('selbar').onclick=e=>{const a=e.target.dataset&&e.target.dataset.a;if(!a||!activeDraw)return;
    if(a==='del')activeDraw.remove();if(a==='lock')activeDraw.toggle('locked');if(a==='hide')activeDraw.toggle('hidden');if(a==='pin')activeDraw.pinAll();selbar();charts.forEach(c=>c.request());};
  $('selColor').onchange=()=>{activeDraw.style('color',$('selColor').value);charts.forEach(c=>c.request());};
  $('selWidth').onchange=()=>{activeDraw.style('width',+$('selWidth').value);charts.forEach(c=>c.request());};
}
function splitter(){
  const apply=()=>{$('p0').style.flexGrow=A.split;$('p1').style.flexGrow=1-A.split;};apply();
  const s=$('splitter');s.onpointerdown=e=>{e.preventDefault();s.setPointerCapture(e.pointerId);
    s.onpointermove=ev=>{const r=$('charts').getBoundingClientRect();A.split=Math.max(.2,Math.min(.8,(ev.clientY-r.top)/r.height));apply();};
    s.onpointerup=s.onpointercancel=()=>{s.onpointermove=null;saveCfg();};};
}
const drawer=(title,html)=>{$('dtitle').textContent=title;$('dbody').innerHTML=html;$('drawer').hidden=false;};
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const row=(label,ctl)=>`<div class="row"><span>${label}</span>${ctl}</div>`;
const num=(k,v,st)=>`<input type="number" inputmode="decimal" data-k="${k}" value="${esc(v)}" step="${st||'any'}">`;
const chk=(k,v)=>`<input type="checkbox" data-k="${k}" ${v?'checked':''}>`;
const col=(k,v)=>`<input type="color" data-k="${k}" value="${v}">`;
const sel=(k,v,opts)=>`<select data-k="${k}">${opts.map(([o,l])=>`<option value="${o}" ${String(o)===String(v)?'selected':''}>${l}</option>`).join('')}</select>`;

function openSettings(i){
  if(i===undefined){
    const past=Object.keys(S.quotes).sort().reverse();
    drawer('Settings',`<h3>Data</h3>
    ${row('BTC chart source','Coinbase spot trades; minute OHLC + recent trades')}
    
    ${row('Manual strike (selected market)',num('app.manual',A.manual))}
    ${row('Official price history',chk('app.useHistory',A.useHistory))}
    ${row('Contract chart shows',sel('view',S.view||'',[['','Live market'],...past.map(k=>[esc(k),esc(k.replace('btc-updown-',''))])]))}
    <h3>Paper execution</h3>
    ${row('Shares per paper trade',num('app.shares',A.shares,1))}
    ${row('Taker fee rate',num('app.feeRate',A.feeRate,.001))}
    ${row('Order delay (ms)',num('app.latency',A.latency,50))}
    ${row('Extra slippage per share (0.01 = 1¢)',num('app.slip',A.slip,.001))}
    <p class="note">Fee = shares × rate × price × (1 − price). The market's own rate is used when it publishes one.</p>`);

  }else{
    const s=cfg.chart[i],p='chart.'+i+'.';
    drawer((i?'Contract':'BTC')+' chart',`<h3>Candles</h3>
    ${row('Up',col(p+'up',s.up))}${row('Down',col(p+'down',s.down))}${row('Up wick',col(p+'upWick',s.upWick))}${row('Down wick',col(p+'downWick',s.downWick))}
    ${row('Up border',col(p+'upBorder',s.upBorder))}${row('Down border',col(p+'downBorder',s.downBorder))}${row('Hollow up candles',chk(p+'hollow',s.hollow))}
    ${row('Body width (0.1–1)',num(p+'body',s.body,.05))}${row('Background',col(p+'bg',s.bg))}${row('Grid',col(p+'grid',s.grid))}
    <h3>Hull moving average</h3>${row('Show',chk(p+'hull',s.hull))}${row('Period',num(p+'hullN',s.hullN,1))}${row('Color',col(p+'hullColor',s.hullColor))}${row('Thickness',num(p+'hullW',s.hullW,.5))}
    <h3>Optional</h3>${row('EMA',chk(p+'ema',s.ema))}${row('EMA period',num(p+'emaN',s.emaN,1))}${row('Bollinger Bands',chk(p+'bb',s.bb))}
    ${row('Lower pane',sel(p+'pane',s.pane,[['none','None'],['rsi','RSI'],['macd','MACD'],['atr','ATR'],['volume','Volume']]))}
    ${row('Projection ghost candles',chk(p+'ghost',s.ghost))}`);
  }
}
$('dbody').addEventListener('change',e=>{
  const el=e.target,k=el.dataset.k,c=el.dataset.c;
  if(c){creds[c]=el.value.trim();ls.set('px3creds',creds);if(A.refMode==='polybolt')startReference();return;}
  if(!k)return;if(k==='view'){S.view=el.value||null;charts.forEach(c=>c.request());return;}
  let v=el.type==='checkbox'?el.checked:el.value;
  if(el.type==='number'&&k!=='app.manual'){v=+v;const lim={hullN:[2,500],emaN:[2,500],body:[.1,1],hullW:[.5,8],shares:[1,100000],feeRate:[0,.5],latency:[0,10000],slip:[0,.2]}[k.split('.').pop()];
    if(lim)v=Math.max(lim[0],Math.min(lim[1],v||0));el.value=v;}
  const path=k.split('.');let o=cfg;while(path.length>1)o=o[path.shift()];o[path[0]]=v;saveCfg();
  if(k==='app.refMode'||k==='app.refWindow')startReference();
  applyOptions();charts.forEach(c=>c.request());
});
function applyOptions(){if(engine)Object.assign(engine.o,{shares:A.shares,latency:A.latency,slip:A.slip,feeRate:A.feeRate});}

/* ---------- report ---------- */
const c2=v=>Number.isFinite(v)?(v<0?'−$':'$')+Math.abs(v).toFixed(2):'–';
const pct=v=>Number.isFinite(v)?(v*100).toFixed(1)+'%':'–';
function report(){
  const s=engine.s,p=s.pred,by={};for(const t of s.trades)(by[t.strategy]||(by[t.strategy]=[])).push(t);
  const rows=Object.entries(by).map(([k,v])=>[k,C.stats(v)]).sort((a,b)=>b[1].meanPerWindow-a[1].meanPerWindow);
  const table=list=>`<table><tr><th>Strategy</th><th>Trades</th><th>Win</th><th>Gross</th><th>Net</th><th>Max DD</th></tr>${list.map(([k,x])=>`<tr><td>${esc(k)}</td><td>${x.n}</td><td>${pct(x.winRate)}</td><td>${c2(x.gross)}</td><td>${c2(x.net)}</td><td>${c2(x.maxDD)}</td></tr>`).join('')||'<tr><td colspan="6">No completed paper trades</td></tr>'}</table>`;
  const ai=C.stats(engine.evalTrades()),every=C.stats(by['baseline:every-entry']||[]);
  const isStudy=k=>/^(hull-|btc-)/.test(k);const rules=rows.filter(r=>!isStudy(r[0])),hulls=rows.filter(r=>isStudy(r[0]));
  const study=['hull-reversal:','hull-cross:','btc-hull-cross:','btc-ema-cross:','btc-rsi-turn:','btc-macd-cross:','btc-band-reentry:'].map(pre=>{const h=engine.hullStudy(pre),name=pre.slice(0,-1);
    return h.best?`<p>${name}: chosen on earlier markets <b>${esc(h.best.k)}</b> (${c2(h.best.train.meanPerWindow)} per market). Later unseen markets: <b>${c2(h.best.test.meanPerWindow)}</b> per market over ${h.best.test.windows}.</p>`:`<p class="note">${name}: needs more markets (${h.windows} recorded, at least 20 with enough trades).</p>`;}).join('');
  const ll=Object.keys(s.leadlag).map(k=>{const r=engine.leadlagResult(k);return r?`<p>${esc(k)}: strongest at ${r.lag>0?'contract trails reference by '+r.lag+' s':r.lag<0?'contract leads by '+(-r.lag)+' s':'same second'} (correlation ${r.r.toFixed(2)}, ${r.n} seconds)</p>`:'';}).join('')||'<p class="note">Needs at least 5 minutes of both feeds.</p>';
  const age=a=>a&&a.length?((Date.now()-a[a.length-1][0])/1000).toFixed(0)+' s ago':'never';
  const legacy=ls.get('pxresearch',[]);
  drawer('Research',`<p id="learningLive"><b>${esc(engine.phase())}</b></p><p class="note">Paper only. No orders can be placed. Small samples prove nothing; a positive past result can still lose.</p>
  <h3>Model predictions (made before the outcome)</h3>
  ${row('Total',p.n)}${row('Correct / incorrect',p.correct+' / '+(p.n-p.correct))}${row('Accuracy',pct(p.correct/p.n))}${row('Accuracy of always saying "no profit"',pct(1-p.pos/p.n))}${row('Brier score (lower is better)',p.n?(p.brier/p.n).toFixed(4):'–')}
  <h3>AI paper trades (frozen model, unseen data)</h3>${row('Trades / market windows',ai.n+' / '+ai.windows)}${row('Gross profit',c2(ai.gross))}${row('Fees',c2(ai.fees))}${row('Net profit',c2(ai.net))}${row('Maximum drawdown',c2(ai.maxDD))}${row('Entry-anytime baseline, net per market',c2(every.meanPerWindow))}${row('AI, net per market',ai.windows?c2(ai.meanPerWindow):'–')}
  <h3>Learning progress</h3><p class="note">Scalping learns from live quotes and Coinbase returns without requiring a strike. Missing Polymarket strikes are never estimated. Training groups are non-overlapping 15-minute blocks.</p>${R.CONFIGS.map(c=>{const m=s.models[c.id],v=C.stats(s.val[c.id]);return row(esc(c.id),`<span>${m.windows} time blocks · ${m.n} labels · validation ${v.n?c2(v.meanPerWindow)+'/market over '+v.windows:'–'}</span>`);}).join('')}
  ${s.versions.map(v=>row('Model v'+v.version+(v.retired?' (retired)':''),`<span>${esc(v.config)}, frozen ${new Date(v.at).toLocaleString()}</span>`)).join('')}
  <h3>Best and worst</h3>${rows.length?row('Best',`<span>${esc(rows[0][0])} ${c2(rows[0][1].meanPerWindow)}/market (${rows[0][1].windows})</span>`)+row('Worst',`<span>${esc(rows[rows.length-1][0])} ${c2(rows[rows.length-1][1].meanPerWindow)}/market</span>`):'<p class="note">No trades yet.</p>'}
  <h3>Fixed rules (not AI) and baseline</h3>${table(rules)}
  <h3>Candle length × Hull period</h3>${study}<details><summary>All ${hulls.length} Hull results</summary>${table(hulls)}</details>
  <h3>Lead / lag</h3>${ll}
  <h3>Data quality</h3><p>${esc(S.cbHistoryState)} · 5m: ${current(5)?'found':'waiting'} · 15m: ${current(15)?'found':'waiting'} </p>${row('Reference feed',esc(S.refState))}${row('Last reference price',age(refSeries()))}${row('Order book',esc(S.bookState))}${row('Voided positions (data lost)',s.aborted.length)}${row('If voided were total losses',c2(s.aborted.reduce((a,x)=>a+x.worst,0)))}
  ${legacy.length?`<p class="note">${legacy.length} V2 observations are kept and exported, but not mixed in (they ignored depth and used a flat fee).</p>`:''}
  <h3>Export</h3><button id="exJson">All research (JSON)</button> <button id="exCsv">Paper trades (CSV)</button> <button id="exOld">Export pre-V5 research</button> <button id="reset">Reset learning</button>`);
  $('exOld').onclick=async()=>download('poly-x-pre-v5-research.json',JSON.stringify({coinbaseV4:await DB.get('researchCoinbase'),chainlinkV3:await DB.get('research'),v2:legacy},null,2),'application/json');
  $('exJson').onclick=()=>download('poly-x-research.json',JSON.stringify({exported:new Date().toISOString(),research:engine.s,v2:legacy,strikes:S.strikes,drawings,settings:cfg}),'application/json');
  $('exCsv').onclick=()=>{const h=['t','entryT','strategy','slug','side','minutes','entry','exit','hold','why','shares','gross','fees','net'];
    download('poly-x-trades.csv',[h.join(),...s.trades.map(t=>h.map(k=>t[k]).join())].join('\n'),'text/csv');};
  $('reset').onclick=()=>ask('Type RESET to erase all learned models and paper trades','',v=>{if(v==='RESET'){engine.s=R.freshState();engine.open=[];engine.mem={};engine.signals={};saveResearch();report();}});
}
function download(name,text,type){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),5000);}

/* ---------- loop ---------- */
function status(el,text,bad){el.textContent=text;el.classList.toggle('bad',bad);}
function second(){
  const now=Date.now();
  for(const m of[5,15]){ensureMarket(m,winStart(m,-1));ensureMarket(m,winStart(m));if(winStart(m,1)-now<60000)ensureMarket(m,winStart(m,1));}
  subscribe();applyOptions();S.marketError=current()?'':S.marketErrors[C.slug(A.duration,winStart(A.duration))]||'';
  if(reference&&reference.kind!==refKind())startReference();
  const m=current(),ref=refSeries(),last=ref[ref.length-1],stale=!last||now-last[0]>10000||!refReceived||now-refReceived>10000;
  if(!noteT||now-noteT>6000){const k=refWindow()?refWindow()+'s TWAP':'spot';
    status($('st0'),stale||S.refBad?(last&&stale?'STALE '+Math.round((now-last[0])/1000)+'s · ':'')+S.refState:`Coinbase spot · ${fmt[0](last[1])}`,stale||S.refBad);}
  const q=quotes(contractKey()),l=q[q.length-1],down=S.bookState!=='connected';
  const cb=m&&market.book(m.tokens[A.side]),bookFresh=cb&&cb.ready&&now-cb.t<10000&&!down;
  status($('st1'),S.view?'RECORDED, not live':!m?(S.marketErrors[C.slug(A.duration,winStart(A.duration))]||'Finding '+A.duration+'m'):down?'book '+S.bookState:bookFresh?'live':'waiting for fresh book',!S.view&&!bookFresh);
  $('bothQuotes').textContent=m?['UP','DOWN'].map(side=>{const b=market.book(m.tokens[side]),q=C.best(b);return side+' '+(b.ready&&!down&&now-b.t<10000&&Number.isFinite(q.bid)&&Number.isFinite(q.ask)?fmt[1](q.bid)+' / '+fmt[1](q.ask):'—');}).join(' · '):'Waiting for market';
  $('quote').textContent=l&&(S.view||bookFresh)?`Bid ${fmt[1](l[1])} · Ask ${fmt[1](l[2])}`:'';
  $('ctitle').textContent=(S.view?S.view.split('|')[1]+' '+S.view.split('|')[0].replace('btc-updown-',''):A.side+' '+A.duration+'m')+' contract';
  const left=Math.max(0,Math.ceil((winStart(A.duration,1)-now)/1000));$('countdown').textContent=Math.floor(left/60)+':'+String(left%60).padStart(2,'0');
  $('strikes').textContent=[5,15].map(n=>{const a=strike(n),b=strike(n,-1);return`${n}m ${a?fmt[0](a.v):'–'} (prev ${b?fmt[0](b.v):'–'})`;}).join('  ');
  const g=m&&engine&&engine.signals[key(m,A.side)],fresh=g&&now-g.t<6000&&!stale&&!S.refBad&&bookFresh,el=$('signal');
  el.textContent=!fresh?'NO TRADE'+(stale||!bookFresh?' · data warming':' · learning'):g.state==='SCALP NOW'?`SCALP NOW · +${(g.ev*100).toFixed(1)}¢ est · target ${g.exit.target*100}¢ stop ${g.exit.stop*100}¢ (paper)`:g.state;
  el.className='sig'+(fresh&&g.state==='SCALP NOW'?' go':fresh&&g.state==='WAIT'?' wait':'');
  tickResearch();if(!$('drawer').hidden&&$('dtitle').textContent==='Research'){const el=$('learningLive');if(el)el.textContent=engine.phase()+' · '+engine.s.pred.n+' resolved predictions · '+engine.open.length+' active paper experiments';}DB.flush();
  charts.forEach(c=>c.request());
}

async function init(){
  await DB.open();
  if(navigator.storage&&navigator.storage.persist)navigator.storage.persist().catch(()=>{});
  S.strikes=await DB.get('strikes')||{};
  const rs=await DB.get('researchCoinbaseV5');engine=new R.Engine(rs&&rs.version===3?rs:null);
  engine.onChange=()=>{dirtyResearch=true;};
  DB.prune(Date.now()-3*86400000);
  for(const x of await DB.since(Date.now()-24*3600000)){
    if(x.r)C.insertTick(S.ref[x.r]||(S.ref[x.r]=[]),x.t,x.v);else if(x.b!==undefined)quotes(x.k).push([x.t,x.b,x.a]);else(S.vol[x.k]||(S.vol[x.k]=[])).push([x.t,x.v]);}
  mkChart(0);mkChart(1);buildTools();splitter();
  const bidToggle=$('bidVisible'); const applyBid=()=>{ $('p0').classList.remove('hide'); $('p1').classList.toggle('hide',!A.bidVisible); $('splitter').classList.toggle('hide',!A.bidVisible);bidToggle.checked=A.bidVisible;charts.forEach(c=>c.request());};bidToggle.onchange=()=>{A.bidVisible=bidToggle.checked;saveCfg();applyBid();};applyBid();
  const sideUI=()=>{for(const b of $('side').children)b.classList.toggle('on',b.dataset.v===A.side);};
  $('duration').value=A.duration;$('src').value=A.src;sideUI();$('sync').classList.toggle('on',A.sync);
  const reselect=()=>{S.view=null;saveCfg();draws.forEach(d=>d.sel=null);selbar();charts[1].view.auto=true;charts[1].changed();second();};
  $('duration').onchange=()=>{A.duration=+$('duration').value;A.manual='';reselect();};
  $('side').onclick=e=>{const v=e.target.dataset.v;if(v){A.side=v;sideUI();reselect();}};
  $('src').onchange=()=>{A.src=$('src').value;saveCfg();charts[1].request();};
  $('sync').onclick=()=>{A.sync=!A.sync;saveCfg();$('sync').classList.toggle('on',A.sync);if(A.sync)charts[0].changed();};
  $('openSettings').onclick=()=>openSettings();$('openReport').onclick=report;$('closeDrawer').onclick=()=>{$('drawer').hidden=true;};
  startMarketFeed();startReference();Feeds.coinbaseHistory().then(h=>{S.cbBars=h.bars;S.cbTrades=h.trades;S.cbHistoryState=h.bars.length+' one-minute bars / '+h.trades.length+' actual recent trades';dirty();}).catch(()=>{S.cbHistoryState='unavailable; live collection continues';});second();setInterval(second,1000);
  setInterval(()=>{if(dirtyResearch||engine.s.pred.n)saveResearch();},60000);
  let lock=null;const wake=async()=>{try{lock=await navigator.wakeLock.request('screen');}catch(_){}};wake();
  const resume=()=>{market.restart();reference.restart();wake();};
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')resume();else{DB.flush();saveResearch();}});
  addEventListener('online',resume);addEventListener('pagehide',()=>{DB.flush();saveResearch();});
  if('serviceWorker'in navigator&&location.protocol==='https:')navigator.serviceWorker.register('sw.js').catch(()=>{});
  window.PX.app={S,cfg,charts,draws,drawings,get engine(){return engine;}};
}
init();
})();
