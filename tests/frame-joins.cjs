const fs=require('fs'),cp=require('child_process'),assert=require('assert');
const path=require('node:path'), os=require('node:os');
const src=fs.readFileSync(path.join(__dirname,'../app-v062.js'),'utf8'),section=(a,b)=>src.slice(src.indexOf(a),src.indexOf(b,src.indexOf(a)));
const window={WebCutCrop:require('../crop-tools.js')};
function video(){return {style:{},currentTime:0,paused:true,addEventListener(){},removeEventListener(){},play(){this.paused=false;return Promise.resolve()},pause(){this.paused=true},removeAttribute(){},load(){},replaceWith(){}}}
const document={getElementById:()=>({checked:false}),createElement:video};
const els={previewVideo:video(),emptyPreview:{classList:{add(){},remove(){}}},fpsInput:{value:25,addEventListener(){}},exportType:{value:'video'},exportFormat:{value:'mp4'},canvasWidth:{value:320},canvasHeight:{value:180},fitMode:{value:'contain'},runExportBtn:{},exportStatus:{}};
const state={assets:[],videos:[],images:[],audios:[],subtitles:[],externalAudioEls:new Map(),overlayEls:new Map(),playhead:0};
const updateOrientation=()=>{},previewScrub=()=>{},safeDelete=async()=>{},getFFmpeg=async()=>({writeFile:async()=>{},exec:async cmd=>{state.cmd=cmd;return 1}});
eval(section('  const clamp=', '  function findClip')+section('  async function sourceRate','  async function makeAsset')+section('  function activeVideo','  function updateOrientation')+section('  let queued=', '  function seekTo')+section('  let exportRunning=', '  function audioCodecArgs')+';globalThis.api={setEdge,snapVideo,sourceRate,frameTarget,syncPreview,exportProject}');
// Run with Node 20+, ffmpeg and ffprobe. Use synthetic inputs only.
(async()=>{
const cwd=process.cwd(),temp=fs.mkdtempSync(path.join(os.tmpdir(),'webcut-joins-'));
try{
process.chdir(temp);
const rates=[25,30,60,30000/1001];
for(const [id,fps] of rates.entries()){
 cp.execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=320x180:r='+(id===3?'30000/1001':fps)+':d=1','-f','lavfi','-i','sine=d=1','-c:v','libx264','-c:a','aac',fps+'.mp4']);
 const file=new File([fs.readFileSync(fps+'.mp4')],fps+'.mp4');
 assert.equal(await api.sourceRate(file),fps);
 state.assets.push({file,id,width:320,height:180,hasAudio:true,url:file.name});
 if(id<3)state.videos.push({assetId:id,in:0,out:1,duration:1,start:id});
}
for(let i=0;i<75;i++){state.playhead=api.frameTarget(1);assert(Math.abs(state.playhead-(i+1)/25)<1e-9)}
api.syncPreview(0,true);let prev=els.previewVideo;api.syncPreview(1,true);assert(prev.paused);assert.equal(els.previewVideo.src,'30.mp4');api.syncPreview(2,true);assert.equal(els.previewVideo.src,'60.mp4');
async function run(expected){
 state.cmd=null;await api.exportProject();assert(state.cmd,els.exportStatus.textContent);
 cp.execFileSync('ffmpeg',['-loglevel','error','-y',...state.cmd.map(x=>x.replace(/^in_(\d).mp4$/,(_,n)=>rates[[...new Set(state.videos.map(c=>c.assetId))][n]]+'.mp4'))]);
 const streams=JSON.parse(cp.execFileSync('ffprobe',['-v','error','-show_entries','stream=duration,nb_frames,avg_frame_rate','-of','json','output.mp4'])).streams;
 console.log(streams);
 assert(Math.abs(streams[0].duration-streams[1].duration)<=0.5/els.fpsInput.value+1e-6);
 assert.equal(+streams[0].nb_frames,expected);
}
await run(75);
els.fpsInput.value=29.97;await run(90);els.fpsInput.value=25;
state.videos=Array.from({length:20},(_,i)=>({assetId:i%3,in:.08,out:.215,duration:.135,start:i*.135}));
await run(68);
state.videos=Array.from({length:25},(_,i)=>({assetId:0,in:i/25,out:(i+1)/25,duration:.04,start:i/25}));
await run(25);
// Decode the export and match every picture against its source, including both sides of cuts.
function decode(name){
  return cp.execFileSync('ffmpeg',['-v','error','-i',name,'-vf','scale=96:54','-pix_fmt','gray','-f','rawvideo','-'],{maxBuffer:4000000});
}
for(const [id,rate] of rates.entries()){
  const a=state.assets[id];
  a.duration=1;
  assert.equal(await api.sourceRate(a.file,a),rate);
  assert.equal(a.frames,Math.round(rate));
  els.fpsInput.value=rate;
  const ranges=[[3,8],[10,11],[a.frames-4,a.frames],[1,2]];
  let cursor=0;
  state.videos=ranges.map(([first,end])=>{
    const clip={assetId:id,in:0,out:1,start:cursor};
    api.setEdge(clip,'in',(first+.1)/rate);
    api.setEdge(clip,'out',(end-.1)/rate);
    cursor+=clip.duration;
    return clip;
  });
  state.playhead=5/rate;
  assert(Math.abs(api.frameTarget(-1)-4/rate)<1e-9);
  api.syncPreview(state.playhead,false);
  assert.equal(Math.floor(els.previewVideo.currentTime*rate),10);
  const expected=ranges.flatMap(([lo,hi])=>Array.from({length:hi-lo},(_,i)=>lo+i));
  await run(expected.length);
  const source=decode(a.file.name),output=decode('output.mp4'),size=96*54;
  expected.forEach((frame,index)=>{
    let best=Infinity,match=-1;
    for(let i=0;i<a.frames;i++){
      let error=0;
      for(let j=0;j<size;j++)error+=Math.abs(source[i*size+j]-output[index*size+j]);
      if(error<best){best=error;match=i;}
    }
    assert.equal(match,frame,'source '+rate+' fps, output frame '+index);
  });
  console.log('Matched source indices',rate,expected.join(','));
}

}finally{process.chdir(cwd);fs.rmSync(temp,{recursive:true,force:true})}
})().catch(err=>{console.error(err);process.exitCode=1})
