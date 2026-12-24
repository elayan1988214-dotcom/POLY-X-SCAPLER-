/* Pure market math. No DOM, no network. Tested by tests/test_core.js */
(function(g){'use strict';
const C={};
C.WINDOW=m=>m*60000;
C.windowStart=(t,minutes)=>Math.floor(t/(minutes*60000))*minutes*60000;
C.slug=(minutes,start)=>`btc-updown-${minutes}m-${start/1000}`;
C.MAX_TICKS=200000;

/* Time-sorted tick series [t,value]. Snapshot replays after reconnect must not duplicate. */
C.insertTick=function(arr,t,v){
  if(!Number.isFinite(t)||!Number.isFinite(v))return false;
  const n=arr.length;
  if(!n||t>arr[n-1][0])arr.push([t,v]);
  else{const i=C.lowerBound(arr,t,x=>x[0]);
    if(arr[i]&&arr[i][0]===t){if(arr[i][1]===v)return false;arr[i]=[t,v];}else arr.splice(i,0,[t,v]);}
  if(arr.length>C.MAX_TICKS)arr.splice(0,arr.length-C.MAX_TICKS);
  return true;
};
C.lowerBound=function(a,x,key){let lo=0,hi=a.length;while(lo<hi){const m=(lo+hi)>>1;if(key(a[m])<x)lo=m+1;else hi=m;}return lo;};

/* OHLC from ticks [t,v,(volume)]. Empty intervals stay empty: nothing is forward-filled. */
C.candles=function(ticks,sec,pick){
  const step=sec*1000,out=[];let c=null;pick=pick||(x=>x[1]);
  for(const x of ticks){const v=pick(x);if(!Number.isFinite(v))continue;
    const k=Math.floor(x[0]/step)*step;
    if(!c||c.t!==k){c={t:k,o:v,h:v,l:v,c:v,n:1};out.push(c);}
    else{if(v>c.h)c.h=v;if(v<c.l)c.l=v;c.c=v;c.n++;}}
  return out;
};

C.mergeHistory=function(bars,live,sec){
  if(sec%60!==0)return live;
  const step=sec*1000, m=new Map(),first=live.length?live[0].t:Infinity;
  for(const b of bars){const t=Math.floor(b.t/step)*step;if(t+step>first)continue;
    const a=m.get(t);if(!a)m.set(t,{...b,t});else{a.h=Math.max(a.h,b.h);a.l=Math.min(a.l,b.l);a.c=b.c;}}
  return [...m.values(),...live].sort((a,b)=>a.t-b.t);
};
C.wma=function(a,n){const out=new Array(a.length).fill(NaN),d=n*(n+1)/2;
  for(let i=n-1;i<a.length;i++){let s=0;for(let j=0;j<n;j++)s+=a[i-j]*(n-j);out[i]=s/d;}return out;};
C.hma=function(a,n){n=Math.max(2,Math.floor(n));
  const half=C.wma(a,Math.max(1,Math.floor(n/2))),full=C.wma(a,n),raw=[];
  for(let i=n-1;i<a.length;i++)raw.push(2*half[i]-full[i]);
  const s=C.wma(raw,Math.max(1,Math.round(Math.sqrt(n)))),out=new Array(a.length).fill(NaN);
  for(let i=0;i<s.length;i++)out[i+n-1]=s[i];return out;};
C.ema=function(a,n){const out=new Array(a.length).fill(NaN);if(a.length<n)return out;
  let e=0;for(let i=0;i<n;i++)e+=a[i];e/=n;out[n-1]=e;const k=2/(n+1);
  for(let i=n;i<a.length;i++){e+=(a[i]-e)*k;out[i]=e;}return out;};
C.rsi=function(a,n){const out=new Array(a.length).fill(NaN);if(a.length<=n)return out;
  let up=0,dn=0;for(let i=1;i<=n;i++){const d=a[i]-a[i-1];if(d>0)up+=d;else dn-=d;}up/=n;dn/=n;
  const f=()=>dn===0?(up===0?50:100):100-100/(1+up/dn);out[n]=f();
  for(let i=n+1;i<a.length;i++){const d=a[i]-a[i-1];up=(up*(n-1)+Math.max(d,0))/n;dn=(dn*(n-1)+Math.max(-d,0))/n;out[i]=f();}return out;};
C.macd=function(a,f=12,s=26,sig=9){const ef=C.ema(a,f),es=C.ema(a,s),line=a.map((_,i)=>ef[i]-es[i]);
  const first=line.findIndex(Number.isFinite),signal=new Array(a.length).fill(NaN);
  if(first>=0){C.ema(line.slice(first),sig).forEach((v,i)=>signal[first+i]=v);}
  return{line,signal,hist:line.map((v,i)=>v-signal[i])};};
C.atr=function(cs,n){const out=new Array(cs.length).fill(NaN);if(cs.length<n)return out;
  const tr=cs.map((c,i)=>i?Math.max(c.h-c.l,Math.abs(c.h-cs[i-1].c),Math.abs(c.l-cs[i-1].c)):c.h-c.l);
  let a=0;for(let i=0;i<n;i++)a+=tr[i];a/=n;out[n-1]=a;
  for(let i=n;i<cs.length;i++){a=(a*(n-1)+tr[i])/n;out[i]=a;}return out;};
C.bollinger=function(a,n=20,k=2){const mid=new Array(a.length).fill(NaN),up=mid.slice(),lo=mid.slice();
  for(let i=n-1;i<a.length;i++){let s=0;for(let j=0;j<n;j++)s+=a[i-j];const m=s/n;let v=0;for(let j=0;j<n;j++)v+=(a[i-j]-m)**2;
    const sd=Math.sqrt(v/n);mid[i]=m;up[i]=m+k*sd;lo[i]=m-k*sd;}return{mid,up,lo};};

/* Order book: maps price->size. */
C.newBook=()=>({bids:new Map(),asks:new Map(),t:0,ready:false});
C.applySnapshot=function(b,bids,asks,t){b.bids.clear();b.asks.clear();
  for(const l of bids||[])if(+l.size>0)b.bids.set(+l.price,+l.size);
  for(const l of asks||[])if(+l.size>0)b.asks.set(+l.price,+l.size);b.t=t;b.ready=true;};
C.applyChange=function(b,price,size,side,t){const m=String(side).toUpperCase()==='BUY'?b.bids:b.asks;
  if(+size>0)m.set(+price,+size);else m.delete(+price);b.t=t;};
C.levels=(map,desc)=>[...map].sort((x,y)=>desc?y[0]-x[0]:x[0]-y[0]);
C.best=function(b){let bid=NaN,ask=NaN,bs=0,as=0;
  for(const [p,s] of b.bids)if(!(p<=bid)){bid=p;bs=s;}
  for(const [p,s] of b.asks)if(!(p>=ask)){ask=p;as=s;}
  return{bid,ask,bidSize:bs,askSize:as};};
/* Volume-weighted price to fill `shares` against sorted levels; null if the book is too thin. */
C.walk=function(levels,shares){let left=shares,cost=0;
  for(const [p,s] of levels){const q=Math.min(left,s);cost+=q*p;left-=q;if(left<=1e-9)return cost/shares;}return null;};
/* Polymarket taker fee in USDC: shares*rate*p*(1-p), 5 decimals. */
C.fee=(shares,p,rate)=>Math.round(shares*rate*p*(1-p)*1e5)/1e5;

/* Summary of a list of trades {net,gross,w(window id),t} in chronological order. */
C.stats=function(tr){let net=0,gross=0,fees=0,wins=0,peak=0,dd=0;const byW=new Map();
  for(const x of tr){net+=x.net;gross+=x.gross;fees+=x.fees;if(x.net>0)wins++;
    peak=Math.max(peak,net);dd=Math.max(dd,peak-net);byW.set(x.w,(byW.get(x.w)||0)+x.net);}
  const v=[...byW.values()],k=v.length,mean=k?v.reduce((a,b)=>a+b,0)/k:0;
  const sd=k>1?Math.sqrt(v.reduce((a,b)=>a+(b-mean)**2,0)/(k-1)):0;
  return{n:tr.length,wins,winRate:tr.length?wins/tr.length:NaN,net,gross,fees,maxDD:dd,windows:k,meanPerWindow:mean,se:k>1?sd/Math.sqrt(k):Infinity};};
/* One-sided lower confidence bound on net per market window (windows, not trades, are the sample). */
C.lowerBound95=(s,z=1.645)=>s.windows>1?s.meanPerWindow-z*s.se:-Infinity;
g.PX=g.PX||{};g.PX.C=C;if(typeof module!=='undefined')module.exports=C;
})(typeof globalThis!=='undefined'?globalThis:this);
