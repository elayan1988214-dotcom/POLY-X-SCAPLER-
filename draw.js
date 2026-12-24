/* Touch drawing tools. Anchors are {t: epoch ms, p: price}, so they survive zoom, interval and reload. */
(function(g){'use strict';
const C=g.PX.C;
const TOOLS=[['cursor','↖','Select / move'],['trend','╱','Trend line'],['hline','―','Horizontal'],['vline','│','Vertical'],['zone','▤','S/R zone'],['fib','Fib','Fibonacci'],['channel','∥','Channel'],['rect','▭','Rectangle'],['arrow','➚','Arrow'],['free','✎','Freehand'],['measure','⇕','Measure'],['text','T','Note']];
const NEED={trend:2,hline:1,vline:1,zone:2,fib:2,channel:3,rect:2,arrow:2,measure:2,text:1,free:0};
const FIB=[0,.236,.382,.5,.618,.786,1];
const uid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,6);
const segDist=(p,a,b)=>{const dx=b.x-a.x,dy=b.y-a.y,l=dx*dx+dy*dy,t=l?Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/l)):0;return Math.hypot(p.x-a.x-t*dx,p.y-a.y-t*dy);};

class Draw{
  /* store: {get(key)->array, set(key,array)}; keyFn() -> current storage key for this chart */
  constructor(store,keyFn,hooks){this.store=store;this.keyFn=keyFn;this.hooks=hooks;this.tool='cursor';this.magnet=true;this.sel=null;this.pending=null;this.drag=null;this.undoS=[];this.redoS=[];}
  keys(){return[this.keyFn(),this.keyFn(true)];}
  list(){const[a,b]=this.keys();return a===b?this.store.get(a):[...this.store.get(b),...this.store.get(a)];}
  snapshot(){return JSON.stringify(this.keys().map(k=>[k,this.store.get(k)]));}
  checkpoint(){this.undoS.push(this.snapshot());if(this.undoS.length>100)this.undoS.shift();this.redoS=[];}
  restore(s){for(const[k,v]of JSON.parse(s))this.store.set(k,v);if(!this.find(this.sel))this.sel=null;}
  undo(){const s=this.undoS.pop();if(s){this.redoS.push(this.snapshot());this.restore(s);}}
  redo(){const s=this.redoS.pop();if(s){this.undoS.push(this.snapshot());this.restore(s);}}
  save(){for(const k of this.keys())this.store.set(k,this.store.get(k));}
  find(id){return this.list().find(d=>d.id===id);}
  selected(){return this.sel&&this.find(this.sel);}
  add(d){this.checkpoint();const k=this.keyFn();this.store.set(k,[...this.store.get(k),d]);this.sel=d.id;}
  remove(){const d=this.selected();if(!d||d.locked)return;this.checkpoint();for(const k of this.keys())this.store.set(k,this.store.get(k).filter(x=>x.id!==d.id));this.sel=null;}
  toggle(prop){const d=this.selected();if(!d)return;this.checkpoint();d[prop]=!d[prop];if(prop==='hidden')this.sel=null;this.save();}
  style(prop,val){const d=this.selected();if(!d||d.locked)return;this.checkpoint();d[prop]=val;this.save();}
  showAll(){this.checkpoint();for(const d of this.list())d.hidden=false;this.save();}
  pinAll(){const d=this.selected();const[k,all]=this.keys();if(!d||k===all)return;this.checkpoint();
    const from=this.store.get(k).some(x=>x.id===d.id)?k:all,to=from===k?all:k;
    this.store.set(from,this.store.get(from).filter(x=>x.id!==d.id));this.store.set(to,[...this.store.get(to),d]);}

  anchor(chart,px){
    let t=chart.t(px.x),p=chart.v(px.y);
    if(this.magnet&&chart.data.length){
      const tf=chart.o.settings().tf*1000,i=C.lowerBound(chart.data,t-tf,c=>c.t);let best=18;
      for(const c of chart.data.slice(Math.max(0,i-1),i+3)){const cx=chart.x(c.t+tf/2);
        for(const v of[c.o,c.h,c.l,c.c]){const d=Math.hypot(cx-px.x,chart.y(v)-px.y);if(d<best){best=d;t=c.t+tf/2;p=v;}}}
    }
    return{t,p};
  }
  px(chart,a){return{x:chart.x(a.t),y:chart.y(a.p)};}

