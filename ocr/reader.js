/* Online-only reader for the printed Schedule Report. Only the static reader
   assets are fetched. The source photo, crops and results stay in memory. */
(() => {
  const retry = 'Could not read the rota grid. Take a straight, well-lit photo of one page with all seven days and weekly hours visible.';
  const reconnect = 'Connect to the internet to analyse photos. Saved floor plans are still available offline.';
  const unavailable = 'The photo reader could not load. Check your internet connection and try again.';
  const stalled = 'Analysis took too long. Check your connection and try one page at a time.';
  const path = name => new URL('./ocr/' + name, document.baseURI).href;
  const blank = () => Array(7).fill(null);
  class ReaderError extends Error {}
  function online() {
    if (navigator.onLine === false) throw new ReaderError(reconnect);
  }
  async function limited(promise, ms, message=stalled) {
    let timer, disconnected;
    const stop = new Promise((_,reject) => {
      timer = setTimeout(() => reject(new ReaderError(message)),ms);
      disconnected = () => reject(new ReaderError(reconnect));
      window.addEventListener('offline', disconnected);
    });
    try { return await Promise.race([promise,stop]); }
    finally {
      clearTimeout(timer);
      window.removeEventListener('offline', disconnected);
    }
  }
  function canvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }

  // Use one worker across a multipage report. Loading another language model
  // for every page can exhaust the memory available to a mobile browser.
  let worker, idle, onRecognition, busy=false;
  window.releaseRotaReader = () => {
    clearTimeout(idle);
    if (worker) worker.terminate();
    worker = null;
  };
  async function getReader(progress) {
    if (worker) return worker;
    progress('Loading the online photo reader…');
    if (!window.Tesseract) {
      const script = document.createElement('script');
      script.integrity = 'sha256-EP/3hIQGd1nEMCigKnLXbQuQ6xcwK7I7WKnsVBC8kos=';
      script.src = path('tesseract.min.js');
      try {
        await limited(new Promise((resolve, reject) => {
          script.onload = resolve;
          script.onerror = () => reject(new ReaderError(unavailable));
          document.head.appendChild(script);
        }),20000,unavailable);
      } finally { script.remove(); }
    }
    // Tesseract 6 can report failed language downloads only to errorHandler,
    // leaving its createWorker promise pending. Reject either failure path.
    const starting = new Promise((resolve,reject) => {
      const fail = () => reject(new ReaderError(unavailable));
      window.Tesseract.createWorker('eng', 1, {
        workerPath: path('worker.min.js'), workerBlobURL: false,
        corePath: path('tesseract-core-lstm.wasm.js'),
        langPath: path(''), gzip: false, cacheMethod: 'none',
        errorHandler: fail,
        logger: ({status,progress}) => {
          if(status==='recognizing text')onRecognition?.(progress);
        }
      }).then(resolve,fail);
    });
    try { worker = await limited(starting,60000,unavailable); }
    catch (err) {
      starting.then(late => late.terminate(), () => {});
      throw err;
    }
    return worker;
  }

  // An integral image provides a local white reference even under uneven light.
  async function photo(file) {
    const img = new Image(), url = URL.createObjectURL(file);
    img.src = url;
    let w,h,rgba,c;
    try {
      await limited(img.decode(),20000,'The photo could not be opened. Try a smaller JPEG.');
      if(img.naturalWidth*img.naturalHeight>80000000)throw new ReaderError('Choose a smaller photo.');
      const scale = Math.min(1, 2100 / Math.max(img.naturalWidth, img.naturalHeight));
      w = Math.round(img.naturalWidth * scale); h = Math.round(img.naturalHeight * scale);
      if (w < 480 || h < 110) throw new ReaderError('This photo is too small. Choose a larger photo of the full rota page.');
      c = canvas(w,h);
      const ctx = c.getContext('2d', {willReadFrequently:true});
      ctx.fillStyle = 'white'; ctx.fillRect(0,0,w,h);
      ctx.drawImage(img, 0,0,w,h);
      rgba = ctx.getImageData(0,0,w,h).data;
    } catch (e) {
      if (e instanceof ReaderError) throw e;
      throw new ReaderError('This image could not be opened. Try a JPEG or PNG photo.');
    } finally {
      URL.revokeObjectURL(url);
      img.removeAttribute('src');
      if (c) c.width = c.height = 1;
    }
    const ink = new Uint8ClampedArray(w*h);
    const sums = new Uint32Array((w+1)*(h+1));
    for (let y=0; y<h; y++) {
      let sum=0;
      for (let x=0; x<w; x++) {
        const i=y*w+x, j=i*4;
        ink[i] = (rgba[j] + 2*rgba[j+1] + rgba[j+2]) >> 2;
        sum += ink[i];
        sums[(y+1)*(w+1)+x+1] = sum + sums[y*(w+1)+x+1];
      }
    }
    const r=Math.max(5, Math.round(w/136));
    for (let y=0; y<h; y++) {
      const a=Math.max(0,y-r), b=Math.min(h,y+r+1), top=a*(w+1), bottom=b*(w+1);
      for (let x=0; x<w; x++) {
        const l=Math.max(0,x-r), u=Math.min(w,x+r+1);
        const mean=(sums[bottom+u]-sums[bottom+l]-sums[top+u]+sums[top+l])/((b-a)*(u-l));
        ink[y*w+x]=255*(mean-ink[y*w+x])/Math.max(40,mean);
      }
    }
    return {w,h,ink};
  }

  // A short, restricted Hough transform detects sloping table rules. Each
  // rule is fitted independently so keystone distortion is not a global skew.
  function rules({w,h,ink}, vertical, short=false) {
    const n=vertical?h:w, m=vertical?w:h, mid=n/2;
    const step=Math.max(1,Math.floor(n/400));
    const points=[];
    const at=(a,b)=>vertical?ink[b+w*a]:ink[a+w*b];
    for (let a=0; a<n; a+=step) {
      const line=[];
      for (let b=0; b<m; b++) if (at(a,b)>55) line.push(b);
      points.push({a:a-mid, line});
    }
    const max=new Uint16Array(m), slope=new Float32Array(m), votes=new Uint16Array(m);
    const range=Math.ceil(n*.20/2.5);
    for (let k=-range; k<=range; k++) {
      const s=k*2.5/n;
      votes.fill(0);
      for(const {a,line} of points) {
        const offset=Math.round(s*a);
        for (const b of line) {
          const p=b-offset;
          if(p>=0 && p<m) votes[p]++;
        }
      }
      for(let b=1;b<m-1;b++) {
        const score=votes[b-1]+2*votes[b]+votes[b+1];
        if(score>max[b]){max[b]=score;slope[b]=s;}
      }
    }
    const peaks=[], found=[];
    // On short sheets the edge of the paper may score several times higher
    // than the actual column rules. Only relax this on a failed first pass.
    const threshold=Math.max(Math.max(...max)*(short ? .15 : .32),points.length*(short ? .13 : vertical ? .23 : .52));
    for(let p=1;p<m-1;p++)if(max[p]>=threshold&&max[p]>=max[p-1]&&max[p]>=max[p+1])peaks.push(p);
    const merge=Math.max(4, w*.006);
    for(const p of peaks.sort((a,b)=>max[b]-max[a]).slice(0,160)){
      if(found.some(l=>Math.abs(l.p-p)<merge))continue;
      let s=slope[p], b=p, first=0, last=0, hits=0;
      // Refine sub-pixel line coordinates with two least-squares passes.
      for(let pass=0;pass<2;pass++) {
        let sx=0, sy=0, sxx=0, sxy=0;
        hits=0;
        for(let u=0;u<n;u+=step){
          const x=u-mid, center=Math.round(b+s*x);
          let sum=0,total=0;
          for(let i=Math.max(0,center-2);i<=Math.min(m-1,center+2);i++){
            const v=Math.max(0,at(u,i)-50);
            sum+=i*v;total+=v;
          }
          if(total<25)continue;
          if(!hits)first=u;
          last=u;hits++;
          const y=sum/total;
          sx+=x;sy+=y;sxx+=x*x;sxy+=x*y;
        }
        if(hits<2 || hits*sxx===sx*sx)break;
        s=(hits*sxy-sx*sy)/(hits*sxx-sx*sx);b=(sy-s*sx)/hits;
      }
      if(hits<points.length*(vertical ? .12 : .32) || last-first<n*.12 || found.some(l=>Math.abs(l.p-b)<merge))continue;
      found.push({p:b,s,score:max[p],at:x=>b+s*(x-mid)});
    }
    return found.sort((a,b)=>a.p-b.p);
  }

  function grid(image) {
    const {w}=image;
    const horizontal=rules(image,false);
    let vertical=rules(image,true);
    if(horizontal.length>=3&&vertical.length<7)vertical=rules(image,true,true);
    if(horizontal.length<3||vertical.length<7)throw Error(retry);
    const cy=horizontal[Math.floor(horizontal.length/2)].p;
    vertical.sort((a,b)=>a.at(cy)-b.at(cy));
    const topScore=Math.max(...vertical.map(v=>v.score));
    // Nine boundaries precede the short hours column. Some reports don't
    // print a right-hand border. Allow up to two faint interior lines.
    let best=null;
    for(const left of vertical)for(const right of vertical){
      const x=left.at(cy), pitch=(right.at(cy)-x)/8;
      if(pitch<w*.045 || pitch>w*.121 || x+8.36*pitch>w)continue;
      const cols=[];
      let score=0;
      for(let j=0;j<=8;j++){
        const target=x+j*pitch;
        let pick=null,quality=0;
        for(const v of vertical){
          const diff=Math.abs(v.at(cy)-target)/pitch;
          if(diff>.18)continue;
          const q=1+v.score/topScore-3*diff;
          if(q>quality){pick=v;quality=q}
        }
        cols.push(pick);score+=quality;
      }
      // A paper edge can land almost exactly one pitch after Sunday. Do
      // not shift every day to the left if another rule precedes the name.
      if(vertical.some(v=>Math.abs(v.at(cy)-(x-pitch))<.1*pitch))score-=2;
      if(cols.filter(Boolean).length<7 || score<=(best?.score||0))continue;
      best={cols,score,pitch};
    }
    if(!best)throw Error(retry);
    const {cols,pitch}=best;
    const edge=cols[8].at(cy);
    // Aligned digits may look like a rule on a short page. Only count a
    // continuous outside edge, or a cut which shortened Sunday's column.
    const interrupted=vertical.some(v=>{
      if(v.at(cy)<=edge+.18*pitch||v.at(cy)>=edge+.48*pitch)return false;
      let hits=0;
      for(let i=1;i<=100;i++){
        const y=Math.floor(i*image.h/101),x=Math.round(v.at(y));
        if([-1,0,1].some(dx=>image.ink[y*w+x+dx]>45))hits++;
      }
      return hits>=72;
    });
    if(edge+.48*pitch>w||interrupted||cols[7]&&edge-cols[7].at(cy)<.91*pitch){
      throw new ReaderError('The weekly hours column looks cut off. Include the full right-hand edge of the rota.');
    }
    for(let j=1;j<8;j++)if(!cols[j]){
      let a=j-1,b=j+1;
      while(!cols[b])b++;
      cols[j]={at:y=>cols[a].at(y)+(j-a)/(b-a)*(cols[b].at(y)-cols[a].at(y))};
    }
    cols.push({at:y=>cols[8].at(y)+.58*(cols[8].at(y)-cols[7].at(y))});
    const cross=(v,r)=>{
      let x=v.at(r.p);
      x=v.at(r.at(x));
      return {x,y:r.at(x)};
    };
    const xmid=cols[4].at(cy);
    const rows=horizontal.sort((a,b)=>a.at(xmid)-b.at(xmid)).filter(rule=>{
      // Exclude furniture edges, partial headings and scores from the photo.
      let support=0, run=0, longest=0;
      const l=cols[0].at(rule.p), r=cols[8].at(rule.p);
      for(let j=0;j<100;j++){
        const x=Math.round(l+(j+.5)*(r-l)/100), y=Math.round(rule.at(x));
        let hit=false;
        for(let k=-2;k<=2;k++)if(image.ink[(y+k)*w+x]>45){hit=true;break}
        if(hit) {support++;longest=Math.max(longest,++run)} else run=0;
      }
      // Date headings can be dense, but never span adjacent columns.
      return support>=64 && longest>=18;
    });
    let largest=[],group=[];
    for(const row of rows){
      const gap=group.length?(row.at(xmid)-group[group.length-1].at(xmid))/pitch:0;
      if(group.length&&gap<.084)continue;
      if(gap>.61)group=[];
      group.push(row);
      if(group.length>largest.length)largest=group;
    }
    if(largest.length<3)throw Error(retry);
    return {pitch, rows:largest.map(r=>cols.map(v=>cross(v,r)))};
  }

  // Rectify each cell. Read the bold shift and any lighter printed duty above
  // it as separate text lines. Keep both attached to the same day and row.
  function isolate(image,box,pitch,type){
    const {w,h,ink}=image;
    const [a,b,c,d]=box;
    const width=Math.round((b.x-a.x+d.x-c.x)/2), height=Math.round((c.y-a.y+d.y-b.y)/2);
    if(width<8||height<6)return null;
    const left=Math.max(2,Math.round(pitch*.018)), top=Math.max(1,Math.round(pitch*.014));
    const data=new Uint8ClampedArray(width*height), hist=new Uint32Array(256);
    for(let y=top;y<height-top;y++){
      const t=y/height;
      const ax=a.x+t*(c.x-a.x),ay=a.y+t*(c.y-a.y),bx=b.x+t*(d.x-b.x),by=b.y+t*(d.y-b.y);
      for(let x=left;x<width-left;x++){
        const u=x/width, xx=ax+u*(bx-ax), yy=ay+u*(by-ay);
        if(xx<0||xx>=w-1||yy<0||yy>=h-1)continue;
        const ix=Math.floor(xx),iy=Math.floor(yy),fx=xx-ix,fy=yy-iy,k=iy*w+ix;
        data[y*width+x]=(1-fy)*((1-fx)*ink[k]+fx*ink[k+1])+fy*((1-fx)*ink[k+w]+fx*ink[k+w+1]);
      }
    }
    // Remove residual border fragments in the outer few pixels.
    for(let y=top;y<height-top;y++){
      let run=0;
      for(let x=left;x<width-left;x++){
        run=data[y*width+x]>45?run+1:0;
        if(run>width*.35){data.fill(0,y*width,(y+1)*width);break}
      }
    }
    for(let x=left;x<width-left;x++){
      let count=0;
      for(let y=top;y<height-top;y++)if(data[y*width+x]>50)count++;
      if(count>(height-2*top)*.72&&(x<left+3||x>=width-left-3)){
        for(let y=top;y<height-top;y++)data[y*width+x]=0;
      }
    }
    for(const v of data)hist[v]++;
    let peak=255, n=0;
    while(peak>0 && (n+=hist[peak])<Math.max(4,data.length*.008))peak--;
    if(peak<44)return null;
    const edge=Math.max(28, peak*.33);
    const clusters=[];
    for(let y=0;y<height;y++){
      let lo=width,hi=-1,mass=0;
      for(let x=0;x<width;x++)if(data[y*width+x]>edge){
        lo=Math.min(lo,x);hi=x;mass++;
      }
      if(mass<Math.max(2,Math.round(pitch*.014)))continue;
      let item=clusters.at(-1);
      if(!item || y-item.bottom>Math.max(1,Math.round(pitch/110))) {
        item={lo:width,hi:0,top:y,bottom:y,mass:0};clusters.push(item);
      }
      item.lo=Math.min(item.lo,lo);item.hi=Math.max(item.hi,hi);item.bottom=y;item.mass+=mass;
    }
    const line=clusters.sort((a,b)=>b.mass-a.mass)[0];
    const singleDigit=type==='shift' && height<pitch*.175;
    if(!line || line.mass<Math.max(7,pitch*pitch*(singleDigit ? .00065 : .0012))||line.hi-line.lo<pitch*(singleDigit ? .023 : .063)||line.bottom-line.top<2)return null;
    const start=Math.max(line.top-1,0), end=Math.min(line.bottom+2,height);
    const x0=Math.max(0,line.lo-2),x1=Math.min(width,line.hi+3);
    const item={type,data,width,start,end,x0,x1,peak,text:'',confidence:0};
    if(type==='shift' && line.top>height*.39 && line.bottom>height*.64){
      const fraction=Math.min(.48,(line.top-1)/height);
      const cut=(p,q)=>({x:p.x+(q.x-p.x)*fraction,y:p.y+(q.y-p.y)*fraction});
      item.label=isolate(image,[a,b,cut(a,c),cut(b,d)],pitch,'duty');
    }
    return item;
  }

  // Tiny labels may lose a letter under folds or shadows. Only accept known
  // report labels, never turn an unreadable word into a new responsibility.
  function duty(value){
    const text=value.toLowerCase().replace(/[^a-z0-9]/g,'').replace(/0/g,'o');
    const choices=[['baker','Bakery'],['bakery','Bakery'],['freshness','Freshness'],['nonfood','Non-food']];
    for(const [word,label] of choices){
      const limit=word.length<7?1:2;
      if(Math.abs(word.length-text.length)>limit)continue;
      let prev=Array.from({length:word.length+1},(_,i)=>i);
      for(const letter of text){
        const row=[prev[0]+1];
        for(let i=0;i<word.length;i++){
          row.push(Math.min(prev[i]+(letter!==word[i]),prev[i+1]+1,row[i]+1));
        }
        prev=row;
      }
      if(prev[word.length]<=limit)return label;
    }
    return '';
  }

  function paint(ctx,item,y,variant=0){
    const {width,data,x0,x1,start,end,peak}=item;
    const scale=Math.min(32/(end-start), 435/(x1-x0),5);
    const w=Math.round((x1-x0)*scale),h=Math.round((end-start)*scale);
    const patch=ctx.createImageData(w,h);
    // Upscale before thresholding to retain fine gaps in 0, 6, 8 and 9.
    for(let j=0;j<h;j++)for(let i=0;i<w;i++){
      const x=x0+i/scale,yy=start+j/scale;
      const a=Math.min(width-2,Math.floor(x)),b=Math.min(data.length/width-2,Math.floor(yy));
      const u=x-a,v=yy-b,p=b*width+a;
      const gray=(1-v)*((1-u)*data[p]+u*data[p+1])+v*((1-u)*data[p+width]+u*data[p+width+1]);
      const color=255*(1.27-(gray/peak)*(variant===1?2.6:variant||1.67));
      const k=(j*w+i)*4;
      patch.data[k]=patch.data[k+1]=patch.data[k+2]=color;patch.data[k+3]=255;
    }
    ctx.putImageData(patch,15,Math.floor(y-h/2));
  }

  // Stack non-empty cells into strips. Recover the cell from the TSV word
  // coordinates, never from line order (a missed line must not shift others).
  async function recognize(worker,items,whitelist='',variant=0,progress){
    const line=58;
    let last=0;
    for(let offset=0;offset<items.length;offset+=48){
      const batch=items.slice(offset,offset+48);
      online();
      const c=canvas(470,line*batch.length+10),ctx=c.getContext('2d');
      let pixels;
      try {
        ctx.fillStyle='white';ctx.fillRect(0,0,c.width,c.height);
        batch.forEach((item,j)=>paint(ctx,item,5+line*(j+.5),variant));
        // WebKit may return a null blob under memory pressure. Tesseract's
        // canvas loader never resolves in that case, so encode here instead.
        const blob=await limited(new Promise(resolve=>c.toBlob(resolve)),10000);
        if(!blob)throw new ReaderError('Not enough memory to analyse this page. Try a smaller photo.');
        pixels=await limited(blob.arrayBuffer(),10000);
      } finally { c.width=c.height=1; }
      if(progress)onRecognition=frac=>{
        const pct=Math.floor((offset+frac*batch.length)/items.length*20)*5;
        if(pct>last){last=pct;progress('Reading shifts and days away… '+pct+'%')}
      };
      let data;
      try {
        ({data}=await limited(worker.recognize(pixels,{
          tessedit_pageseg_mode:batch.length===1?'7':'6',
          tessedit_char_whitelist:whitelist,user_defined_dpi:'300'
        },{tsv:true}),45000));
      } finally { onRecognition=null; }
      for(const row of data.tsv.split('\n')){
        const f=row.split('\t');
        if(f[0]!=='5'||!f[11]?.trim())continue;
        const cell=batch[Math.floor((+f[7]+f[9]/2-5)/line)];
        if(!cell)continue;
        const confidence=+f[10];
        cell.confidence=cell.text?Math.min(cell.confidence,confidence):confidence;
        cell.text+=(cell.text?' ':'')+f[11].trim();
      }
    }
  }
  function time(value){
    const text=value.trim().replace(/[–—−]/g,'-');
    if(/^a?way$/i.test(text.replace(/\s/g,'')))return 'Away';
    const s=text.replace(/\s/g,'').replace(/[oOQ]/g,'0').replace(/[Il|]/g,'1').replace(/[.,;]/g,':');
    const match=s.match(/^(\d{1,2}):?(\d{2})-?(\d{1,2}):?(\d{2})$/);
    if(!match)return '';
    const [,a,b,c,d]=match;
    if(+a>23||+c>24||(+c===24&&+d!==0)||+b>=60||+d>=60)return '';
    return a.padStart(2,'0')+':'+b+'-'+(+c===24?'00':c.padStart(2,'0'))+':'+d;
  }
  function hours(value){
    const s=value.replace(/\s/g,'').replace(',','.');
    const text=/^\d{3,5}$/.test(s)?s.slice(0,-2)+'.'+s.slice(-2):s;
    return /^\d{1,3}(?:\.\d{1,2})?$/.test(text)?Number(text):null;
  }
  function units(value){
    const s=value.replace(/[,.\s]/g,'');
    return /^\d{1,7}$/.test(s)?Number(s):null;
  }
  function mondayFrom(text) {
    for(const [,d,m,y] of text.matchAll(/\b(\d{1,2})[/.\-](\d{1,2})[/.\-](20\d{2})\b/g)){
      const date=new Date(Date.UTC(+y,+m-1,+d));
      if(date.getUTCDate()===+d&&date.getUTCMonth()===+m-1&&date.getUTCDay()===1)return date.toISOString().slice(0,10);
    }
    return '';
  }
  async function readDate(worker,image,table,result){
    const {pitch,rows}=table;
    const a=rows[0][0],b=rows[0][4];
    if(a.y<pitch*.52)return;
    // Only the upper left carries Date Range. The right carries the run date.
    const line={at:x=>a.y+(b.y-a.y)*(x-a.x)/(b.x-a.x)};
    const fields=[];
    for(let y=Math.max(0,a.y-2.25*pitch);y<a.y-pitch*.15;y+=pitch*.2){
      const l=a.x-.04*pitch,r=a.x+2.5*pitch,off=y-line.at(l);
      const box=[{x:l,y},{x:r,y:line.at(r)+off},{x:l,y:y+pitch*.41},{x:r,y:line.at(r)+off+pitch*.41}];
      const cell=isolate(image,box,pitch,'date');
      if(cell)fields.push(cell);
    }
    // A tall Date Range crop can include two lines, losing the smaller store
    // number. Read the label and number together. Ignore unrelated ID numbers.
    for(let y=Math.max(0,a.y-1.7*pitch);y<a.y-.85*pitch;y+=pitch*.125){
      const l=a.x-.04*pitch,r=a.x+1.12*pitch,off=y-line.at(l);
      const box=[{x:l,y},{x:r,y:line.at(r)+off},{x:l,y:y+pitch*.27},{x:r,y:line.at(r)+off+pitch*.27}];
      const cell=isolate(image,box,pitch,'store');
      if(cell)fields.push(cell);
    }
    await recognize(worker,fields);
    result.monday=mondayFrom(fields.map(item=>item.text).join(' '));
    const stores=new Set(fields.map(item=>item.text.match(/\bStore\s*[:#]?\s*(\d{3,4})\b/i)?.[1]).filter(Boolean));
    if(stores.size===1)result.store=[...stores][0];
  }
  // Continuations have dates over each day but no year. Require a consensus
  // before returning a month and day. Never invent a year from a heading.
  async function readHeading(worker,image,table,result){
    const {pitch,rows}=table;
    const months=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
    for(let i=1;i<Math.min(5,rows.length);i++){
      const a=rows[i-1],b=rows[i],h=(b[4].y-a[4].y)/pitch;
      if(h<.15||h>.58)continue;
      const end=h>.34?a.map((p,j)=>({x:(p.x+b[j].x)/2,y:(p.y+b[j].y)/2})):b;
      const days=blank().map((_,k)=>isolate(image,[a[k+1],a[k+2],end[k+1],end[k+2]],pitch,'date'));
      if(days.filter(Boolean).length<5)continue;
      await recognize(worker,days.filter(Boolean));
      const votes=new Map();
      days.forEach((cell,k)=>{
        const m=cell?.text.toLowerCase().match(/\b(\d{1,2})\s*([a-z]{3})/);
        if(!m)return;
        const month=months.indexOf(m[2]),day=+m[1];
        if(month<0||day<1||day>31||month===2&&day<=k)return;
        const d=new Date(Date.UTC(2000,month,day-k));
        const key=d.toISOString().slice(5,10);
        votes.set(key,(votes.get(key)||0)+1);
      });
      const [best,next]=[...votes].sort((a,b)=>b[1]-a[1]);
      if(best&&best[1]>=2&&best[1]>(next?.[1]||0)){
        result.heading=best[0];
        return;
      }
    }
  }
  async function scan(worker,image,table,progress,needsNameCheck){
    const {pitch,rows:rules}=table;
    const result={monday:'',rows:[],units:blank(),scheduled:blank(),warnings:[]};
    const cells=[];
    // The Store title is centred over all days above the taller weekday
    // header. Exclude both, even if the title looks like text in Thursday.
    let first=1;
    for(let i=1;i<Math.min(4,rules.length-1);i++){
      if(rules[i][4].y-rules[i-1][4].y>pitch*.34)first=i+1;
    }
    for(let i=first;i<rules.length;i++){
      const prev=rules[i-1],next=rules[i];
      const height=next[4].y-prev[4].y;
      if(height>pitch*.34||height<pitch*.09)continue;
      const row=[];
      for(let x=0;x<9;x++){
        row.push(isolate(image,[prev[x],prev[x+1],next[x],next[x+1]],pitch,x===0?'name':x===8?'hours':'shift'));
      }
      // Relative coordinates allow the review screen to zoom in on this
      // printed row while the original photo is still in memory.
      row.boxes=prev.slice(0,9).map((pt,x)=>{
        const corners=[pt,prev[x+1],next[x],next[x+1]];
        const xs=corners.map(v=>v.x/image.w),ys=corners.map(v=>v.y/image.h);
        return [Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)];
      });
      if(row.some(Boolean))cells.push(row);
    }
    if(!cells.length||cells.length>60)throw Error(retry);
    progress('Reading the week and names…');
    await readDate(worker,image,table,result);
    await readHeading(worker,image,table,result);
    await recognize(worker,cells.map(r=>r[0]).filter(Boolean));
    const weakNames=cells.map(r=>r[0]).filter(c=>c&&(c.confidence<82||/[^a-z .'-]/i.test(c.text)||!c.text));
    if(weakNames.length){
      const retryNames=weakNames.map(c=>({...c,text:'',confidence:0}));
      await recognize(worker,retryNames,'',1);
      retryNames.forEach((c,i)=>{
        const old=weakNames[i];
        if(!c.text||c.text===old.text)return;
        if(!old.text||c.confidence>old.confidence+15&&/^[a-z .'-]+$/i.test(c.text)){
          old.alternative=old.text;old.text=c.text;old.confidence=c.confidence;
        }else old.alternative=c.text;
      });
    }
    progress('Reading weekly hours…');
    const digits='0123456789.,';
    await recognize(worker,cells.map(r=>r[8]).filter(Boolean),digits);
    const body=[],footer=[];
    for(let i=0;i<cells.length;i++){
      const row=cells[i], label=row[0]?.text||'';
      if(/employee|^store$|^name$|^staff$/i.test(label))continue;
      if(!body.length&&!row[0]&&!row[8]&&row.filter(Boolean).length<2)continue;
      const totals=!row[8]&&row.slice(1,8).filter(Boolean).length>=5;
      if(footer.length || (i>=cells.length-3 && !row[8] && (totals||/units|forecast|productiv|total|scheduled|net prod/i.test(label)))){
        footer.push(row);continue;
      }
      if(!row[8]&&!row.slice(1,8).some(Boolean))continue;
      body.push(row);
    }
    if(!body.length)throw Error(retry);
    result.footer=footer.length>0;
    const unreadable='The text is too unclear. Take a sharper, straight-on photo in good light with the whole table in view.';
    if(body.length>=4&&body.filter(row=>{
      const h=hours(row[8]?.text||'');
      return h!=null&&h<=168;
    }).length<body.length*.4)throw new ReaderError(unreadable);
    // The saved team can identify which tokens warrant a second look.
    // Keep the first reading and give the matcher independent evidence.
    if(needsNameCheck){
      const disputed=body.map(row=>row[0]).filter(c=>c&&needsNameCheck(c.text,c.alternative));
      const copies=disputed.map(c=>({...c,text:'',confidence:0}));
      await recognize(worker,copies,'',1.4);
      copies.forEach((c,i)=>{
        if(c.text&&c.confidence>=50&&c.text!==disputed[i].text)disputed[i].alternative=c.text;
      });
    }
    const shifts=body.flatMap(r=>r.slice(1,8)).filter(Boolean);
    const shiftChars='0123456789:-.Away';
    progress('Reading shifts and days away…');
    await recognize(worker,shifts,shiftChars,0,progress);
    const regular=t=>/^\d\d:(00|15|30|45)-\d\d:(00|15|30|45)$/.test(t);
    const uncertain=new Set(shifts.filter(item=>!time(item.text)||time(item.text)!=='Away'&&!regular(time(item.text))));
    // A plausible time can still be a digit error. Retry a whole row when
    // the shifts cannot cover the paid hours. Never invent a start time.
    function deficit(texts,paid){
      let total=0;
      for(const text of texts){
        const t=time(text);
        if(!t)return Infinity;
        if(t==='Away')continue;
        const [a,b,c,d]=t.split(/[-:]/).map(Number);
        total+=((c-a)*60+d-b+1440)%1440;
      }
      return paid*60-total;
    }
    // A small or missing allowance for breaks can signal a shortened
    // shift. Re-read those cells without assuming any particular break
    // length, and surface disagreement rather than guessing a time.
    for(const row of body){
      const paid=hours(row[8]?.text||'');
      const entries=row.slice(1,8).filter(item=>item&&time(item.text)!=='Away');
      const delta=deficit(entries.map(t=>t.text),paid);
      if(paid==null||delta>=0||delta<-60*entries.length||entries.some(c=>uncertain.has(c))){
        entries.forEach(c=>uncertain.add(c));
      }
    }
    if(uncertain.size){
      const originals=[...uncertain],copies=originals.map(item=>({...item,text:'',confidence:0}));
      await recognize(worker,copies,shiftChars,1);
      copies.forEach((item,i)=>{
        const old=originals[i],before=time(old.text),after=time(item.text);
        if(!after||before===after)return;
        if(before)old.conflict=true;
        if(!before||!regular(before)&&regular(after))old.text=item.text;
      });
    }
    if(shifts.length>=8&&shifts.filter(item=>time(item.text)).length<shifts.length*.5)throw new ReaderError(unreadable);
    const labels=shifts.filter(item=>item.label&&time(item.text).includes('-')).map(item=>item.label);
    if(labels.length){
      progress('Reading printed responsibilities…');
      await recognize(worker,labels);
      const missed=labels.filter(label=>!duty(label.text));
      const copies=missed.map(item=>({...item,text:''}));
      await recognize(worker,copies,'',1);
      copies.forEach((item,i)=>{if(duty(item.text))missed[i].text=item.text});
    }

    for(const row of body){
      const name=(row[0]?.text||'').trim().replace(/^[|]+|[|]+$/g,'').trim();
      const weekly=hours(row[8]?.text||'');

      const days=row.slice(1,8).map(item=>{
        if(!item)return '';
        const shift=time(item.text);
        if(!shift)return item.text||'?'
        return shift;
      });
      if(!days.some(t=>t.includes('-'))&&(!name&&days.some(Boolean)||days.filter(t=>/^\d{1,2}$/.test(t)).length>=2))continue;
      const duties=row.slice(1,8).map(item=>duty(item?.label?.text||''));
      const labelsToCheck=days.map((s,i)=>!!(s.includes('-')&&row[i+1]?.label&&!duties[i]));
      const timesToCheck=row.slice(1,8).map(item=>!!item?.conflict);
      result.rows.push({name,days,duties,hours:weekly>168?null:weekly,boxes:row.boxes,timesToCheck,
        alternative:row[0]?.alternative||'',faintName:!name||row[0].confidence<48,labelsToCheck});
    }
    if(footer.length){
      progress('Reading daily totals…');
      const first=footer[0],last=footer.at(-1);
      await recognize(worker,footer.flatMap(r=>r.slice(1,8)).filter(Boolean),digits);
      if(footer.length>=3||/units|forecast/i.test(first[0]?.text||'')){
        // A solitary zero between long unit figures can vanish in a batch.
        for(const cell of first.slice(1,8)){
          if(!cell||units(cell.text)!=null)continue;
          const retry={...cell,text:'',confidence:0};
          await recognize(worker,[retry],digits,1);
          if(units(retry.text)!=null)cell.text=retry.text;
        }
        result.units=first.slice(1,8).map(cell=>units(cell?.text||''));
      }
      if(footer.length>=3||/total|hours/i.test(last[0]?.text||'')){
        result.scheduled=last.slice(1,8).map(cell=>hours(cell?.text||''));
      }
      // Where the middle line prints productivity to one decimal place,
      // use it as an independent check. Only accept a second reading of
      // the printed amount, never a figure calculated from productivity.
      if(footer.length===3){
        for(let i=0;i<7;i++){
          const value=footer[1][i+1]?.text.trim().replace(',','.');
          if(!/^\d{1,4}\.\d$/.test(value)||+value===0)continue;
          const u=result.units[i],h=result.scheduled[i];
          const agrees=(units,hours)=>hours>0&&units>0&&Math.abs(units/hours-Number(value))<=.051;
          if(agrees(u,h))continue;
          const cells=[first[i+1],last[i+1]].map(item=>item&&({...item,text:'',confidence:0}));
          await recognize(worker,cells.filter(Boolean),digits,2);
          const altUnits=units(cells[0]?.text||''),altHours=hours(cells[1]?.text||'');
          const changeUnits=agrees(altUnits,h), changeHours=agrees(u,altHours);
          if(changeUnits&&!changeHours)result.units[i]=altUnits;
          if(changeHours&&!changeUnits)result.scheduled[i]=altHours;
        }
      }
    }
    result.partial=result.footer&&[...result.units,...result.scheduled].some(v=>v==null);
    if(result.partial)result.warnings.push('Some printed daily totals are missing. Check the bottom of the page.');
    if(!result.monday)result.warnings.push('Check the week start. The printed date range was not read.');
    return result;
  }

  window.readRotaPhoto=async(file,progress=()=>{},needsNameCheck)=>{
    online();
    if(busy)throw new ReaderError('A photo is already being analysed.');
    busy=true;
    clearTimeout(idle);
    try {
      progress('Opening photo…');
      const image=await photo(file);
      progress('Finding the rota grid…');
      await new Promise(resolve=>setTimeout(resolve,20));
      const table=grid(image);
      online();
      const reader=await getReader(progress);
      const result=await scan(reader,image,table,progress,needsNameCheck);
      online();
      return result;
    } catch(e) {
      window.releaseRotaReader();
      if(e instanceof ReaderError||e.message===retry)throw e;
      throw new ReaderError('Analysis failed. Try one clear, straight-on JPEG of the complete page.');
    } finally {
      busy=false;
      if(worker)idle=setTimeout(window.releaseRotaReader,15000);
    }
  };
})();
