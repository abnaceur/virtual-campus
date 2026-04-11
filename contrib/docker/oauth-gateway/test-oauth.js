const crypto = require('crypto');
const http = require('http');
const readline = require('readline');

// Create readline interface for user input
const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
});

// Client configuration
const clientId = 'change-me-locally';
const clientSecret = 'change-me-locally';
const redirectUri = 'http://localhost:3001/v1/callback';

// Function to prompt for input
function prompt(question) {
    return new Promise((resolve) => {
        rl.question(question, (answer) => {
            resolve(answer);
        });
    });
}

// Generate PKCE values
const codeVerifier = crypto.randomBytes(32).toString('base64url');
const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

async function main() {
    console.log('\n🔐 OAuth 2.0 PKCE Flow');
    console.log('=======================');
    
    // Prompt for access token
    const accessToken = await prompt('\n🔑 Please enter your JWT Access Token: ');
    
    if (!accessToken) {
        console.error('❌ Access token is required!');
        rl.close();
        return;
    }
    
    console.log('\n✅ Access token received');
    console.log('Client ID:', clientId);
    console.log('Redirect URI:', redirectUri);
    console.log('\n📝 PKCE Values (save these):');
    console.log('Code Verifier:', codeVerifier);
    console.log('Code Challenge:', codeChallenge);
    
    // Build the authorization URL
    const state = crypto.randomBytes(16).toString('hex');
    const authUrl = `http://localhost:3001/v1/oauth/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=read&code_challenge=${codeChallenge}&code_challenge_method=S256&state=${state}`;
    
    console.log('\n🔗 Authorization URL (open in browser):');
    console.log(authUrl);
    console.log('\n💡 Make sure you are logged in and have a valid access token');
    console.log('💡 The access token will be sent in the Authorization header');
    
    // Option to open browser automatically (works on some systems)
    console.log('\n📋 To test with curl instead, use:');
    console.log(`curl -X GET '${authUrl}' \\`);
    console.log(`  -H 'Authorization: Bearer ${accessToken}' \\`);
    console.log(`  -H 'Content-Type: application/json'`);
    
    console.log('\n💡 After authorizing, you will be redirected to:', redirectUri);
    console.log('📋 Copy the "code" parameter from the redirect URL');
    
    // Wait for user to complete authorization
    const authorizationCode = await prompt('\n📝 Enter the authorization code from the redirect URL: ');
    
    if (!authorizationCode) {
        console.error('❌ Authorization code is required!');
        rl.close();
        return;
    }
    
    console.log('\n🔄 Exchanging authorization code for tokens...');
    
    // Exchange code for tokens
    const tokenEndpoint = 'http://localhost:3001/v1/oauth/token';
    const tokenData = JSON.stringify({
        grant_type: 'authorization_code',
        client_id: clientId,
        client_secret: clientSecret,
        code: authorizationCode,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri
    });
    
    const options = {
        hostname: 'localhost',
        port: 3001,
        path: '/v1/oauth/token',
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(tokenData)
        }
    };
    
    const tokenReq = http.request(options, (res) => {
        let data = '';
        
        res.on('data', (chunk) => {
            data += chunk;
        });
        
        res.on('end', () => {
            try {
                const response = JSON.parse(data);
                if (res.statusCode === 200) {
                    console.log('\n✅ Tokens received successfully!');
                    console.log('=======================');
                    console.log('Access Token:', response.access_token);
                    console.log('Refresh Token:', response.refresh_token);
                    console.log('Token Type:', response.token_type);
                    console.log('Expires In:', response.expires_in, 'seconds');
                    console.log('\n💡 Use the access token for authenticated requests:');
                    console.log(`curl -X GET 'http://localhost:3001/v1/oauth/userinfo' \\`);
                    console.log(`  -H 'Authorization: Bearer ${response.access_token}'`);
                } else {
                    console.error('\n❌ Error exchanging code:', response);
                }
                rl.close();
            } catch (error) {
                console.error('\n❌ Error parsing response:', error);
                rl.close();
            }
        });
    });
    
    tokenReq.on('error', (error) => {
        console.error('\n❌ Request error:', error);
        rl.close();
    });
    
    tokenReq.write(tokenData);
    tokenReq.end();
}

// Run the main function
main().catch(console.error);