  /* returns true when the drawing layer consumes the gesture */
  down(chart,p){
    this.hooks.active(this);
    if(this.tool==='cursor'){
      const cur=this.selected();
      if(cur&&!cur.hidden){const i=cur.pts.findIndex(a=>{const q=this.px(chart,a);return Math.hypot(q.x-p.x,q.y-p.y)<22;});
        if(i>=0&&cur.type!=='free'){if(!cur.locked){this.checkpoint();this.drag={id:cur.id,i};}return true;}}
      const hit=this.hit(chart,p);
      if(hit){const was=this.sel===hit.id;this.sel=hit.id;this.hooks.select(this);
        if(was&&!hit.locked){this.checkpoint();this.drag={id:hit.id,from:{t:chart.t(p.x),p:chart.v(p.y)},orig:hit.pts.map(a=>({...a})),before:this.undoS.length};}
        chart.request();return was;} /* first tap selects; a second touch drags it, otherwise the chart still pans */
      if(this.sel){this.sel=null;this.hooks.select(this);}
      return false;
    }
    const a=this.anchor(chart,p);
    if(this.tool==='free'){this.pending={id:uid(),type:'free',pts:[a],color:'#4ea1ff',width:2};return true;}
    if(!this.pending||this.pending.type!==this.tool)this.pending={id:uid(),type:this.tool,pts:[a],color:'#4ea1ff',width:1.5,fresh:true};
    else this.pending.pts.push(a);
    this.pending.press=p;this.pending.preview=null;return true;
  }
  move(chart,p){
    if(this.drag){const d=this.find(this.drag.id);if(!d)return;
      if(this.drag.i!==undefined)d.pts[this.drag.i]=this.anchor(chart,p);
      else{const dt=chart.t(p.x)-this.drag.from.t,dp=chart.v(p.y)-this.drag.from.p;d.pts=this.drag.orig.map(a=>({t:a.t+dt,p:a.p+dp}));}
      this.moved=true;return;}
    const q=this.pending;if(!q)return;
    if(q.type==='free')q.pts.push({t:chart.t(p.x),p:chart.v(p.y)});else q.preview=this.anchor(chart,p);
  }
  up(chart,p){
    if(this.drag){if(!this.moved)this.undoS.pop();else this.save();this.drag=null;this.moved=false;return;}
    const q=this.pending;if(!q)return;
    if(q.type==='free'){this.pending=null;if(q.pts.length>1)this.commit(q);return;}
    /* press-drag-release also places the second point; tap-tap works too */
    if(q.preview&&Math.hypot(p.x-q.press.x,p.y-q.press.y)>14&&q.pts.length<NEED[q.type])q.pts.push(q.preview);
    q.preview=null;
    if(q.pts.length>=NEED[q.type]){this.pending=null;
      if(q.type==='text')this.hooks.askText(text=>{if(text){q.text=text;this.commit(q);chart.request();}});else this.commit(q);}
  }
  cancel(){this.pending=null;if(this.drag){this.drag=null;this.undo();this.redoS=[];}}
  commit(q){delete q.press;delete q.preview;delete q.fresh;this.add(q);this.setTool('cursor');this.hooks.select(this);}
  setTool(t){this.tool=t;this.pending=null;this.hooks.tool(t);}

