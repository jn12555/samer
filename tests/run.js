// Samer end-to-end tests in a real (headless) Microsoft Edge.   node tests/run.js [group ...] [--shots <folder>]
// Groups run side by side, each with its own server and browser profile. No packages needed (Node 22+).
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), { spawn } = require('child_process');
const APP = path.join(__dirname, '..'), FIX = path.join(__dirname, 'fixtures');
const EDGE = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const si = process.argv.indexOf('--shots'), SHOTS = si > 0 ? process.argv[si + 1] : null;
const ai = process.argv.indexOf('--app'), BASE = ai > 0 ? process.argv[ai + 1] + '/' : '';
const only = process.argv.slice(2).filter((a, i, l) => !/^--/.test(a) && !/^--/.test(l[i - 1] || ''));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0, passed = 0;

// fake microphone: bursts of syllable-like sound (2.4 s) and quiet room (2.2 s); every second burst is about 23 dB softer
function speechWav(file) {
  const R = 16000, n = Math.round(R * 9.2), b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(R, 24); b.writeUInt32LE(R * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) { const t = i / R, u = t % 4.6, g = t < 4.6 ? 0.16 : 0.011, env = u < 2.4 ? 0.25 + 0.75 * Math.abs(Math.sin(u * 13)) : 0, v = env ? (Math.sin(t * 2200) + Math.sin(t * 5200) * 0.6 + Math.random() - 0.5) * g * env : 0; b.writeInt16LE(Math.round((v + (Math.random() - 0.5) * 0.002) * 32767), 44 + i * 2); }
  fs.writeFileSync(file, b); return file;
}

async function session(name, port, run) {
  let mode = 'up'; const problems = [];
  const server = http.createServer((q, r) => {
    if (mode === 'hang') return;
    let u = q.url.split('?')[0]; if (u.endsWith('/')) u += 'index.html';
    fs.readFile(path.join(APP, u), (e, b) => { r.writeHead(e ? 404 : 200, { 'Content-Type': TYPES[path.extname(u)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); r.end(e ? '' : b); });
  }).listen(port);
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'samer-'));
  const edge = spawn(EDGE, ['--headless=new', '--remote-debugging-port=' + (port + 100), '--user-data-dir=' + prof, '--no-first-run', '--window-size=1280,820', '--allow-file-access-from-files=false', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=' + speechWav(path.join(prof, 'mic.wav')).replace(/\\/g, '/'), 'about:blank'], { stdio: 'ignore' });
  let tab;
  for (let i = 0; i < 60 && !tab; i++) { try { tab = (await (await fetch('http://127.0.0.1:' + (port + 100) + '/json')).json()).find((t) => t.type === 'page'); } catch (e) {} if (!tab) await sleep(250); }
  const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const wait = {};
  const cmd = (method, params = {}) => new Promise((ok, no) => { const n = ++id, to = setTimeout(() => no(new Error('no answer: ' + method)), 30000); wait[n] = (d) => { clearTimeout(to); ok(d.result || {}); }; ws.send(JSON.stringify({ id: n, method, params })); });
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data), p = d.params; if (d.id) return wait[d.id](d);
    if (d.method === 'Runtime.exceptionThrown') problems.push('error: ' + (p.exceptionDetails.exception?.description || p.exceptionDetails.text));
    if (d.method === 'Log.entryAdded' && p.entry.source === 'security') problems.push('policy: ' + p.entry.text);
    if (d.method === 'Network.requestWillBeSent' && /^https?:/.test(p.request.url) && !p.request.url.startsWith('http://localhost:' + port)) problems.push('outside request: ' + p.request.url);
    if (d.method === 'Page.javascriptDialogOpening') cmd('Page.handleJavaScriptDialog', { accept: true });
  };
  for (const c of ['Page', 'Runtime', 'Network', 'Log']) await cmd(c + '.enable');
  await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `window.sleep=ms=>new Promise(r=>setTimeout(r,ms));window.lib=()=>JSON.parse(localStorage.getItem('tpstudio_library')||'[]');window.id=i=>document.getElementById(i);
    window.player=()=>{const W=document.querySelector('#player iframe').contentWindow,d=W.document;return{W,d,$:i=>d.getElementById(i),vp:d.getElementById('viewport')}};
    window.fixture=(b,n)=>new File([Uint8Array.from(atob(b),c=>c.charCodeAt(0))],n)` });
  const T = {
    port, cmd, problems, setMode: (m) => (mode = m),
    ev: async (code) => { const r = await cmd('Runtime.evaluate', { expression: '(async()=>{' + code + '\n})()', awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; },
    go: async (q = '', base) => { await cmd('Page.navigate', { url: (base || 'http://localhost:' + port + '/' + BASE) + q }); await sleep(500); for (let i = 0; i < 40; i++) { try { if (await T.ev(`return document.readyState==='complete'&&!!id('home')`)) break; } catch (e) {} await sleep(150); } await sleep(500); },
    unlock: async (base) => { await T.go('', base); await T.ev(`localStorage.setItem('samer_unlocked',SAMER_PASS_HASH)`); await T.go('?open', base); },
    shot: async (n) => { if (SHOTS) fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).data, 'base64')); },
    fix: (n) => `fixture('${fs.readFileSync(path.join(FIX, n)).toString('base64')}','${n}')`,
    check: (what, ok, got) => { ok ? passed++ : failed++; console.log((ok ? '  ok    ' : '  FAIL  ') + name + ': ' + what + (ok ? '' : '   got ' + JSON.stringify(got))); }
  };
  try { await run(T); T.check('no errors, no outside requests', problems.length === 0, problems); }
  catch (e) { T.check('finished', false, e.message); }
  try { await cmd('Browser.close'); } catch (e) {} edge.kill(); server.closeAllConnections(); server.close();
  await sleep(500); try { fs.rmSync(prof, { recursive: true, force: true }); } catch (e) {}
}

