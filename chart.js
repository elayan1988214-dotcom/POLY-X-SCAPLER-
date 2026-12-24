/* Canvas time-series chart. The x axis is real time (ms), so drawings, gaps and two charts stay aligned. */
(function(g){'use strict';
const C=g.PX.C;
const AX=66,TAX=24,DEF_MSPP=1000; /* right price axis, bottom time axis, default ms per pixel */
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));

class Chart{
  constructor(el,opts){
    this.el=el;this.o=opts; /* {id, settings(), series(), fmt(v), overlay(ctx,chart), onView(chart), onCross(t), draw:DrawLayer} */
    this.cv=document.createElement('canvas');el.appendChild(this.cv);this.ctx=this.cv.getContext('2d');
    this.view={right:Date.now()+90000,mspp:DEF_MSPP,follow:true,space:.18,auto:true,lo:0,hi:1};
    this.cross=null;this.pts=new Map();this.g=null;this.lastTap=null;this.data=[];this.dirty=true;
    this.bind();new ResizeObserver(()=>{this.dirty=true;this.render();}).observe(el);
  }
  get w(){return this.el.clientWidth;} get h(){return this.el.clientHeight;}
  get pw(){return Math.max(20,this.w-AX);} get ph(){return Math.max(20,this.h-TAX);}
  get sub(){return this.o.settings().pane&&this.o.settings().pane!=='none'?Math.round(this.ph*.24):0;}
  get mh(){return this.ph-this.sub;}
  x(t){return this.pw-(this.view.right-t)/this.view.mspp;}
  t(x){return this.view.right-(this.pw-x)*this.view.mspp;}
  y(v){const{lo,hi}=this.view;return(hi-v)/(hi-lo)*this.mh;}
  v(y){const{lo,hi}=this.view;return hi-y/this.mh*(hi-lo);}
  changed(){this.dirty=true;this.o.onView&&this.o.onView(this);this.request();}
  request(){if(this.raf)return;this.raf=requestAnimationFrame(()=>{this.raf=0;this.render();});}
  live(){this.view.follow=true;this.changed();}
  reset(){this.view.mspp=DEF_MSPP;this.view.space=.18;this.view.auto=true;this.view.follow=true;this.changed();}
  zoomTime(f,x){const v=this.view,t=this.t(x);v.mspp=clamp(v.mspp*f,5,120000);
    if(v.follow)v.space=clamp(v.space,-.0,.95);else v.right=t+(this.pw-x)*v.mspp;}
  zoomPrice(f,y){const v=this.view,p=this.v(y);if(!((v.hi-v.lo)*f>1e-7&&(v.hi-v.lo)*f<1e9))return;v.auto=false;v.lo=p-(p-v.lo)*f;v.hi=p+(v.hi-p)*f;}
  pan(dx,dy){const v=this.view;if(dx){v.right=(v.follow?this.followRight():v.right)-dx*v.mspp;v.follow=false;}
    if(dy&&!v.auto){const d=dy/this.mh*(v.hi-v.lo);v.lo+=d;v.hi+=d;}}
  followRight(){return Date.now()+this.pw*this.view.space*this.view.mspp;}

