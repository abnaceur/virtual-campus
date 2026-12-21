const crypto=require('node:crypto');
const h=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function installCoAdmins(app,{store,origin,page,requireAdmin,own,invitation,guest,limited,changeSettings,decideGuest,renderReport}){
  const active=(req,res,next)=>store.hostAvailable(req.meeting)&&req.meeting.expires>store.now()?next():res.status(409).send('Meeting has ended');
  const coadmin=(req,res,next)=>req.visitor?.status==='approved'&&req.visitor.role==='admin'?next():res.sendStatus(403);
  app.post('/_meet/meetings/:id/guests/:guest/role',requireAdmin,own,active,(req,res)=>{
    const role=req.body.role;
    if(!['admin','participant'].includes(role))return res.sendStatus(400);
    if(!store.assignRole(req.meeting.id,req.params.guest,role))return res.sendStatus(404);
    res.sendStatus(204);
  });
  app.post('/_meet/meetings/:id/coadmin-invites',requireAdmin,own,active,(req,res)=>{
    if(limited('coadmin-invite:'+req.meeting.id,30))return res.status(429).send('Too many invitations. Try again later.');
    const invite=store.createAdminInvite(req.meeting);
    res.status(201).json({id:invite.id,url:origin+'/_meet/coadmin/'+invite.token,expires:invite.expires});
  });
  app.post('/_meet/meetings/:id/coadmin-invites/:invitation/revoke',requireAdmin,own,active,(req,res)=>{
    if(!store.revokeAdminInvite(req.meeting.id,req.params.invitation))return res.sendStatus(404);
    res.sendStatus(204);
  });
  app.post('/_meet/invite/:invite/settings',invitation,coadmin,changeSettings);
  app.post('/_meet/invite/:invite/guests/:guest/:action',invitation,coadmin,decideGuest);
  app.get('/_meet/invite/:invite/report',invitation,coadmin,renderReport);
  const adminInvitation=(req,res,next)=>{
    if(!/^[a-f0-9]{64}$/.test(req.params.token))return res.sendStatus(404);
    const invite=store.adminInvite(req.params.token);
    if(!invite)return res.sendStatus(404);
    const meeting=store.meeting(invite.meeting);
    if(!store.hostAvailable(meeting)||invite.expires<=store.now()||invite.revoked_at)return page(res,'Invitation unavailable','<main><h1>This co-admin invitation is no longer active</h1><p>Ask the meeting creator for a new invitation.</p></main>',410);
    const visitor=guest(req,meeting);
    if(invite.used_at){
      if(visitor?.id===invite.used_by)return res.redirect('/_meet/invite/'+meeting.invite);
      return page(res,'Invitation already used','<main><h1>This co-admin invitation has already been used</h1><p>Each link can be accepted once. Ask the meeting creator for your own invitation.</p></main>',410);
    }
    req.coAdminInvite=invite;req.meeting=meeting;req.visitor=visitor;next();
  };
  app.get('/_meet/coadmin/:token',adminInvitation,(req,res)=>{
    page(res,'Join as meeting co-admin',`<main><p class="eyebrow">MEETING CO-ADMIN INVITATION</p><h1>${h(req.meeting.title)}</h1><div class="notice"><strong>You’re invited to co-host this meeting</strong><p>You can speak, approve participants, manage Q&amp;A and view attendance. This role applies only to this meeting.</p></div><form action="/_meet/coadmin/${h(req.params.token)}" method="post"><label>Your name<input name="name" required maxlength="100" autocomplete="name" value="${h(req.visitor?.name||'')}"></label>${req.meeting.check_in?`<label>Apply platform email<input name="email" type="email" required maxlength="254" autocomplete="email" value="${h(req.visitor?.email||'')}"></label><p class="hint">Use the same email address you used to sign in to the Apply platform.</p>`:''}<button>Join as co-admin</button></form><p class="hint">The meeting creator can remove your co-admin role at any time.</p></main>`);
  });
  app.post('/_meet/coadmin/:token',adminInvitation,(req,res)=>{
    if(limited('coadmin-join:'+req.ip,30))return res.status(429).send('Too many attempts. Try again later.');
    const name=String(req.body.name||'').trim();
    const email=req.meeting.check_in?String(req.body.email||'').trim().toLowerCase():'';
    if(!name||name.length>100||/[\x00-\x1f]/.test(name))return res.status(400).send('Enter a name of 1–100 characters.');
    if(req.meeting.check_in&&(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))return res.status(400).send('Enter the email address you use to sign in to the Apply platform.');
    const secret=crypto.randomBytes(32).toString('hex');
    const existing=req.visitor?.status==='approved'?req.visitor:null;
    const visitor=store.redeemAdminInvite(req.coAdminInvite,req.meeting,name,secret,email,existing);
    if(!visitor)return res.status(410).send('This invitation is no longer available.');
    if(!existing)res.cookie('__Host-meet-guest-'+req.meeting.id,visitor.id+'.'+secret,{httpOnly:true,secure:true,sameSite:'lax',path:'/',maxAge:Math.max(0,req.meeting.expires-store.now())});
    res.redirect('/_meet/invite/'+req.meeting.invite);
  });
}
module.exports={installCoAdmins};
