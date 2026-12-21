// Operator-only browser regression. Supply {email,password} JSON on stdin.
// Never log browser URLs/errors: they can contain bearer invitation links or JWTs.
const {chromium} = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
let input='';
process.stdin.on('data', chunk => input += chunk);
process.stdin.on('end', async () => {
  let browser, context, meetingPath, phase='launch';
  try {
    const credentials=JSON.parse(input);
    browser=await chromium.launch({...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? {executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE} : {}),headless:true,args:['--no-sandbox','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']});
    context=await browser.newContext({permissions:['microphone','camera']});
    const admin=await context.newPage();
    phase='admin login';
    await admin.goto('https://meet.1122.academy/');
    await admin.getByLabel('Email').fill(credentials.email);
    await admin.getByLabel('Password').fill(credentials.password);
    await admin.getByRole('button',{name:'Sign in',exact:true}).click();
    await admin.getByRole('heading',{name:'Your meetings, all together'}).waitFor();
    console.log('Admin login passed');
    phase='admin meeting';
    await admin.getByLabel('Meeting name').fill('Invitation acceptance check '+crypto.randomBytes(6).toString('hex'));
    await admin.getByRole('button',{name:'Start meeting',exact:true}).click();
    const invitation=await admin.getByLabel('Invitation link',{exact:true}).inputValue();
    meetingPath=new URL(admin.url()).pathname;
    async function conference(page) {
      await page.waitForSelector('iframe');
      await page.waitForFunction(()=>document.querySelector('iframe')?.src.includes('jwt='));
      const frame=page.frames().find(f=>f.url().includes('jwt='));
      assert.ok(frame);
      await frame.waitForFunction(()=>window.APP?.conference?.isJoined(),{}, {timeout:45000});
      return frame;
    }
    const host=await conference(admin);
    assert.equal(await host.evaluate(()=>APP.store.getState()['features/base/participants'].local.role),'moderator');
    console.log('Admin joined as moderator');
    phase='guest waits without access';
    const guestContext=await browser.newContext({permissions:['microphone','camera']});
    const guest=await guestContext.newPage();
    await guest.goto(invitation);
    await guest.getByLabel('Your name').fill('Accepted Browser Guest');
    await guest.getByRole('button',{name:'Request to join'}).click();
    await guest.getByRole('heading',{name:'You’re in the waiting room'}).waitFor();
    assert.equal(await guest.locator('iframe').count(),0);
    assert.ok(!(await guest.content()).includes('jwt:'));
    phase='reject guest';
    const rejectedContext=await browser.newContext();
    const rejected=await rejectedContext.newPage();
    await rejected.goto(invitation);
    await rejected.getByLabel('Your name').fill('Rejected Browser Guest');
    await rejected.getByRole('button',{name:'Request to join'}).click();
    await rejected.getByRole('heading',{name:'You’re in the waiting room'}).waitFor();
    await admin.locator('.request').filter({hasText:'Rejected Browser Guest'}).getByRole('button',{name:'Reject'}).click();
    await rejected.getByRole('heading',{name:'Your request was declined'}).waitFor();
    assert.equal(await rejected.locator('iframe').count(),0);
    console.log('Guests cannot join before approval; rejection passed');
    phase='accept guest';
    await admin.locator('.request').filter({hasText:'Accepted Browser Guest'}).getByRole('button',{name:'Accept',exact:true}).click();
    const participant=await conference(guest);
    assert.equal(await participant.evaluate(()=>APP.store.getState()['features/base/participants'].local.role),'participant');
    await host.waitForFunction(()=>APP.store.getState()['features/base/participants'].remote.size===1);
    console.log('Approved guest joined as participant');
    const approvedUrl=participant.url();
    const portalRoom=JSON.parse(Buffer.from(new URL(approvedUrl).searchParams.get('jwt').split('.')[1],'base64url')).room;
    phase='server attendance';
    const report=await context.newPage();
    await report.goto('https://meet.1122.academy'+meetingPath+'/report');
    for(let n=0;n<20 && !(await report.locator('body').innerText()).includes('1 guest joined');n++){await report.waitForTimeout(1000);await report.reload();}
    assert.ok((await report.locator('body').innerText()).includes('1 guest joined'));
    assert.equal(await report.locator('tbody tr').filter({hasText:'Accepted Browser Guest'}).count(),1);
    assert.equal(await report.locator('tbody tr').filter({hasText:'Rejected Browser Guest'}).count(),0);
    await guest.close();
    for(let n=0;n<20;n++){await report.waitForTimeout(1000);await report.reload();if(!(await report.locator('tbody tr').filter({hasText:'Accepted Browser Guest'}).innerText()).includes('In meeting'))break;}
    assert.ok(!(await report.locator('tbody tr').filter({hasText:'Accepted Browser Guest'}).innerText()).includes('In meeting'));
    console.log('Server recorded the accepted guest joining and leaving; rejected guest excluded');
    phase='ordinary campus token and portal isolation';
    const values=Object.fromEntries(fs.readFileSync(path.join(__dirname,'../contrib/docker/.env.production'),'utf8').split('\n').filter(l=>l&&!l.startsWith('#')).map(l=>{const i=l.indexOf('=');return [l.slice(0,i),l.slice(i+1)];}));
    const encode=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
    function campusToken(room){
      const data=encode({alg:'HS256',typ:'JWT'})+'.'+encode({iss:'1122-virtual-campus',aud:'jitsi',sub:'meet.1122.academy',room,exp:Math.floor(Date.now()/1000)+300,moderator:false,context:{user:{id:'diagnostic-campus-learner',name:'Campus check',moderator:false}}});
      return data+'.'+crypto.createHmac('sha256',values.SECRET_JITSI_KEY).update(data).digest('base64url');
    }
    const room='campus-check-'+crypto.randomBytes(6).toString('hex');
    const campus=await browser.newPage();
    await campus.goto(`https://meet.1122.academy/${room}?jwt=${campusToken(room)}#config.prejoinConfig.enabled=false`);
    await campus.waitForFunction(()=>window.APP?.conference?.isJoined(),{}, {timeout:45000});
    assert.equal(await campus.evaluate(()=>APP.store.getState()['features/base/participants'].local.role),'participant');
    console.log('Ordinary campus user can still start a meeting');
    const bypass=await browser.newPage();
    await bypass.goto(`https://meet.1122.academy/${portalRoom}?jwt=${campusToken(portalRoom)}#config.prejoinConfig.enabled=false`);
    await bypass.waitForTimeout(8000);
    assert.equal(await bypass.evaluate(()=>Boolean(window.APP?.conference?.isJoined())),false);
    console.log('Campus token cannot bypass approval for an invitation meeting');
    phase='returning approved guest';
    const returning=await guestContext.newPage();
    await returning.goto(invitation);
    await conference(returning);
    phase='end meeting';
    await admin.getByRole('button',{name:'End meeting for everyone'}).click();
    await admin.getByRole('heading',{name:/Attendance:/}).waitFor();
    phase='ended guest view';
    await returning.getByRole('heading',{name:'This meeting has ended'}).waitFor({timeout:20000});
    const inviteResponse=await rejected.goto(invitation);
    assert.equal(inviteResponse.status(),410);
    phase='reused admission token after ending';
    const reuse=await browser.newPage();
    await reuse.goto(approvedUrl);
    await reuse.waitForTimeout(8000);
    assert.equal(await reuse.evaluate(()=>Boolean(window.APP?.conference?.isJoined())),false);
    console.log('Ending the meeting disconnects guests and invalidates invitation and prior admission token');
    phase='logout';
    await admin.goto('https://meet.1122.academy/_meet/');
    await admin.getByRole('button',{name:'Sign out',exact:true}).click();
    await admin.getByRole('heading',{name:'1122 Meet'}).waitFor();
    console.log('Logout passed');
  } catch(error) {
    console.error('Browser check failed at '+phase+' ('+error.name+'); details withheld to protect tokens.');
    process.exitCode=1;
  } finally {
    if(context && meetingPath) await context.request.post('https://meet.1122.academy'+meetingPath+'/end',{headers:{origin:'https://meet.1122.academy'}}).catch(()=>{});
    if(browser)await browser.close();
  }
});
