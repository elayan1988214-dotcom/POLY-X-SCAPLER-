/* Paper-only scalping research: executable fills, fixed-rule baselines, and an online-learned model.
   Everything is chronological: a decision uses only data already received; a label is learned only after it resolves. */
(function(g){'use strict';
const C=g.PX&&g.PX.C||require('./core.js');
const EXITS=[
  {id:'t3s3h30',target:.03,stop:.03,hold:30},{id:'t5s5h60',target:.05,stop:.05,hold:60},
  {id:'t8s5h90',target:.08,stop:.05,hold:90},{id:'t10s8h120',target:.10,stop:.08,hold:120}];
const HULL_TF=[10,15,30,45,60],HULL_N=[9,16,21,34,55,88,120];
const NF=23,NH=8,KINDS=['lin','net'];
/* every exit setting is learned by two model types; each pair ("config") is validated separately */
const CONFIGS=EXITS.flatMap(e=>KINDS.map(k=>({id:e.id+':'+k,exit:e,kind:k})));
const DEFAULTS={shares:20,feeRate:.05,latency:700,slip:0,every:2000,minTrainWindows:100,minValWindows:30,edge:.005,expiryGuard:10};

const sig=z=>1/(1+Math.exp(-Math.max(-30,Math.min(30,z))));
const dot=(a,b)=>{let s=0;for(let i=0;i<a.length;i++)s+=a[i]*b[i];return s;};
/* Seeded initial weights so results are reproducible. */
function rng(seed){return()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296-.5;};}
function newModel(kind){const m={kind:kind||'lin',n:0,windows:0,lastW:null,recent:[]};
  if(m.kind==='net'){const r=rng(7);m.h=Array.from({length:NH},()=>Array.from({length:NF},()=>r()*.6));m.w=new Array(NH+1).fill(0);m.r=new Array(NH+1).fill(0);}
  else{m.w=new Array(NF).fill(0);m.r=new Array(NF).fill(0);}
  return m;}
/* Two online heads: P(net>0) (logistic) and expected net per share. 'net' adds one tanh hidden layer. */
const hidden=(m,x)=>m.kind==='net'?[1,...m.h.map(h=>Math.tanh(dot(h,x)))]:x;
function predict(m,x){const z=hidden(m,x);return{p:sig(dot(m.w,z)),ev:dot(m.r,z)};}
function learn(m,x,net,w){
  const z=hidden(m,x),lr=.05/Math.sqrt(1+m.n/200),p=sig(dot(m.w,z)),ev=dot(m.r,z),y=net>0?1:0,norm=1+dot(z,z);
  const err=Math.max(-.2,Math.min(.2,ev-net));
  if(m.kind==='net'){for(let j=0;j<NH;j++){const g=(p-y)*m.w[j+1]*(1-z[j+1]**2)+err*m.r[j+1]*(1-z[j+1]**2);for(let i=0;i<x.length;i++)m.h[j][i]-=lr*(g*x[i]/norm+.0001*m.h[j][i]);}}
  for(let i=0;i<z.length;i++){m.w[i]-=lr*((p-y)*z[i]+.001*m.w[i]);m.r[i]-=lr*(err*z[i]/norm+.001*m.r[i]);}
  m.n++;m.seen=m.seen||{};if(!m.seen[w]){m.windows++;m.seen[w]=true;}
}
/* Timing: a moment qualifies only if it beats the edge AND ranks in the model's own best 20% of recent moments. */
function isMoment(m,ev,edge){if(m.recent.length<100)return false;const s=[...m.recent].sort((a,b)=>a-b);return ev>edge&&ev>=s[Math.floor(s.length*.8)];}

function freshState(){return{version:3,candidates:{},attempts:{},models:Object.fromEntries(CONFIGS.map(c=>[c.id,newModel(c.kind)])),
  frozen:null,versions:[],val:Object.fromEntries(CONFIGS.map(c=>[c.id,[]])),
  pred:{n:0,correct:0,pos:0,brier:0},trades:[],preds:[],aborted:[],leadlag:{}};}

class Engine{
  constructor(state,opts){this.s=state||freshState();this.o=Object.assign({},DEFAULTS,opts);this.open=[];this.mem={};this.onChange=()=>{};this.signals={};this.studyCache=new WeakMap();}

  /* f: {t, key, slug, minutes, side, end, ticks:[[t,bid,ask]], book, ref:[[t,v]], strike, otherMid, quality} */
  step(f){
    const now=f.t;this.manage(f);
    const m=this.mem[f.key]||(this.mem[f.key]={last:0,sig:{}});
    if(now-m.last<this.o.every)return;
    if(!f.quality.ok||!f.book.ready||(f.end-now)/1000<this.o.expiryGuard+15)return;
    const q=C.best(f.book);
    if(!Number.isFinite(q.bid)||!Number.isFinite(q.ask)||q.ask<=q.bid||q.ask>=.99||q.bid<=.01)return;
    const x=this.features(f,q);if(!x)return;
    m.last=now;
    const w=String(Math.floor(f.t/900000)*900000);
    /* 1. learned models: record every prediction before its outcome exists */
    const fr=this.s.frozen;let sigNow=null;
    for(const e of EXITS){
      const preds=KINDS.map(k=>{const id=e.id+':'+k,md=this.s.models[id],pr=predict(md,x);
        const candidate=this.s.candidates[id],eligible=candidate&&+w>candidate.trainThrough;
        if(eligible){candidate.blocks=candidate.blocks||{};candidate.blocks[w]=true;}
        const vp=eligible?predict(candidate.model,x):null;
        const signal=!!vp&&isMoment(candidate.model,vp.ev,this.o.edge);
        const busy=this.open.some(p=>p.key===f.key&&p.preds&&p.preds.some(a=>a.id===id&&a.signal));
        md.recent.push(+pr.ev.toFixed(5));if(md.recent.length>500)md.recent.shift();
        return{id,p:pr.p,ev:pr.ev,signal:signal&&!busy,trained:!!eligible,candidateAt:candidate?.trainThrough};});
      this.enter(f,{kind:'label',strategy:'model:'+e.id,exit:e,x,preds,w});
    }
    if(fr&&+w>fr.validThrough){const md=fr.model,pr=predict(md,x),go=isMoment(md,pr.ev,this.o.edge);
      const e=EXITS.find(e=>e.id===fr.config.split(':')[0]);
      sigNow={state:go?'SCALP NOW':'WAIT',ev:pr.ev,p:pr.p,exit:e};
      if(go&&!this.open.some(p=>p.kind==='eval'&&p.key===f.key))this.enter(f,{kind:'eval',strategy:'ai:'+fr.config+' v'+fr.version,exit:e,x,p:pr.p,ev:pr.ev,w});
    }
    this.signals[f.key]=Object.assign({t:now},sigNow||{state:'NO TRADE'});
    /* 2. fixed-rule comparisons (NOT AI) */
    for(const [name,hit,exit] of this.rules(f,q,m)){
      if(hit&&!this.open.some(p=>p.strategy===name&&p.key===f.key))this.enter(f,{kind:'base',strategy:name,exit:exit||EXITS[1],w});
    }
  }

  rules(f,q,m){
    const bids=f.ticks,out=[];
    const recent=sec=>bids.slice(C.lowerBound(bids,f.t-sec*1000,a=>a[0])).map(a=>a[1]);
    const last60=recent(60),hi=Math.max(...last60),lo=Math.min(...recent(20)),b=q.bid;
    out.push(['baseline:every-entry',true]);
    out.push(['rule:dip-recovery',q.ask<=.45&&hi-lo>=.08&&b-lo>=.02&&b-lo<=.05]);
    out.push(['rule:momentum',last60.length>5&&b-recent(15)[0]>=.04]);
    out.push(['rule:high-probability',q.ask>=.80&&q.ask<=.93&&b>=recent(30)[0]]);
    for(const tf of HULL_TF)for(const [name,raw] of [['bid',bids],['btc',f.ref]]){
      const stamp=name+':'+tf,closed=Math.floor(f.t/(tf*1000))*tf*1000;
      if(m.sig[stamp]===closed)continue;m.sig[stamp]=closed;
      const cs=this.closedBars(raw,f.t,tf),dir=name==='btc'&&f.side==='DOWN'?-1:1;
      const close=cs.map(c=>c.c);
      for(const n of HULL_N){
        if(cs.length<n+Math.round(Math.sqrt(n))+2)continue;
        const h=C.hma(close,n),i=h.length-1,id=tf+'s/'+n;
        const up=h[i]>h[i-1]&&h[i-1]<=h[i-2],cross=dir*(close[i]-h[i])>0&&dir*(close[i-1]-h[i-1])<=0;
        if(name==='bid'){out.push(['hull-reversal:'+id,up]);out.push(['hull-cross:'+id,cross]);}
        else out.push(['btc-hull-cross:'+id,cross]);
      }
    }
    for(const tf of HULL_TF){
      const cs=this.closedBars(f.ref,f.t,tf);
      if(cs.length<10)continue;
      const j=cs.length-1,stamp='extra:'+tf,dir=f.side==='UP'?1:-1;
      if(m.sig[stamp]===cs[j].t)continue;m.sig[stamp]=cs[j].t;
      const close=cs.map(c=>c.c),cross=(a,b)=>dir*(a[j]-b[j])>0&&dir*(a[j-1]-b[j-1])<=0;
      for(const [fast,slow] of [[5,13],[9,26],[12,50]])out.push(['btc-ema-cross:'+tf+'s/'+fast+'/'+slow,cross(C.ema(close,fast),C.ema(close,slow))]);
      for(const n of [7,14,21]){const r=C.rsi(close,n);out.push(['btc-rsi-turn:'+tf+'s/'+n,dir===1?r[j]>=30&&r[j-1]<30:r[j]<=70&&r[j-1]>70]);}
      for(const [fast,slow,signal] of [[5,13,5],[12,26,9]]){const d=C.macd(close,fast,slow,signal);out.push(['btc-macd-cross:'+tf+'s/'+fast+'/'+slow+'/'+signal,cross(d.line,d.signal)]);}
      for(const n of [10,20,34]){const b=C.bollinger(close,n);out.push(['btc-band-reentry:'+tf+'s/'+n,dir===1?close[j]>=b.lo[j]&&close[j-1]<b.lo[j-1]:close[j]<=b.up[j]&&close[j-1]>b.up[j-1]]);}
    }
    return out;
  }

  closedBars(raw,t,tf){
    let cache=this.studyCache.get(raw);if(!cache){cache={};this.studyCache.set(raw,cache);}
    const end=Math.floor(t/(tf*1000))*tf*1000;
    if(cache[tf]?.end===end)return cache[tf].bars;
    const lo=C.lowerBound(raw,end-150*tf*1000,a=>a[0]),hi=C.lowerBound(raw,end,a=>a[0]);
    const bars=C.candles(raw.slice(lo,hi),tf);cache[tf]={end,bars};return bars;
  }
  /* slope of a short Hull on 5 s candles, scaled and clipped */
  hullSlope(ticks,t,pick,scale){
    const cs=C.candles(ticks.slice(C.lowerBound(ticks,t-5000*40,a=>a[0])),5,pick);if(cs.length<28)return 0;
    const h=C.hma(cs.map(c=>c.c),21),d=h[h.length-1]-h[h.length-2];return Number.isFinite(d)?Math.max(-3,Math.min(3,d*scale*10)):0;
  }
  features(f,q){
    const t=f.t,a=f.ticks,at=sec=>{const i=C.lowerBound(a,t-sec*1000+1,x=>x[0])-1;return i>=0&&t-sec*1000-a[i][0]<=10000?a[i][1]:null;};
    const b2=at(2),b5=at(5),b10=at(10),b15=at(15),b30=at(30),b60=at(60);
    const r=f.ref,ra=sec=>{const i=C.lowerBound(r,t-sec*1000+1,x=>x[0])-1;return i>=0&&t-sec*1000-r[i][0]<=10000?r[i][1]:null;};
    const rNow=r.length&&Math.abs(t-r[r.length-1][0])<10000?r[r.length-1][1]:null,r2=ra(2),r5=ra(5),r15=ra(15),r60=ra(60);
    if(b15===null||rNow===null||r15===null||!(rNow>0))return null;
    const last=a.slice(C.lowerBound(a,t-60000,x=>x[0])).map(x=>x[1]);
    const hi=Math.max(...last),lo=Math.min(...last),dir=f.side==='UP'?1:-1,c=v=>Number.isFinite(v)?Math.max(-3,Math.min(3,v)):0,bp=1e4/rNow;
    const rem=(f.end-t)/(f.minutes*60000);
    // Strike-independent model. Missing long lookbacks are masked, never impersonated as a strike.
    return[1,q.ask-.5,(q.ask-q.bid)*10,c((q.bid-(b5??q.bid))*10),c((q.bid-(b30??q.bid))*10),c((q.bid-(b60??q.bid))*10),
      c((q.bid-lo)*10),c((hi-q.bid)*10),c(dir*(rNow-r15)*bp),c(dir*(rNow-r15)*bp/5),c(dir*(rNow-(r60??rNow))*bp/10),
      rem,(q.bidSize-q.askSize)/(q.bidSize+q.askSize||1),Number.isFinite(f.otherMid)?c((f.otherMid-(q.bid+q.ask)/2)*3):0,
      c(dir*(rNow-(r2??rNow))*bp),c(dir*(rNow-(r5??rNow))*bp/2),
      this.hullSlope(a,t,p=>p[1],10),c(dir*this.hullSlope(r,t,p=>p[1]*bp,.1)),
      c((q.bid-(b2??q.bid))*20),c(((b2??q.bid)-(b10??q.bid))*10),b30===null?0:1,b60===null?0:1,r60===null?0:1];
  }

  enter(f,p){Object.assign(p,{key:f.key,slug:f.slug,minutes:f.minutes,side:f.side,end:f.end,decided:f.t,state:'pending',shares:this.o.shares,slip:this.o.slip,latency:this.o.latency,feeRate:Number.isFinite(f.feeRate)?f.feeRate:this.o.feeRate});this.open.push(p);}

  /* Fills happen on the first book seen at least `latency` ms after the decision. */
  manage(f){
    const now=f.t;let changed=false,A=null,B=null,memo={};
    const fill=(side,n)=>{const k=side+n;if(k in memo)return memo[k];if(side==='a')A=A||C.levels(f.book.asks,false);else B=B||C.levels(f.book.bids,true);return memo[k]=C.walk(side==='a'?A:B,n);};
    this.open=this.open.filter(p=>{
      if(p.key!==f.key)return true;
      if(!f.quality.ok){this.abort(p,'data lost');return false;}
      if(p.state==='pending'){
        if(now-p.decided<p.latency)return true;
        if(now-p.decided>p.latency+5000)return false;
        const px=fill('a',p.shares);
        if(px===null)return false;
        p.entry=Math.min(.999,px+p.slip);p.entryT=now;p.state='open';return true;
      }
      const bid=fill('b',p.shares),left=(p.end-now)/1000;
      if(p.state==='open'){
        let why=null;
        if(bid!==null&&bid>=p.entry+p.exit.target)why='target';
        else if(bid===null?false:bid<=p.entry-p.exit.stop)why='stop';
        else if(now-p.entryT>=p.exit.hold*1000)why='time';
        else if(left<=this.o.expiryGuard)why='expiry';
        if(!why)return true;
        p.state='exiting';p.why=why;p.exitAt=now;return true;
      }
      if(now-p.exitAt<p.latency&&left>0)return true;
      if(bid===null&&left>0)return true; /* no buyers: still holding */
      this.close(p,bid===null?0:Math.max(0,bid-p.slip),now);changed=true;return false;
    });
    if(changed)this.onChange();
  }

  abort(p,why){if(p.state!=='pending'){
      this.s.aborted.push({t:p.entryT,strategy:p.strategy,slug:p.slug,side:p.side,why,worst:-(p.entry*p.shares+C.fee(p.shares,p.entry,p.feeRate))});
      if(this.s.aborted.length>2000)this.s.aborted.shift();
      if(p.kind==='label')for(const pr of p.preds||[])if(pr.signal&&pr.trained&&this.s.candidates[pr.id]?.trainThrough===pr.candidateAt){const worst=-(p.entry*p.shares+C.fee(p.shares,p.entry,p.feeRate));this.s.val[pr.id].push({w:p.w,t:Date.now(),net:worst,gross:worst,fees:0,censored:true});}}}
  /* Called for a market that has ended with positions still unfilled or open. */
  expire(now){this.open=this.open.filter(p=>{if(now<p.end+3000)return true;this.abort(p,'market ended without an executable bid update');return false;});this.promote(now);}

  close(p,exit,now){
    const fees=C.fee(p.shares,p.entry,p.feeRate)+(exit>0?C.fee(p.shares,exit,p.feeRate):0);
    const gross=(exit-p.entry)*p.shares,net=gross-fees,perShare=net/p.shares;
    const rec={t:now,entryT:p.entryT,strategy:p.strategy,slug:p.slug,w:p.w,side:p.side,minutes:p.minutes,entry:p.entry,exit,hold:(now-p.entryT)/1000,why:p.why,shares:p.shares,gross,fees,net};
    if(p.kind==='label'){
      for(const pr of p.preds){
        const md=this.s.models[pr.id],st=this.s.pred;
        st.n++;if((pr.p>.5)===(net>0))st.correct++;if(net>0)st.pos++;st.brier+=(pr.p-(net>0?1:0))**2;
        this.s.preds.push({t:p.decided,resolved:now,slug:p.slug,side:p.side,config:pr.id,p:+pr.p.toFixed(4),ev:+pr.ev.toFixed(5),net:+perShare.toFixed(5),signal:pr.signal});
        /* walk-forward validation: the trade this model WOULD have taken, decided before learning this label */
        const v=this.s.val[pr.id];
        if(pr.signal&&pr.trained&&this.s.candidates[pr.id]?.trainThrough===pr.candidateAt)v.push(rec);
        if(v.length>3000)v.shift();
        learn(md,p.x,perShare,p.w);
        if(!this.s.candidates[pr.id]&&md.windows>=this.o.minTrainWindows){this.s.candidates[pr.id]={model:JSON.parse(JSON.stringify(md)),trainThrough:Math.floor(now/900000)*900000,blocks:{}};}
      }
      if(this.s.preds.length>20000)this.s.preds.splice(0,2000);
      this.promote(now);
    }else{this.s.trades.push(rec);if(this.s.trades.length>30000)this.s.trades.splice(0,3000);this.demote();}
  }

  /* Freeze a model only after training AND a positive lower bound on later, unseen windows.
     z=2.5 corrects for testing eight configurations at once. */
  promote(now){
    if(this.s.frozen)return;
    const group=Math.floor(now/900000)*900000;
    for(const c of CONFIGS){
      const candidate=this.s.candidates[c.id];if(!candidate)continue;
      const blocks=Object.keys(candidate.blocks||{}).filter(w=>+w<group).sort((a,b)=>+a-+b);
      if(blocks.length<this.o.minValWindows)continue;
      const chosen=blocks.slice(0,this.o.minValWindows),selected=new Set(chosen);
      const records=this.s.val[c.id].filter(x=>selected.has(x.w));
      // Zero-trade blocks are part of the validation denominator.
      for(const w of chosen)if(!records.some(r=>r.w===w))records.push({w,t:+w,net:0,gross:0,fees:0});
      const st=C.stats(records),attempt=(this.s.attempts[c.id]||0)+1;
      this.s.attempts[c.id]=attempt;
      const z=2.75+Math.sqrt(2*Math.log(attempt));
      if(st.windows>=this.o.minValWindows&&C.lowerBound95(st,z)>0&&records.some(r=>r.net!==0)){
        const version=this.s.versions.length+1;
        this.s.frozen={version,config:c.id,at:now,model:JSON.parse(JSON.stringify(candidate.model)),validThrough:group,validation:st};
        this.s.versions.push(this.s.frozen);return;
      }
      // Failed holdout: archive summary, discard the candidate, and wait for fresh later data.
      this.s.lastReject=this.s.lastReject||{};this.s.lastReject[c.id]={attempt,at:now,windows:st.windows,net:st.net};
      this.s.val[c.id]=[];
      this.s.candidates[c.id]={model:JSON.parse(JSON.stringify(this.s.models[c.id])),trainThrough:group,blocks:{}};
    }
  }
  demote(){
    const f=this.s.frozen;if(!f)return;
    const st=C.stats(this.evalTrades(f.version));
    if(st.windows>=this.o.minValWindows&&st.meanPerWindow+1.645*st.se<0){
      f.retired=Date.now();this.s.frozen=null;for(const c of CONFIGS)this.s.val[c.id]=[];this.s.candidates={};}
  }
  evalTrades(v){return this.s.trades.filter(t=>t.strategy.startsWith('ai:')&&(v===undefined||t.strategy.endsWith(' v'+v)));}

  phase(){
    if(this.s.frozen)return'Final evaluation: frozen model v'+this.s.frozen.version+' on unseen live data';
    const w=Math.max(...CONFIGS.map(c=>this.s.models[c.id].windows));
    if(w<this.o.minTrainWindows)return`Training: ${w}/${this.o.minTrainWindows} 15m time blocks. NO TRADE`;
    return'Validation: fixed candidates on later time blocks. NO TRADE until evidence passes';
  }

  /* Choose Hull settings on the earlier 70% of windows; report them on the later 30%. */
  hullStudy(prefix){
    const tr=this.s.trades.filter(t=>t.strategy.startsWith(prefix)),ws=[...new Set(tr.map(t=>t.w.split('-').pop()))].sort();
    if(ws.length<20)return{windows:ws.length};
    const cut=ws[Math.floor(ws.length*.7)],by={};
    for(const t of tr){const k=t.strategy.slice(prefix.length);(by[k]||(by[k]={a:[],b:[]}))[t.w.split('-').pop()<cut?'a':'b'].push(t);}
    let best=null;for(const [k,v] of Object.entries(by)){const s=C.stats(v.a);if(s.windows>=10&&(!best||s.meanPerWindow>best.train.meanPerWindow))best={k,train:s,test:C.stats(v.b)};}
    return{windows:ws.length,best};
  }

  /* Correlation of 1 s reference returns with 1 s contract mid changes, lags -10..+10 s. */
  leadlag(ref,ticks,side,id){
    const L=this.s.leadlag[id]||(this.s.leadlag[id]={done:0,acc:{}});
    if(!ref.length||!ticks.length)return;
    const end=Math.floor(Math.min(ref[ref.length-1][0],ticks[ticks.length-1][0])/1000)-11;
    const start=Math.max(L.done+1,Math.floor(Math.max(ref[0][0],ticks[0][0])/1000)+11,end-300);
    const val=(a,s,f)=>{const i=C.lowerBound(a,s*1000+1,x=>x[0])-1;return i>=0&&s*1000-a[i][0]<5000?f(a[i]):NaN;};
    const mid=x=>(x[1]+x[2])/2,dir=side==='UP'?1:-1;
    for(let s=start;s<=end;s++){
      const dr=dir*(val(ref,s,x=>x[1])-val(ref,s-1,x=>x[1]));
      for(let lag=-10;lag<=10;lag++){
        const dm=val(ticks,s+lag,mid)-val(ticks,s+lag-1,mid);
        if(!Number.isFinite(dr)||!Number.isFinite(dm))continue;
        const a=L.acc[lag]||(L.acc[lag]=[0,0,0,0]);a[0]+=dr*dm;a[1]+=dr*dr;a[2]+=dm*dm;a[3]++;
      }
      L.done=s;
    }
  }
  leadlagResult(id){
    const L=this.s.leadlag[id];if(!L)return null;let best=null;
    for(const [lag,a] of Object.entries(L.acc)){if(a[3]<300||!a[1]||!a[2])continue;const r=a[0]/Math.sqrt(a[1]*a[2]);
      if(!best||r>best.r)best={lag:+lag,r,n:a[3]};}
    return best;
  }
}
const api={Engine,freshState,EXITS,CONFIGS,isMoment,NF,predict,learn,newModel,DEFAULTS};
g.PX=g.PX||{};g.PX.R=api;if(typeof module!=='undefined')module.exports=api;
})(typeof globalThis!=='undefined'?globalThis:this);