async function tourWalk(T, name) {
  await T.unlock(); await sleep(300); await T.shot(name + '-home');
  const ab = await T.ev(`const b=document.querySelector('.topnav [data-side=about]');id('installBtn').hidden=false;const fit=[...document.querySelectorAll('.topnav button')].filter(x=>x.offsetWidth).every(x=>x.getBoundingClientRect().right<=document.documentElement.clientWidth)&&document.documentElement.scrollWidth<=document.documentElement.clientWidth;b.click();await sleep(400);const open=!id('side').hidden&&/Hello, I'm Samer/.test(id('side').innerText);document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await sleep(400);return [b.offsetWidth>0,fit,open,id('side').hidden]`);
  T.check('About me opens from the start page and the header fits', ab.every(Boolean), ab);
  const before = await T.ev(`const k={};for(let i=0;i<localStorage.length;i++){const n=localStorage.key(i);if(!/samer_toured|offline_ready/.test(n))k[n]=localStorage.getItem(n)}id('tour1').click();return JSON.stringify(Object.entries(k).sort())`);
  const seen = [];
  for (let i = 0; i < 8; i++) {
    for (let k = 0; k < 60; k++) { if (await T.ev(`return !id('tour').classList.contains('moving')&&id('tDots').getAttribute('aria-label')==='Step ${i + 1} of 8'`)) break; await sleep(100); }
    await sleep(700); await T.shot(name + '-' + (i + 1));
    seen.push(await T.ev(`const c=id('tCard').getBoundingClientRect(),h=id('tHole').getBoundingClientRect(),plain=id('tour').classList.contains('plain'),W=innerWidth,H=innerHeight;
      const over=plain?0:Math.max(0,Math.min(c.right,h.right)-Math.max(c.left,h.left))*Math.max(0,Math.min(c.bottom,h.bottom)-Math.max(c.top,h.top));
      return {t:id('tT').textContent,plain,inside:c.left>=0&&c.top>=0&&c.right<=W&&c.bottom<=H,over:Math.round(over),hole:plain?null:[h.left,h.top,h.width,h.height].map(Math.round),focus:document.activeElement===id('tNext')}`));
    if (i < 7) await T.ev(`id('tNext').click()`);
  }
  T.check('every stop is shown, inside the screen', new Set(seen.map((x) => x.t)).size === 8 && seen.every((x) => x.inside && x.focus), seen);
  T.check('the card never covers what it explains', seen.every((x) => x.over === 0 && (x.plain || (x.hole[2] > 60 && x.hole[3] > 30))), seen);
  const end = await T.ev(`id('tBack').click();await sleep(1500);const f=id('player').querySelector('iframe');f.contentWindow.focus();f.focus();await sleep(200);const held=document.activeElement===id('tNext');const back=id('tDots').getAttribute('aria-label');document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await sleep(500);const k={};for(let i=0;i<localStorage.length;i++){const n=localStorage.key(i);if(!/samer_toured|offline_ready/.test(n))k[n]=localStorage.getItem(n)}return {back,held,gone:id('tour').hidden,home:!id('home').hidden,editor:id('editor').hidden,player:id('player').hidden,store:JSON.stringify(Object.entries(k).sort())}`);
  T.check('back works, Escape leaves, nothing is saved', end.back === 'Step 7 of 8' && end.held && end.gone && end.home && end.editor && end.store === before, { end, before });
  await T.ev(`id('sample1').click();await sleep(500)`); await T.shot(name + '-editor'); await T.ev(`id('eSet').click();await sleep(200)`); await T.shot(name + '-more');
  await T.ev(`id('eSend').parentElement.hidden=true;localStorage.setItem('tp_settings_v2',JSON.stringify({countdown:false,hand:'1'}));id('ePresent').click();await sleep(900);player().$('rGo').click();await sleep(500)`); await T.shot(name + '-hand');
  const fit = await T.ev(`const {W,d,$}=player();const out=[...d.querySelectorAll('#bottom button')].filter(b=>b.offsetWidth).filter(b=>{const r=b.getBoundingClientRect(),p=d.querySelector('#bottom .inner').getBoundingClientRect();return r.left<p.left+4||r.right>p.right-4}).map(b=>b.id);const a=$('phNow').textContent;$('bNext').click();await sleep(200);const b=$('phNow').textContent;$('bPrev').click();await sleep(200);const c=$('phNow').textContent;d.querySelector('#shSet [data-k=hand] [data-v=""]').click();await sleep(200);const out2=[...d.querySelectorAll('#bottom button')].filter(b=>b.offsetWidth).filter(b=>b.getBoundingClientRect().right>d.querySelector('#bottom .inner').getBoundingClientRect().right-4).map(b=>b.id);return {out,out2,next:a!==b,prev:a===c}`);
  T.check('controls fit the bar, previous and next work', !fit.out.length && !fit.out2.length && fit.next && fit.prev, fit);
  await T.ev(`player().$('bSet').click();await sleep(600)`); await T.shot(name + '-set');
  await T.ev(`const {$}=player();$('scrim').click();await sleep(300);$('bBack').click();await sleep(400);id('eBack').click();await sleep(500)`); await T.shot(name + '-lib');
  const dd = await T.ev(`id('newBtn').click();await sleep(100);const m=id('newBtn').nextElementSibling,r=m.getBoundingClientRect(),o=!m.hidden&&r.left>=0&&r.right<=innerWidth;document.body.click();await sleep(50);return [o,m.hidden]`);
  T.check('the New speech menu opens on screen and closes', dd[0] && dd[1], dd);
}

