import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
const { chromium } = createRequire(new URL("../../packages/render/package.json", import.meta.url))("playwright");

export const names = ["Ridge", "Coast", "City"];
export const sky = ["#fa985f", "#57c4c6", "#37367f"];
export const fps = 20;
export const brand = { fontFamily:"sans-serif", captionScale:1.35, captionColor:"#ffffff",
  highlightColor:"#ffe36c", lowerColor:"#fbefb8", lowerBackground:"#172c34" };

function artwork(i) {
  const shape = [
    `<circle cx="336" cy="106" r="52" fill="#ffe5a0"/>
    <path fill="#d55c46" d="M0 166L87 67 179 143 241 88 336 164 410 98 480 156V270H0"/>
    <path fill="#973d41" d="M0 166L96 119 141 148 233 58 371 197 435 145 480 180V270H0"/>
    <path fill="#ffeac4" d="M187 103L233 58 282 107 249 89 237 109 217 89"/>
    <path fill="#412b40" d="M0 139Q149 214 245 192T480 144V270H0"/>
    <path d="M251 192Q144 211 266 222T218 270H177Q309 228 209 222T251 192" fill="#ffc379"/>
    ${[20,48,72,90,120,350,380,412,444,470].map((x,j)=>`<path fill="#242435" transform="translate(${x} ${190+(j%3)*16}) scale(${0.7+(j%4)*0.22})" d="M-21 45L-9 19H-15L0-27 15 19H9L21 45H4V80H-4V45"/>`).join("")}`,
    `<circle cx="154" cy="105" r="43" fill="#fff3ba"/>
    <path fill="#318f9b" d="M0 131Q120 139 185 128T480 132V270H0"/>
    <path fill="#116879" d="M0 176Q50 157 136 176T310 173T480 164V270H0"/>
    <path fill="#083e53" d="M0 223Q127 198 201 219T480 202V270H0"/>
    <path fill="#ffe2b0" d="M242 67L199 144H242Z"/><path fill="#fff6de" d="M248 87L275 144H248Z"/>
    <path fill="#193647" d="M192 149H289L271 162H211Z"/>
    <path d="M277 167H214M301 174H249M113 144H180M142 152H165M114 159H168M33 193H111M358 200H419" fill="none" stroke="#90e2d4" stroke-width="3"/>
    <path d="M330 78q10-8 20 1q8-11 20-8M371 91q6-5 12 1q6-7 12-4" stroke="#12394b" stroke-width="3" fill="none"/>`,
    `<circle cx="326" cy="96" r="42" fill="#ffda91"/>
    ${Array.from({ length:36 },(_,n)=>`<circle cx="${(n*93)%480}" cy="${20+(n*19)%110}" r="${n%3===0?1.4:0.7}" fill="#f3d9ee"/>`).join("")}
    <path d="M0 167L115 108 176 174 253 123 362 170 480 104V270H0" fill="#68529d"/>
    ${Array.from({ length:13 },(_,n)=>{
      const x=n*39-8,y=94+(n*31)%82;
      return `<rect x="${x}" y="${y}" width="46" height="180" fill="${n%2?"#161c40":"#242653"}"/>`+
        Array.from({length:14},(_,j)=>`<rect x="${x+6+j%3*10}" y="${y+9+Math.floor(j/3)*12}" width="5" height="6" fill="${j%4===0?"#faac7e":"#4a448a"}"/>`).join("");
    }).join("")}
    <path fill="#101631" d="M0 223H480V270H0Z"/><path fill="#fb7a68" d="M0 225H480V229H0Z"/>`,
  ];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270" viewBox="0 0 480 270"><rect width="480" height="270" fill="${sky[i]}"/>${shape[i]}</svg>`;
}

export async function makeFixtures(root) {
  const browser = await chromium.launch({ executablePath: process.env.KAVIO_CHROMIUM_PATH });
  try {
    const page = await browser.newPage({ viewport: { width:480, height:270 }, deviceScaleFactor:2 });
    for (const [i,name] of names.entries()) {
      await page.setContent('<style>body{margin:0}</style>' + artwork(i));
      const still = join(root, name+".png");
      await page.screenshot({path:still});
      execFileSync("ffmpeg", ["-v","error","-i",still,"-vf",
        "zoompan=z='1+on*0.002':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=40:s=480x270:fps=20",
        "-pix_fmt","yuv420p","-c:v","libvpx-vp9","-deadline","realtime","-cpu-used","6","-crf","20","-b:v","0",
        join(root,name+".webm")]);
    }
  } finally { await browser.close(); }
  return {
    version:2, width:480,height:270, fps,duration:6, captions:false,
    sources:names.map((name,i)=>({source:name+".webm",audio:false,duration:2,offset:i*2})),
    scenes:names.map((id,i)=>({id,sourceIndex:i,start:i*2+0.25,end:i*2+1.75})),
    words:["Ridg","Coast","City"].map((word,i)=>({ word,start:2*i+0.5,end:2*i+1.5 })),
  };
}
