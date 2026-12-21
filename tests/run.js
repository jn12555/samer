// Samer end-to-end tests in a real (headless) Microsoft Edge.   node tests/run.js [group ...] [--shots <folder>]
// Groups run side by side, each with its own server and browser profile. No packages needed (Node 22+).
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), { spawn } = require('child_process');
const APP = path.join(__dirname, '..'), FIX = path.join(__dirname, 'fixtures');
const EDGE = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const si = process.argv.indexOf('--shots'), SHOTS = si > 0 ? process.argv[si + 1] : null;
const only = process.argv.slice(2, si > 0 ? si : undefined);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0, passed = 0;

async function session(name, port, run) {
  let mode = 'up'; const problems = [];
  const server = http.createServer((q, r) => {
    if (mode === 'hang') return;
    let u = q.url.split('?')[0]; if (u === '/') u = '/index.html';
    fs.readFile(path.join(APP, u), (e, b) => { r.writeHead(e ? 404 : 200, { 'Content-Type': TYPES[path.extname(u)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); r.end(e ? '' : b); });
  }).listen(port);
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'samer-'));
  const edge = spawn(EDGE, ['--headless=new', '--remote-debugging-port=' + (port + 100), '--user-data-dir=' + prof, '--no-first-run', '--window-size=1280,820', '--allow-file-access-from-files=false', 'about:blank'], { stdio: 'ignore' });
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
    go: async (q = '', base) => { await cmd('Page.navigate', { url: (base || 'http://localhost:' + port + '/') + q }); await sleep(1200); },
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

const GROUPS = {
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
    await T.ev(`id('sample1').click();localStorage.setItem('tp_settings_v2',JSON.stringify({wpm:240,countdown:false,view:'phrase'}));id('ePresent').click()`); await sleep(1100); await T.shot('ready');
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
    const t0 = Date.now(); T.cmd('Page.navigate', { url: 'http://localhost:' + T.port + '/' }).catch(() => {}); let ok = false; await sleep(1000);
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
    const base = 'file:///' + path.join(APP, 'index.html').replace(/\\/g, '/').replace(/ /g, '%20'); await T.unlock(base);
    const fonts = `await document.fonts.load('500 20px Inter');return [...document.fonts].filter(f=>f.status==='loaded').length`;
    T.check('local file: fonts load', (await T.ev(fonts)) > 0);
    for (const f of ['speech.docx', 'speech.pdf']) if (fs.existsSync(path.join(FIX, f))) { const r = await T.ev(`await TP_importFile(${T.fix(f)});await sleep(500);const s=lib()[0]&&lib()[0].doc.source;id('eBack').click();return [s,id('status').textContent]`); T.check('local file: ' + f, r[0] === f, r); }
    const m = T.problems.filter((p) => !/manifest|file:/.test(p)); T.problems.length = 0; T.problems.push(...m);
  }
};
(async () => {
  const t = Date.now(), names = Object.keys(GROUPS).filter((n) => !only.length || only.includes(n));
  await Promise.all(names.map((n) => session(n, 8810 + Object.keys(GROUPS).indexOf(n), GROUPS[n])));
  console.log(`\n${passed} passed, ${failed} failed, ${((Date.now() - t) / 1000).toFixed(0)} s`); process.exit(failed ? 1 : 0);
})();