// the Stage view: every phrase complete, on screen and in order, nothing else shown while speaking
async function stageWalk(T, name, w, h, touch) {
  await T.cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: !!touch });
  await T.unlock(); await T.ev(`id('sample1').click();localStorage.setItem('tp_settings_v2',JSON.stringify({countdown:false,view:'phrase'}));id('ePresent').click()`); await sleep(1100); await T.shot(name + '-ready');
  const r = await T.ev(`const {W,d,$}=player();d.querySelector('#rHand [data-v="1"]').click();await sleep(100);$('rGo').click();await sleep(700);
    const quiet=d.body.classList.contains('ui-hidden')&&W.getComputedStyle($('bottom')).opacity==='0',mn=$('mins'),mb=mn.getBoundingClientRect(),mins={t:mn.textContent,o:+W.getComputedStyle(mn).opacity,inside:mb.right<=W.innerWidth-6&&mb.left>W.innerWidth/2&&mb.top>6},out=[],bad=[];
    for(let i=0;i<60&&$('result').hidden;i++){d.getAnimations().forEach(a=>{try{a.finish()}catch(x){}});const e=$('phNow'),q=e.getBoundingClientRect(),n=$('phNext').getBoundingClientRect(),f=parseFloat(W.getComputedStyle(e).fontSize),text=e.textContent.replace(/\\s+/g,' ').trim();
      const o=[...e.querySelectorAll('.rw')].some(x=>{const g=d.createRange();g.selectNodeContents(x);const b=g.getBoundingClientRect();return b.left<0||b.right>W.innerWidth});
      if(o||q.top<mb.bottom-1||q.bottom>n.top+2||n.bottom>W.innerHeight)bad.push([text,Math.round(q.top),Math.round(q.bottom),Math.round(n.top),o]);
      out.push({text,f:Math.round(f),hero:(e.querySelector('.hero')||{}).textContent||'',rows:e.querySelectorAll('.rw').length});d.dispatchEvent(new W.KeyboardEvent('keydown',{code:'PageDown',bubbles:true,cancelable:true}));await sleep(30)}
    return {quiet,mins,out,bad,end:!$('result').hidden}`);
  T.check('nothing but the text and the light while speaking', r.quiet, r.quiet);
  T.check('the minutes left stand quietly in the corner', /^(\d+|< 1) min$/.test(r.mins.t) && r.mins.o > 0.3 && r.mins.o < 0.7 && r.mins.inside, r.mins);
  if (touch) { await T.ev(`const {W,d,$}=player();$('rsClose').click();await sleep(400);id('ePresent').click();await sleep(900);const q=player();q.$('rGo').click();await sleep(300);for(let v=0;v<1000;v+=4){q.$('scrub').value=v;q.$('scrub').dispatchEvent(new q.W.Event('input'));if(/300/.test(q.$('phNow').textContent))break}await sleep(900)`); await T.shot(name + '-hero'); }
  T.check('every phrase fits the screen', r.bad.length === 0 && r.out.every((x) => x.f >= (w < 500 ? 22 : 30)), { bad: r.bad, small: r.out.filter((x) => x.f < (w < 500 ? 22 : 30)) });
  return r;
}

// the start page: explains itself, fits every width, and the explanation stays once there are speeches
async function landing(T, name, w, h) {
  await T.cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 600 });
  await T.unlock(); await sleep(700);
  const n = await T.ev(`return Math.ceil(document.documentElement.scrollHeight/innerHeight)`);
  for (let i = 0; i < Math.min(n, 10); i++) { await T.ev(`scrollTo(0,${i}*innerHeight);await sleep(150)`); await T.shot(name + '-' + i); }
  const r = await T.ev(`const vis=q=>{const e=document.querySelector(q);return !!e&&e.offsetHeight>0};const out=[...document.querySelectorAll('#home *')].filter(e=>e.offsetWidth&&e.getBoundingClientRect().right>document.documentElement.clientWidth+1&&!e.closest('.tp')).map(e=>e.className||e.tagName);await document.fonts.load('800 28px Inter');return {out,what:vis('.what')&&vis('.vp')&&/With my voice/.test(document.querySelector('.what').innerText),how:vis('.how'),name:vis('.name'),font:document.fonts.check('800 28px Inter')}`);
  T.check('the start page explains Samer and fits', !r.out.length && r.what && r.how && r.name && r.font, r);
  const bar = await T.ev(`const d=id('demoFrame').contentDocument,p=d.querySelector('#bottom .inner').getBoundingClientRect(),b=[...d.querySelectorAll('#bottom .controls button,#bottom .tl')].filter(x=>x.offsetWidth).map(x=>x.getBoundingClientRect()).sort((a,b)=>a.left-b.left);return {n:b.length,fit:b.every(x=>x.left>=p.left+4&&x.right<=p.right-4),apart:b.every((x,i)=>!i||x.left>=b[i-1].right-1),b:b.map(x=>[Math.round(x.left),Math.round(x.right)]),p:[p.left,p.right]}`);
  T.check('the demo controls fit their bar', bar.n >= 6 && bar.fit && bar.apart, bar);
  await T.ev(`id('sample2').click();await sleep(500);id('eBack').click();await sleep(500);scrollTo(0,0)`); await T.shot(name + '-lib');
  const q = await T.ev(`const top=x=>document.querySelector(x).getBoundingClientRect().top;return {what:document.querySelector('.what').offsetHeight>0,below:top('.what')>top('#lib'),how:document.querySelector('.how').offsetHeight}`);
  T.check('with speeches, they come first and the explanation stays below', q.what && q.below && q.how === 0, q);
}

