(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const els = {};
  [
    'openVideoBtn','addVideoBtn','addImageBtn','addAudioBtn','mainVideoInput','extraVideoInput','imageInput','audioInput',
    'stage','previewVideo','overlayLayer','emptyPreview','playBtn','prevFrameBtn','nextFrameBtn','timeText','fpsInput','mediaInfo','storyboardBtn',
    'inspectorEmpty','inspectorContent','fileName','clipTrack','clipStart','clipIn','clipOut','clipDuration','clipVolume','clipOpacity',
    'imageFields','imageX','imageY','imageScale','splitBtn','deleteClipBtn','undoBtn','zoomOutBtn','zoomInBtn','zoomRange','zoomLabel','fitTimelineBtn',
    'timeline','timelineInner','ruler','videoLane','videoAudioLane','imageLane','audioLane','subtitleLane','playhead','addSubtitleBtn','exportSrtBtn',
    'storyboardDialog','storyInterval','generateStoryboardBtn','storyboardGrid','asrBtn','asrDialog','asrUrl','asrToken','asrField','saveAsrConfigBtn','runAsrBtn','asrStatus',
    'exportBtn','exportDialog','exportType','exportFormat','exportVideoOptions','canvasPreset','canvasWidth','canvasHeight','fitMode','runExportBtn','exportStatus'
  ].forEach(id => els[id] = $(id));

  const HEADER_W=116, MIN_ZOOM=20, MAX_ZOOM=240, IMAGE_DEFAULT_DURATION=3;
  const AUDIO_EXT=/\.(mp3|wav|m4a|flac|aac|opus|ogg)$/i;
  const state={assets:[],videos:[],images:[],audios:[],subtitles:[],selected:null,playhead:0,zoom:90,playing:false,playStartClock:0,playbackRaf:0,undo:[],externalAudioEls:new Map(),overlayEls:new Map(),activeVideoAssetId:null,ffmpeg:null,ffmpegPromise:null,waveformQueue:Promise.resolve()};
  const uid=(p='id')=>`${p}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,8)}`;
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  const esc=(s='')=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const ext=file=>(file?.name?.split('.').pop()||'bin').toLowerCase();
  const fmt=(t=0)=>{t=Math.max(0,Number(t)||0);const m=Math.floor(t/60),s=Math.floor(t%60),ms=Math.floor((t%1)*1000);return `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}.${String(ms).padStart(3,'0')}`;};
  const srtTime=t=>{const h=Math.floor(t/3600);t%=3600;const m=Math.floor(t/60),s=Math.floor(t%60),ms=Math.floor((t%1)*1000);return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')},${String(ms).padStart(3,'0')}`;};

  function assetById(id){return state.assets.find(a=>a.id===id)||null;}
  function baseName(a){return (a?.file?.name||'webCut').replace(/\.[^.]+$/,'');}
  function videoDuration(){return state.videos.reduce((m,c)=>Math.max(m,c.start+c.duration),0);}
  function projectDuration(){let d=videoDuration();for(const c of state.images)d=Math.max(d,c.start+c.duration);for(const c of state.audios)d=Math.max(d,c.start+c.duration);for(const s of state.subtitles)d=Math.max(d,s.end);return d>0?d:.1;}
  function findClip(id){for(const kind of ['videos','images','audios']){const clip=state[kind].find(c=>c.id===id);if(clip)return{kind,clip};}return null;}
  function selectedClip(){return state.selected?findClip(state.selected.id):null;}
  function isAudioFile(file){return !!file&&((file.type||'').startsWith('audio/')||AUDIO_EXT.test(file.name||''));}
  function snapshot(){state.undo.push(JSON.stringify({videos:state.videos,images:state.images,audios:state.audios,subtitles:state.subtitles,subtitleStyle:state.subtitleStyle,selected:state.selected,playhead:state.playhead}));if(state.undo.length>40)state.undo.shift();}
  function undo(){const raw=state.undo.pop();if(!raw)return;const s=JSON.parse(raw);state.videos=s.videos;state.images=s.images;state.audios=s.audios;state.subtitles=s.subtitles;state.subtitleStyle=s.subtitleStyle;state.selected=s.selected;state.playhead=s.playhead;stopPlayback();reflowVideos();renderAll();}

  async function metadata(file,kind,url){if(kind==='image')return await new Promise(r=>{const i=new Image();i.onload=()=>r({duration:IMAGE_DEFAULT_DURATION,width:i.naturalWidth||0,height:i.naturalHeight||0});i.onerror=()=>r({duration:IMAGE_DEFAULT_DURATION,width:0,height:0});i.src=url;});const tag=document.createElement(kind==='audio'?'audio':'video');tag.preload='metadata';tag.src=url;return await new Promise(r=>{const done=()=>{tag.removeEventListener('loadedmetadata',done);tag.removeEventListener('error',done);r({duration:Number.isFinite(tag.duration)?tag.duration:0,width:tag.videoWidth||0,height:tag.videoHeight||0});};tag.addEventListener('loadedmetadata',done);tag.addEventListener('error',done);tag.load();});}
  // Read only MP4 box headers and timing fields, skipping mdat and large sample tables.
  async function sourceRate(file,asset){
    async function box(parent,type){
      for(let p=parent.start,i=0;p+8<=parent.end && i<256;i++){
        const h=new DataView(await file.slice(p,p+16).arrayBuffer());
        const tag=String.fromCharCode(...new Uint8Array(h.buffer,4,4));
        let size=h.getUint32(0), header=8;
        if(size===1){size=Number(h.getBigUint64(8));header=16;}
        if(!size)size=parent.end-p;
        if(size<header || p+size>parent.end)return;
        if(tag===type)return {start:p+header,end:p+size};
        p+=size;
      }
    }
    const read=async b=>new DataView(await file.slice(b.start,Math.min(b.end,b.start+32)).arrayBuffer());
    try{
      const moov=await box({start:0,end:file.size},'moov');
      if(!moov)return;
      for(let i=0;i<32;i++){
        const track=await box(moov,'trak');
        if(!track)return;
        moov.start=track.end;
        const media=await box(track,'mdia');
        if(!media || (await read(await box(media,'hdlr'))).getUint32(8)!==0x76696465)continue;
        const header=await read(await box(media,'mdhd'));
        const scale=header.getUint32(header.getUint8(0)===1?20:12);
        const table=await box(await box(media,'minf'),'stbl');
        const timing=await read(await box(table,'stts'));
        if(timing.getUint32(4)!==1)return; // variable frame duration
        const rate=scale/timing.getUint32(12);
        const samples=timing.getUint32(8);
        if(samples && rate>=1 && rate<=240){
          if(asset){
            if(Math.abs(samples/rate-asset.duration)>.1)return;
            asset.frames=samples;
            asset.fps=rate;
            asset.duration=samples/rate;
          }
          return rate;
        }
      }
    }catch{} // Non-MP4, fragmented or incomplete metadata: keep project setting.
  }
  let fpsEdited=false;
  els.fpsInput.step='any';
  els.fpsInput.title='逐帧定位与转码帧率，默认跟随首个可识别的恒定帧率 MP4，可手动修改';
  els.fpsInput.addEventListener('input',()=>{fpsEdited=true;});
  function projectRate(){return clamp(Number(els.fpsInput.value)||30,1,240);}
  function clipRate(c){return assetById(c.assetId)?.fps || projectRate();}
  function frameCount(a){return a.frames || Math.max(1,Math.round(a.duration*(a.fps||projectRate())));}
  function setEdge(c,edge,value){
    const a=assetById(c.assetId), rate=clipRate(c);
    let first=Math.round(c.in*rate), end=Math.round(c.out*rate);
    if(edge==='in')first=clamp(Math.round(value*rate),0,end-1);
    else end=clamp(Math.round(value*rate),first+1,frameCount(a));
    c.in=first/rate;
    c.out=end/rate;
    c.duration=(end-first)/rate;
  }
  function snapVideo(t){
    const c=activeVideo(t);
    if(!c)return t;
    const rate=clipRate(c);
    return c.start+Math.min(c.duration,Math.round((t-c.start)*rate)/rate);
  }
  function frameTarget(direction){
    const t=state.playhead;
    const c=direction<0?activeVideo(t-1e-7):activeVideo(t);
    const fps=c?clipRate(c):projectRate(), base=c?.start||0, pos=(t-base)*fps;
    const n=direction>0?Math.floor(pos+1e-7)+1:Math.ceil(pos-1e-7)-1;
    return c?base+clamp(n/fps,0,c.duration):base+n/fps;
  }
  async function makeAsset(file,kind){const url=URL.createObjectURL(file),m=await metadata(file,kind,url),a={id:uid('asset'),file,kind,url,duration:m.duration||0,width:m.width||0,height:m.height||0,peaks:null,hasAudio:kind==='audio'?true:null,wavePending:false};if(kind==='video'){
      const rate=await sourceRate(file,a);
      if(rate && !state.videos.length && !fpsEdited)els.fpsInput.value=+rate.toFixed(6);
    }
    state.assets.push(a);return a;}
  function clearProject(){stopPlayback();clearQueue();previousClip=null;if(!fpsEdited)els.fpsInput.value=30;for(const a of state.assets)try{URL.revokeObjectURL(a.url)}catch{};state.assets=[];state.videos=[];state.images=[];state.audios=[];state.subtitles=[];state.selected=null;state.playhead=0;state.activeVideoAssetId=null;els.previewVideo.removeAttribute('src');els.previewVideo.load();for(const el of state.externalAudioEls.values())el.remove();state.externalAudioEls.clear();for(const el of state.overlayEls.values())el.remove();state.overlayEls.clear();}

  els.openVideoBtn.onclick=()=>{els.mainVideoInput.value='';els.mainVideoInput.click();};
  els.mainVideoInput.onchange=async e=>{const file=e.target.files?.[0];if(!file)return;if((state.videos.length||state.audios.length)&&!confirm('打开新工程会清空当前时间轴，继续吗？'))return;clearProject();if(isAudioFile(file)){const a=await makeAsset(file,'audio'),c={id:uid('clip'),assetId:a.id,start:0,in:0,out:a.duration,duration:a.duration,volume:1};state.audios.push(c);state.selected={kind:'audios',id:c.id};queueWaveform(a);renderAll();return;}const a=await makeAsset(file,'video'),c={id:uid('clip'),assetId:a.id,start:0,in:0,out:a.duration,duration:a.duration,volume:1};state.videos.push(c);state.selected={kind:'videos',id:c.id};queueWaveform(a);renderAll();};
  els.addVideoBtn.onclick=()=>{els.extraVideoInput.value='';els.extraVideoInput.click();};
  els.extraVideoInput.onchange=async e=>{const files=[...(e.target.files||[])];if(!files.length)return;snapshot();for(const file of files){if(isAudioFile(file))continue;const a=await makeAsset(file,'video');state.videos.push({id:uid('clip'),assetId:a.id,start:0,in:0,out:a.duration,duration:a.duration,volume:1});queueWaveform(a);}reflowVideos();if(state.videos.length)state.selected={kind:'videos',id:state.videos.at(-1).id};renderAll();};
  els.addImageBtn.onclick=()=>{if(!state.videos.length){alert('图像覆盖需要先有视频');return;}els.imageInput.value='';els.imageInput.click();};
  els.imageInput.onchange=async e=>{const files=[...(e.target.files||[])];if(!files.length)return;snapshot();for(const file of files){const a=await makeAsset(file,'image'),c={id:uid('clip'),assetId:a.id,start:state.playhead,in:0,out:IMAGE_DEFAULT_DURATION,duration:IMAGE_DEFAULT_DURATION,opacity:1,x:50,y:50,scale:35};state.images.push(c);state.selected={kind:'images',id:c.id};}renderAll();};
  els.addAudioBtn.onclick=()=>{els.audioInput.value='';els.audioInput.click();};
  els.audioInput.onchange=async e=>{const files=[...(e.target.files||[])];if(!files.length)return;snapshot();for(const file of files){const a=await makeAsset(file,'audio'),c={id:uid('clip'),assetId:a.id,start:state.videos.length?state.playhead:projectDuration()>.1?projectDuration():0,in:0,out:a.duration,duration:a.duration,volume:1};state.audios.push(c);state.selected={kind:'audios',id:c.id};queueWaveform(a);}renderAll();};
  function reflowVideos(){let t=0;for(const c of state.videos){c.start=t;t+=c.duration;}}

  function queueWaveform(a){if(!a||a.wavePending||a.peaks||a.kind==='image')return;a.wavePending=true;state.waveformQueue=state.waveformQueue.then(async()=>{try{await ensurePeaks(a);}finally{a.wavePending=false;renderTimeline();}}).catch(err=>{a.wavePending=false;console.warn(err);});}
  async function ensurePeaks(a){if(a.peaks)return a.peaks;const C=window.AudioContext||window.webkitAudioContext;if(!C)return null;let ctx=new C();try{const arr=await a.file.arrayBuffer();let decoded;try{decoded=await ctx.decodeAudioData(arr.slice(0));}catch{try{await ctx.close();}catch{};const wav=await extractWav(a);ctx=new C();decoded=await ctx.decodeAudioData(wav.slice(0));}const data=decoded.getChannelData(0),bins=1600,step=Math.max(1,Math.floor(data.length/bins)),peaks=[];for(let i=0;i<bins;i++){let mn=1,mx=-1;const st=i*step,en=Math.min(data.length,st+step);for(let j=st;j<en;j++){const v=data[j];if(v<mn)mn=v;if(v>mx)mx=v;}peaks.push([mn===1?0:mn,mx===-1?0:mx]);}a.peaks=peaks;a.hasAudio=true;return peaks;}catch(err){a.hasAudio=false;return null;}finally{try{await ctx.close();}catch{}}}
  async function extractWav(a){const ff=await getFFmpeg(),input=`wave_${a.id}.${ext(a.file)}`,out=`wave_${a.id}.wav`;await safeDelete(ff,input);await safeDelete(ff,out);await ff.writeFile(input,new Uint8Array(await a.file.arrayBuffer()));const rc=await ff.exec(['-hide_banner','-loglevel','error','-i',input,'-vn','-ac','1','-ar','16000','-c:a','pcm_s16le',out]);if(rc!==0)throw new Error('没有可解码音频');const d=await ff.readFile(out);return d.buffer.slice(d.byteOffset,d.byteOffset+d.byteLength);}

  const frameFields=document.createElement('div');
  frameFields.className='field grid2';
  frameFields.innerHTML='<label>首帧（从 1 开始）<input type="number" min="1" step="1"></label><label>末帧（含该帧）<input type="number" min="1" step="1"></label>';
  els.clipOut.closest('.field').after(frameFields);
  const [firstInput,lastInput]=frameFields.querySelectorAll('input');
  function showFrames(f){
    const visible=f?.kind==='videos';
    frameFields.style.display=visible?'':'none';
    if(!visible)return;
    const c=f.clip, a=assetById(c.assetId), rate=clipRate(c);
    firstInput.parentElement.firstChild.textContent=a.fps?'首帧（从 1 开始）':'估算首帧（从 1 开始）';
    firstInput.value=Math.round(c.in*rate)+1;
    lastInput.value=Math.round(c.out*rate);
    firstInput.max=lastInput.value;
    lastInput.min=firstInput.value;
    lastInput.max=frameCount(a);
    frameFields.title=a.fps?'原素材帧号，包含首尾帧':'未识别恒定帧率，按项目 FPS 估算';
  }
  function editEdge(c,edge,value){
    stopPlayback();
    setEdge(c,edge,value);
    reflowVideos();
    state.playhead=c.start+(edge==='in'?0:Math.max(0,c.duration-1/clipRate(c)));
    renderAll();
  }
  for(const input of [firstInput,lastInput])input.onchange=()=>{
    const f=selectedClip();
    if(f?.kind!=='videos' || !Number.isInteger(input.valueAsNumber) || !input.validity.valid){
      showFrames(f);return;
    }
    snapshot();
    const first=input===firstInput;
    editEdge(f.clip,first?'in':'out',(input.valueAsNumber-(first?1:0))/clipRate(f.clip));
  };
  function renderInspector(){const f=selectedClip();showFrames(f);if(!f){els.inspectorEmpty.classList.remove('hidden');els.inspectorContent.classList.add('hidden');return;}const c=f.clip,a=assetById(c.assetId);els.inspectorEmpty.classList.add('hidden');els.inspectorContent.classList.remove('hidden');els.fileName.textContent=(a?.file?.name||'-')+(c.crop?` · 已裁剪 ${c.crop.width}×${c.crop.height}`:'');els.clipTrack.textContent=f.kind==='videos'?'视频':f.kind==='images'?'图像覆盖':'音频';els.clipStart.value=c.start.toFixed(3);els.clipDuration.value=c.duration.toFixed(3);els.clipIn.value=c.in.toFixed(3);els.clipOut.value=c.out.toFixed(3);els.clipVolume.value=Math.round((c.volume??1)*100);els.clipOpacity.value=Math.round((c.opacity??1)*100);els.imageFields.classList.toggle('hidden',f.kind!=='images');document.querySelector('.audio-only-field')?.classList.toggle('hidden',f.kind==='images');document.querySelector('.visual-only')?.classList.toggle('hidden',f.kind!=='images');if(f.kind==='images'){els.imageX.value=c.x;els.imageY.value=c.y;els.imageScale.value=c.scale;}els.clipStart.disabled=f.kind==='videos';}
  function applyField(field){const f=selectedClip();if(!f)return;snapshot();const c=f.clip,a=assetById(c.assetId);if(f.kind==='videos' && ['in','out','duration'].includes(field)){
      const value=field==='in'?els.clipIn.valueAsNumber:field==='out'?els.clipOut.valueAsNumber:c.in+els.clipDuration.valueAsNumber;
      if(Number.isFinite(value))editEdge(c,field,value);
      else renderInspector();
      return;
    }
    if(field==='start'&&f.kind!=='videos')c.start=Math.max(0,Number(els.clipStart.value)||0);if(field==='in')c.in=clamp(Number(els.clipIn.value)||0,0,Math.max(0,c.out-.02));if(field==='out')c.out=a.kind==='image'?Math.max(c.in+.02,Number(els.clipOut.value)||c.out):clamp(Number(els.clipOut.value)||c.out,c.in+.02,a.duration||c.out);if(field==='duration'){const d=Math.max(.05,Number(els.clipDuration.value)||c.duration);c.duration=a.kind==='image'?d:Math.min(d,Math.max(.05,(a.duration||c.out)-c.in));c.out=c.in+c.duration;}else if(['in','out'].includes(field))c.duration=Math.max(.05,c.out-c.in);if(field==='volume')c.volume=clamp((Number(els.clipVolume.value)||0)/100,0,2);if(field==='opacity')c.opacity=clamp((Number(els.clipOpacity.value)||0)/100,0,1);if(field==='x')c.x=clamp(Number(els.imageX.value)||50,0,100);if(field==='y')c.y=clamp(Number(els.imageY.value)||50,0,100);if(field==='scale')c.scale=clamp(Number(els.imageScale.value)||35,1,200);if(f.kind==='videos')reflowVideos();renderAll();}
  els.clipStart.onchange=()=>applyField('start');els.clipIn.onchange=()=>applyField('in');els.clipOut.onchange=()=>applyField('out');els.clipDuration.onchange=()=>applyField('duration');els.clipVolume.onchange=()=>applyField('volume');els.clipOpacity.onchange=()=>applyField('opacity');els.imageX.onchange=()=>applyField('x');els.imageY.onchange=()=>applyField('y');els.imageScale.onchange=()=>applyField('scale');

  function laneWidth(){return Math.max(900,Math.ceil(projectDuration()*state.zoom)+80)}
  function renderRuler(){const w=laneWidth(),d=projectDuration();els.ruler.style.width=`${HEADER_W+w}px`;let tick=1;if(state.zoom<40)tick=5;else if(state.zoom<70)tick=2;else if(state.zoom>160)tick=.5;let h=`<div class="ruler-head" style="width:${HEADER_W}px"></div><div class="ruler-lane" style="width:${w}px">`;for(let t=0;t<=d+tick;t+=tick)h+=`<span class="tick" style="left:${t*state.zoom}px"><i></i><b>${fmt(t).replace('.000','')}</b></span>`;els.ruler.innerHTML=h+'</div>';}
  function clipHtml(c,kind,label){const a=assetById(c.assetId),left=c.start*state.zoom,width=Math.max(6,c.duration*state.zoom),sel=state.selected?.id===c.id?'selected':'';return `<div class="tl-clip ${kind} ${sel}" data-kind="${kind}" data-id="${c.id}" style="left:${left}px;width:${width}px"><div class="trim-handle left" data-handle="left"></div><span>${label} ${esc(a?.file?.name||'')}</span>${kind==='audio'?'<canvas class="clip-wave"></canvas>':''}<div class="trim-handle right" data-handle="right"></div></div>`;}
  function renderTimeline(){const w=laneWidth();renderRuler();for(const lane of [els.videoLane,els.videoAudioLane,els.imageLane,els.audioLane,els.subtitleLane])lane.style.width=`${w}px`;els.videoLane.innerHTML=state.videos.map(c=>clipHtml(c,'video','🎬')).join('');els.videoAudioLane.innerHTML=state.videos.map(c=>`<div class="tl-clip audio derived" data-derived="${c.id}" style="left:${c.start*state.zoom}px;width:${Math.max(6,c.duration*state.zoom)}px"><span>🎵 原声</span><canvas class="clip-wave"></canvas></div>`).join('');els.imageLane.innerHTML=state.images.map(c=>clipHtml(c,'image','🖼️')).join('');els.audioLane.innerHTML=state.audios.map(c=>clipHtml(c,'audio','🎵')).join('');els.subtitleLane.innerHTML=state.subtitles.map((s,i)=>`<div class="subtitle-block" style="left:${s.start*state.zoom}px;width:${Math.max(6,(s.end-s.start)*state.zoom)}px">${esc(s.text)}</div>`).join('');bindTimeline();drawWaveforms();updatePlayheadUI();els.timelineInner.style.width=`${HEADER_W+w}px`;}
  function bindTimeline(){
    for(const node of els.timelineInner.querySelectorAll('.tl-clip[data-id]')){
      node.onpointerdown=e=>{
        if(e.button!==0 || !e.isPrimary)return;
        if(node.dataset.kind==='video' && !e.target.closest('.trim-handle'))return;
        startDrag(e,node);
      };
      if(node.dataset.kind==='video')continue;
      node.onclick=e=>{
        e.stopPropagation();
        state.selected={kind:node.dataset.kind==='image'?'images':'audios',id:node.dataset.id};
        renderTimeline();
        renderInspector();
        syncPreview(state.playhead,false);
      };
    }
  }
  function startDrag(e,node){e.preventDefault();e.stopPropagation();const kind=node.dataset.kind==='video'?'videos':node.dataset.kind==='image'?'images':'audios',c=state[kind].find(x=>x.id===node.dataset.id);if(!c)return;state.selected={kind,id:c.id};snapshot();const x0=e.clientX,orig={start:c.start,in:c.in,out:c.out,duration:c.duration},a=assetById(c.assetId),mode=e.target.dataset.handle||'move';const move=ev=>{const dt=(ev.clientX-x0)/state.zoom;if(kind==='videos' && mode!=='move'){
      stopPlayback();
      const left=mode==='left';
      setEdge(c,left?'in':'out',(left?orig.in:orig.out)+dt);
      state.playhead=c.start+(left?0:Math.max(0,c.duration-1/clipRate(c)));
    }else if(mode==='move'){if(kind!=='videos')c.start=Math.max(0,orig.start+dt);}else if(mode==='left'){let d=Math.max(dt,-orig.in);d=Math.min(d,orig.duration-.05);if(kind!=='videos')c.start=Math.max(0,orig.start+d);c.in=orig.in+d;c.duration=orig.duration-d;c.out=c.in+c.duration;}else{let dur=Math.max(.05,orig.duration+dt);if(a.kind!=='image')dur=Math.min(dur,Math.max(.05,(a.duration||orig.out)-orig.in));c.duration=dur;c.out=c.in+dur;}if(kind==='videos')reflowVideos();renderTimeline();renderInspector();syncPreview(state.playhead,false);};const up=()=>window.removeEventListener('pointermove',move);window.addEventListener('pointermove',move);window.addEventListener('pointerup',up,{once:true});}
  function drawWaveforms(){document.querySelectorAll('[data-derived] .clip-wave').forEach(canvas=>{const c=state.videos.find(x=>x.id===canvas.closest('[data-derived]').dataset.derived),a=assetById(c?.assetId);if(a){queueWaveform(a);if(a.peaks)drawCanvas(canvas,a,c);}});els.audioLane.querySelectorAll('.clip-wave').forEach(canvas=>{const node=canvas.closest('[data-id]'),c=state.audios.find(x=>x.id===node.dataset.id),a=assetById(c?.assetId);if(a){queueWaveform(a);if(a.peaks)drawCanvas(canvas,a,c);}});}
  function drawCanvas(canvas,a,c){if(!a.peaks||!canvas.isConnected)return;const r=canvas.getBoundingClientRect();if(r.width<2)return;const dpr=devicePixelRatio||1;canvas.width=Math.round(r.width*dpr);canvas.height=Math.round(r.height*dpr);const g=canvas.getContext('2d');g.setTransform(dpr,0,0,dpr,0,0);g.clearRect(0,0,r.width,r.height);g.strokeStyle='#7158d3';g.beginPath();const p0=Math.floor((a.duration?c.in/a.duration:0)*a.peaks.length),p1=Math.max(p0+1,Math.ceil((a.duration?c.out/a.duration:1)*a.peaks.length));for(let x=0;x<r.width;x++){const pi=Math.min(p1-1,p0+Math.floor(x/Math.max(1,r.width)*(p1-p0))),p=a.peaks[pi]||[0,0],mid=r.height/2;g.moveTo(x,mid+p[0]*mid*.86);g.lineTo(x,mid+p[1]*mid*.86);}g.stroke();}

  function updatePlayheadUI(){els.playhead.style.transform=`translateX(${HEADER_W+state.playhead*state.zoom}px)`;const c=activeVideo(state.playhead);
    const suffix=c?` · ${assetById(c.assetId).fps?'':'约'}第${Math.floor((c.in+state.playhead-c.start)*clipRate(c)+1e-7)+1}帧`:'';
    els.timeText.textContent=`${fmt(state.playhead)} / ${fmt(projectDuration())}${suffix}`;}
  // The lane's viewport rect already includes horizontal scrolling.
  function timeAt(x){
    return clamp((x-els.videoLane.getBoundingClientRect().left)/state.zoom,0,projectDuration());
  }
  function selectVideoAt(t){
    const clip=activeVideo(t);
    if(!clip || state.selected?.id===clip.id)return;
    state.selected={kind:'videos',id:clip.id};
    els.timelineInner.querySelectorAll('.tl-clip').forEach(node=>{
      node.classList.toggle('selected',node.dataset.id===clip.id);
    });
    renderInspector();
  }
  const guide=document.createElement('div');
  guide.className='seek-guide';
  guide.hidden=true;
  guide.setAttribute('aria-hidden','true');
  els.timelineInner.append(guide);
  const guideLabel=document.createElement('span');
  guide.append(guideLabel);
  function showTime(t){
    const x=HEADER_W+t*state.zoom;
    guide.hidden=false;
    guide.style.left=x+'px';
    guideLabel.textContent=fmt(t);
    guideLabel.style.transform='translateX('+(clamp(x-38,els.timeline.scrollLeft+HEADER_W,els.timeline.scrollLeft+els.timeline.clientWidth-80)-x)+'px)';
  }
  const grip=document.createElement('div');
  grip.className='playhead-grip';
  grip.title='拖动播放头';
  els.playhead.append(grip);
  const scrubArea='.playhead-grip,.ruler-lane,#videoLane,#videoAudioLane';
  let scrubId=null, scrubFrame=0, scrubX=0, gripOffset=0;
  let previewPending=false;

  // Keep the cursor independent of the decoder. Only the newest time matters.
  function previewScrub(){
    if(scrubId===null || !previewPending || els.previewVideo.seeking)return;
    previewPending=false;
    syncPreview(state.playhead,false);
  }
  els.previewVideo.addEventListener('seeked',previewScrub);
  function paintScrub(){
    scrubFrame=0;
    const t=snapVideo(timeAt(scrubX-gripOffset));
    state.playhead=t;
    updatePlayheadUI();
    selectVideoAt(t);
    showTime(t);
    previewPending=true;
    previewScrub();
  }
  els.timelineInner.addEventListener('pointerdown',e=>{
    if(scrubId!==null || e.button!==0 || !e.isPrimary || !e.target.closest(scrubArea) || e.target.closest('.trim-handle'))return;
    e.preventDefault();
    scrubId=e.pointerId;
    scrubX=e.clientX;
    gripOffset=e.target===grip?scrubX-els.playhead.getBoundingClientRect().left:0;
    els.timelineInner.setPointerCapture(scrubId);
    els.timelineInner.classList.add('scrubbing');
    stopPlayback();
    paintScrub();
  });
  els.timelineInner.addEventListener('pointermove',e=>{
    if(scrubId!==null){
      if(e.pointerId!==scrubId)return;
      scrubX=e.clientX;
      if(!scrubFrame)scrubFrame=requestAnimationFrame(paintScrub);
    }else if(e.pointerType==='mouse' && !e.buttons && e.target.closest(scrubArea) && !e.target.closest('.trim-handle')){
      showTime(timeAt(e.clientX));
    }else guide.hidden=true;
  });
  function finishScrub(e){
    if(e.pointerId!==scrubId)return;
    if(e.type==='pointerup')scrubX=e.clientX;
    cancelAnimationFrame(scrubFrame);
    scrubFrame=0;
    scrubId=null;
    previewPending=false;
    guide.hidden=true;
    els.timelineInner.classList.remove('scrubbing');
    const t=snapVideo(timeAt(scrubX-gripOffset));
    seekTo(t);
    selectVideoAt(t);
  }
  for(const type of ['pointerup','pointercancel','lostpointercapture']){
    els.timelineInner.addEventListener(type,finishScrub);
  }
  els.timelineInner.onpointerleave=()=>guide.hidden=true;
  els.timeline.onscroll=()=>guide.hidden=true;
  els.timelineInner.onclick=e=>{
    if(e.target===els.timelineInner || e.target.closest(scrubArea+',.tl-clip,.track-header,.ruler-head,.subtitle-block,button,input'))return;
    seekTo(timeAt(e.clientX));
  };
  function setZoom(v,anchor=state.playhead,offset=els.timeline.clientWidth/2){
    state.zoom=clamp(Number(v)||90,MIN_ZOOM,MAX_ZOOM);
    els.zoomRange.value=state.zoom;
    els.zoomLabel.textContent=state.zoom+'px/s';
    guide.hidden=true;
    renderTimeline();
    els.timeline.scrollLeft=Math.max(0,HEADER_W+anchor*state.zoom-offset);
  }
  els.zoomRange.oninput=()=>setZoom(els.zoomRange.value);els.zoomInBtn.onclick=()=>setZoom(state.zoom+15);els.zoomOutBtn.onclick=()=>setZoom(state.zoom-15);els.fitTimelineBtn.onclick=()=>{setZoom(clamp(Math.max(300,els.timeline.clientWidth-HEADER_W-30)/projectDuration(),MIN_ZOOM,MAX_ZOOM),0);els.timeline.scrollLeft=0;};
  function navigateWheel(e){
    if(e.altKey || scrubId!==null || e.buttons || !e.deltaY || Math.abs(e.deltaX)>Math.abs(e.deltaY))return;
    const timeline=e.currentTarget===els.timeline;
    const direction=Math.sign(e.deltaY);
    if(e.ctrlKey || e.metaKey){
      if(!timeline)return;
      e.preventDefault();
      const offset=e.clientX-els.timeline.getBoundingClientRect().left;
      if(offset<HEADER_W)setZoom(state.zoom-direction*12);
      else setZoom(state.zoom-direction*12,(els.timeline.scrollLeft+offset-HEADER_W)/state.zoom,offset);
      return;
    }
    if(!state.videos.length || (timeline && !e.target.closest(scrubArea)))return;
    e.preventDefault();
    stopPlayback();
    seekTo(e.shiftKey?state.playhead+direction:frameTarget(direction));
    selectVideoAt(state.playhead);
    const x=HEADER_W+state.playhead*state.zoom-els.timeline.scrollLeft;
    if(x<HEADER_W || x>els.timeline.clientWidth-8)els.timeline.scrollLeft+=x-(HEADER_W+els.timeline.clientWidth)/2;
  }
  for(const surface of [els.stage,els.timeline])surface.addEventListener('wheel',navigateWheel,{passive:false});
  function splitSelected(){
    let f=selectedClip();
    const active=activeVideo(state.playhead);
    if(active && (!f || f.kind==='videos'))f={clip:active,kind:'videos'};
    if(!f)return;
    const c=f.clip,isVideo=f.kind==='videos',t=isVideo?snapVideo(state.playhead):state.playhead;
    const margin=isVideo ? .5/clipRate(c) : .02;
    if(t<=c.start+margin||t>=c.start+c.duration-margin)return;
    snapshot();
    if(isVideo){stopPlayback();state.playhead=t;}
    const off=t-c.start,right={...c,id:uid('clip'),start:t,in:c.in+off,duration:c.duration-off,out:c.out};c.duration=off;c.out=c.in+off;state[f.kind].splice(state[f.kind].indexOf(c)+1,0,right);if(f.kind==='videos')reflowVideos();state.selected={kind:f.kind,id:right.id};renderAll();}
  function deleteSelected(){const f=selectedClip();if(!f)return;snapshot();state[f.kind]=state[f.kind].filter(c=>c.id!==f.clip.id);if(f.kind==='videos')reflowVideos();state.selected=null;seekTo(Math.min(state.playhead,projectDuration()));renderAll();}
  els.splitBtn.onclick=splitSelected;els.deleteClipBtn.onclick=deleteSelected;els.undoBtn.onclick=undo;

  function activeVideo(t){return state.videos.find(c=>t+1e-9>=c.start && t+1e-9<c.start+c.duration)||null;}
  function activeAudio(t){return state.audios.filter(c=>t>=c.start&&t<c.start+c.duration);}
  function updateOrientation(c){const a=c?assetById(c.assetId):null;document.body.classList.remove('media-portrait','media-landscape','media-square','media-audio');if(!a){document.body.classList.add('media-audio');els.mediaInfo.textContent=state.audios.length?'音频工程':'未载入';return;}const r=(a.width||16)/(a.height||9),mode=r<.86?'media-portrait':r>1.16?'media-landscape':'media-square';document.body.classList.add(mode);els.mediaInfo.textContent=`${mode==='media-portrait'?'竖屏':mode==='media-landscape'?'横屏':'方屏'} ${a.width}×${a.height}`;}
  let queued=null, previousClip=null;
  function releaseVideo(v){
    v.pause();
    v.removeAttribute('src');
    v.load();
  }
  function clearQueue(){
    if(queued)releaseVideo(queued.video);
    queued=null;
  }
  function prepareNext(c){
    const next=state.videos[state.videos.indexOf(c)+1];
    if(!next || (next.assetId===c.assetId && Math.abs(next.in-c.out)<1e-6)){
      clearQueue();
      return;
    }
    if(queued?.clip===next && queued.start===next.in)return;
    clearQueue();
    const video=document.createElement('video');
    video.playsInline=true;
    video.preload='auto';
    video.src=assetById(next.assetId).url;
    video.currentTime=next.in;
    queued={video,clip:next,start:next.in};
  }
  function syncPreview(t,play){
    window.__webCutSubtitlePreview?.(t);
    const c=activeVideo(t)||(!play && t===videoDuration()?state.videos.at(-1):null);
    if(c!==previousClip || !play)updateOrientation(c);
    if(c){
      const a=assetById(c.assetId);
      els.emptyPreview.classList.add('hidden');
      const cut=c!==previousClip && (!previousClip || previousClip.assetId!==c.assetId ||
        Math.abs(previousClip.out-c.in)>1e-6 || Math.abs(previousClip.start+previousClip.duration-c.start)>1e-6);
      const prepared=queued?.clip===c && queued.start===c.in;
      if(prepared){
        const old=els.previewVideo, ready=queued.video;
        queued=null;
        old.removeEventListener('seeked',previewScrub);
        ready.id=old.id;
        ready.className=old.className;
        ready.style.cssText=old.style.cssText;
        ready.addEventListener('seeked',previewScrub);
        old.replaceWith(ready);
        els.previewVideo=ready;
        releaseVideo(old);
        state.activeVideoAssetId=a.id;
      }else if(state.activeVideoAssetId!==a.id){
        els.previewVideo.src=a.url;
        state.activeVideoAssetId=a.id;
      }
      const video=els.previewVideo;
      const rate=clipRate(c);
      const offset=play?t-c.start:(Math.floor((t-c.start)*rate+1e-7)+.5)/rate;
      const local=clamp(c.in+offset,c.in,Math.max(c.in,c.out-(play ? .0001:.5/rate)));
      const tolerance=!play ? .0001 : cut ? (prepared ? 1/projectRate() : .0001) : .12;
      if((!play || cut || !video.seeking) && Math.abs(video.currentTime-local)>tolerance){
        try{video.currentTime=local;}catch{}
      }
      video.volume=clamp(c.volume??1,0,1);
      video.style.display='block';
      if(play){
        if(video.paused && !video.ended)video.play().catch(()=>{});
        if(c!==previousClip)prepareNext(c);
      }else video.pause();
    }else{
      clearQueue();
      els.previewVideo.pause();
      els.previewVideo.style.display='none';
      els.emptyPreview.classList.remove('hidden');
      els.emptyPreview.textContent=state.audios.length?'🎵 音频工程':'打开视频 / 音频开始剪辑';
    }
    previousClip=c;
    const activeImages=new Set();for(const ic of state.images){let el=state.overlayEls.get(ic.id);if(t>=ic.start&&t<ic.start+ic.duration){const ia=assetById(ic.assetId);if(!el){el=new Image();el.src=ia.url;el.className='overlay-image';els.overlayLayer.appendChild(el);state.overlayEls.set(ic.id,el);}activeImages.add(ic.id);el.style.display='block';el.style.left=`${ic.x}%`;el.style.top=`${ic.y}%`;el.style.width=`${ic.scale}%`;el.style.opacity=String(ic.opacity??1);}}for(const[id,el]of state.overlayEls)if(!activeImages.has(id))el.style.display='none';
    const aa=new Set();for(const ac of activeAudio(t)){const a=assetById(ac.assetId);let el=state.externalAudioEls.get(ac.id);if(!el){el=document.createElement('audio');el.src=a.url;el.preload='auto';document.body.appendChild(el);state.externalAudioEls.set(ac.id,el);}aa.add(ac.id);const local=ac.in+(t-ac.start);if(Math.abs((el.currentTime||0)-local)>.12)try{el.currentTime=local}catch{};el.volume=clamp(ac.volume??1,0,1);if(play)el.play().catch(()=>{});else el.pause();}for(const[id,el]of state.externalAudioEls)if(!aa.has(id))el.pause();}
  function seekTo(t){state.playhead=clamp(t,0,projectDuration());if(state.playing)state.playStartClock=performance.now()-state.playhead*1000;syncPreview(state.playhead,state.playing);updatePlayheadUI();}
  function startPlayback(){if(state.playing||(!state.videos.length&&!state.audios.length))return;previousClip=null;state.playing=true;state.playStartClock=performance.now()-state.playhead*1000;els.playBtn.textContent='❚❚';syncPreview(state.playhead,true);tick();}
  function stopPlayback(){state.playing=false;cancelAnimationFrame(state.playbackRaf);els.playBtn.textContent='▶';els.previewVideo.pause();for(const el of state.externalAudioEls.values())el.pause();}
  function tick(){if(!state.playing)return;const t=(performance.now()-state.playStartClock)/1000;if(t>=projectDuration()){seekTo(projectDuration());stopPlayback();return;}state.playhead=t;syncPreview(t,true);updatePlayheadUI();state.playbackRaf=requestAnimationFrame(tick);}
  els.playBtn.onclick=()=>state.playing?stopPlayback():startPlayback();function stepFrame(d){stopPlayback();seekTo(frameTarget(d));selectVideoAt(state.playhead);}els.prevFrameBtn.onclick=()=>stepFrame(-1);els.nextFrameBtn.onclick=()=>stepFrame(1);

  els.storyboardBtn.onclick=()=>{if(!state.videos.length){alert('故事板仅支持视频');return;}els.storyboardDialog.showModal();};
  els.generateStoryboardBtn.onclick=async()=>{const c=selectedClip()?.kind==='videos'?selectedClip().clip:activeVideo(state.playhead);if(!c)return;const a=assetById(c.assetId),interval=Math.max(.1,Number(els.storyInterval.value)||1),v=document.createElement('video');v.src=a.url;v.muted=true;v.preload='auto';await new Promise(r=>{v.onloadedmetadata=r;v.onerror=r});const canvas=document.createElement('canvas');canvas.width=320;canvas.height=Math.max(120,Math.round(320*(a.height||9)/(a.width||16)));const g=canvas.getContext('2d'),cards=[];els.storyboardGrid.textContent='生成中…';for(let t=c.in,n=0;t<c.out&&n<200;t+=interval,n++){await new Promise(r=>{v.onseeked=r;v.currentTime=Math.min(t,Math.max(0,a.duration-.02))});g.drawImage(v,0,0,canvas.width,canvas.height);cards.push({t,url:canvas.toDataURL('image/jpeg',.72)})}els.storyboardGrid.innerHTML=cards.map(x=>`<div class="story-card" data-t="${x.t}"><img src="${x.url}"><div>${fmt(x.t)}</div></div>`).join('');};
  function setExportUI(){const audioOnly=els.exportType.value==='audio';els.exportVideoOptions?.classList.toggle('hidden',audioOnly);}
  els.exportType.onchange=setExportUI;
  els.exportBtn.onclick=()=>{if(!state.videos.length&&!state.audios.length){alert('请先打开视频或音频');return;}els.exportType.value=state.videos.length?'video':'audio';const first=state.videos.length?assetById(state.videos[0].assetId):null;const size=first?window.WebCutCrop.dimensions(state.videos[0],first):null;els.canvasPreset.value='source';els.canvasWidth.value=size?.width||1920;els.canvasHeight.value=size?.height||1080;setExportUI();els.exportDialog.showModal();};
  els.canvasPreset.onchange=()=>{const v=els.canvasPreset.value;if(v==='source'){const a=assetById(state.videos[0]?.assetId);if(a){const size=window.WebCutCrop.dimensions(state.videos[0],a);els.canvasWidth.value=size.width;els.canvasHeight.value=size.height;}}else if(v==='1080p'){els.canvasWidth.value=1920;els.canvasHeight.value=1080;}else if(v==='portrait'){els.canvasWidth.value=1080;els.canvasHeight.value=1920;}};
  els.runExportBtn.onclick=exportProject;

  async function renderTimelineAudioWav(){const result=await renderAudioOnly('wav',true);return new Blob([result.data.buffer],{type:'audio/wav'});}
  function preferredAudioFormat(){if(!state.videos.length&&state.audios.length===1){const a=assetById(state.audios[0].assetId),e=ext(a.file);if(['wav','mp3','flac','m4a','ogg','opus','aac'].includes(e))return e;}return 'wav';}
  async function renderAudioOnly(format,forAsr=false){
    const ff=await getFFmpeg();
    const clips=[];
    for(const c of state.videos){const a=assetById(c.assetId);if(a.hasAudio===null)await ensurePeaks(a);if(a.hasAudio!==false)clips.push({clip:c,asset:a});}
    for(const c of state.audios)clips.push({clip:c,asset:assetById(c.assetId)});
    if(!clips.length)throw new Error('时间轴没有可导出的音频');
    const unique=[...new Map(clips.map(x=>[x.asset.id,x.asset])).values()],idx=new Map(),args=[];
    for(let i=0;i<unique.length;i++){const a=unique[i],name=`aud_${i}.${ext(a.file)}`;await safeDelete(ff,name);await ff.writeFile(name,new Uint8Array(await a.file.arrayBuffer()));idx.set(a.id,i);args.push('-i',name);}
    const filters=[],labs=[];let n=0;
    for(const {clip:c,asset:a} of clips){const lab=`a${n++}`,delay=Math.max(0,Math.round(c.start*1000));filters.push(`[${idx.get(a.id)}:a]atrim=start=${c.in}:end=${c.out},asetpts=PTS-STARTPTS,adelay=${delay}|${delay},volume=${c.volume??1}[${lab}]`);labs.push(lab);}
    const dur=projectDuration();filters.push(labs.length===1?`[${labs[0]}]anull[aout]`:`${labs.map(x=>`[${x}]`).join('')}amix=inputs=${labs.length}:normalize=0,atrim=duration=${dur}[aout]`);
    const out=forAsr?'timeline_asr.wav':`output_audio.${format}`;await safeDelete(ff,out);const codec=forAsr?['-ac','1','-ar','16000','-c:a','pcm_s16le']:audioCodecArgs(format);const cmd=[...args,'-filter_complex',filters.join(';'),'-map','[aout]',...codec,'-t',dur.toFixed(3),out];const rc=await ff.exec(cmd);if(rc!==0)throw new Error(`FFmpeg 音频导出失败（code ${rc}）`);let data;try{data=await ff.readFile(out);}catch{throw new Error('FFmpeg 没有生成输出文件，请检查音轨或格式');}return{data,out};
  }

  let exportRunning=false;
  async function exportProject(){
    if(exportRunning)return;exportRunning=true;els.runExportBtn.disabled=true;
    let subtitleFiles=[],subtitleFF;
    try{
      const type=els.exportType.value;
      if(type==='audio'){
        let format=els.exportFormat.value;
        if(format==='original'){
          if(!state.videos.length&&state.audios.length===1){const c=state.audios[0],a=assetById(c.assetId);if(c.start<=.001&&c.in<1e-9&&Math.abs(c.out-a.duration)<1e-9&&Math.abs(c.volume-1)<.001){downloadBlob(a.file,`${baseName(a)}_cut.${ext(a.file)}`);els.exportStatus.textContent='导出完成（原始音频，无重编码）';return;}}
          format=preferredAudioFormat();
        }
        els.exportStatus.textContent='正在导出音频…';const r=await renderAudioOnly(format,false);downloadBlob(new Blob([r.data.buffer]),`webCut_export.${format}`);els.exportStatus.textContent='导出完成';return;
      }
      if(!state.videos.length)throw new Error('视频导出需要至少一个视频片段');
      let format=els.exportFormat.value;if(format==='original')format='mp4';const W=Math.max(2,Math.round((Number(els.canvasWidth.value)||1920)/2)*2),H=Math.max(2,Math.round((Number(els.canvasHeight.value)||1080)/2)*2),fit=els.fitMode.value;
      const burn=document.getElementById('burnSubtitles').checked&&state.subtitles.some(s=>s.end>0&&s.start<videoDuration()&&s.text.trim());
      if(!burn&&state.videos.length===1&&!state.images.length&&!state.audios.length&&els.exportFormat.value==='original'&&fit==='contain'){const c=state.videos[0],a=assetById(c.assetId);if(!c.crop&&c.in<1e-9&&Math.abs(c.out-a.duration)<1e-9&&W===a.width&&H===a.height){downloadBlob(a.file,`${baseName(a)}_cut.${ext(a.file)}`);els.exportStatus.textContent='导出完成（原始视频）';return;}}
      els.exportStatus.textContent='正在加载 FFmpeg…';const ff=await getFFmpeg(),used=[...new Set([...state.videos.map(c=>c.assetId),...state.images.map(c=>c.assetId),...state.audios.map(c=>c.assetId)])].map(assetById),index=new Map(),args=[];
      for(let i=0;i<used.length;i++){const a=used[i],name=`in_${i}.${ext(a.file)}`;await safeDelete(ff,name);await ff.writeFile(name,new Uint8Array(await a.file.arrayBuffer()));index.set(a.id,i);if(a.kind==='image')args.push('-loop','1');args.push('-i',name);}
      const filters=[],vLabs=[],fps=projectRate();
      // Round cumulative boundaries once. A run of short cuts must not accumulate drift.
      let frames=0;
      for(let i=0;i<state.videos.length;i++){
        const c=state.videos[i],a=assetById(c.assetId),idx=index.get(a.id),lab=`v${i}`;
        const end=Math.round((c.start+c.duration)*fps);
        const count=end-frames;
        if(count<=0)throw new Error(`第 ${i+1} 段短于一个输出帧，请提高 FPS 或延长片段`);
        frames=end;
        const scale=fit==='cover'?`scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`:`scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black`;
        const crop=window.WebCutCrop.filter(c.crop,a.width,a.height);
        const first=Math.round(c.in*a.fps),last=Math.round(c.out*a.fps);
        const trim=a.fps?`trim=start_frame=${first}:end_frame=${last}`:`trim=start=${c.in.toFixed(9)}:end=${c.out.toFixed(9)}`;
        const convert=a.fps && Math.abs(fps-a.fps)<1e-6 && last-first===count
          ? '' : `fps=${fps}:round=near:eof_action=pass,tpad=stop_mode=clone:stop=1,trim=end_frame=${count},`;
        filters.push(`[${idx}:v]${trim},setpts=PTS-STARTPTS,${crop}${scale},setsar=1,${convert}settb=expr=1/${fps},setpts=N[${lab}]`);
        vLabs.push(lab);
      }
      if(!frames)throw new Error('时间轴不足一帧，请提高 FPS 或延长片段');
      filters.push(`${vLabs.map(x=>`[${x}]`).join('')}concat=n=${vLabs.length}:v=1:a=0,settb=expr=1/${fps},setpts=N[vbase]`);
      let prev='vbase';for(let i=0;i<state.images.length;i++){const c=state.images[i],a=assetById(c.assetId),idx=index.get(a.id),img=`img${i}`,next=`vo${i}`,w=Math.max(2,Math.round(W*c.scale/100)),x=`${W}*${c.x/100}-overlay_w/2`,y=`${H}*${c.y/100}-overlay_h/2`;filters.push(`[${idx}:v]scale=${w}:-1,format=rgba,colorchannelmixer=aa=${c.opacity??1}[${img}]`);filters.push(`[${prev}][${img}]overlay=x='${x}':y='${y}':enable='between(t,${c.start},${c.start+c.duration})'[${next}]`);prev=next;}
      if(burn){els.exportStatus.textContent='正在绘制字幕…';subtitleFF=ff;const overlay=await window.WebCutSubtitleRenderer.prepare(ff,state.subtitles.map(s=>({...s})),{...state.subtitleStyle},W,H,videoDuration(),message=>{els.exportStatus.textContent=message;});subtitleFiles=overlay.files;args.push('-f','concat','-safe','0','-i',overlay.manifest);filters.push(`[${used.length}:v]format=rgba,setpts=PTS-STARTPTS[subcanvas]`);filters.push(`[${prev}][subcanvas]overlay=0:0:eof_action=repeat:format=auto,format=yuv420p[vsubbed]`);prev='vsubbed';}
      const audioClips=[];for(const c of state.videos){const a=assetById(c.assetId);if(a.hasAudio===null)await ensurePeaks(a);if(a.hasAudio!==false)audioClips.push({c,a});}for(const c of state.audios)audioClips.push({c,a:assetById(c.assetId)});const labs=[];let n=0;for(const {c,a} of audioClips){const lab=`ax${n++}`,delay=Math.round(c.start*1000);filters.push(`[${index.get(a.id)}:a]atrim=start=${c.in}:end=${c.out},asetpts=PTS-STARTPTS,adelay=${delay}|${delay},volume=${c.volume??1}[${lab}]`);labs.push(lab);}let audio=false;if(labs.length){audio=true;filters.push(labs.length===1?`[${labs[0]}]anull[aout]`:`${labs.map(x=>`[${x}]`).join('')}amix=inputs=${labs.length}:normalize=0,atrim=duration=${projectDuration()}[aout]`);}
      const out=`output.${format}`;await safeDelete(ff,out);const cmd=[...args,'-filter_complex',filters.join(';'),'-map',`[${prev}]`];if(audio)cmd.push('-map','[aout]');if(format==='webm')cmd.push('-c:v','libvpx-vp9','-crf','32','-b:v','0',...(audio?['-c:a','libopus','-b:a','160k']:[]));else cmd.push('-c:v','libx264','-preset','veryfast','-crf','20',...(audio?['-c:a','aac','-b:a','192k']:[]));cmd.push('-r',String(fps),'-t',(frames/fps).toFixed(9),out);els.exportStatus.textContent='正在本机合并 / 转码…';const rc=await ff.exec(cmd);if(rc!==0)throw new Error(`FFmpeg 视频导出失败（code ${rc}）`);let d;try{d=await ff.readFile(out);}catch{throw new Error('FFmpeg 没有生成输出文件');}downloadBlob(new Blob([d.buffer]),`webCut_export.${format}`);els.exportStatus.textContent='导出完成';
    }catch(err){els.exportStatus.textContent='导出失败：'+String(err?.message||err);}finally{for(const file of subtitleFiles)await safeDelete(subtitleFF,file);exportRunning=false;els.runExportBtn.disabled=false;}
  }
  function audioCodecArgs(f){if(f==='wav')return['-c:a','pcm_s16le'];if(f==='mp3')return['-c:a','libmp3lame','-q:a','2'];if(f==='flac')return['-c:a','flac'];if(f==='opus'||f==='ogg')return['-c:a','libopus','-b:a','160k'];if(f==='aac')return['-c:a','aac','-b:a','192k'];return['-c:a','aac','-b:a','192k'];}

  async function getFFmpeg(){if(state.ffmpeg)return state.ffmpeg;if(state.ffmpegPromise)return state.ffmpegPromise;state.ffmpegPromise=(async()=>{const m=await import('https://esm.sh/@ffmpeg/ffmpeg@0.12.15'),u=await import('https://esm.sh/@ffmpeg/util@0.12.2'),ff=new m.FFmpeg();ff.on('progress',({progress})=>{if(els.exportDialog.open)els.exportStatus.textContent=`处理中 ${(Math.max(0,progress)*100).toFixed(1)}%`;});const bootstrap='import "https://esm.sh/@ffmpeg/ffmpeg@0.12.15/es2022/worker.js";',worker=URL.createObjectURL(new Blob([bootstrap],{type:'text/javascript'})),base='https://unpkg.com/@ffmpeg/core@0.12.10/dist/umd';try{await ff.load({classWorkerURL:worker,coreURL:await u.toBlobURL(`${base}/ffmpeg-core.js`,'text/javascript'),wasmURL:await u.toBlobURL(`${base}/ffmpeg-core.wasm`,'application/wasm')});}finally{setTimeout(()=>URL.revokeObjectURL(worker),1000);}state.ffmpeg=ff;return ff;})();try{return await state.ffmpegPromise;}finally{state.ffmpegPromise=null;}}
  async function safeDelete(ff,name){try{await ff.deleteFile(name)}catch{}}
  function downloadBlob(blob,name){const u=URL.createObjectURL(blob),a=document.createElement('a');a.href=u;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),3000);}
  function renderAll(){renderTimeline();renderInspector();syncPreview(state.playhead,false);}
  window.addEventListener('keydown',e=>{if(['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName))return;if(e.code==='Space'){e.preventDefault();state.playing?stopPlayback():startPlayback();}else if(e.key==='ArrowLeft')stepFrame(-1);else if(e.key==='ArrowRight')stepFrame(1);else if(e.key.toLowerCase()==='s')splitSelected();else if(e.key==='Delete')deleteSelected();});
  window.addEventListener('beforeunload',()=>{for(const a of state.assets)try{URL.revokeObjectURL(a.url)}catch{}});
  els.zoomRange.value=state.zoom;els.zoomLabel.textContent=`${state.zoom}px/s`;renderAll();
})();
