const crypto = require('node:crypto');
const express = require('express');
const { MeetingStore } = require('./meet-store');
const h = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const js = value => JSON.stringify(value).replace(/</g, '\\u003c');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const equal = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x,y); };

function installRooms(app, {credentialFile, signingSecret, origin, now, page, requireAdmin, limited}) {
  const store = new MeetingStore(require('node:path').join(require('node:path').dirname(credentialFile), 'meetings.sqlite'), now);
  app.locals.meetings = store;
  const eventsKey = crypto.createHmac('sha256', signingSecret).update('1122-meet-events-v1').digest('hex');
  const date = value => value ? new Date(value).toISOString().replace('T',' ').replace('.000Z',' UTC') : '—';
  const own = (req, res, next) => {
    const meeting = store.meeting(req.params.id);
    if (!meeting || meeting.owner !== req.meetAdmin.email) return res.status(404).send('Meeting not found');
    req.meeting = meeting;
    next();
  };
  function guest(req, meeting) {
    const cookieName = '__Host-meet-guest-' + meeting.id;
    const raw = (req.get('cookie') || '').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
    if (!raw) return null;
    const [id, secret] = raw.split('.');
    const row = store.guest(id);
    return row && row.meeting === meeting.id && secret && equal(hash(secret),row.secret_hash) ? row : null;
  }
  function mint(meeting, user) {
    const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');
    const time = Math.floor(now()/1000);
    const payload = encode({alg:'HS256',typ:'JWT'})+'.'+encode({iss:'1122-virtual-campus',aud:'jitsi',sub:new URL(origin).hostname,room:meeting.room,iat:time,nbf:time-5,exp:time+300,moderator:user.moderator,context:{user:{...user,portal:true}}});
    return payload+'.'+crypto.createHmac('sha256',signingSecret).update(payload).digest('base64url');
  }
  function meetingPage(req, res, meeting, visitor) {
    const isCreator = !visitor;
    const isAdmin = isCreator || visitor.role==='admin';
    const user = isCreator ? {id:'portal-admin:'+meeting.id,name:req.meetAdmin.email,moderator:true} : {id:'portal-guest:'+visitor.id,name:visitor.name,email:visitor.email,moderator:isAdmin};
    const jwt = mint(meeting,user);
    const endpoint = isCreator ? '/_meet/meetings/'+meeting.id : '/_meet/invite/'+meeting.invite;
    const controls = isAdmin ? `<aside><h1>${h(meeting.title)}</h1><p>${h(meeting.note)}</p><label>Invitation link<input id="invitation" readonly value="${h(origin+'/_meet/invite/'+meeting.invite)}"></label><button id="copy">Copy invitation link</button><p id="copy-result" role="status"></p><p class="hint">Guest access: ${date(meeting.starts)} to ${date(meeting.expires)}.</p><h2>Meeting permissions</h2><form id="permissions" action="${endpoint}/settings" method="post"><label class="check"><input id="presentation" name="presentation" type="checkbox" value="1" ${meeting.presentation?'checked':''}> Only admins can speak</label><label class="check"><input id="qa-enabled" name="qa_enabled" type="checkbox" value="1" ${meeting.qa_enabled?'checked':''}> Open Q&amp;A messaging</label><button>Save permissions</button><p id="permissions-result" role="status"></p></form>${isCreator?`<h2>Meeting co-admins</h2><p class="hint">Co-admins can speak, admit guests and manage Q&amp;A for this meeting.</p><form id="assign-coadmin"><label>Choose participant<select id="coadmin-user" name="guest" required><option value="">Loading participants…</option></select></label><button>Assign co-admin</button></form><div id="coadmins"></div><p id="coadmin-result" role="status"></p><button id="create-coadmin-invite">Create co-admin invitation</button><div id="coadmin-link-panel" hidden><label>Co-admin invitation link<input id="coadmin-link" readonly></label><button id="copy-coadmin">Copy co-admin invitation</button><p class="hint">Share privately. Anyone with this single-use link can join this meeting as a co-admin.</p></div><div id="coadmin-invites"></div>`:'<p class="badge">Meeting-only co-admin</p>'}<h2>Waiting for approval</h2><div id="waiting">Loading requests…</div><p><a href="${endpoint}/report" target="_blank" rel="noopener">View attendance</a>${isCreator?' · <a href="/_meet/">All meetings</a>':''}</p>${isCreator?`<form action="${endpoint}/end" method="post"><button class="danger">End meeting for everyone</button></form>`:''}</aside>` : `<header><strong>${h(meeting.title)}</strong><span>Joined as ${h(visitor.name)}</span></header>`;
    const script = `const api=new JitsiMeetExternalAPI(${js(new URL(origin).hostname)},{roomName:${js(meeting.room)},jwt:${js(jwt)},parentNode:document.getElementById('meeting'),userInfo:{displayName:${js(user.name)}},interfaceConfigOverwrite:{APP_NAME:'1122 meet',NATIVE_APP_NAME:'1122 meet',PROVIDER_NAME:'1122',SHOW_JITSI_WATERMARK:false,SHOW_POWERED_BY:false,MOBILE_APP_PROMO:false},configOverwrite:{prejoinConfig:{enabled:false},disableInviteFunctions:true,disablePrivateChat:${js(Boolean(meeting.presentation))},startWithAudioMuted:${js(!isAdmin && Boolean(meeting.presentation))},toolbarButtons:${js((isAdmin || !meeting.presentation ? ['microphone','camera','desktop'] : ['camera']).concat(meeting.presentation?[]:['chat']).concat(['participants-pane','tileview','fullscreen','settings','raisehand','hangup']))}}});
      const conference=document.querySelector('.conference');
      document.body.classList.add('meeting-page');
      const viewButton=document.getElementById('meeting-view');
      const fullscreenButton=document.getElementById('meeting-fullscreen');
      function setMeetingView(enabled){
        conference.classList.toggle('meeting-focused',enabled);
        document.body.classList.toggle('meeting-focused',enabled);
        viewButton.setAttribute('aria-pressed',String(enabled));
        viewButton.textContent=enabled?'Exit full meeting view':'Full meeting view';
      }
      viewButton.onclick=()=>setMeetingView(!conference.classList.contains('meeting-focused'));
      if(conference.requestFullscreen&&document.fullscreenEnabled){
        fullscreenButton.hidden=false;
        fullscreenButton.onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await conference.requestFullscreen();}catch{document.getElementById('view-result').textContent='Use Full meeting view to expand the meeting in this browser.';}};
        document.addEventListener('fullscreenchange',()=>{fullscreenButton.textContent=document.fullscreenElement?'Exit fullscreen':'Fullscreen';});
      }
      document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!document.fullscreenElement)setMeetingView(false);});
      let currentPolicy=${js(store.policy(meeting))};
      let conferenceReady=false;
      let permissionsDirty=false;
      const permissionsForm=document.getElementById('permissions');
      if(permissionsForm)permissionsForm.addEventListener('change',()=>{permissionsDirty=true;});
      api.addListener('videoConferenceJoined',()=>{conferenceReady=true;});
      async function renderPolicy(policy,messages){
        if(currentPolicy.presentation!==policy.presentation){currentPolicy=policy;location.reload();return;}
        currentPolicy=policy;
        ${isAdmin?"if(!permissionsDirty){document.getElementById('presentation').checked=policy.presentation;document.getElementById('qa-enabled').checked=policy.qaEnabled;}":''}
        const status=document.getElementById('meeting-permissions');
        status.textContent=policy.presentation?'Only admins can speak · '+(policy.qaEnabled?'Q&A is open':'Q&A is closed'):'Everyone can speak';
        const panel=document.getElementById('qa-panel');panel.hidden=!policy.presentation;
        const form=document.getElementById('qa-form');form.hidden=${js(!isAdmin)}&&!policy.qaEnabled;
        const input=document.getElementById('qa-message');input.disabled=${js(!isAdmin)}&&!policy.qaEnabled;
        const list=document.getElementById('qa-messages');list.replaceChildren();
        for(const message of messages||[]){const entry=document.createElement('article');const name=document.createElement('strong');name.textContent=message.name+(message.role==='admin'?' · Admin':'');const body=document.createElement('p');body.textContent=message.body;entry.append(name,body);list.append(entry);}
        if(!list.children.length)list.textContent=policy.qaEnabled?'No questions yet. Send the first question.':'The admin will open Q&A when it is time for questions.';
        ${isAdmin?'':"if(policy.presentation&&conferenceReady&&!(await api.isAudioMuted()))api.executeCommand('toggleAudio');"}
      }
      api.addListener('readyToClose' ,()=>location.assign(${js(isCreator ? endpoint+'/report' : endpoint+'?left=1')}));
      const endpoint=${js(endpoint)};
      async function refresh(){try{const response=await fetch(endpoint+'/status');if(response.status===410){api.executeCommand('hangup');location.assign(endpoint);return;}if(!response.ok){document.getElementById('connection').textContent='Connection lost. Refresh to sign in again.';return;}const state=await response.json();${isCreator?'':`if(state.status==='approved'&&state.moderator!==${js(isAdmin)}){location.reload();return;}`}if(!state.active${isAdmin ? '' : "||state.status!=='approved'"}){api.executeCommand('hangup');location.assign(${js(isCreator ? endpoint+'/report' : endpoint)});return;}await renderPolicy(state.policy,state.messages);
      ${isAdmin ? `const list=document.getElementById('waiting');list.replaceChildren();for(const guest of state.guests.filter(g=>g.status==='pending')){const entry=document.createElement('div');entry.className='request';const name=document.createElement('strong');name.textContent=guest.name;entry.append(name);if(guest.email){const email=document.createElement('p');email.textContent=guest.email;entry.append(email);}for(const [action,label] of [['approve','Accept'],['deny','Reject']]){const button=document.createElement('button');button.textContent=label;button.onclick=async()=>{button.disabled=true;const r=await fetch(endpoint+'/guests/'+guest.id+'/'+action,{method:'POST'});if(!r.ok)document.getElementById('connection').textContent='Could not update request. Please try again.';await refresh();};entry.append(button);}list.append(entry);}if(!list.children.length)list.textContent='No waiting participants.';` : ''}
      ${isCreator?`const select=document.getElementById('coadmin-user');const selected=select.value;select.replaceChildren();const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='Choose an approved participant';select.append(placeholder);const admins=document.getElementById('coadmins');admins.replaceChildren();for(const guest of state.guests.filter(g=>g.status==='approved')){if(guest.role==='admin'){const entry=document.createElement('div');entry.className='request';const name=document.createElement('strong');name.textContent=guest.name+' · Co-admin';const button=document.createElement('button');button.textContent='Remove co-admin';button.onclick=()=>assignRole(guest.id,'participant');entry.append(name,button);admins.append(entry);}else{const option=document.createElement('option');option.value=guest.id;option.textContent=guest.name;select.append(option);}}select.value=selected;const invitations=document.getElementById('coadmin-invites');invitations.replaceChildren();for(const invite of state.adminInvites||[]){const entry=document.createElement('div');entry.className='request';const label=document.createElement('span');label.textContent='Co-admin invitation · '+(invite.revoked_at?'Revoked':invite.used_at?'Used':'Ready to share');entry.append(label);if(!invite.revoked_at&&!invite.used_at){const button=document.createElement('button');button.textContent='Revoke invitation';button.onclick=async()=>{button.disabled=true;try{const r=await fetch(endpoint+'/coadmin-invites/'+invite.id+'/revoke',{method:'POST'});document.getElementById('coadmin-result').textContent=r.ok?'Invitation revoked':'Could not revoke invitation';await refresh();}catch{document.getElementById('coadmin-result').textContent='Connection lost. Try again.';}};entry.append(button);}invitations.append(entry);}`:''}
      }catch{document.getElementById('connection').textContent='Reconnecting…';}}
      ${isAdmin ? `document.getElementById('copy').onclick=async()=>{try{await navigator.clipboard.writeText(document.getElementById('invitation').value);document.getElementById('copy-result').textContent='Link copied';}catch{document.getElementById('invitation').select();document.getElementById('copy-result').textContent='Select and copy the invitation link';}};` : ''}
      document.getElementById('qa-form').onsubmit=async e=>{e.preventDefault();const input=document.getElementById('qa-message');const result=document.getElementById('qa-result');const button=e.currentTarget.querySelector('button');button.disabled=true;try{const r=await fetch(endpoint+'/messages',{method:'POST',body:new URLSearchParams({message:input.value})});if(r.ok){input.value='';result.textContent='Message sent';await refresh();}else result.textContent=r.status===403?'Q&A is closed. Your message was not sent.':'Could not send your message. Please try again.';}catch{result.textContent='Connection lost. Try again.';}finally{button.disabled=false;}};
      ${isAdmin?`document.getElementById('permissions').onsubmit=async e=>{e.preventDefault();const button=e.currentTarget.querySelector('button');button.disabled=true;try{const r=await fetch(endpoint+'/settings',{method:'POST',body:new URLSearchParams(new FormData(e.currentTarget))});document.getElementById('permissions-result').textContent=r.ok?'Permissions saved':'Could not save permissions';if(r.ok)permissionsDirty=false;await refresh();}catch{document.getElementById('permissions-result').textContent='Connection lost. Try again.';}finally{button.disabled=false;}};`:''}
      ${isCreator?`async function assignRole(id,role){try{const r=await fetch(endpoint+'/guests/'+id+'/role',{method:'POST',body:new URLSearchParams({role})});document.getElementById('coadmin-result').textContent=r.ok?(role==='admin'?'Co-admin assigned':'Co-admin removed'):'Could not change role';await refresh();}catch{document.getElementById('coadmin-result').textContent='Connection lost. Try again.';}}
      document.getElementById('assign-coadmin').onsubmit=e=>{e.preventDefault();const id=document.getElementById('coadmin-user').value;if(id)assignRole(id,'admin');};
      document.getElementById('create-coadmin-invite').onclick=async e=>{const button=e.currentTarget;button.disabled=true;try{const r=await fetch(endpoint+'/coadmin-invites',{method:'POST'});if(!r.ok){document.getElementById('coadmin-result').textContent='Could not create invitation';return;}const data=await r.json();document.getElementById('coadmin-link').value=data.url;document.getElementById('coadmin-link-panel').hidden=false;document.getElementById('coadmin-result').textContent='Single-use co-admin invitation created';await refresh();}catch{document.getElementById('coadmin-result').textContent='Connection lost. Try again.';}finally{button.disabled=false;}};
      document.getElementById('copy-coadmin').onclick=async()=>{const input=document.getElementById('coadmin-link');try{await navigator.clipboard.writeText(input.value);document.getElementById('coadmin-result').textContent='Co-admin invitation copied';}catch{input.select();document.getElementById('coadmin-result').textContent='Select and copy the co-admin invitation';}};`:''}
      setInterval(refresh,2000);refresh();`;
    page(res, meeting.title, `<div class="conference ${isAdmin?'with-sidebar':''}">${controls}<section aria-label="Meeting"><div class="meeting-view-controls"><button id="meeting-view" type="button" aria-pressed="false" aria-controls="meeting">Full meeting view</button><button id="meeting-fullscreen" type="button" hidden>Fullscreen</button><span id="view-result" role="status"></span></div><div id="connection" role="status"></div><p id="meeting-permissions" class="meeting-policy" role="status">${meeting.presentation?'Only admins can speak · '+(meeting.qa_enabled?'Q&amp;A is open':'Q&amp;A is closed'):'Everyone can speak'}</p><div id="meeting"></div><div id="qa-panel" ${meeting.presentation?'':'hidden'}><h2>Q&amp;A</h2><p>Questions and admin messages are visible to everyone admitted to this meeting.</p><div id="qa-messages" aria-live="polite"></div><form id="qa-form" ${!isAdmin&&!meeting.qa_enabled?'hidden':''}><label>Message<input id="qa-message" name="message" maxlength="2000" required autocomplete="off"></label><button>Send message</button></form><p id="qa-result" role="status"></p></div></section></div><script nonce="${res.locals.nonce}" src="/external_api.js"></script><script nonce="${res.locals.nonce}">${script}</script>`);
  }
  require('./meet-management').installManagement(app,{store,page,requireAdmin,own,h,date,now});
  app.post('/_meet/rooms', requireAdmin, (req,res) => {
    const title=String(req.body.room||'').trim();
    if(!title || title.length>100 || /[<>\x00-\x1f]/.test(title))return res.status(400).send('Use a meeting name of 1–100 characters without angle brackets or control characters.');
    const parse=value=>{
      if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value))return NaN;
      const time=Date.parse(value+':00.000Z');
      return Number.isFinite(time)&&new Date(time).toISOString().slice(0,16)===value?time:NaN;
    };
    const starts=req.body.starts===undefined?now():parse(req.body.starts);
    const expires=req.body.expires===undefined?starts+24*60*60*1000:parse(req.body.expires);
    if(!Number.isFinite(starts)||!Number.isFinite(expires)||expires<=starts||expires<=now())return res.status(400).send('Choose valid UTC dates. End must be after start and in the future.');
    const meeting=store.create(title,req.meetAdmin.email,req.body.check_in==='1',req.body.presentation==='1',starts,expires);
    res.redirect('/_meet/meetings/'+meeting.id);
  });
  app.get('/_meet/meetings/:id',requireAdmin,own,(req,res)=>{
    if(!store.hostAvailable(req.meeting))return res.redirect('/_meet/meetings/'+req.meeting.id+'/report');
    meetingPage(req,res,req.meeting);
  });
  app.get('/_meet/meetings/:id/status',requireAdmin,own,(req,res)=>res.json({active:store.hostAvailable(req.meeting),guests:store.guests(req.meeting.id),policy:store.policy(req.meeting),messages:store.messages(req.meeting.id),adminInvites:store.adminInvites(req.meeting.id)}));
  app.post('/_meet/meetings/:id/settings',requireAdmin,own,changeSettings);
  function changeSettings(req,res){
    if(!(req.visitor?store.hostAvailable(req.meeting)&&req.meeting.expires>now():store.hostAvailable(req.meeting)))return res.status(409).send('Meeting has ended');
    for(const key of ['presentation','qa_enabled'])if(req.body[key]!==undefined&&req.body[key]!=='1')return res.sendStatus(400);
    store.configure(req.meeting.id,req.body.presentation==='1',req.body.qa_enabled==='1');
    res.sendStatus(204);
  }
  function sendMessage(req,res,user){
    if(!(req.visitor?store.hostAvailable(req.meeting)&&req.meeting.expires>now():store.hostAvailable(req.meeting)))return res.status(409).send('Meeting has ended');
    if(!req.meeting.presentation || (!user.moderator&&!req.meeting.qa_enabled))return res.status(403).send('Q&A is closed');
    const body=String(req.body.message||'').trim();
    if(!body||body.length>2000||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(body))return res.status(400).send('Enter a message of 1–2000 characters.');
    if(limited('message:'+user.id,60))return res.status(429).send('Too many messages. Try again later.');
    store.message(req.meeting,user,body);res.sendStatus(204);
  }
  app.post('/_meet/meetings/:id/messages',requireAdmin,own,(req,res)=>sendMessage(req,res,{id:'portal-admin:'+req.meeting.id,name:req.meetAdmin.email,moderator:true}));
  require('./meet-coadmins').installCoAdmins(app,{store,origin,page,requireAdmin,own,invitation,guest,limited,changeSettings,decideGuest,renderReport});
  app.post('/_meet/meetings/:id/guests/:guest/:action',requireAdmin,own,decideGuest);
  function decideGuest(req,res){
    if(!(req.visitor?store.hostAvailable(req.meeting)&&req.meeting.expires>now():store.hostAvailable(req.meeting)))return res.status(409).send('Meeting has ended');
    const decision={approve:'approved',deny:'denied'}[req.params.action];
    if(!decision)return res.sendStatus(400);
    const target=store.guest(req.params.guest);
    if(req.visitor&&target?.role==='admin')return res.sendStatus(403);
    if(!store.decide(req.meeting.id,req.params.guest,decision))return res.sendStatus(404);
    res.sendStatus(204);
  }
  app.post('/_meet/meetings/:id/end',requireAdmin,own,(req,res)=>{store.end(req.meeting.id);res.redirect('/_meet/meetings/'+req.meeting.id+'/report');});
  app.get('/_meet/meetings/:id/report',requireAdmin,own,renderReport);
  function renderReport(req,res){
    const rows=store.attendance(req.meeting.id);
    const guests=store.guests(req.meeting.id);
    const attended=new Set(rows.filter(r=>r.user_id.startsWith('portal-guest:')).map(r=>r.user_id));
    const section=(items,key)=>{
      const pages=Math.max(1,Math.ceil(items.length/25));
      const current=Math.min(pages,Math.max(1,Number.isSafeInteger(Number(req.query[key]))?Number(req.query[key]):1));
      const link=n=>{const query=new URLSearchParams();for(const field of ['participants','visits','requests','emails'])if(typeof req.query[field]==='string')query.set(field,req.query[field]);query.set(key,String(n));return '?'+query.toString();};
      return {items:items.slice((current-1)*25,current*25),nav:pages>1?`<nav class="pagination" aria-label="${key} pages">${current>1?`<a href="${h(link(current-1))}">Previous ${key}</a>`:''}<span>Page ${current} of ${pages} · ${items.length} ${key}</span>${current<pages?`<a href="${h(link(current+1))}">Next ${key}</a>`:''}</nav>`:''};
    };
    const totals=new Map();
    for(const row of rows){const total=totals.get(row.user_id)||{name:row.name,role:row.role,seconds:0};total.seconds+=Math.max(0,Math.floor(((row.left_at||row.last_seen)-row.joined)/1000));totals.set(row.user_id,total);}
    const participants=section([...totals.values()],'participants'),visits=section(rows,'visits'),requests=section(guests.filter(g=>!attended.has('portal-guest:'+g.id)),'requests'),emails=section(guests.filter(g=>attended.has('portal-guest:'+g.id)),'emails');
    page(res,'Attendance',`<main class="wide"><p>${req.visitor?'':'<a href="/_meet/">All meetings</a>'}${(req.visitor?store.active(req.meeting):store.hostAvailable(req.meeting))?` · <a href="${req.visitor?'/_meet/invite/'+req.meeting.invite:'/_meet/meetings/'+req.meeting.id}">Return to meeting</a>`:''}</p><h1>Attendance: ${h(req.meeting.title)}</h1><p>${store.state(req.meeting)} · ${attended.size} guest${attended.size===1?'':'s'} joined</p><p>Guest names are self-reported. Times are UTC and recorded by the meeting server. Reconnects appear as separate visits. Refresh to see recent changes.</p><h2>Participants</h2>${req.meeting.check_in?`<h3>Check-in emails</h3>${emails.nav}${emails.items.map(g=>`<p>${h(g.name)} · ${h(g.email)}</p>`).join('')}`:''}${participants.nav}${participants.items.map(r=>`<p>${h(r.name)} (${r.role}) — ${r.seconds} seconds total</p>`).join('')||'<p>No participants have joined yet.</p>'}${visits.nav}<div class="scroll"><table><thead><tr><th>Name</th><th>Role</th><th>Joined (UTC)</th><th>Left (UTC)</th><th>Duration</th></tr></thead><tbody>${visits.items.map(r=>`<tr><td>${h(r.name)}</td><td>${r.role}</td><td>${date(r.joined)}</td><td>${r.left_at?date(r.left_at):now()-r.last_seen>20000?'Connection status unavailable':'In meeting'}</td><td>${Math.max(0,Math.floor(((r.left_at||r.last_seen)-r.joined)/1000))} seconds</td></tr>`).join('')}</tbody></table></div><h2>Requests that did not join</h2>${requests.nav}${requests.items.map(g=>`<p>${h(g.name)}${g.email?' · '+h(g.email):''} — ${h(g.status)}</p>`).join('')||'<p>None.</p>'}</main>`);
  }
  function invitation(req,res,next){
    const meeting=store.byInvite(req.params.invite);
    if(!meeting)return res.status(404).send('Invitation not found');
    if(!store.hostAvailable(meeting)||meeting.expires<=now())return page(res,'Meeting ended','<main><h1>This meeting has ended</h1><p>This invitation is no longer active.</p></main>',410);
    req.meeting=meeting;req.visitor=guest(req,meeting);
    if(meeting.starts>now() && !(req.visitor?.role==='admin'&&req.visitor.status==='approved'))return page(res,'Meeting scheduled',`<main><p class="eyebrow">SCHEDULED MEETING</p><h1>${h(meeting.title)}</h1><p>${h(meeting.note)}</p><h2>This meeting hasn’t started yet</h2><p>Starts: ${date(meeting.starts)}</p><p>Ends: ${date(meeting.expires)}</p><p>You can request to join when the meeting starts.</p><a href="/_meet/invite/${meeting.invite}">Check availability</a></main>`,req.method==='GET'?200:409);
    next();
  }
  app.get('/_meet/invite/:invite',invitation,(req,res)=>{
    const endpoint='/_meet/invite/'+req.meeting.invite;
    if(req.visitor?.status==='approved' && req.query.left!=='1')return meetingPage(req,res,req.meeting,req.visitor);
    if(req.query.left==='1')return page(res,'You left the meeting',`<main><h1>You left the meeting</h1><a href="${endpoint}">Return to meeting</a></main>`);
    if(req.visitor?.status==='denied')return page(res,'Request declined','<main><h1>Your request was declined</h1><p>The meeting administrator did not accept your request.</p></main>',403);
    if(req.visitor)return page(res,'Waiting for approval',`<main><p class="eyebrow">REQUEST SENT</p><div class="waiting-indicator" aria-hidden="true"></div><h1>You’re in the waiting room</h1><p>Waiting for approval</p><p>${h(req.visitor.name)}, the administrator will let you in shortly.</p><p id="status" role="status"></p></main><script nonce="${res.locals.nonce}">setInterval(async()=>{try{const r=await fetch(${js(endpoint+'/status')});if(!r.ok){location.reload();return;}const s=await r.json();if(s.status!=='pending'||!s.active)location.reload();}catch{document.getElementById('status').textContent='Reconnecting…';}},2000);</script>`);
    page(res,'Join meeting',`<main><p class="eyebrow">YOU’RE INVITED${req.meeting.check_in?' · CHECK-IN':''}</p><h1>${h(req.meeting.title)}</h1><p>${h(req.meeting.note)}</p><div class="notice"><strong>${req.meeting.check_in?'Check-in invitation':'Joining a check-in meeting?'}</strong><p>Use the same email address you used to sign in to the Apply platform to join this meeting.</p></div><p>Guest access: ${date(req.meeting.starts)} to ${date(req.meeting.expires)}.</p><p>Enter your name to request access. The administrator must accept you before you can join.</p><form action="${endpoint}/request" method="post"><label>Your name<input name="name" required maxlength="100" autocomplete="name"></label>${req.meeting.check_in?'<label>Apply platform email<input name="email" type="email" required maxlength="254" autocomplete="email" aria-describedby="email-help"></label><p id="email-help" class="hint">Use your Apply sign-in email so the administrator can identify your check-in. Your email is self-reported.</p>':''}<button>Request to join</button></form><p>Your name and meeting join/leave times will be visible to the administrator in the attendance report.</p></main>`);
  });
  app.post('/_meet/invite/:invite/request',invitation,(req,res)=>{
    if(req.visitor)return res.redirect('/_meet/invite/'+req.meeting.invite);
    if(limited('guest-global',1000)||limited('guest-ip:'+req.ip,30))return res.status(429).send('Too many requests. Try again later.');
    if(store.guests(req.meeting.id).length>=500)return res.status(429).send('This meeting is not accepting additional requests.');
    const name=String(req.body.name||'').trim();
    if(!name||name.length>100||/[\x00-\x1f]/.test(name))return res.status(400).send('Enter a name of 1–100 characters.');
    const email=req.meeting.check_in?String(req.body.email||'').trim().toLowerCase():'';
    if(req.meeting.check_in && (email.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))return res.status(400).send('Enter the email address you use to sign in to the Apply platform.');
    const secret=crypto.randomBytes(32).toString('hex');
    const visitor=store.request(req.meeting,name,secret,email);
    res.cookie('__Host-meet-guest-'+req.meeting.id,visitor.id+'.'+secret,{httpOnly:true,secure:true,sameSite:'lax',path:'/',maxAge:Math.max(1,req.meeting.expires-now())});
    res.redirect('/_meet/invite/'+req.meeting.invite);
  });
  app.get('/_meet/invite/:invite/status',invitation,(req,res)=>{
    if(!req.visitor)return res.sendStatus(403);
    res.json({active:store.hostAvailable(req.meeting)&&req.meeting.expires>now()&&(req.visitor.role==='admin'||store.active(req.meeting)),status:req.visitor.status,moderator:req.visitor.role==='admin'&&req.visitor.status==='approved',guests:req.visitor.role==='admin'&&req.visitor.status==='approved'?store.guests(req.meeting.id):undefined,policy:store.policy(req.meeting),messages:req.visitor.status==='approved'?store.messages(req.meeting.id):[]});
  });
  app.post('/_meet/invite/:invite/messages',invitation,(req,res)=>{
    if(!req.visitor||req.visitor.status!=='approved')return res.sendStatus(403);
    sendMessage(req,res,{id:'portal-guest:'+req.visitor.id,name:req.visitor.name,moderator:req.visitor.role==='admin'});
  });
  // Internal signed requests from Prosody; this path is not exposed by Traefik.
  app.post('/internal/meet/:operation',express.raw({type:'application/json',limit:'2mb'}),(req,res)=>{
    const timestamp=req.get('x-meet-time')||'';
    const signature=req.get('x-meet-signature')||'';
    if(!/^\d+$/.test(timestamp)||Math.abs(now()-Number(timestamp))>60000||!Buffer.isBuffer(req.body))return res.sendStatus(403);
    const expected=crypto.createHmac('sha256',eventsKey).update(timestamp+'.').update(req.body).digest('hex');
    if(!equal(expected,signature))return res.sendStatus(403);
    let data;try{data=JSON.parse(req.body);}catch{return res.sendStatus(400);}
    if(req.params.operation==='authorize')return res.json({allowed:store.allowed(data.room,data.user),policy:store.byRoom(data.room)?store.policy(store.byRoom(data.room)):null});
    if(req.params.operation==='sync'&&Array.isArray(data.events)&&Array.isArray(data.occupants)){
      return res.json({revoke:store.sync(data.events,data.occupants,Math.min(Number(timestamp),now())),policies:store.policies(data.occupants),roles:store.roles(data.occupants)});
    }
    res.sendStatus(400);
  });
}
module.exports={installRooms};
