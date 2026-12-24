/* Official Polymarket endpoints only. No exchange fallback of any kind. */
(function(g){'use strict';
const C=g.PX.C;
const URLS={gamma:'https://gamma-api.polymarket.com/markets?slug=',history:'https://data-api.polymarket.com/v2/prices-history',
  clob:'wss://ws-subscriptions-clob.polymarket.com/ws/market',polybolt:'wss://ws-live-v2.polymarket.com/ws',rtds:'wss://ws-live-data.polymarket.com'};

/* Reconnecting socket with heartbeat and silence watchdog. */
class Sock{
  constructor(o){this.o=o;this.tries=0;this.closed=false;this.last=0;this.open();}
  open(){
    if(this.closed)return;clearTimeout(this.timer);
    let ws;try{ws=new WebSocket(this.o.url);}catch(e){this.o.state('error: '+e.message);return this.retry();}
    this.ws=ws;
    ws.onopen=()=>{this.last=Date.now();this.o.state('connected');this.o.onopen(this);clearInterval(this.hb);
      this.hb=setInterval(()=>{if(Date.now()-this.last>this.o.silence){this.o.state('silent, reconnecting');this.restart();return;}if(this.o.ping)this.send(this.o.ping);},this.o.every);};
    ws.onmessage=e=>{if(ws!==this.ws)return;this.last=Date.now();if(e.data==='PONG'||e.data==='pong'||!e.data)return;
      let m;try{m=JSON.parse(e.data);}catch(_){return;}this.tries=0;this.o.onmsg(m,this);};
    ws.onclose=e=>{if(ws!==this.ws)return;clearInterval(this.hb);this.o.state('disconnected'+(e.code?' ('+e.code+')':''));this.o.onclose&&this.o.onclose(e.code);this.retry();};
    ws.onerror=()=>{};
  }
  retry(){if(this.closed||this.o.noRetry)return;clearTimeout(this.timer);this.timer=setTimeout(()=>this.open(),Math.min(30000,1000*2**this.tries++));}
  restart(){const ws=this.ws;this.ws=null;clearInterval(this.hb);if(ws)ws.close();this.o.onclose&&this.o.onclose(0);this.open();}
  send(x){if(this.ws&&this.ws.readyState===1)this.ws.send(typeof x==='string'?x:JSON.stringify(x));}
  close(){this.closed=true;clearTimeout(this.timer);clearInterval(this.hb);const ws=this.ws;this.ws=null;if(ws){ws.onopen=ws.onmessage=ws.onclose=null;ws.close();}}
}

const arr=x=>typeof x==='string'?JSON.parse(x):x;
async function lookupMarket(minutes,start){
  const slug=C.slug(minutes,start),base='https://gamma-api.polymarket.com';
  let m=null,event=null,lastError='not listed';
  for(const path of ['/markets?slug='+slug,'/markets/slug/'+slug,'/events/slug/'+slug]){
    try{const r=await fetch(base+path,{cache:'no-store',signal:typeof AbortSignal.timeout==='function'?AbortSignal.timeout(8000):undefined});
      if(!r.ok){lastError='HTTP '+r.status;continue;}
      const data=await r.json();
      if(path.startsWith('/events/')){event=data;m=(data.markets||[]).find(x=>x.slug===slug)||null;}
      else m=(Array.isArray(data)?data:[data]).find(x=>x&&x.slug===slug)||null;
      if(m)break;
    }catch(e){lastError=e.message;}
  }
  if(!m)throw Error(minutes+'m market unavailable ('+lastError+')');
  if(m.closed===true&&start+minutes*60000>Date.now())throw Error(minutes+'m market already closed');
  const ids=arr(m.clobTokenIds),names=arr(m.outcomes).map(s=>s.toUpperCase());
  const up=ids[names.indexOf('UP')],down=ids[names.indexOf('DOWN')];
  if(!up||!down)throw Error('UP/DOWN outcomes missing for '+slug);
  const meta=m.eventMetadata||(m.events&&m.events[0]&&m.events[0].eventMetadata)||(event&&event.eventMetadata);
  let published=[m.priceToBeat,meta&&meta.priceToBeat].map(Number).find(v=>Number.isFinite(v)&&v>0);
  if(published==null&&!event){try{const r=await fetch(base+'/events/slug/'+slug,{cache:'no-store',signal:typeof AbortSignal.timeout==='function'?AbortSignal.timeout(5000):undefined});if(r.ok){const e=await r.json();if(e.slug===slug||(e.markets||[]).some(x=>x.slug===slug)){const v=Number(e.eventMetadata?.priceToBeat);if(v>0&&Number.isFinite(v))published=v;}}}catch(_){}}
  const src=m.resolutionSource||(m.events&&m.events[0]&&m.events[0].resolutionSource)||'';
  const tw=/twap-?(\d+)s/i.exec(src+' '+(m.description||''));
  return{slug,minutes,start,end:start+minutes*60000,tokens:{UP:up,DOWN:down},source:src,
    window:tw?+tw[1]:(/data\.chain\.link/i.test(src)?0:null), /* TWAP seconds, 0 = spot stream, null = unknown */
    feeRate:m.feeSchedule&&Number.isFinite(+m.feeSchedule.rate)?+m.feeSchedule.rate:null,
    priceToBeat:published??null};
}
async function history(token){
  const r=await fetch(URLS.history+'?token_id='+encodeURIComponent(token)+'&interval=1d&bucket_seconds=60');
  if(!r.ok)throw Error('history HTTP '+r.status);
  return((await r.json()).data||[]).map(p=>[+p.timestamp<1e12?p.timestamp*1000:+p.timestamp,+p.price]).filter(p=>p[1]>=0&&p[1]<=1);
}

async function coinbaseHistory(){
  const base='https://api.exchange.coinbase.com/products/BTC-USD/';
  const get=async path=>{const r=await fetch(base+path,{cache:'no-store'});if(!r.ok)throw Error('Coinbase history HTTP '+r.status);return r.json();};
  const result=await Promise.allSettled([get('candles?granularity=60'),get('trades?limit=1000')]);
  const bars=result[0].status==='fulfilled'&&Array.isArray(result[0].value)?result[0].value.filter(x=>Array.isArray(x)&&x.length>=5&&x.slice(0,5).every(Number.isFinite)).map(x=>({t:x[0]*1000,l:x[1],h:x[2],o:x[3],c:x[4],n:0})).filter(x=>x.t+60000<=Date.now()&&x.l>0&&x.h>=x.l).sort((a,b)=>a.t-b.t):[];
  const trades=result[1].status==='fulfilled'&&Array.isArray(result[1].value)?result[1].value.map(x=>[Date.parse(x.time),+x.price]).filter(x=>Number.isFinite(x[0])&&x[1]>0&&x[0]<=Date.now()).sort((a,b)=>a[0]-b[0]):[];
  return{bars,trades};
}
/* Contract books for every subscribed token. */
class Market{
  constructor(h){this.h=h;this.tokens=new Set();this.books=new Map();this.state='idle';
    this.sock=new Sock({url:URLS.clob,every:10000,ping:'PING',silence:25000,
      state:s=>{this.state=s;h.state(s);},
      onopen:s=>{if(this.tokens.size)s.send({assets_ids:[...this.tokens],type:'market',custom_feature_enabled:true});},
      onclose:()=>{for(const b of this.books.values())b.ready=false;},
      onmsg:m=>{for(const x of Array.isArray(m)?m:[m])this.on(x);}});
  }
  set(ids){
    const next=new Set(ids),add=ids.filter(i=>!this.tokens.has(i)),drop=[...this.tokens].filter(i=>!next.has(i));
    const first=!this.tokens.size;this.tokens=next;
    for(const i of drop)this.books.delete(i);
    if(first&&add.length)this.sock.send({assets_ids:add,type:'market',custom_feature_enabled:true});
    else{if(add.length)this.sock.send({assets_ids:add,operation:'subscribe',custom_feature_enabled:true});
      if(drop.length)this.sock.send({assets_ids:drop,operation:'unsubscribe'});}
  }
  book(id){let b=this.books.get(id);if(!b)this.books.set(id,b=C.newBook());return b;}
  on(m){
    const now=Date.now();
    if(m.event_type==='book'&&this.tokens.has(m.asset_id)){C.applySnapshot(this.book(m.asset_id),m.bids,m.asks,now);this.h.quote(m.asset_id,now);}
    else if(m.event_type==='price_change'){const touched=new Set();
      for(const p of m.price_changes||[])if(this.tokens.has(p.asset_id)){const b=this.book(p.asset_id);if(!b.ready)continue;C.applyChange(b,p.price,p.size,p.side,now);touched.add(p.asset_id);}
      for(const id of touched)this.h.quote(id,now);}
    else if(m.event_type==='last_trade_price'&&this.tokens.has(m.asset_id))this.h.trade(m.asset_id,+m.timestamp||now,+m.price,+m.size);
  }
  restart(){this.sock.restart();}
  close(){this.sock.close();}
}

/* Reference price. mode 'polybolt' (credentials) or 'rtds' (deprecated public topics). */
class Reference{
  constructor(o){ /* {mode, window: 60|30|0, creds, tick(t,v), state(s)} */
    this.o=o;const w=o.window;
    if(o.mode==='coinbase'){
      this.sock=new Sock({url:'wss://ws-feed.exchange.coinbase.com',every:5000,silence:20000,state:s=>o.state(s,s!=='connected'),onopen:s=>s.send({type:'subscribe',product_ids:['BTC-USD'],channels:['matches','heartbeat']}),onmsg:m=>{if((m.type==='match'||m.type==='last_match')&&m.product_id==='BTC-USD'){const t=Date.parse(m.time),v=+m.price;if(Number.isFinite(t)&&v>0)o.tick(t,v);}}});
    }else if(o.mode==='polybolt'){
      const c=o.creds||{};
      if(!c.apiKey||!c.secret||!c.passphrase||!c.chainlink){o.state('blocked: add your API credentials in Settings → Data',true);return;}
      if(w===30){o.state('blocked: PolyBolt has no 30 s TWAP channel',true);return;}
      this.sock=new Sock({url:URLS.polybolt,every:10000,ping:{op:'ping'},silence:40000,state:s=>o.state(s,s!=='connected'),
        onopen:s=>s.send({op:'auth',rid:'a1',auth:{apiKey:c.apiKey,secret:c.secret,passphrase:c.passphrase},chainlink_api_key:c.chainlink}),
        onmsg:(m,s)=>{
          if(m.op==='authed'){o.state('authenticated');s.send({op:'subscribe',rid:'s1',subscriptions:[w?{channel:'price.crypto.twap',filter:{symbol:'btcusd',window_seconds:w,provider:'chainlink'}}:{channel:'price.crypto',filter:{symbol:'btcusd',provider:'chainlink'}}]});return;}
          const err=m.op==='error'||m.error||/^(auth_|bad_filter|sub_limit|rate_limited|provider_|chainlink)/.test(m.code||m.op||'');
          if(err){const why=m.code||(m.error&&(m.error.code||m.error))||m.op;o.state('rejected: '+why,true);if(/auth|chainlink/.test(why)){s.close();}return;}
          if(m.channel&&m.payload)this.points(m.payload);
        }});
    }else{
      const topic=w===60?'crypto_prices_twap_sixty':w===30?'crypto_prices_twap_thirty':'crypto_prices_chainlink';
      this.sock=new Sock({url:URLS.rtds,every:5000,ping:'PING',silence:20000,state:s=>o.state(s,s!=='connected'),
        onopen:s=>s.send({action:'subscribe',subscriptions:[{topic,type:'*',filters:JSON.stringify({symbol:'btc/usd'})}]}),
        onmsg:m=>{if(m.payload&&(m.topic===topic||m.type==='subscribe'&&Array.isArray(m.payload.data)))this.points(m.payload);
          else if(m.message||m.error)o.state('rejected: '+(m.message||m.error),true);}});
    }
  }
  points(p){
    if(p.symbol&&!/^btc\/?usd$/i.test(p.symbol))return;
    if(p.source&&!/chainlink/i.test(p.source)){this.o.state('rejected non-Chainlink source: '+p.source,true);return;}
    for(const d of Array.isArray(p.data)?p.data:[p]){let t=+d.timestamp;const v=+d.value;if(t<1e12)t*=1000;
      if(Number.isFinite(t)&&v>0&&Math.abs(Date.now()-t)<600000)this.o.tick(t,v);}
  }
  restart(){this.sock&&this.sock.restart();}
  close(){this.sock&&this.sock.close();}
}
g.PX.Feeds={Sock,Market,Reference,lookupMarket,history,coinbaseHistory,URLS};
})(window);
