// Operator-only presentation regression. Supply {email,password} or a short-lived
// {adminCookie} diagnostic session on stdin. Never log tokens, URLs or raw errors.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
let input='';
process.stdin.on('data',chunk=>input+=chunk);
process.stdin.on('end',async()=>{
 let browser,context,route,phase='launch';
 try{
  const auth=JSON.parse(input);
  browser=await chromium.launch({headless:true,args:['--no-sandbox','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']});
  context=await browser.newContext({permissions:['microphone','camera']});
  if(auth.adminCookie)await context.addCookies([{name:'__Host-meet-admin',value:auth.adminCookie,domain:'meet.1122.academy',path:'/',secure:true,httpOnly:true,sameSite:'Strict'}]);
  const admin=await context.newPage();
  await admin.goto('https://meet.1122.academy/');
  if(!auth.adminCookie){await admin.getByLabel('Email',{exact:true}).fill(auth.email);await admin.getByLabel('Password',{exact:true}).fill(auth.password);await admin.getByRole('button',{name:'Sign in',exact:true}).click();}
  await admin.getByLabel('Meeting name').fill('Presentation diagnostic '+crypto.randomBytes(4).toString('hex'));
  await admin.getByLabel('Only admins can speak',{exact:true}).check();
  await admin.getByRole('button',{name:'Start meeting',exact:true}).click();
  route=new URL(admin.url()).pathname;
  const invite=await admin.getByLabel('Invitation link',{exact:true}).inputValue();
  async function conference(page){
   await page.waitForSelector('iframe');await page.waitForFunction(()=>document.querySelector('iframe')?.src.includes('jwt='));
   const frame=page.frames().find(f=>f.url().includes('jwt='));assert.ok(frame);
   await frame.waitForFunction(()=>window.APP?.conference?.isJoined(),{}, {timeout:45000});return frame;
  }
  phase='host joins with audio moderation';const host=await conference(admin);
  await host.waitForFunction(()=>APP.store.getState()['features/av-moderation'].audioModerationEnabled,{}, {timeout:15000});
  assert.equal(await host.evaluate(()=>APP.store.getState()['features/base/participants'].local.role),'moderator');
  console.log('Presentation host joined; audio moderation enabled.');
  phase='guest approval';const guestContext=await browser.newContext({permissions:['microphone','camera']});const guest=await guestContext.newPage();
  await guest.goto(invite);await guest.getByLabel('Your name').fill('Presentation attendee');await guest.getByRole('button',{name:'Request to join',exact:true}).click();
  await guest.getByRole('heading',{name:'You’re in the waiting room',exact:true}).waitFor();
  await admin.locator('.request').filter({hasText:'Presentation attendee'}).getByRole('button',{name:'Accept',exact:true}).click();
  const participant=await conference(guest);
  await participant.waitForFunction(()=>APP.store.getState()['features/av-moderation'].audioModerationEnabled,{}, {timeout:15000});
  assert.equal(await participant.evaluate(()=>APP.store.getState()['features/base/media'].audio.muted),true);
  assert.equal(await participant.evaluate(()=>APP.store.getState()['features/base/participants'].local.role),'participant');
  assert.equal(await guest.locator('#qa-form').isVisible(),false);
  phase='guest cannot speak';
  // Attempt the native unmute path; moderation must still deny it.
  await participant.evaluate(()=>APP.conference.toggleAudioMuted());
  await participant.waitForTimeout(1200);
  assert.equal(await participant.evaluate(()=>APP.store.getState()['features/base/media'].audio.muted),true);
  console.log('Guest remains muted when attempting to unmute.');
  phase='host can speak';
  if(await host.evaluate(()=>APP.store.getState()['features/base/media'].audio.muted))await host.evaluate(()=>APP.conference.toggleAudioMuted());
  await host.waitForFunction(()=>!APP.store.getState()['features/base/media'].audio.muted,{}, {timeout:15000});
  console.log('Host can unmute and speak.');
  phase='closed messaging';
  assert.equal(await guest.evaluate(async endpoint=>(await fetch(endpoint+'/messages',{method:'POST',body:new URLSearchParams({message:'Should be rejected'})})).status,new URL(invite).pathname),403);
  phase='open Q&A';await admin.getByLabel('Open Q&A messaging',{exact:true}).check();await admin.getByRole('button',{name:'Save permissions',exact:true}).click();
  await guest.locator('#qa-form').waitFor({state:'visible'});
  await guest.getByLabel('Message',{exact:true}).fill('Can you explain the next step?');await guest.getByRole('button',{name:'Send message',exact:true}).click();
  await admin.locator('#qa-messages').getByText('Can you explain the next step?',{exact:true}).waitFor();
  await admin.getByLabel('Message',{exact:true}).fill('Yes, we will cover it now.');await admin.getByRole('button',{name:'Send message',exact:true}).click();
  await guest.locator('#qa-messages').getByText('Yes, we will cover it now.',{exact:true}).waitFor();
  assert.equal(await participant.evaluate(()=>APP.store.getState()['features/base/media'].audio.muted),true);
  console.log('Open Q&A permits guest questions and admin replies while guests remain muted.');
  phase='close Q&A';await admin.getByLabel('Open Q&A messaging',{exact:true}).uncheck();await admin.getByRole('button',{name:'Save permissions',exact:true}).click();
  await guest.locator('#qa-form').waitFor({state:'hidden'});
  assert.equal(await guest.evaluate(async endpoint=>(await fetch(endpoint+'/messages',{method:'POST',body:new URLSearchParams({message:'After close'})})).status,new URL(invite).pathname),403);
  phase='reconnect';await guest.reload();const returning=await conference(guest);
  await returning.waitForFunction(()=>APP.store.getState()['features/av-moderation'].audioModerationEnabled,{}, {timeout:15000});
  assert.equal(await returning.evaluate(()=>APP.store.getState()['features/base/media'].audio.muted),true);
  assert.equal(await guest.locator('#qa-form').isVisible(),false);
  console.log('Closing Q&A blocks messages; reconnect preserves the mute and chat restrictions.');
  phase='native moderator override';await host.evaluate(()=>APP.conference._room.disableAVModeration('audio'));
  await host.waitForTimeout(1200);
  assert.equal(await host.evaluate(()=>APP.store.getState()['features/av-moderation'].audioModerationEnabled),true);
  console.log('Native moderator commands cannot bypass portal speaking permissions.');
  phase='native chat bypass';
  await host.evaluate(()=>{window.presentationNativeMessages=[];APP.conference._room.on(JitsiMeetJS.events.conference.MESSAGE_RECEIVED,(_,text)=>window.presentationNativeMessages.push(text));});
  await returning.evaluate(()=>APP.conference._room.sendTextMessage('Native chat bypass attempt'));
  await host.waitForTimeout(1200);
  assert.ok(!(await host.evaluate(()=>window.presentationNativeMessages)).includes('Native chat bypass attempt'));
  console.log('Native participant chat cannot bypass the closed Q&A panel.');
  phase='return to discussion';await admin.getByLabel('Only admins can speak',{exact:true}).uncheck();await admin.getByRole('button',{name:'Save permissions',exact:true}).click();
  await guest.locator('#meeting-permissions').getByText('Everyone can speak',{exact:true}).waitFor();
  const discussion=await conference(guest);await discussion.waitForFunction(()=>!APP.store.getState()['features/av-moderation'].audioModerationEnabled,{}, {timeout:15000});
  console.log('Admin can restore normal discussion mode.');
 }catch{console.error('Presentation browser check failed during '+phase);process.exitCode=1;}
 finally{if(context&&route){try{await context.request.post('https://meet.1122.academy'+route+'/end',{headers:{origin:'https://meet.1122.academy'}});}catch{}}await browser?.close();}
});
