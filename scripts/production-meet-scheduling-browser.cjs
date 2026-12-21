// Operator-only scheduling regression. Supply {adminCookie} on stdin; tokens are never logged.
const {chromium}=require('playwright'),assert=require('node:assert/strict'),crypto=require('node:crypto');
let input='';process.stdin.on('data',chunk=>input+=chunk);
process.stdin.on('end',async()=>{
 let browser,context,phase='launch';const routes=[],origin='https://meet.1122.academy';
 try{
  const auth=JSON.parse(input);browser=await chromium.launch({headless:true,args:['--no-sandbox','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']});
  context=await browser.newContext({permissions:['microphone','camera']});await context.addCookies([{name:'__Host-meet-admin',value:auth.adminCookie,domain:'meet.1122.academy',path:'/',secure:true,httpOnly:true,sameSite:'Strict'}]);
  const owner=await context.newPage();await owner.goto(origin+'/_meet/');
  const title='Schedule diagnostic '+crypto.randomBytes(4).toString('hex'),start=new Date(Date.now()+3600000).toISOString().slice(0,16),end=new Date(Date.now()+7200000).toISOString().slice(0,16);
  phase='create future meeting';await owner.getByLabel('Meeting name').fill(title);await owner.getByLabel('Start date and time (UTC)').fill(start);await owner.getByLabel('End date and time (UTC)').fill(end);await owner.getByRole('button',{name:'Start meeting',exact:true}).click();
  await owner.getByLabel('Invitation link',{exact:true}).waitFor();const route=new URL(owner.url()).pathname;routes.push(route);const invitation=await owner.getByLabel('Invitation link',{exact:true}).inputValue();
  phase='creator joins before start';await owner.waitForSelector('iframe');await owner.waitForFunction(()=>document.querySelector('iframe')?.src.includes('jwt='));const frame=owner.frames().find(f=>f.url().includes('jwt='));assert.ok(frame);await frame.waitForFunction(()=>window.APP?.conference?.isJoined(),{},{timeout:45000});
  const guestContext=await browser.newContext(),guest=await guestContext.newPage();await guest.goto(invitation);await guest.getByRole('heading',{name:'This meeting hasn’t started yet',exact:true}).waitFor();assert.equal(await guest.getByRole('button',{name:'Request to join',exact:true}).count(),0);
  const early=await guestContext.request.post(invitation+'/request',{headers:{origin},form:{name:'Early guest'}});assert.equal(early.status(),409);
  console.log('Creator joins a future meeting; early guest requests are blocked.');
  phase='scheduled list pagination';for(let i=0;i<10;i++){const response=await context.request.post(origin+'/_meet/rooms',{headers:{origin},form:{room:title+' '+i,starts:start,expires:end},maxRedirects:0});assert.equal(response.status(),302);routes.push(response.headers().location);}
  const list=await context.newPage();await list.goto(origin+'/_meet/?filter=scheduled');assert.equal(await list.locator('main article').count(),10);await list.getByRole('navigation',{name:'Meeting pages',exact:true}).first().getByRole('link',{name:'Next',exact:true}).click();assert.ok(new URL(list.url()).searchParams.get('page')==='2');await list.getByRole('navigation',{name:'Meeting pages',exact:true}).first().getByRole('link',{name:'Previous',exact:true}).waitFor();
  await list.setViewportSize({width:390,height:844});await list.goto(origin+'/_meet/');assert.ok(await list.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  console.log('Meeting lists paginate and the admin form fits a mobile screen.');
  phase='expire scheduled meeting';const ended=await context.request.post(origin+route+'/end',{headers:{origin},maxRedirects:0});assert.equal(ended.status(),302);await owner.waitForURL('**/report',{timeout:20000});assert.equal((await guest.goto(invitation)).status(),410);
  await list.goto(origin+'/_meet/?filter=archived');await list.locator('article').filter({hasText:title}).getByRole('link',{name:'Remove archived meeting',exact:true}).click();await list.getByLabel('Permanently delete this meeting and its records').check();await list.getByRole('button',{name:'Delete meeting permanently',exact:true}).click();assert.equal((await guest.goto(invitation)).status(),404);
  console.log('Expire closes the creator room and guest invitation; archived removal invalidates the link permanently.');
 }catch(error){console.error('Scheduling browser check failed during '+phase+' ('+error.name+')');process.exitCode=1;}
 finally{if(context)for(const route of routes){try{await context.request.post(origin+route+'/delete',{headers:{origin},form:{confirm:'1'},maxRedirects:0});}catch{}}await browser?.close();}
});
