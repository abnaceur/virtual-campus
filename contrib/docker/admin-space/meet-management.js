function installManagement(app,{store,page,requireAdmin,own,h,date,now}) {
  const pagination=(result)=>`<nav class="pagination" aria-label="Meeting pages">${result.page>1?`<a href="?filter=${result.filter}&page=${result.page-1}">Previous</a>`:''}<span>Page ${result.page} of ${result.pages} · ${result.total} meetings</span>${result.page<result.pages?`<a href="?filter=${result.filter}&page=${result.page+1}">Next</a>`:''}</nav>`;
  app.get('/_meet/',requireAdmin,(req,res)=>{
    const result=store.paginated(req.meetAdmin.email,req.query.filter,req.query.page);
    const start=new Date(now()).toISOString().slice(0,16),end=new Date(now()+86400000).toISOString().slice(0,16);
    page(res,'Your meetings',`<main class="wide"><p class="eyebrow">ADMIN WORKSPACE</p><h1>Your meetings, all together</h1><p>Signed in as ${h(req.meetAdmin.email)}</p><form action="/_meet/rooms" method="post"><label>Meeting name<input name="room" maxlength="100" placeholder="Team meeting" required></label><div class="schedule-fields"><label>Start date and time (UTC)<input type="datetime-local" name="starts" value="${start}" required></label><label>End date and time (UTC)<input type="datetime-local" name="expires" value="${end}" required></label></div><p class="hint">Guests can join during these times. You can enter before or after the scheduled window until you manually expire or delete the meeting.</p><label class="check"><input type="checkbox" name="check_in" value="1"> Check-in meeting</label><p class="hint">For check-ins, guests must provide the email they use on the Apply platform.</p><label class="check"><input type="checkbox" name="presentation" value="1"> Only admins can speak</label><p class="hint">Participants stay muted. Open text Q&amp;A when you are ready for questions.</p><button>Start meeting</button></form><h2>Your meetings</h2><nav class="meeting-filters" aria-label="Meeting lists">${[['all','All'],['open','Open'],['scheduled','Scheduled'],['archived','Archived']].map(([key,label])=>`<a href="?filter=${key}" ${result.filter===key?'aria-current="page"':''}>${label}</a>`).join('')}</nav>${pagination(result)}${result.items.map(m=>`<article><span class="badge">${store.state(m)}${m.check_in?' · Check-in':''}</span><h3>${h(m.title)}</h3><p>${h(m.note)}</p><p>Starts: ${date(m.starts)}<br>Ends: ${date(m.expires)}</p><div class="meeting-actions">${store.hostAvailable(m)?`<a href="/_meet/meetings/${m.id}">Open meeting</a>`:''}<a href="/_meet/meetings/${m.id}/edit">Edit meeting</a><a href="/_meet/meetings/${m.id}/report">Attendance</a>${store.hostAvailable(m)?`<form action="/_meet/meetings/${m.id}/end" method="post"><button>Expire meeting</button></form>`:''}<a class="danger-link" href="/_meet/meetings/${m.id}/delete">${store.state(m)==='Archived'?'Remove archived meeting':'Delete meeting'}</a></div></article>`).join('')||'<p>No meetings in this list.</p>'}${pagination(result)}<form action="/_meet/logout" method="post"><button>Sign out</button></form></main>`);
  });
  app.get('/_meet/meetings/:id/edit',requireAdmin,own,(req,res)=>{
    const m=req.meeting,utc=value=>new Date(value).toISOString().slice(0,16);
    page(res,'Edit meeting',`<main><h1>Edit meeting</h1><form method="post" action="/_meet/meetings/${m.id}/edit"><label>Meeting name<input name="title" maxlength="100" required value="${h(m.title)}"></label><label>Meeting note<textarea name="note" maxlength="1000" rows="4">${h(m.note)}</textarea></label><label>Start date and time (UTC)<input type="datetime-local" name="starts" required value="${utc(m.starts)}"></label><label>End date and time (UTC)<input type="datetime-local" name="expires" required value="${utc(m.expires)}"></label><p>Changes keep the invitation link and attendance records. Ended meetings remain ended.</p><button>Save changes</button></form><p><a href="/_meet/">Cancel</a></p></main>`);
  });
  app.post('/_meet/meetings/:id/edit',requireAdmin,own,(req,res)=>{
    const title=String(req.body.title||'').trim(),note=String(req.body.note||'').trim();
    const parse=value=>{
      if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value))return NaN;
      const time=Date.parse(value+':00.000Z');
      return Number.isFinite(time)&&new Date(time).toISOString().slice(0,16)===value?time:NaN;
    };
    const starts=parse(req.body.starts),expires=parse(req.body.expires);
    if(!title||title.length>100||/[<>\x00-\x1f]/.test(title)||note.length>1000||!Number.isFinite(starts)||!Number.isFinite(expires)||expires<=starts)return res.status(400).send('Provide a valid name, a note up to 1000 characters, and valid UTC dates with end after start.');
    store.db.prepare('UPDATE meetings SET title=?,note=?,starts=?,expires=? WHERE id=?').run(title,note,starts,expires,req.meeting.id);
    res.redirect('/_meet/');
  });
  app.get('/_meet/meetings/:id/delete',requireAdmin,own,(req,res)=>page(res,'Delete meeting',`<main><p class="eyebrow">REMOVE MEETING</p><h1>Delete ${h(req.meeting.title)}?</h1><p>This permanently removes the meeting, invitations, attendance records and Q&amp;A messages. Anyone in the room will be disconnected.</p><form action="/_meet/meetings/${req.meeting.id}/delete" method="post"><label class="check"><input type="checkbox" name="confirm" value="1" required> Permanently delete this meeting and its records</label><button>Delete meeting permanently</button></form><p><a href="/_meet/">Cancel</a></p></main>`));
  app.post('/_meet/meetings/:id/delete',requireAdmin,own,(req,res)=>{
    if(req.body.confirm!=='1')return res.status(400).send('Confirm permanent deletion.');
    store.remove(req.meeting.id);res.redirect('/_meet/?filter=archived');
  });
}
module.exports={installManagement};