  shape(chart,d){
    const P=d.pts.map(a=>this.px(chart,a)),W=chart.pw,H=chart.mh,segs=[],fills=[],labels=[];
    const[a,b,c]=P;
    switch(d.type){
      case'hline':segs.push([{x:0,y:a.y},{x:W,y:a.y}]);labels.push([chart.o.fmt(d.pts[0].p),4,a.y-8]);break;
      case'vline':segs.push([{x:a.x,y:0},{x:a.x,y:H}]);break;
      case'text':labels.push([d.text||'',a.x,a.y]);break;
      case'free':for(let i=1;i<P.length;i++)segs.push([P[i-1],P[i]]);break;
      default:
        if(!b){break;}
        if(d.type==='trend')segs.push([a,b]);
        if(d.type==='arrow'){const an=Math.atan2(b.y-a.y,b.x-a.x);segs.push([a,b]);for(const s of[-.45,.45])segs.push([b,{x:b.x-13*Math.cos(an+s),y:b.y-13*Math.sin(an+s)}]);}
        if(d.type==='rect'){const q=[a,{x:b.x,y:a.y},b,{x:a.x,y:b.y}];for(let i=0;i<4;i++)segs.push([q[i],q[(i+1)%4]]);fills.push(q);}
        if(d.type==='zone'){segs.push([{x:0,y:a.y},{x:W,y:a.y}],[{x:0,y:b.y},{x:W,y:b.y}]);fills.push([{x:0,y:a.y},{x:W,y:a.y},{x:W,y:b.y},{x:0,y:b.y}]);}
        if(d.type==='fib')for(const f of FIB){const p=d.pts[1].p+(d.pts[0].p-d.pts[1].p)*f,y=chart.y(p),l=Math.min(a.x,b.x),r=Math.max(a.x,b.x);segs.push([{x:l,y},{x:r,y}]);labels.push([`${(f*100).toFixed(1)}%  ${chart.o.fmt(p)}`,l+4,y-7]);}
        if(d.type==='channel'){segs.push([a,b]);if(c){const slope=(b.y-a.y)/((b.x-a.x)||1e-6),off=c.y-(a.y+slope*(c.x-a.x)),a2={x:a.x,y:a.y+off},b2={x:b.x,y:b.y+off};segs.push([a2,b2]);fills.push([a,b,b2,a2]);}}
        if(d.type==='measure'){const dp=d.pts[1].p-d.pts[0].p,s=Math.round(Math.abs(d.pts[1].t-d.pts[0].t)/1000);
          segs.push([a,{x:b.x,y:a.y}],[{x:b.x,y:a.y},b]);fills.push([a,{x:b.x,y:a.y},b,{x:a.x,y:b.y}]);
          labels.push([`${dp>=0?'+':'−'}${chart.o.fmt(Math.abs(dp))} (${(dp/d.pts[0].p*100).toFixed(2)}%) · ${s>=60?Math.floor(s/60)+'m ':''}${s%60}s`,b.x+6,b.y]);}
    }
    return{P,segs,fills,labels};
  }
  hit(chart,p){
    const l=this.list();
    for(let i=l.length-1;i>=0;i--){const d=l[i];if(d.hidden)continue;const s=this.shape(chart,d);
      if(s.segs.some(([a,b])=>segDist(p,a,b)<14))return d;
      if(d.type==='text'&&p.x>=s.P[0].x-8&&p.x<=s.P[0].x+Math.max(40,d.text.length*7)&&Math.abs(p.y-s.P[0].y)<18)return d;}
    return null;
  }
  render(x,chart){
    const items=this.list().filter(d=>!d.hidden);
    if(this.pending&&this.pending.pts.length){const q=this.pending;items.push({...q,pts:q.preview?[...q.pts,q.preview]:q.pts,text:'…'});}
    for(const d of items){const s=this.shape(chart,d);
      x.strokeStyle=x.fillStyle=d.color;x.lineWidth=d.width;
      for(const f of s.fills){x.globalAlpha=.12;x.beginPath();f.forEach((p,i)=>i?x.lineTo(p.x,p.y):x.moveTo(p.x,p.y));x.fill();x.globalAlpha=1;}
      x.lineCap='round';x.beginPath();for(const[a,b]of s.segs){x.moveTo(a.x,a.y);x.lineTo(b.x,b.y);}x.stroke();
      for(const[t,px,py]of s.labels)x.fillText(t,px,py);
      if(d.id===this.sel||this.pending&&d.id===this.pending.id){x.fillStyle=chart.o.settings().bg;const pts=d.type==='free'?[s.P[0],s.P[s.P.length-1]]:s.P;
        for(const p of pts){x.beginPath();x.arc(p.x,p.y,6,0,7);x.fill();x.stroke();}}
      if(d.locked&&d.id===this.sel)x.fillText('🔒',s.P[0].x+8,s.P[0].y-12);
      x.lineWidth=1;
    }
  }
}
g.PX.Draw=Draw;g.PX.TOOLS=TOOLS;
})(window);