  bind(){
    const el=this.cv,pos=e=>{const r=el.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top};};
    el.addEventListener('pointerdown',e=>{
      e.preventDefault();try{el.setPointerCapture(e.pointerId);}catch(_){}
      const p=pos(e);this.pts.set(e.pointerId,p);
      if(this.pts.size===2){this.cancelPress();if(this.g&&this.g.type==='draw')this.o.draw.cancel(this);
        const[a,b]=[...this.pts.values()];this.g={type:'pinch',dx:Math.abs(a.x-b.x),dy:Math.abs(a.y-b.y)};return;}
      if(this.pts.size>2)return;
      const zone=p.x>this.pw?'price':p.y>this.ph?'time':'plot';
      this.g={type:zone,start:p,moved:false,vert:!this.view.auto};
      if(zone==='plot'){
        if(this.o.draw&&this.o.draw.down(this,p)){this.g.type='draw';return;}
        this.press=setTimeout(()=>{if(this.g&&!this.g.moved){this.g.type='cross';this.setCross(p);}},380);
      }
    });
    el.addEventListener('pointermove',e=>{
      const old=this.pts.get(e.pointerId),p=pos(e);
      if(!old){if(e.pointerType==='mouse')this.setCross(p.x<this.pw&&p.y<this.ph?p:null);return;}
      this.pts.set(e.pointerId,p);const G=this.g;if(!G)return;
      if(G.type==='pinch'){
        if(this.pts.size<2)return;
        const[a,b]=[...this.pts.values()],dx=Math.abs(a.x-b.x),dy=Math.abs(a.y-b.y),mx=(a.x+b.x)/2,my=(a.y+b.y)/2;
        if(dx>40&&G.dx>40)this.zoomTime(G.dx/dx,mx);
        if(dy>60&&G.dy>60)this.zoomPrice(G.dy/dy,my);
        G.dx=dx;G.dy=dy;this.changed();return;
      }
      const dx=p.x-old.x,dy=p.y-old.y;
      if(Math.hypot(p.x-G.start.x,p.y-G.start.y)>6){G.moved=true;if(G.type!=='cross')this.cancelPress();}
      if(G.type==='draw'){this.o.draw.move(this,p);this.changed();return;}
      if(G.type==='cross'){this.setCross(p);return;}
      if(!G.moved)return;
      if(G.type==='price'){this.zoomPrice(Math.exp(dy*.008),this.mh/2);}
      else if(G.type==='time'){this.zoomTime(Math.exp(-dx*.008),this.pw);}
      else{
        if(!G.vert&&Math.abs(p.y-G.start.y)>24){G.vert=true;this.view.auto=false;}
        this.pan(dx,G.vert?dy:0);
      }
      this.changed();
    });
    const up=e=>{
      const p=this.pts.get(e.pointerId);if(!p)return;this.pts.delete(e.pointerId);this.cancelPress();
      const G=this.g;if(!G)return;
      if(G.type==='pinch'){if(!this.pts.size)this.g=null;else this.g={type:'none'};return;}
      if(G.type==='draw'){this.o.draw.up(this,p);this.changed();}
      else if(!G.moved&&G.type!=='cross'&&G.type!=='none'&&e.type!=='pointercancel'){
        const now=performance.now(),L=this.lastTap;
        if(L&&now-L.t<350&&Math.hypot(p.x-L.x,p.y-L.y)<30){
          if(G.type==='price'){this.view.auto=true;this.changed();}else if(G.type==='time'){this.view.mspp=DEF_MSPP;this.view.follow=true;this.view.space=.18;this.changed();}else this.reset();
          this.lastTap=null;}
        else{this.lastTap={t:now,x:p.x,y:p.y};if(this.cross){this.setCross(null);}}
      }
      this.g=null;
    };
    el.addEventListener('pointerup',up);el.addEventListener('pointercancel',up);
    el.addEventListener('wheel',e=>{e.preventDefault();const p=pos(e);
      if(p.x>this.pw)this.zoomPrice(Math.exp(e.deltaY*.002),p.y);else this.zoomTime(Math.exp(e.deltaY*.002),p.x);this.changed();},{passive:false});
    for(const n of['gesturestart','gesturechange','contextmenu','dblclick'])el.addEventListener(n,e=>e.preventDefault());
  }
  cancelPress(){clearTimeout(this.press);}
  setCross(p){this.cross=p?{t:this.t(p.x),y:p.y,own:true}:null;this.o.onCross&&this.o.onCross(this,this.cross&&this.cross.t);this.request();}

  render(){
    if(!this.w||!this.h)return;
    const d=g.devicePixelRatio||1,W=this.w,H=this.h,cv=this.cv,x=this.ctx,S=this.o.settings(),V=this.view;
    if(cv.width!==Math.round(W*d)||cv.height!==Math.round(H*d)){cv.width=Math.round(W*d);cv.height=Math.round(H*d);}
    x.setTransform(d,0,0,d,0,0);x.fillStyle=S.bg;x.fillRect(0,0,W,H);
    if(V.follow)V.right=this.followRight();
    const pw=this.pw,ph=this.ph,mh=this.mh,tf=S.tf*1000;
    const series=this.o.series(),all=series.candles;this.data=all;
    const t0=this.t(0)-tf,t1=this.t(pw)+tf;
    const i0=Math.max(0,C.lowerBound(all,t0,c=>c.t)),i1=C.lowerBound(all,t1,c=>c.t),vis=all.slice(i0,i1);
    if(V.auto){
      let lo=Infinity,hi=-Infinity;
      for(const c of vis){lo=Math.min(lo,c.l);hi=Math.max(hi,c.h);}
      for(const p of series.line||[])if(p[0]>=t0&&p[0]<=t1){lo=Math.min(lo,p[1]);hi=Math.max(hi,p[1]);}
      if(lo<=hi){const pad=Math.max((hi-lo)*.1,series.minPad);V.lo=lo-pad;V.hi=hi+pad;}
    }
    x.font='11px -apple-system,system-ui,sans-serif';x.textBaseline='middle';x.lineWidth=1;
    /* grid */
    const nice=(span,n)=>{const raw=span/n,m=10**Math.floor(Math.log10(raw)),r=raw/m;return(r>5?10:r>2?5:r>1?2:1)*m;};
    const step=nice(V.hi-V.lo,Math.max(2,mh/48));
    x.strokeStyle=S.grid;x.fillStyle='#8b98ad';
    for(let p=Math.ceil(V.lo/step)*step;p<=V.hi;p+=step){const y=Math.round(this.y(p))+.5;x.beginPath();x.moveTo(0,y);x.lineTo(pw,y);x.stroke();x.fillText(this.o.fmt(p,step),pw+5,y);}
    const TS=[1,5,10,15,30,60,120,300,600,900,1800,3600,7200,14400,43200,86400].map(s=>s*1000);
    const ts=TS.find(s=>s/V.mspp>=80)||86400000;
    x.textAlign='center';
    for(let t=Math.ceil(this.t(0)/ts)*ts;t<=this.t(pw);t+=ts){const px=Math.round(this.x(t))+.5;x.beginPath();x.moveTo(px,0);x.lineTo(px,ph);x.stroke();
      x.fillText(new Date(t).toLocaleTimeString([], ts<60000?{hour:'2-digit',minute:'2-digit',second:'2-digit'}:{hour:'2-digit',minute:'2-digit'}),px,ph+12);}
    x.textAlign='left';
    x.save();x.beginPath();x.rect(0,0,pw,mh);x.clip();
    /* official history line (contract chart) */
    if(series.line&&series.line.length){x.strokeStyle='#6b7a90';x.beginPath();series.line.forEach((p,i)=>i?x.lineTo(this.x(p[0]),this.y(p[1])):x.moveTo(this.x(p[0]),this.y(p[1])));x.stroke();}
    /* candles */
    const slot=tf/V.mspp,bw=Math.max(1,Math.min(slot*S.body,slot-1));
    for(const c of vis){
      const up=c.c>=c.o,cx=this.x(c.t+tf/2);
      x.strokeStyle=up?S.upWick:S.downWick;x.beginPath();x.moveTo(cx,this.y(c.h));x.lineTo(cx,this.y(Math.max(c.o,c.c)));x.moveTo(cx,this.y(Math.min(c.o,c.c)));x.lineTo(cx,this.y(c.l));x.stroke();
      const top=this.y(Math.max(c.o,c.c)),ht=Math.max(1,this.y(Math.min(c.o,c.c))-top);
      if(!(S.hollow&&up)){x.fillStyle=up?S.up:S.down;x.fillRect(cx-bw/2,top,bw,ht);}
      if(bw>2){x.strokeStyle=up?S.upBorder:S.downBorder;x.strokeRect(cx-bw/2,top,bw,ht);}
    }
    /* indicators: visible window plus warm-up only, so long sessions stay smooth */
    const s0=Math.max(0,i0-Math.max(300,5*(S.hullN||0),5*(S.emaN||0))),work=all.slice(s0,i1+1),closes=work.map(c=>c.c);
    const plot=(arr,color,wd)=>{x.strokeStyle=color;x.lineWidth=wd;x.beginPath();let on=false;
      for(let i=Math.max(0,i0-1-s0);i<work.length;i++){if(!Number.isFinite(arr[i])){on=false;continue;}
        const px=this.x(work[i].t+tf/2),py=this.y(arr[i]);on?x.lineTo(px,py):x.moveTo(px,py);on=true;}x.stroke();x.lineWidth=1;};
    let hull=null;
    if(S.hull){hull=C.hma(closes,S.hullN);plot(hull,S.hullColor,S.hullW);}
    if(S.ema)plot(C.ema(closes,S.emaN),'#b388ff',1.3);
    if(S.bb){const b=C.bollinger(closes,20,2);plot(b.up,'#5c7099',1);plot(b.lo,'#5c7099',1);plot(b.mid,'#3f5175',1);}
    if(S.ghost&&work.length>6&&i1>=all.length){
      const h=hull||C.hma(closes,Math.min(S.hullN,Math.max(4,work.length-3))),n=work.length-1,slope=(h[n]-h[n-3])/3;
      if(Number.isFinite(slope)){let o=work[n].c;x.setLineDash([3,3]);x.strokeStyle='#8b98ad';
        for(let k=1;k<=4;k++){const c=o+slope,cx=this.x(work[n].t+tf*(k+.5));x.strokeRect(cx-bw/2,this.y(Math.max(o,c)),bw,Math.max(1,Math.abs(this.y(o)-this.y(c))));o=c;}
        x.setLineDash([]);x.fillStyle='#8b98ad';x.fillText('projection (not validated)',this.x(work[n].t+tf),this.y(o)-14);}
    }
    this.o.overlay&&this.o.overlay(x,this);
    this.o.draw&&this.o.draw.render(x,this);
    x.restore();
    if(!vis.length){x.fillStyle='#8b98ad';x.fillText(series.empty,12,mh/2);}
    this.renderPane(x,work,closes,i0-s0,Math.min(work.length,i1-s0),tf,bw,series);
    /* axis borders and last price */
    x.strokeStyle='#2a3447';x.beginPath();x.moveTo(pw+.5,0);x.lineTo(pw+.5,ph);x.moveTo(0,ph+.5);x.lineTo(W,ph+.5);x.stroke();
    const last=all[all.length-1];
    if(last){const y=clamp(this.y(last.c),8,mh-8),col=last.c>=last.o?S.up:S.down;
      x.setLineDash([2,3]);x.strokeStyle=col;x.beginPath();x.moveTo(0,this.y(last.c));x.lineTo(pw,this.y(last.c));x.stroke();x.setLineDash([]);
      this.tag(x,pw,y,this.o.fmt(last.c,step/10),col);}
    if(this.cross){
      const cx=this.x(this.cross.t);x.strokeStyle='#8b98ad';x.setLineDash([4,4]);x.beginPath();
      if(cx>=0&&cx<=pw){x.moveTo(cx,0);x.lineTo(cx,ph);}
      if(this.cross.own){x.moveTo(0,this.cross.y);x.lineTo(pw,this.cross.y);}x.stroke();x.setLineDash([]);
      if(this.cross.own&&this.cross.y<mh)this.tag(x,pw,this.cross.y,this.o.fmt(this.v(this.cross.y),step/10),'#44546e');
      if(cx>=0&&cx<=pw){const s=new Date(this.cross.t).toLocaleString([], {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'}),tw=x.measureText(s).width+10;
        const lx=clamp(cx-tw/2,0,W-tw);x.fillStyle='#44546e';x.fillRect(lx,ph+3,tw,18);x.fillStyle='#fff';x.fillText(s,lx+5,ph+12);}
      const c=all[C.lowerBound(all,this.cross.t-tf+1,c=>c.t)];
      if(c&&c.t<=this.cross.t){x.fillStyle='#dfe6f3';x.fillText(['O','H','L','C'].map((k,i)=>k+' '+this.o.fmt([c.o,c.h,c.l,c.c][i],step/10)).join('  '),8,28);}
    }
    this.dirty=false;
  }
  tag(x,pw,y,s,col){x.fillStyle=col;x.fillRect(pw+1,y-9,AX-1,18);x.fillStyle='#fff';x.fillText(s,pw+5,y);}

  renderPane(x,all,closes,i0,i1,tf,bw,series){
    const S=this.o.settings(),h=this.sub;if(!h)return;const top=this.mh,pw=this.pw,k=S.pane;
    x.strokeStyle='#2a3447';x.beginPath();x.moveTo(0,top+.5);x.lineTo(pw,top+.5);x.stroke();
    let lines=[],bars=null;
    if(k==='rsi')lines=[[C.rsi(closes,14),'#b388ff']];
    if(k==='atr')lines=[[C.atr(all,14),'#4fc3f7']];
    if(k==='macd'){const m=C.macd(closes);lines=[[m.line,'#4fc3f7'],[m.signal,'#ffa94d']];bars=m.hist;}
    if(k==='volume'){
      if(!series.volume){x.fillStyle='#8b98ad';x.fillText('No volume data for this price source',8,top+14);return;}
      bars=all.map(c=>{let s=0;const v=series.volume;for(let i=C.lowerBound(v,c.t,a=>a[0]);i<v.length&&v[i][0]<c.t+tf;i++)s+=v[i][1];return s;});}
    let lo=k==='rsi'?0:0,hi=k==='rsi'?100:-Infinity;
    if(k!=='rsi')for(const a of[...(bars?[bars]:[]),...lines.map(l=>l[0])])for(let i=i0;i<i1;i++)if(Number.isFinite(a[i])){hi=Math.max(hi,a[i]);lo=Math.min(lo,a[i]);}
    if(!(hi>lo)){x.fillStyle='#8b98ad';x.fillText(k.toUpperCase()+': not enough candles',8,top+14);return;}
    const y=v=>top+4+(hi-v)/(hi-lo)*(h-8);
    x.save();x.beginPath();x.rect(0,top,pw,h);x.clip();
    if(bars){x.fillStyle='#55657f';for(let i=i0;i<i1;i++)if(Number.isFinite(bars[i])){const px=this.x(all[i].t+tf/2);x.fillRect(px-bw/2,Math.min(y(bars[i]),y(0)),bw,Math.abs(y(bars[i])-y(0)));}}
    for(const[a,col]of lines){x.strokeStyle=col;x.beginPath();let on=false;for(let i=Math.max(0,i0-1);i<Math.min(all.length,i1+1);i++){if(!Number.isFinite(a[i])){on=false;continue;}const px=this.x(all[i].t+tf/2);on?x.lineTo(px,y(a[i])):x.moveTo(px,y(a[i]));on=true;}x.stroke();}
    x.restore();x.fillStyle='#8b98ad';x.fillText(k.toUpperCase(),8,top+10);
  }
}
g.PX.Chart=Chart;g.PX.AX=AX;
})(window);