const GROUPS = {
  landing: async (T) => { await landing(T, 'la', 1280, 860); },
  landingPhone: async (T) => { await landing(T, 'lap', 360, 780); },
  stage: async (T) => {
    const r = await stageWalk(T, 'st', 1280, 720);
    if (process.env.LIST) console.log(r.out.map((x) => x.f + ' | ' + x.rows + ' | ' + x.hero + ' | ' + x.text).join('\n'));
    const all = r.out.map((x) => x.text).join(' ');
    T.check('no word is lost, one figure stands alone', r.end && /It is a great pleasure to open this forum and to welcome more than 300 participants from 25 countries, with 40% of them/.test(all) && r.out.filter((x) => x.hero).length === 2, r.out.map((x) => x.hero));
    await T.ev(`const {W,d,$}=player();$('rsClose').click();await sleep(400);id('ePresent').click();await sleep(900);const q=player();q.d.querySelector('#rHand [data-v=""]').click();q.$('rGo').click();await sleep(300)`);
    for (const [n, word] of [['hero', '300 participants'], ['plain', 'pleasure'], ['next', 'Over the next'], ['end', 'Thank you']]) {
      await T.ev(`const {W,d,$}=player();for(let v=0;v<1000;v+=4){$('scrub').value=v;$('scrub').dispatchEvent(new W.Event('input'));if($('phNow').textContent.replace(/\\s+/g,' ').includes(${JSON.stringify(word)}))break}await sleep(900)`); await T.shot('st-' + n);
    }
    const c = await T.ev(`const {W,d,$}=player(),o=()=>+W.getComputedStyle($('mins')).opacity;if($('bPlay').getAttribute('aria-label')==='Play')$('bPlay').click();$('scrub').value=0;$('scrub').dispatchEvent(new W.Event('input'));await sleep(900);const on=o(),sw=d.querySelector('#shSet [data-k=mins]');sw.click();await sleep(700);const off=o(),kept=JSON.parse(localStorage.getItem('tp_settings_v2')).mins;sw.click();await sleep(700);const again=o();$('bPlay').click();await sleep(700);return {on,off,kept,again,paused:o()}`);
    T.check('the corner clock can be switched off and makes way for the controls', c.on > 0.3 && c.off === 0 && c.kept === false && c.again > 0.3 && c.paused === 0, c);
    const v = await T.ev(`const {W,d,$}=player();if($('bPlay').getAttribute('aria-label')==='Pause')$('bPlay').click();if(!$('result').hidden)$('rsClose').click();await sleep(200);id('player').hidden&&(id('ePresent').click(),await sleep(900));return await (async()=>{const {W,d,$}=player();if(!$('ready').hidden)$('rBrowse').click();await sleep(200);const a=$('phNow').className;d.dispatchEvent(new W.KeyboardEvent('keydown',{code:'KeyV',bubbles:true}));await sleep(200);const b=$('phNow').className;d.dispatchEvent(new W.KeyboardEvent('keydown',{code:'KeyV',bubbles:true}));await sleep(100);return [a,b,$('phNow').className,JSON.parse(localStorage.getItem('tp_settings_v2')).v]})()`);
    T.check('V compares with the phrase view; a view chosen now is kept', / st/.test(v[0]) && !/ st/.test(v[1]) && / st/.test(v[2]) && v[3] === 3, v);
  },
  // Arabic, dates and years, the pause line, and the light that breathes at a pause and warms when rushing
  stageMore: async (T) => {
    await T.unlock();
    const open = async (text) => { await T.ev(`if(!id('player').hidden){player().$('bBack').click();await sleep(400)}if(!id('editor').hidden){id('eBack').click();await sleep(300)}id('blank2').click();await sleep(200)`); await T.cmd('Input.insertText', { text }); await sleep(900); await T.ev(`localStorage.setItem('tp_settings_v2',JSON.stringify({countdown:false,view:'stage',v:3,hand:''}));id('ePresent').click();await sleep(1000)`); };
    const find = (w) => `for(let v=0;v<1000;v+=3){$('scrub').value=v;$('scrub').dispatchEvent(new W.Event('input'));if($('phNow').textContent.replace(/\\s+/g,' ').includes(${JSON.stringify(w)}))break}`;
    await open('Good morning.\nOn 15 October 2026 the group met in Newtown for the first time.\nWe had 12 villages, and US$ 3 million to begin with. //\nToday the picture is **entirely** different, and we should be proud of it.');
    const h = await T.ev(`const {W,d,$}=player();$('rGo').click();await sleep(300);const seen={};${find('October')}seen.date=(d.querySelector('.hero')||{}).textContent||'';${find('million')}seen.cash=(d.querySelector('.hero')||{}).textContent||'';await sleep(700);seen.beat=$('phBeat').offsetWidth;return seen`); await T.shot('st-beat');
    T.check('dates are left alone, amounts stay together, the pause line shows', h.date === '' && h.cash.trim() === 'US$ 3 million' && h.beat > 100, h);
    const p = await T.ev(`const {W,d,$}=player();let rest=false,breathe=false,shrunk=false;for(let i=0;i<160&&!rest;i++){await sleep(40);rest=d.body.classList.contains('rest')}await sleep(450);breathe=d.body.classList.contains('breathe');shrunk=$('phBeat').getBoundingClientRect().width<$('phBeat').offsetWidth*.8;$('bPlay').click();return {rest,breathe,shrunk}`);
    T.check('at a pause mark the light breathes and the line runs down', p.rest && p.breathe && p.shrunk, p);
    const q = await T.ev(`const {W,d,$}=player();d.querySelector('#shSet .chips[data-k=hand] [data-v="1"]').click();$('scrub').value=0;$('scrub').dispatchEvent(new W.Event('input'));if($('bPlay').getAttribute('aria-label')==='Play')$('bPlay').click();const go=()=>d.dispatchEvent(new W.KeyboardEvent('keydown',{code:'PageDown',bubbles:true,cancelable:true}));let rush=false;for(let i=0;i<4;i++){await sleep(700);go();await sleep(60);rush=rush||d.body.classList.contains('rush')}return rush`);
    T.check('rushing warms the light', q === true, q);
    await open('\u0623\u0635\u062d\u0627\u0628 \u0627\u0644\u0633\u0639\u0627\u062f\u0629\u060c\n\u064a\u0633\u0639\u062f\u0646\u064a \u0623\u0646 \u0623\u0631\u062d\u0628 \u0628\u0643\u0645 \u0627\u0644\u064a\u0648\u0645 \u0641\u064a \u0647\u0630\u0627 \u0627\u0644\u0645\u0646\u062a\u062f\u0649 \u0645\u0639 300 \u0645\u0634\u0627\u0631\u0643 \u0645\u0646 25 \u062f\u0648\u0644\u0629.\n\u0634\u0643\u0631\u0627 \u0644\u0643\u0645.');
    const a = await T.ev(`const {W,d,$}=player();$('rGo').click();await sleep(300);${find('300')}await sleep(900);const r=[...d.querySelectorAll('.rw')].map(x=>x.getBoundingClientRect());return [W.getComputedStyle($('phrase')).direction,(d.querySelector('.hero')||{}).textContent,Math.min(...r.map(x=>x.left))>=0,$('phNow').scrollWidth<=$('phNow').clientWidth+1,$('mins').getBoundingClientRect().right<W.innerWidth/2]`); await T.shot('st-ar');
    T.check('Arabic runs right to left and fits, the clock stands on the left', a[4] && a[0] === 'rtl' && /300/.test(a[1]) && a[2] && a[3], a);
  },
  stagePhone: async (T) => { await stageWalk(T, 'stp', 390, 844, true); },
  stageWide: async (T) => { await stageWalk(T, 'stw', 844, 390, true); },
  // the guided tour: every stop on screen, card never over what it explains, nothing saved
  tour: async (T) => { await tourWalk(T, 'tour'); },
  tourPhone: async (T) => { await T.cmd('Emulation.setDeviceMetricsOverride', { width: 360, height: 780, deviceScaleFactor: 2, mobile: true }); await tourWalk(T, 'tourp'); },
  // the scroll itself: does every paragraph arrive when it is due?
  play: async (T) => {
    await T.unlock();
    await T.ev(`id('sample1').click();localStorage.setItem('tp_settings_v2',JSON.stringify({wpm:250,countdown:false}));id('ePresent').click()`); await sleep(1200);
    const r = await T.ev(`const {W,d,$,vp}=player(),pc=samerPace(lib()[0].doc.paras,250),due=[];let s=0;pc.secs.forEach(x=>due.push(s+=x));
      const ps=[...d.querySelectorAll('#text p')],band=vp.clientHeight*.34,seen=[];$('rGo').click();const t0=W.performance.now();
      while(seen.length<8&&W.performance.now()-t0<25000){await Promise.race([new Promise(r=>W.requestAnimationFrame(r)),sleep(200)]);while(seen.length<8&&ps[seen.length+1].getBoundingClientRect().top<=band+1)seen.push((W.performance.now()-t0)/1000)}
      return {off:Math.max(...seen.map((x,i)=>Math.abs(x-due[i]))),n:seen.length}`);
    T.check('paragraphs arrive on time (0.3 s)', r.n === 8 && r.off < 0.3, r);
    const j = await T.ev(`const {W,$,vp}=player();$('scrub').value=600;$('scrub').dispatchEvent(new W.Event('input'));const a=vp.scrollTop;await sleep(1300);return [a,vp.scrollTop]`);
    T.check('jumping while playing keeps the new place', j[1] > j[0] && j[1] < j[0] + 300, j);
    const s = await T.ev(`const {W,d,$}=player();$('slotR').value=2;$('slotR').dispatchEvent(new W.Event('input'));const f=d.querySelector('[data-k=fs]');f.value=60;f.dispatchEvent(new W.Event('input'));await sleep(200);return $('slotV').textContent`);
    T.check('time slot label survives a settings change', s === '2:00', s);
    const e = await T.ev(`const {W,$,vp}=player();$('scrub').value=975;$('scrub').dispatchEvent(new W.Event('input'));for(let i=0;i<60&&$('result').hidden;i++)await sleep(250);const a=$('tPace').textContent;await sleep(2500);vp.dispatchEvent(new W.Event('scroll'));await sleep(200);const r=$('rsTitle').textContent+$('rsTime').textContent+$('rsTab').children.length;$('rsClose').hidden;$('result').hidden=true;return [r,$('bPlay').getAttribute('aria-label'),a,$('tPace').textContent]`);
    T.check('ends by itself and stops the slot clock', /End of speech/.test(e[0]) && e[1] === 'Play' && e[2] === e[3], e);
    const m = await T.ev(`const {W,$}=player();$('bPace').click();const n=$('pcText').innerText.trim().split(/\\s+/).length;$('pcGo').click();const real=W.performance.now,now=real.bind(W.performance);W.performance.now=()=>now()+40000;$('pcGo').click();W.performance.now=real;$('pcGo').click();return [n,lib()&&JSON.parse(localStorage.getItem('tp_settings_v2')).wpm]`);
    T.check('measured pace is applied', Math.abs(m[1] - m[0] * 1.5) <= 5, m);
    const k = await T.ev(`const {W,d,$}=player();$('bSet').click();const names=[...d.querySelectorAll('#shSet input,#shSet .sw')].every(x=>x.getAttribute('aria-label'));$('scrim').click();await sleep(400);$('bBack').click();await sleep(300);return [names,W.getComputedStyle?1:1,id('home').inert||id('editor').inert]`);
    T.check('settings are named, focus returns to the editor', k[0] && k[2] === false, k);
  },
  // one phrase at a time: breaks, timing, advancing by hand, result
  phrase: async (T) => {
    await T.unlock();
    const b = await T.ev(`const f=(t,r)=>samerPhrases(t,r).map(x=>x.words.map(w=>w.w).join(' '));return [f('I thank the Ministry of Culture, Forests and Rivers of Sampleland for opening its doors to everyone.'),f('Three years ago in Newtown, the first meeting of this group brought together more than 300 participants from 50 countries.'),f('They want **real encounters**. // Then we listen.'),f('It grew by 1.5 per cent, said Dr. Smith.')]`);
    T.check('names and figures are not split', !b[0].some((x) => /(Culture,|Forests)$/.test(x)) && b[1].some((x) => /300 participants/.test(x)) && b[1].every((x) => !/300$/.test(x)), b);
    T.check('pause marks end a phrase, decimals and titles do not', b[2].join('|') === 'They want real encounters.|Then we listen.' && b[3].join(' ').includes('Dr. Smith') && !b[3].some((x) => /(1\\.|Dr\\.)$/.test(x)), b.slice(2));
    await T.ev(`id('sample1').click();localStorage.setItem('tp_settings_v2',JSON.stringify({wpm:240,countdown:false,view:'phrase',v:3}));id('ePresent').click()`); await sleep(1100); await T.shot('ready');
    const a = await T.ev(`const {W,$}=player(),say=()=>$('phNow').textContent,seen=[say()],at=[0];$('rGo').click();const t0=W.performance.now();while(seen.length<7&&W.performance.now()-t0<15000){await Promise.race([new Promise(r=>W.requestAnimationFrame(r)),sleep(100)]);if(say()!==seen[seen.length-1]){seen.push(say());at.push(+((W.performance.now()-t0)/1000).toFixed(2))}}$('bPlay').click();return {seen,at}`);
    T.check('phrases run on time from the first one', /^Welcome Remarks/.test(a.seen[0]) && a.seen[1] === 'Excellencies,' && Math.abs(a.at[1] - 2.5) < 0.3 && Math.abs(a.at[2] - 3.7) < 0.3, a); await T.shot('phrase');
    const h = await T.ev(`const {W,d,$,vp}=player();d.querySelector('#shSet .chips[data-k=hand] [data-v="1"]').click();$('scrub').value=0;$('scrub').dispatchEvent(new W.Event('input'));await sleep(200);$('bPlay').click();await sleep(700);const first=$('phNow').textContent;await sleep(2600);const stays=first===$('phNow').textContent;const all=[];let bad=0;
      const key=k=>d.dispatchEvent(new W.KeyboardEvent('keydown',{code:k,bubbles:true,cancelable:true}));for(let i=0;i<60&&$('result').hidden;i++){const e=$('phNow'),r=e.getBoundingClientRect(),n=$('phNext').getBoundingClientRect();all.push(e.className.slice(5)+e.textContent);if(r.top<60||n.bottom>innerHeight-130||e.scrollWidth>e.clientWidth+2)bad++;await sleep(45);i%2?key('PageDown'):vp.click()}
      return {first,stays,n:all.length,repeats:all.filter((x,i)=>x===all[i-1]).length,bad,cue:all.some(x=>/^key/.test(x)),last:all[all.length-1],end:!$('result').hidden,rows:$('rsTab').children.length}`);
    T.check('by hand: waits, then a tap or Page Down moves on', /^Welcome Remarks/.test(h.first) && h.stays && h.repeats === 0 && h.n === 32 && h.last.includes('Thank you.') && h.end && h.rows === 5, h);
    T.check('every phrase fits, key messages are marked', h.bad === 0 && h.cue, h); await T.shot('result');
    const p = await T.ev(`const {W,d,$}=player();$('rsClose').click();await sleep(400);id('ePresent').click();await sleep(900);const q=player();q.$('rGo').click();const now=q.W.performance.now.bind(q.W.performance);let add=0;q.W.performance.now=()=>now()+add;await sleep(100);const words=samerPace(lib()[0].doc.paras,240).words;const rest=lib()[0].doc.paras.reduce((n,p)=>n+(p.type==='title'?2.5:p.type==='key'?2:(p.text.split('//').length-1)),0);add=words/120*60000+rest*1000;for(let i=0;i<60&&q.$('result').hidden;i++)q.vp.click();const s=q.$('rsText').textContent;return [s,q.$('rsUse').hidden]`);
    T.check('own pace is worked out', /about 1[012]\d words/.test(p[0]) && p[1] === false, p);
  },
  // the text follows the voice, time light, start page, coloured editor
  voice: async (T) => {
    await T.unlock();
    await T.ev(`id('sample1').click();const s=id('eSlot');s.value=3;s.dispatchEvent(new Event('input'));localStorage.setItem('tp_settings_v2',JSON.stringify({wpm:90,countdown:false,view:'phrase',v:3,hand:'voice'}));await sleep(600);id('ePresent').click()`); await sleep(1000); await T.shot('v2-ready');
    const c = await T.ev(`const {W,d,$}=player();const q=d.querySelector('#rHand [data-v=""]'),v=d.querySelector('#rHand [data-v=voice]');q.click();await sleep(200);const off=$('vc').hidden;
      const real=W.navigator.mediaDevices.getUserMedia.bind(W.navigator.mediaDevices);W.navigator.mediaDevices.getUserMedia=async()=>{throw new W.DOMException('no','NotAllowedError')};v.click();await sleep(300);const no=$('vc').textContent,again=!$('vcGo').hidden;W.navigator.mediaDevices.getUserMedia=real;$('vcGo').click();for(let i=0;i<70&&!$('vc').classList.contains('ok');i++)await sleep(100);const yes=$('vc').textContent;q.click();await sleep(100);const gone=$('vc').hidden;v.click();await sleep(700);return {off,no,again,yes,gone,still:!$('ready').hidden}`);
    T.check('choosing the voice asks at once, explains a refusal, shows that it hears', c.off && /blocking the microphone/.test(c.no) && c.again && /I can hear you/.test(c.yes || '') && c.gone && c.still, c); await T.shot('v2-voice');
    // 90 words per minute is far slower than the bursts: the pauses alone must carry the text along, loud or soft
    const v = await T.ev(`const {W,d,$}=player();$('rGo').click();await sleep(300);$('scrub').value=150;$('scrub').dispatchEvent(new W.Event('input'));
      let on=false,seenOn=false,ph=$('phNow').textContent,offAt=0,bursts=0,moves=[],dim=false;const t0=performance.now();
      while(performance.now()-t0<17000){await sleep(40);const now=$('mic').classList.contains('talk'),key=$('phNow').className.includes('key'),p=$('phNow').textContent;if(now&&!on){bursts++}if(!now&&on)offAt=performance.now();on=now;if(d.querySelector('.wd.rd'))dim=true;
        if(p!==ph){ph=p;if(!key)moves.push([bursts,on?'talk':'quiet',on?0:+((performance.now()-offAt)/1000).toFixed(1)])}}
      const per={};moves.filter(m=>m[1]==='quiet').forEach(m=>per[m[0]]=(per[m[0]]||0)+1);
      return {bursts,per,moves,dim,state:$('bPlay').getAttribute('aria-label')+' mic '+!$('mic').hidden+' '+$('toast').textContent+' result '+!$('result').hidden+' at '+$('scrub').value+' vis '+W.document.visibilityState,lit:d.body.classList.contains('lit'),dash:d.querySelector('#edge .fg').style.strokeDasharray}`);
    const full = Object.keys(v.per).length;
    T.check('hears loud and soft speech', v.bursts >= 3 && v.bursts <= 5, v);
    T.check('a pause after a phrase brings the next one, once', full >= v.bursts - 1 && Object.values(v.per).every((n) => n <= 2) && v.moves.filter((m) => m[1] === 'quiet').every((m) => m[2] <= 1.7), v);
    T.check('spoken words step back, time light runs', v.dim && v.lit && parseFloat(v.dash) > 40, v); await T.shot('v2-stage');
    const wd = await T.ev(`const {W,d,$}=player(),raf=W.requestAnimationFrame;d.querySelector('#shSet .chips[data-k=hand] [data-v=""]').click();await sleep(100);W.requestAnimationFrame=()=>0;await sleep(500);const a=+$('scrub').value;await sleep(2500);const b=+$('scrub').value;W.requestAnimationFrame=raf;await sleep(500);d.querySelector('#shSet .chips[data-k=hand] [data-v=voice]').click();await sleep(700);return [a,b,!$('mic').hidden]`);
    T.check('keeps moving when the browser stops drawing', wd[1] - wd[0] > 10 && wd[2], wd);
    const tp = await T.ev(`const {$,vp}=player();const a=$('phNow').textContent;vp.click();await sleep(60);return a!==$('phNow').textContent&&$('bPlay').getAttribute('aria-label')==='Pause'`);
    T.check('a tap shows the next phrase', tp === true);
    const off = await T.ev(`const {d,$}=player();$('bPlay').click();await sleep(150);const h=$('mic').hidden;$('bBack').click();await sleep(300);return h`);
    T.check('the microphone is off when the text stops', off === true);
    const w = await T.ev(`const ta=id('eText'),hi=id('eHi'),out=[];for(const px of [0,520,390]){document.querySelector('.paper').style.width=px?px+'px':'';await sleep(80);ta.style.height='0px';const a=ta.scrollHeight;ta.style.height='';hi.style.minHeight='0';out.push([a,hi.offsetHeight]);hi.style.minHeight=''}document.querySelector('.paper').style.width='';return out`);
    T.check('coloured page wraps exactly like the text', w.every(([a, b]) => Math.abs(a - b) <= 2), w); await T.shot('v2-editor');
    const i = await T.ev(`const ta=id('eText'),b=k=>document.querySelector('[data-ins='+k+']').click();let p=ta.value.indexOf('local communities');ta.focus();ta.setSelectionRange(p+2,p+2);b('em');const em=ta.value.includes('**local** communities');p=ta.value.indexOf('unique.');ta.setSelectionRange(p,p);b('pause');const pa=ta.value.includes('unique. //');b('key');const k=/^> Key message$/m.test(ta.value);p=ta.value.indexOf('Over the next');ta.setSelectionRange(p,p);b('sec');const s=/^# Section name\\nOver the next/m.test(ta.value);const n=id('eStrip').querySelectorAll('button').length;for(let q=0;q<4;q++)document.execCommand('undo');await sleep(300);return [em,pa,k,s,n,/^# Section name/m.test(ta.value),id('eHi').querySelectorAll('.fig').length]`);
    T.check('buttons add emphasis, pause, key message and section; undo works', i[0] && i[1] && i[2] && i[3] && !i[5] && i[6] >= 3, i);
    const h = await T.ev(`id('eBack').click();id('blank2').click();return 1`); await T.cmd('Input.insertText', { text: 'Good evening.\nThis is a second speech for the list, long enough to have a length of its own.\nThank you.' }); await sleep(800);
    const m = await T.ev(`id('eBack').click();await sleep(400);return [document.querySelectorAll('#lib .card.lead').length,document.querySelectorAll('#lib .card').length,document.querySelectorAll('#lib .strip span').length,id('drop').classList.contains('gone')]`);
    T.check('start page leads with the latest speech', m[0] === 1 && m[1] === 2 && m[2] >= 4 && m[3], m); await T.shot('v2-home');
    await T.cmd('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }); await sleep(300); await T.shot('v2-light'); await T.ev(`document.querySelectorAll('#lib .card')[1].click();await sleep(400)`); await T.shot('v2-light-editor');
  },
  // writing, pasting, importing, keeping
  studio: async (T) => {
    await T.go(); T.check('locked before the password', await T.ev(`return getComputedStyle(id('home')).display==='none'`));
    await T.unlock(); await T.shot('home');
    for (const f of ['speech.docx', 'speech.pdf']) {
      if (!fs.existsSync(path.join(FIX, f))) continue;
      const r = await T.ev(`await TP_importFile(${T.fix(f)});await sleep(500);const d=lib()[0].doc;id('eBack').click();return [d.paras.map(p=>p.type).join(' '),d.text,id('status').textContent]`);
      T.check(f + ' is read and laid out', /head p/.test(r[0]) && / end$/.test(r[0]) && /40 per cent/.test(r[1]) && (r[1].match(/^# /gm) || []).length >= 2, r);
      if (f.endsWith('docx')) T.check('Word bold becomes emphasis', /\*\*40 per cent\*\*/.test(r[1]), r[1]);
    }
    await T.ev(`id('blank2').click()`); await T.cmd('Input.insertText', { text: '**Remarks on rural tourism**\nExcellencies,\nRural communities must benefit from 40% of new investment by 2030, and we will report on progress every year.\nThank you.\n' }); await sleep(900);
    const p = await T.ev(`const t=id('eText'),i=t.value.indexOf('new investment');t.setSelectionRange(i,i+14);t.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyB',ctrlKey:true,bubbles:true,cancelable:true}));const b=t.value.includes('**new investment**');id('eKeys').click();const k=/^> .+/m.test(t.value);document.execCommand('undo');return [lib()[0].doc.title,lib()[0].doc.paras.map(p=>p.type).join(' '),b,k,/^> /m.test(t.value)]`);
    T.check('pasted text gets title and layout', p[0] === 'Remarks on rural tourism' && p[1] === 'title head p end', p);
    T.check('Ctrl+B, key messages and undo', p[2] && p[3] && !p[4], p); await T.shot('editor');
    await T.ev(`id('eBack').click();id('blank2').click()`); await T.cmd('Input.insertText', { text: 'أصحاب المعالي والسعادة،\nيسعدني أن أكون بينكم اليوم في هذا اللقاء المهم حول السياحة الريفية.\nشكرًا لكم.' }); await sleep(900);
    const a = await T.ev(`return [lib()[0].doc.dir,id('eText').dir,lib()[0].doc.paras.map(p=>p.type).join(' ')]`);
    T.check('Arabic switches to right-to-left', a.join() === 'rtl,rtl,head p end', a); await T.shot('arabic');
    const n = await T.ev(`const c=lib().length;id('eBack').click();id('blank2').click();id('eBack').click();const u=lib().map(x=>x.updated).join();document.querySelectorAll('#lib .card')[1].click();id('eBack').click();return [c,lib().length,u===lib().map(x=>x.updated).join()]`);
    T.check('empty pages are not kept, opening does not reorder', n[0] === n[1] && n[2], n);
    const b = await T.ev(`let blob;const o=URL.createObjectURL;URL.createObjectURL=x=>{blob=x;return o.call(URL,x)};id('backupBtn').click();URL.createObjectURL=o;const c=lib().length;localStorage.removeItem('tpstudio_library');await TP_importFile(new File([blob],'b.json'));await sleep(300);const r=lib().length;await TP_importFile(new File(['{}'],'x.json'));await sleep(200);return [c,r,id('status').textContent]`);
    T.check('backup and restore', b[0] === b[1] && /not a Samer backup/.test(b[2]), b);
    const x = await T.ev(`localStorage.setItem('tpstudio_library','{broken');await TP_importFile(new File(['Hello there.\\nThank you.'],'n.txt'));await sleep(600);return [localStorage.getItem('tpstudio_library_damaged'),lib().length]`);
    T.check('damaged storage is set aside, not lost', x[0] === '{broken' && x[1] === 1, x);
    const g = await T.ev(`id('eBack').click();document.querySelector('[data-side=readme]').click();const a=id('home').inert;document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));return [a,id('home').inert]`);
    T.check('side panel keeps the keyboard inside', g[0] && !g[1], g);
  },
  // links, exports, offline
  share: async (T) => {
    await T.unlock();
    const u = await T.ev(`id('sample1').click();await sleep(300);id('eSend').click();for(let i=0;i<20&&!document.querySelector('#qrBox img');i++)await sleep(200);const r=[id('sendUrl').value,!!document.querySelector('#qrBox img')];id('sendX').click();return r`);
    T.check('QR code and link', u[1] && u[0].includes('#s='), u[0].slice(0, 60));
    const h = await T.ev(`let blob;const o=URL.createObjectURL;URL.createObjectURL=x=>{blob=x;return o.call(URL,x)};id('eExport').click();for(let i=0;i<30&&!blob;i++)await sleep(100);URL.createObjectURL=o;return blob.text()`);
    T.check('export carries its fonts, no outside links', (h.match(/data:font\/woff2/g) || []).length === 2 && !/https?:\/\/(?!www\.w3\.org)/.test(h), h.length);
    await T.ev(`localStorage.removeItem('tpstudio_library')`); await T.go('?x' + u[0].slice(u[0].indexOf('#')));
    const s = await T.ev(`const {$}=player();const r=[$('rTitle').textContent,location.hash,lib().length];$('bBack').click();await sleep(300);document.querySelector('#lib .card').click();id('eText').value+='\\nAn edit made here.';id('eText').dispatchEvent(new Event('input'));id('eBack').click();return r`);
    T.check('a shared link opens ready to present', /Sample/.test(s[0]) && s[1] === '' && s[2] === 1, s);
    await T.go('?y' + u[0].slice(u[0].indexOf('#')));
    T.check('the same link again keeps edits', await T.ev(`return lib().length===1&&lib()[0].doc.text.includes('An edit made here.')`));
    const n = await T.ev(`await navigator.serviceWorker.ready;return (await (await caches.open('samer-1.0')).keys()).length`);
    T.check('everything is stored for offline use', n >= 24, n);
    await T.go('?z'); T.setMode('hang');
    const t0 = Date.now(); T.cmd('Page.navigate', { url: 'http://localhost:' + T.port + '/' + BASE }).catch(() => {}); let ok = false; await sleep(1000);
    while (!ok && Date.now() - t0 < 12000) { await sleep(200); try { ok = await T.ev(`return !!document.querySelector('#lib .card')&&performance.now()<11000`); } catch (e) {} }
    T.check('dead Wi-Fi: opens from the saved copy within 6 s', ok && Date.now() - t0 < 6000, Date.now() - t0);
    const f = await T.ev(`await TP_importFile(${T.fix('speech.docx')});await sleep(400);return lib()[0].doc.source`);
    T.check('Word import works without a connection', f === 'speech.docx', f);
  },
  // phone size, and index.html opened straight from the disk
  places: async (T) => {
    await T.cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await T.unlock(); await T.shot('phone');
    T.check('phone: nothing sticks out sideways', await T.ev(`return document.documentElement.scrollWidth<=innerWidth`));
    await T.ev(`id('sample1').click();await sleep(300)`); await T.shot('phone-editor'); T.check('phone editor: nothing sticks out', await T.ev(`return document.documentElement.scrollWidth<=innerWidth`));
    await T.ev(`id('ePresent').click();await sleep(900);player().$('rBrowse').click();await sleep(300)`); await T.shot('phone-player');
    const ph = await T.ev(`const {W,d,$,vp}=player();d.querySelector('#shSet .chips[data-k=view] [data-v=phrase]').click();d.querySelector('#shSet .chips[data-k=hand] [data-v="1"]').click();await sleep(200);let bad=0;const key=k=>d.dispatchEvent(new W.KeyboardEvent('keydown',{code:k,bubbles:true,cancelable:true}));for(let i=0;i<30;i++){const r=$('phNow').getBoundingClientRect(),n=$('phNext').getBoundingClientRect();if(r.top<60||n.bottom>innerHeight-140||r.right>innerWidth)bad++;if(i===12)W.__p=1;key('ArrowRight')}for(let i=0;i<14;i++)key('ArrowLeft');await sleep(300);return bad`); await T.shot('phone-phrase');
    T.check('phone: every phrase fits', ph === 0, ph);
    await T.cmd('Emulation.clearDeviceMetricsOverride');
    const base = 'file:///' + path.join(APP, BASE, 'index.html').replace(/\\/g, '/').replace(/ /g, '%20'); await T.unlock(base);
    const fonts = `await document.fonts.load('500 20px Inter');return [...document.fonts].filter(f=>f.status==='loaded').length`;
    T.check('local file: fonts load', (await T.ev(fonts)) > 0);
    for (const f of ['speech.docx', 'speech.pdf']) if (fs.existsSync(path.join(FIX, f))) { const r = await T.ev(`await TP_importFile(${T.fix(f)});await sleep(500);const s=lib()[0]&&lib()[0].doc.source;id('eBack').click();return [s,id('status').textContent]`); T.check('local file: ' + f, r[0] === f, r); }
    const m = T.problems.filter((p) => !/manifest|file:/.test(p)); T.problems.length = 0; T.problems.push(...m);
  }
};
(async () => {
  const BASE = 20000 + Math.floor(Math.random() * 100) * 200;   // own ports, so a browser left over from a stopped run is never used
  const t = Date.now(), names = Object.keys(GROUPS).filter((n) => !only.length || only.includes(n));
  const go = (l) => Promise.all(l.map((n) => session(n, BASE + Object.keys(GROUPS).indexOf(n), GROUPS[n])));
  await go(names.filter((n) => n !== 'voice')); await go(names.filter((n) => n === 'voice'));   // the voice test measures time, so it runs alone
  console.log(`\n${passed} passed, ${failed} failed, ${((Date.now() - t) / 1000).toFixed(0)} s`); process.exit(failed ? 1 : 0);
})();
