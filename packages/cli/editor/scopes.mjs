// This page embeds only numeric scope data from the local decoder.
export function scopeReport({ frame, summary, bins, histogram, waveform, parade, vectorscope }) {
  return `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Kavio scopes — frame ${frame}</title>
<style>
*{box-sizing:border-box}body{margin:auto;padding:3vw;color:#e3ebe9;background:#101719;font:15px system-ui;max-width:1300px}
header{border-bottom:1px solid #465654;padding-bottom:18px}h1{font-size:24px}p,footer{color:#b4c6c3}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,400px),1fr));gap:18px}
h2{font-size:16px;font-weight:550}canvas{width:100%;background:#081011;border:1px solid #344542}
footer{padding:18px 0}
</style><header><h1>Kavio scopes · frame ${frame}</h1>
<p>Rec. 709 luma · minimum ${summary.minLuma} · mean ${summary.meanLuma.toFixed(1)} · maximum ${summary.maxLuma} · ${summary.samples.toLocaleString("en-US")} samples</p></header>
<main>${["RGB histogram","Luma waveform","RGB parade","Vectorscope · Cb / Cr"].map((name,i) =>
  `<section><h2>${name}</h2><canvas id="scope${i}" width="768" height="384" aria-label="${name}"></canvas></section>`).join("")}</main>
<footer>Display RGB · 8-bit · ${summary.width} × ${summary.height} sampled image · density uses logarithmic intensity. The waveform and parade run from black at the bottom to white at the top.</footer>
<script>
const colors=["#ff685f","#65e19b","#59aafa"], n=${bins};
function chart(id){
 const c=document.getElementById("scope"+id).getContext("2d");
 c.fillStyle="#233335";
 for(let i=0;i<=8;i++){c.fillRect(96*i,0,1,384);c.fillRect(0,48*i,768,1)}
 c.globalCompositeOperation="lighter";
 return c;
}
const hist=chart(0), channels=${JSON.stringify([histogram.red,histogram.green,histogram.blue])};
const peak=Math.log1p(Math.max(...channels.flat()));
channels.forEach((values,j)=>{hist.fillStyle=colors[j];values.forEach((v,x)=>hist.fillRect(x*3,384,3,-384*Math.log1p(v)/peak))});
function density(id,data,cols){
 const ctx=chart(id), width=id===3?384:768, max=Math.log1p(Math.max(...data));
 data.forEach((v,i)=>{
   if(!v)return;
   const x=i%cols,y=Math.floor(i/cols);
   ctx.globalAlpha=Math.log1p(v)/max;
   ctx.fillStyle=id===2?colors[Math.floor(x/n)]:"#83f3ce";
   ctx.fillRect((768-width)/2+x*width/cols,384-(y+1)*384/n,width/cols,384/n);
 });
}
density(1,${JSON.stringify(waveform)},n);
density(2,${JSON.stringify(parade)},3*n);
density(3,${JSON.stringify(vectorscope)},n);
</script></html>`;
}
