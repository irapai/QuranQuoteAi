(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const el = {
    speaker:$('speakerName'), language:$('language'), start:$('startBtn'), pause:$('pauseBtn'),
    resume:$('resumeBtn'), stop:$('stopBtn'), timer:$('timer'), status:$('statusText'),
    dot:$('statusDot'), state:$('sessionState'), metaSpeaker:$('metaSpeaker'),
    transcript:$('transcript'), interim:$('interim'), liveChip:$('liveChip'),
    capture:$('captureBtn'), scanQuotes:$('scanQuotesBtn'), quoteList:$('quoteList'), quoteCount:$('quoteCount'),
    selectAll:$('selectAllQuotes'), shareSelected:$('shareSelectedBtn'),
    copyTranscript:$('copyTranscriptBtn'), downloadTranscript:$('downloadTranscriptBtn'),
    clearTranscript:$('clearTranscriptBtn'), audioWrap:$('audioWrap'),
    audioPlayer:$('audioPlayer'), downloadAudio:$('downloadAudio'), message:$('message')
  };
  const STORAGE_KEY = 'quranquote_ai_v3';
  const suggestionList = $('suggestionList');
  const suggestionCount = $('suggestionCount');
  const State = {IDLE:'idle', RECORDING:'recording', PAUSED:'paused', STOPPED:'stopped'};
  const app = {
    state:State.IDLE, speaker:'', stream:null, recorder:null, chunks:[], audioUrl:null,
    recognition:null, recognitionWanted:false, restartTimer:null, restartCount:0,
    timer:null, startedAt:0, elapsed:0, quotes:[], suggestions:[], selected:new Set(), lastFinal:'', seenCandidates:new Set()
  };
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

  function notify(message) {
    el.message.textContent = message;
    el.message.classList.remove('hidden');
    clearTimeout(notify.timeout);
    notify.timeout = setTimeout(() => el.message.classList.add('hidden'), 3500);
  }
  function duration(ms) {
    const s=Math.floor(ms/1000), h=Math.floor(s/3600), m=Math.floor(s%3600/60), sec=s%60;
    return [h,m,sec].map(n=>String(n).padStart(2,'0')).join(':');
  }
  function elapsed() { return app.elapsed + (app.state===State.RECORDING ? Date.now()-app.startedAt : 0); }
  function saveLocal() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        quotes:app.quotes, suggestions:app.suggestions, transcript:el.transcript.value, speaker:el.speaker.value
      }));
    } catch(e) { notify('Could not save locally. Device storage may be full or unavailable.'); }
  }
  function loadLocal() {
    try {
      const raw=localStorage.getItem(STORAGE_KEY);
      if(!raw) return;
      const data=JSON.parse(raw);
      if(Array.isArray(data.quotes)) app.quotes=data.quotes.filter(q=>q && typeof q.text==='string');
      if(Array.isArray(data.suggestions)) app.suggestions=data.suggestions.filter(q=>q && typeof q.text==='string');
      if(typeof data.transcript==='string') el.transcript.value=data.transcript;
      if(typeof data.speaker==='string') el.speaker.value=data.speaker;
    } catch(e) { notify('Saved data could not be read.'); }
    el.metaSpeaker.textContent=el.speaker.value.trim()||'—';
  }
  function updateUI() {
    const recording=app.state===State.RECORDING, paused=app.state===State.PAUSED;
    el.start.disabled=recording||paused;
    el.pause.disabled=!recording; el.resume.disabled=!paused; el.stop.disabled=!(recording||paused);
    el.speaker.disabled=recording||paused; el.language.disabled=recording||paused;
    el.timer.textContent=duration(elapsed());
    el.state.textContent=recording?'Recording':paused?'Paused':app.state===State.STOPPED?'Stopped':'Not started';
    el.status.textContent=recording?'Recording':paused?'Paused':app.state===State.STOPPED?'Session ended':'Ready';
    el.dot.classList.toggle('recording',recording);
    el.liveChip.classList.toggle('active',recording);
    el.liveChip.textContent=recording?'LIVE':'STANDBY';
  }
  function timerStart(){clearInterval(app.timer);app.timer=setInterval(updateUI,250);updateUI();}
  function timerStop(){clearInterval(app.timer);app.timer=null;updateUI();}
  function setInterim(text){el.interim.textContent=text|| (app.state===State.RECORDING?'Listening…':'Waiting for speech…');}
  function normalise(s){return s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu,'').replace(/\s+/g,' ').trim();}
  function appendFinal(text) {
    const clean=text.replace(/\s+/g,' ').trim(), norm=normalise(clean);
    if(!norm || norm===normalise(app.lastFinal)) return;
    const prev=normalise(app.lastFinal);
    if(prev && norm.startsWith(prev) && el.transcript.value.trimEnd().endsWith(app.lastFinal.trim())) {
      const current=el.transcript.value.trimEnd();
      el.transcript.value=current.slice(0,current.length-app.lastFinal.trim().length)+clean+' ';
    } else {
      const sentence=clean.charAt(0).toUpperCase()+clean.slice(1);
      el.transcript.value += (el.transcript.value && !/\s$/.test(el.transcript.value)?' ':'')+sentence+' ';
    }
    app.lastFinal=clean;
    el.transcript.scrollTop=el.transcript.scrollHeight;
    saveLocal();
  }
  // V3 beta: transparent, deterministic heuristics; not an AI model.
  function detectQuoteCandidates(finalText) {
    const chunks = finalText.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [];
    chunks.forEach(raw => {
      const text = raw.trim();
      const words = text.split(/\s+/).filter(Boolean);
      if (words.length < 7 || words.length > 42) return;
      const lower = text.toLowerCase();
      const patterns = [
        /\b(we must|we should|you must|you should|never|always|remember|the most important|the key is|the truth is)\b/,
        /\b(learn|knowledge|faith|patience|mercy|character|discipline|success|failure|life|heart|purpose)\b/,
        /\b(not .* but|because|therefore|that is why|in other words)\b/
      ];
      const matched = patterns.filter(p => p.test(lower)).length;
      if (matched === 0) return;
      const key = normalise(text);
      if (!key || app.seenCandidates.has(key) ||
          app.quotes.some(q => normalise(q.text) === key) ||
          app.suggestions.some(q => normalise(q.text) === key)) return;
      app.seenCandidates.add(key);
      app.suggestions.unshift({
        id: (crypto.randomUUID?.() || String(Date.now()+Math.random())),
        text, speaker: app.speaker || el.speaker.value.trim(),
        timestamp: duration(elapsed()),
        reason: matched > 1 ? 'Several reflective or emphasis cues detected.' : 'A possible emphasis or reflective statement detected.'
      });
      renderSuggestions();
      saveLocal();
    });
  }
  function renderSuggestions() {
    if (!suggestionList) return;
    suggestionList.replaceChildren();
    suggestionCount.textContent = app.suggestions.length;
    if (!app.suggestions.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML = '<span>✧</span><strong>No suggestions yet</strong><p>As complete sentences arrive, possible quotes will appear here for your review.</p>';
      suggestionList.appendChild(empty);
      return;
    }
    app.suggestions.forEach(s => {
      const card = document.createElement('article'); card.className = 'suggestion-card';
      const tag = document.createElement('div'); tag.className = 'suggestion-label'; tag.textContent = 'REVIEW BEFORE SAVING';
      const quote = document.createElement('blockquote'); quote.textContent = '“' + s.text + '”';
      const meta = document.createElement('div'); meta.className = 'suggestion-meta';
      meta.textContent = (s.speaker || 'Unknown speaker') + ' · ' + (s.timestamp || '');
      const reason = document.createElement('p'); reason.className = 'suggestion-reason'; reason.textContent = s.reason;
      const actions = document.createElement('div'); actions.className = 'suggestion-actions';
      const make = (label, cls, fn) => { const b=document.createElement('button'); b.className='text-link '+cls; b.textContent=label; b.addEventListener('click',fn); return b; };
      actions.append(
        make('Approve', 'approve', () => approveSuggestion(s.id)),
        make('Edit', '', () => editSuggestion(s.id)),
        make('Discard', 'discard', () => discardSuggestion(s.id))
      );
      card.append(tag, quote, meta, reason, actions);
      suggestionList.appendChild(card);
    });
  }
  function approveSuggestion(id) {
    const s = app.suggestions.find(x => x.id === id); if (!s) return;
    if (app.quotes.some(q => normalise(q.text) === normalise(s.text) && q.speaker === s.speaker)) {
      discardSuggestion(id); notify('This quote is already saved.'); return;
    }
    app.quotes.unshift({id:s.id, text:s.text, speaker:s.speaker, time:new Date().toLocaleTimeString(), timestamp:s.timestamp});
    app.suggestions = app.suggestions.filter(x => x.id !== id);
    app.selected.add(s.id); saveLocal(); renderSuggestions(); renderQuotes();
    notify('Approved and moved to Saved Quotes.');
  }
  function editSuggestion(id) {
    const s = app.suggestions.find(x => x.id === id); if (!s) return;
    const updated = window.prompt('Review or edit the suggested quote:', s.text);
    if (updated === null) return;
    if (!updated.trim()) { notify('Suggestion cannot be empty.'); return; }
    s.text = updated.trim(); saveLocal(); renderSuggestions();
  }
  function discardSuggestion(id) {
    app.suggestions = app.suggestions.filter(x => x.id !== id);
    saveLocal(); renderSuggestions();
  }
  function createRecognition() {
    const rec=new SpeechRecognition();
    rec.lang=el.language.value; rec.continuous=true; rec.interimResults=true; rec.maxAlternatives=1;
    rec.onstart=()=>{app.restartCount=0;setInterim('');};
    rec.onresult=e=>{
      let interim='';
      for(let i=e.resultIndex;i<e.results.length;i++){
        const result=e.results[i], phrase=result[0].transcript.trim();
        if(result.isFinal) appendFinal(phrase); else interim+=phrase+' ';
      }
      setInterim(interim.trim());
    };
    rec.onerror=e=>{
      if(['not-allowed','service-not-allowed','audio-capture','language-not-supported'].includes(e.error)){
        app.recognitionWanted=false; notify('Transcription stopped: '+e.error+'. Audio recording may continue.');
      } else if(e.error==='network') notify('Speech recognition network issue. Retrying…');
    };
    rec.onend=()=>{
      setInterim('');
      if(app.recognitionWanted && app.state===State.RECORDING) scheduleRestart();
    };
    return rec;
  }
  function startRecognition() {
    if(!SpeechRecognition) {notify('Live transcription is not supported in this browser. Audio recording can still work.');return;}
    app.recognitionWanted=true;
    try {app.recognition=createRecognition();app.recognition.start();}
    catch(e){if(e.name!=='InvalidStateError') notify('Could not start speech recognition: '+e.message);}
  }
  function stopRecognition() {
    app.recognitionWanted=false;clearTimeout(app.restartTimer);app.restartTimer=null;
    if(app.recognition){const r=app.recognition;r.onend=null;r.onresult=null;try{r.stop();}catch(e){}app.recognition=null;}
    setInterim('');
  }
  function scheduleRestart() {
    if(app.restartTimer) return;
    if(app.restartCount>=8){app.recognitionWanted=false;notify('Transcription has stopped restarting. Audio recording can continue; try Pause then Resume.');return;}
    app.restartCount++;
    app.restartTimer=setTimeout(()=>{app.restartTimer=null;if(app.recognitionWanted&&app.state===State.RECORDING)startRecognition();},Math.min(350*app.restartCount,2500));
  }
  async function startRecording() {
    const speaker=el.speaker.value.trim();
    if(!speaker){notify('Enter the speaker name before recording.');el.speaker.focus();return;}
    if(!navigator.mediaDevices?.getUserMedia){notify('Microphone access requires a supported browser on HTTPS or localhost.');return;}
    el.start.disabled=true;
    try {app.stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true}});}
    catch(e){notify('Microphone permission or access failed: '+e.message);app.stream=null;updateUI();return;}
    app.speaker=speaker;app.elapsed=0;app.startedAt=Date.now();app.lastFinal='';
    app.chunks=[];
    if(typeof MediaRecorder!=='undefined'){
      try{
        const types=['audio/webm;codecs=opus','audio/webm','audio/mp4'];
        const mime=types.find(t=>MediaRecorder.isTypeSupported?.(t));
        app.recorder=mime?new MediaRecorder(app.stream,{mimeType:mime}):new MediaRecorder(app.stream);
        app.recorder.ondataavailable=e=>{if(e.data?.size)app.chunks.push(e.data);};
        app.recorder.onstop=()=>{
          if(!app.chunks.length)return;
          const blob=new Blob(app.chunks,{type:app.recorder?.mimeType||'audio/webm'});
          if(app.audioUrl)URL.revokeObjectURL(app.audioUrl);
          app.audioUrl=URL.createObjectURL(blob);el.audioPlayer.src=app.audioUrl;
          const ext=blob.type.includes('mp4')?'m4a':'webm';
          el.downloadAudio.href=app.audioUrl;el.downloadAudio.download='quranquote-lecture.'+ext;
          el.audioWrap.classList.remove('hidden');
        };
        app.recorder.start(1000);
      }catch(e){notify('Audio recording could not start: '+e.message);app.recorder=null;}
    } else notify('This browser does not support audio recording.');
    app.state=State.RECORDING;el.metaSpeaker.textContent=speaker;
    startRecognition();timerStart();saveLocal();
  }
  function pauseRecording(){
    if(app.state!==State.RECORDING)return;
    app.elapsed+=Date.now()-app.startedAt;app.state=State.PAUSED;
    if(app.recorder?.state==='recording')try{app.recorder.pause();}catch(e){}
    stopRecognition();timerStop();
  }
  function resumeRecording(){
    if(app.state!==State.PAUSED)return;
    app.startedAt=Date.now();app.state=State.RECORDING;
    if(app.recorder?.state==='paused')try{app.recorder.resume();}catch(e){}
    startRecognition();timerStart();
  }
  function stopRecording(){
    if(![State.RECORDING,State.PAUSED].includes(app.state))return;
    if(app.state===State.RECORDING)app.elapsed+=Date.now()-app.startedAt;
    app.state=State.STOPPED;stopRecognition();
    if(app.recorder&&app.recorder.state!=='inactive')try{app.recorder.stop();}catch(e){}
    if(app.stream)app.stream.getTracks().forEach(t=>t.stop());
    app.stream=null;app.recorder=null;timerStop();saveLocal();
  }
  function renderQuotes(){
    el.quoteList.replaceChildren();
    el.quoteCount.textContent=app.quotes.length;
    if(!app.quotes.length){
      const empty=document.createElement('div');empty.className='empty-state';
      empty.innerHTML='<span>✦</span><strong>No quotes yet</strong><p>Select a meaningful passage in the transcript and capture it here.</p>';
      el.quoteList.appendChild(empty);
    } else {
      app.quotes.forEach(q=>{
        const card=document.createElement('article');card.className='quote-card';
        const top=document.createElement('div');top.className='quote-card-top';
        const check=document.createElement('input');check.type='checkbox';check.className='quote-select';check.checked=app.selected.has(q.id);check.setAttribute('aria-label','Select quote');
        check.addEventListener('change',()=>{check.checked?app.selected.add(q.id):app.selected.delete(q.id);updateSelectionUI();});
        const quote=document.createElement('blockquote');quote.textContent='“'+q.text+'”';
        top.append(check,quote);
        const by=document.createElement('div');by.className='quote-byline';by.textContent=(q.speaker||'Unknown speaker')+' · '+(q.timestamp||'');
        const actions=document.createElement('div');actions.className='quote-actions';
        const make=(label,fn,danger=false)=>{const b=document.createElement('button');b.className='text-link';b.textContent=label;if(danger)b.style.color='var(--red)';b.addEventListener('click',fn);return b;};
        actions.append(make('Copy',()=>copyText('“'+q.text+'” — '+q.speaker)),make('Share',()=>shareQuotes([q])),make('Edit',()=>editQuote(q)),make('Delete',()=>deleteQuote(q.id),true));
        card.append(top,by,actions);el.quoteList.appendChild(card);
      });
    }
    updateSelectionUI();
  }
  function updateSelectionUI(){
    const count=app.selected.size;
    el.shareSelected.disabled=count===0;
    el.shareSelected.textContent=count?`Share selected (${count})`:'Share selected';
    el.selectAll.checked=app.quotes.length>0&&count===app.quotes.length;
    el.selectAll.indeterminate=count>0&&count<app.quotes.length;
  }
  function captureQuote(){
    const text=el.transcript.value.slice(el.transcript.selectionStart,el.transcript.selectionEnd).trim();
    const speaker=app.speaker||el.speaker.value.trim();
    if(!speaker){notify('Enter the speaker name first.');el.speaker.focus();return;}
    if(!text){notify('Select text in the transcript first.');return;}
    if(app.quotes.some(q=>q.text===text&&q.speaker===speaker)){notify('This quote is already saved.');return;}
    const q={id:(crypto.randomUUID?.()||String(Date.now()+Math.random())),text,speaker,time:new Date().toLocaleTimeString(),timestamp:duration(elapsed())};
    app.quotes.unshift(q);app.selected.add(q.id);saveLocal();renderQuotes();notify('Quote captured and saved on this device.');
  }
  function editQuote(q){
    const updated=window.prompt('Edit quote text:',q.text);
    if(updated===null)return;
    if(!updated.trim()){notify('Quote cannot be empty.');return;}
    q.text=updated.trim();saveLocal();renderQuotes();
  }
  function deleteQuote(id){
    if(!confirm('Delete this saved quote?'))return;
    app.quotes=app.quotes.filter(q=>q.id!==id);app.selected.delete(id);saveLocal();renderQuotes();
  }
  async function copyText(text){
    try{await navigator.clipboard.writeText(text);notify('Copied to clipboard.');}
    catch(e){notify('Clipboard access unavailable in this browser.');}
  }
  async function shareQuotes(quotes){
    const text=quotes.map(q=>`“${q.text}”\n— ${q.speaker}`).join('\n\n');
    if(navigator.share){
      try{await navigator.share({title:'QuranQuote AI quotes',text});}
      catch(e){if(e.name!=='AbortError')notify('Sharing was not completed.');}
    }else{await copyText(text);notify('Share sheet is unavailable. Quote text copied; paste it into WhatsApp.');}
  }
  function updateSelectionUIOnly(){updateSelectionUI();}
  function transcriptExport(){
    return `QuranQuote AI — Transcript\nSpeaker: ${app.speaker||el.speaker.value.trim()||'Unknown'}\nDuration: ${duration(elapsed())}\n\n--- TRANSCRIPT ---\n${el.transcript.value.trim()}\n\n--- SAVED QUOTES ---\n${app.quotes.map((q,i)=>`${i+1}. “${q.text}” — ${q.speaker} (${q.timestamp||''})`).join('\n')}`;
  }
  function downloadText(filename,text){
    const blob=new Blob([text],{type:'text/plain;charset=utf-8'}),url=URL.createObjectURL(blob),a=document.createElement('a');
    a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function clearTranscript(){
    if(!el.transcript.value.trim())return;
    if(!confirm('Clear the transcript text? Saved quotes will remain.'))return;
    el.transcript.value='';app.lastFinal='';saveLocal();
  }
  el.start.addEventListener('click',startRecording);
  el.pause.addEventListener('click',pauseRecording);
  el.resume.addEventListener('click',resumeRecording);
  el.stop.addEventListener('click',stopRecording);
  el.capture.addEventListener('click',captureQuote);
  if (el.scanQuotes) el.scanQuotes.addEventListener('click', () => {
    const parts = el.transcript.value.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [];
    const before = app.suggestions.length;
    parts.forEach(part => detectQuoteCandidates(part));
    renderSuggestions();
    notify(app.suggestions.length > before ? 'Potential quote ideas found. Review before approving.' : 'No new quote ideas matched the beta rules.');
  });
  el.selectAll.addEventListener('change',()=>{app.selected=el.selectAll.checked?new Set(app.quotes.map(q=>q.id)):new Set();renderQuotes();});
  el.shareSelected.addEventListener('click',()=>shareQuotes(app.quotes.filter(q=>app.selected.has(q.id))));
  el.copyTranscript.addEventListener('click',()=>copyText(transcriptExport()));
  el.downloadTranscript.addEventListener('click',()=>downloadText('quranquote-transcript.txt',transcriptExport()));
  el.clearTranscript.addEventListener('click',clearTranscript);
  el.transcript.addEventListener('input',()=>{app.lastFinal='';saveLocal();});
  el.speaker.addEventListener('input',()=>{el.metaSpeaker.textContent=el.speaker.value.trim()||'—';saveLocal();});
  el.language.addEventListener('change',()=>notify('Recognition language changed. It will apply to the next recording or resume.'));
  window.addEventListener('beforeunload',e=>{if([State.RECORDING,State.PAUSED].includes(app.state)){e.preventDefault();e.returnValue='';}});
  loadLocal();renderQuotes();renderSuggestions();updateUI();
})();
