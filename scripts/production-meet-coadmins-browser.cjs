// Operator-only co-admin regression. Supply {email,password} or a short-lived
// {adminCookie} on stdin. Raw URLs/errors are never printed because they contain tokens.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
let input='';process.stdin.on('data',chunk=>input+=chunk);
process.stdin.on('end',async()=>{
 let browser,context,route,phase='launch';
 try{
  const auth=JSON.parse(input);
  browser=await chromium.launch({headless:true,args:['--no-sandbox','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']});
  context=await browser.newContext({permissions:['microphone','camera']});
  if(auth.adminCookie)await context.addCookies([{name:'__Host-meet-admin',value:auth.adminCookie,domain:'meet.1122.academy',path:'/',secure:true,httpOnly:true,sameSite:'Strict'}]);
  phase='owner sign-in';const owner=await context.newPage();await owner.goto('https://meet.1122.academy/');
  if(!auth.adminCookie){await owner.getByLabel('Email',{exact:true}).fill(auth.email);await owner.getByLabel('Password',{exact:true}).fill(auth.password);await owner.getByRole('button',{name:'Sign in',exact:true}).click();}
  phase='create presentation meeting';await owner.getByLabel('Meeting name').fill('Co-admin diagnostic '+crypto.randomBytes(4).toString('hex'));
  await owner.getByLabel('Only admins can speak',{exact:true}).check();await owner.getByRole('button',{name:'Start meeting',exact:true}).click();
  route=new URL(owner.url()).pathname;const invite=await owner.getByLabel('Invitation link',{exact:true}).inputValue();
  async function conference(page,role){await page.waitForSelector('iframe');await page.waitForFunction(()=>document.querySelector('iframe')?.src.includes('jwt='));const frame=page.frames().find(f=>f.url().includes('jwt='));assert.ok(frame);await frame.waitForFunction(()=>window.APP?.conference?.isJoined(),{}, {timeout:45000});await frame.waitForFunction(expected=>APP.store.getState()['features/base/participants'].local.role===expected,role,{timeout:15000});return frame;}
  phase='creator joins';await conference(owner,'moderator');
  const participantContext=await browser.newContext({permissions:['microphone','camera']});const participant=await participantContext.newPage();
  await participant.goto(invite);await participant.getByLabel('Your name').fill('Promoted attendee');await participant.getByRole('button',{name:'Request to join',exact:true}).click();
  await owner.locator('.request').filter({hasText:'Promoted attendee'}).getByRole('button',{name:'Accept',exact:true}).click();await conference(participant,'participant');
  phase='assign co-admin';await owner.waitForFunction(()=>[...document.querySelector('#coadmin-user').options].some(o=>o.textContent==='Promoted attendee'));
  await owner.getByLabel('Choose participant').selectOption({label:'Promoted attendee'});await owner.getByRole('button',{name:'Assign co-admin',exact:true}).click();
  await participant.getByText('Meeting-only co-admin',{exact:true}).waitFor();const promoted=await conference(participant,'moderator');
  if(await promoted.evaluate(()=>APP.store.getState()['features/base/media'].audio.muted))await promoted.evaluate(()=>APP.conference.toggleAudioMuted());
  await promoted.waitForFunction(()=>!APP.store.getState()['features/base/media'].audio.muted,{}, {timeout:15000});
  assert.equal(await participant.getByRole('button',{name:'End meeting for everyone',exact:true}).count(),0);
  assert.equal(await participant.getByRole('button',{name:'Create co-admin invitation',exact:true}).count(),0);
  console.log('Approved participant promoted live: meeting controls and moderator microphone work.');
  phase='co-admin manages Q&A';await participant.getByLabel('Open Q&A messaging',{exact:true}).check();await participant.getByRole('button',{name:'Save permissions',exact:true}).click();
  await owner.locator('#meeting-permissions').getByText('Only admins can speak · Q&A is open',{exact:true}).waitFor();
  assert.equal(await owner.getByLabel('Open Q&A messaging',{exact:true}).isChecked(),true);
  phase='create co-admin invitation';await owner.getByRole('button',{name:'Create co-admin invitation',exact:true}).click();
  await owner.getByLabel('Co-admin invitation link',{exact:true}).waitFor();const adminInvite=await owner.getByLabel('Co-admin invitation link',{exact:true}).inputValue();
  const invitedContext=await browser.newContext({permissions:['microphone','camera']});const invited=await invitedContext.newPage();await invited.goto(adminInvite);await invited.getByLabel('Your name').fill('Invited co-admin');await invited.getByRole('button',{name:'Join as co-admin',exact:true}).click();
  await invited.getByText('Meeting-only co-admin',{exact:true}).waitFor();const invitedFrame=await conference(invited,'moderator');
  if(await invitedFrame.evaluate(()=>APP.store.getState()['features/base/media'].audio.muted))await invitedFrame.evaluate(()=>APP.conference.toggleAudioMuted());
  await invitedFrame.waitForFunction(()=>!APP.store.getState()['features/base/media'].audio.muted,{}, {timeout:15000});
  const retryContext=await browser.newContext();const retry=await retryContext.newPage();const reused=await retry.goto(adminInvite);assert.equal(reused.status(),410);
  assert.equal((await invitedContext.request.get('https://meet.1122.academy/_meet/',{maxRedirects:0})).status(),302);
  assert.equal((await invitedContext.request.post('https://meet.1122.academy/_meet/rooms',{headers:{origin:'https://meet.1122.academy'},form:{room:'Forbidden'},maxRedirects:0})).status(),302);
  console.log('Single-use invitation joins a co-admin directly; platform meeting creation remains inaccessible.');
  phase='co-admin approval';const waiting=await retryContext.newPage();await waiting.goto(invite);await waiting.getByLabel('Your name').fill('Approved by co-admin');await waiting.getByRole('button',{name:'Request to join',exact:true}).click();
  await invited.locator('.request').filter({hasText:'Approved by co-admin'}).getByRole('button',{name:'Accept',exact:true}).click();await conference(waiting,'participant');await waiting.close();
  phase='co-admin reconnect';await invited.reload();await invited.getByText('Meeting-only co-admin',{exact:true}).waitFor();await conference(invited,'moderator');
  console.log('Co-admin can approve participants; reconnect preserves the meeting-only role.');
  phase='remove co-admin';await owner.locator('#coadmins .request').filter({hasText:'Promoted attendee'}).getByRole('button',{name:'Remove co-admin',exact:true}).click();
  await participant.locator('aside').waitFor({state:'detached'});const demoted=await conference(participant,'participant');
  await demoted.waitForFunction(()=>APP.store.getState()['features/base/media'].audio.muted,{}, {timeout:15000});
  await demoted.evaluate(()=>APP.conference.toggleAudioMuted());await demoted.waitForTimeout(1000);assert.equal(await demoted.evaluate(()=>APP.store.getState()['features/base/media'].audio.muted),true);
  const denied=await participantContext.request.post(new URL(invite).origin+new URL(invite).pathname+'/settings',{headers:{origin:'https://meet.1122.academy'},form:{presentation:'1'}});assert.equal(denied.status(),403);
  console.log('Creator removed co-admin live: attendee is muted again and meeting-control requests are denied.');
  phase='revocable invitation';await owner.getByRole('button',{name:'Create co-admin invitation',exact:true}).click();await owner.waitForFunction(previous=>document.getElementById('coadmin-link').value!==previous,adminInvite);
  const revokedLink=await owner.getByLabel('Co-admin invitation link',{exact:true}).inputValue();await owner.locator('#coadmin-invites').getByRole('button',{name:'Revoke invitation',exact:true}).first().click();
  await owner.getByText('Invitation revoked',{exact:true}).waitFor();assert.equal((await retry.goto(revokedLink)).status(),410);
  console.log('Unused co-admin invitation can be revoked by the creator.');
 }catch(error){const location=error.stack?.match(/production-meet-coadmins-browser\.cjs:\d+:\d+/)?.[0]||'';console.error('Co-admin browser check failed during '+phase+' ('+error.name+') '+location);process.exitCode=1;}
 finally{if(context&&route){try{await context.request.post('https://meet.1122.academy'+route+'/end',{headers:{origin:'https://meet.1122.academy'}});}catch{}}await browser?.close();}
});
