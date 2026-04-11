require('dotenv').config();
const express = require('express');
const crypto = require('crypto');
const axios = require('axios');
const session = require('express-session');
const cookieParser = require('cookie-parser');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3002;

// Environment configuration
const ENV = process.env.NODE_ENV || process.env.ENV || 'development';

// OAuth Client Configuration
const CLIENT_ID = process.env.OAUTH_CLIENT_ID || process.env.OPENID_CLIENT_ID;
const CLIENT_SECRET = process.env.OAUTH_CLIENT_SECRET || process.env.OPENID_CLIENT_SECRET;
const REDIRECT_URI = process.env.OAUTH_REDIRECT_URI || 'https://play.1122.ae/oauth/callback';

// Separate URLs for authorize (frontend app) and token (API)
const AUTHORIZE_URL = process.env.OAUTH_AUTHORIZE_URL || 'https://intra.1122.ae/login';
const TOKEN_URL = process.env.OAUTH_TOKEN_URL || 'https://api.1122.ae/v1/oauth/token';
const USERINFO_URL = process.env.OAUTH_USERINFO_URL || 'https://api.1122.ae/v1/oauth/userinfo';
const API_AUTHORIZE_URL = 'https://api.1122.ae/v1/oauth/authorize';

const PUBLIC_DOMAIN = process.env.DOMAIN || 'play.1122.ae';

// Session configuration
const SESSION_SECRET = process.env.SESSION_SECRET || 'oauth-test-secret-2024';
const SESSION_SECURE = process.env.NODE_ENV === 'production';
const SESSION_DOMAIN = process.env.SESSION_DOMAIN || '.1122.ae';

// Validate required environment variables
if (!CLIENT_ID || !CLIENT_SECRET) {
    console.error('❌ ERROR: Missing required OAuth environment variables!');
    console.error('Please set OAUTH_CLIENT_ID and OAUTH_CLIENT_SECRET');
    if (ENV === 'production') {
        process.exit(1);
    }
}

console.log('🔧 Configuration loaded:');
console.log(`  Environment: ${ENV}`);
console.log(`  Client ID: ${CLIENT_ID ? '✓ Set' : '✗ Missing'}`);
console.log(`  Client Secret: ${CLIENT_SECRET ? '✓ Set' : '✗ Missing'}`);
console.log(`  Authorize URL (intra): ${AUTHORIZE_URL}`);
console.log(`  API Authorize URL: ${API_AUTHORIZE_URL}`);
console.log(`  Token URL (api): ${TOKEN_URL}`);
console.log(`  UserInfo URL (api): ${USERINFO_URL}`);
console.log(`  Redirect URI: ${REDIRECT_URI}`);
console.log(`  Public Domain: ${PUBLIC_DOMAIN}`);
console.log(`  Session Secure: ${SESSION_SECURE}`);
console.log(`  Session Domain: ${SESSION_DOMAIN}`);

// Store PKCE verifiers
const pkceStore = new Map();

// Clean up old entries every minute
setInterval(() => {
    const now = Date.now();
    for (const [key, value] of pkceStore.entries()) {
        if (now - value.createdAt > 600000) {
            console.log(`Cleaning up old PKCE entry: ${key}`);
            pkceStore.delete(key);
        }
    }
}, 60000);

// Trust proxy - Important for Traefik
app.set('trust proxy', 1);

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Session configuration
app.use(session({
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
        secure: SESSION_SECURE,
        httpOnly: true,
        maxAge: 24 * 60 * 60 * 1000,
        domain: SESSION_DOMAIN,
        sameSite: 'lax',
        path: '/'
    },
    name: 'oauth_session',
    rolling: true
}));

// Set view engine
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// Serve static files
app.use('/public', express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Helper: Generate PKCE values
function generatePKCE() {
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256')
        .update(codeVerifier)
        .digest('base64url');
    return { codeVerifier, codeChallenge };
}

// Helper: Generate random state
function generateState() {
    return crypto.randomBytes(16).toString('hex');
}

// Authentication verification endpoint for Traefik/Play
// Authentication verification endpoint for Traefik/Play
app.get('/auth/verify', (req, res) => {
    const isAuthenticated = !!req.session?.access_token;
    const userData = req.session?.user_data;
    
    const acceptHeader = req.headers.accept || '';
    const isHtmlRequest = acceptHeader.includes('text/html');
    
    console.log('Auth verification check:', {
        isAuthenticated,
        userId: userData?.sub,
        sessionId: req.sessionID,
        isHtmlRequest: isHtmlRequest,
        hasSession: !!req.session
    });
    
    if (!isAuthenticated) {
        if (isHtmlRequest) {
            const originalUrl = req.headers['x-forwarded-uri'] || req.headers['x-original-uri'] || '/';
            const loginUrl = `https://${PUBLIC_DOMAIN}/auth/login-page?redirect=${encodeURIComponent(originalUrl)}`;
            console.log('Browser request - redirecting to:', loginUrl);
            return res.redirect(loginUrl);
        }
        return res.status(401).json({
            authenticated: false,
            message: 'Not authenticated'
        });
    }
    
    // Set headers for downstream services
    res.setHeader('X-User-ID', userData.sub || userData.user_id);
    res.setHeader('X-User-Email', userData.email);
    res.setHeader('X-User-Name', userData.name || `${userData.first_name} ${userData.last_name}`);
    res.setHeader('X-User-Photo', userData.photo_url || '');
    
    // IMPORTANT: Do NOT redirect when authenticated - just return 200
    // Let Traefik pass the request through to the play service
    return res.status(200).json({
        authenticated: true,
        user: {
            id: userData.sub || userData.user_id,
            email: userData.email,
            name: userData.name,
            photo_url: userData.photo_url
        }
    });
});

// Login endpoint - redirects to intra.1122.ae
app.get('/auth/login', (req, res) => {
    const redirectUrl = req.query.redirect || '/';
    
    req.session.redirect_after_auth = redirectUrl;
    
    const { codeVerifier, codeChallenge } = generatePKCE();
    const state = generateState();
    const sessionId = crypto.randomBytes(32).toString('hex');
    
    pkceStore.set(sessionId, {
        codeVerifier: codeVerifier,
        state: state,
        createdAt: Date.now(),
        redirectUrl: redirectUrl
    });
    
    const scopes = process.env.OAUTH_SCOPES || 'openid email profile read write';
    
    const oauthAuthorizeUrl = `${API_AUTHORIZE_URL}?` +
        `client_id=${CLIENT_ID}&` +
        `redirect_uri=${encodeURIComponent(REDIRECT_URI)}&` +
        `response_type=code&` +
        `scope=${encodeURIComponent(scopes)}&` +
        `code_challenge=${codeChallenge}&` +
        `code_challenge_method=S256&` +
        `state=${state}&` +
        `session_id=${sessionId}`;
    
    const intraLoginUrl = `${AUTHORIZE_URL}?redirect=${encodeURIComponent(oauthAuthorizeUrl)}`;
    
    console.log('Initiating OAuth flow via intra.1122.ae');
    console.log('Redirecting to:', intraLoginUrl);
    
    res.redirect(intraLoginUrl);
});

// Login page HTML
app.get('/auth/login-page', (req, res) => {
    const redirectUrl = req.query.redirect || '/';
    
    res.send(`
        <!DOCTYPE html>
        <html>
        <head>
            <title>Login Required | Virtual Campus</title>
            <style>
                * { margin: 0; padding: 0; box-sizing: border-box; }
                body {
                    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
                    min-height: 100vh;
                    background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
                    display: flex;
                    align-items: center;
                    justify-content: center;
                }
                .glass-container {
                    max-width: 450px;
                    width: 90%;
                }
                .glass-form {
                    background: rgba(255, 255, 255, 0.95);
                    border-radius: 24px;
                    padding: 50px 40px;
                    text-align: center;
                    box-shadow: 0 25px 45px rgba(0,0,0,0.2);
                }
                .logo {
                    width: 120px;
                    margin-bottom: 25px;
                }
                h2 {
                    font-size: 32px;
                    font-weight: 700;
                    margin-bottom: 15px;
                    color: #2d3748;
                }
                p {
                    color: #718096;
                    margin-bottom: 30px;
                }
                .btn-login {
                    display: inline-block;
                    width: 100%;
                    padding: 16px;
                    background: linear-gradient(135deg, #667eea, #764ba2);
                    color: white;
                    text-decoration: none;
                    border-radius: 50px;
                    font-weight: 600;
                    font-size: 18px;
                    transition: all 0.3s ease;
                }
                .btn-login:hover {
                    transform: translateY(-2px);
                    box-shadow: 0 8px 25px rgba(102,126,234,0.4);
                }
            </style>
        </head>
        <body>
            <div class="glass-container">
                <div class="glass-form">
                    <img src="/public/1122-logo.png" alt="1122" class="logo" onerror="this.style.display='none'">
                    <h2>🎓 Virtual Campus</h2>
                    <p>Please sign in to access the platform</p>
                    <a href="https://${PUBLIC_DOMAIN}/auth/login?redirect=${encodeURIComponent(redirectUrl)}" class="btn-login">
                        🔑 Login with 1122
                    </a>
                </div>
            </div>
        </body>
        </html>
    `);
});

// OAuth Callback endpoint
app.get('/oauth/callback', async (req, res) => {
    const { code, state, session_id, error, error_description } = req.query;
    
    console.log('\n📞 OAuth Callback Received');
    console.log('Code:', code ? 'Present' : 'Missing');
    console.log('State:', state);
    console.log('Session ID:', session_id);
    
    if (error) {
        console.error('OAuth error:', error, error_description);
        return res.redirect(`https://${PUBLIC_DOMAIN}/error?error=${encodeURIComponent(error_description || error)}`);
    }
    
    if (!code || !session_id) {
        return res.redirect(`https://${PUBLIC_DOMAIN}/error?error=Missing required parameters`);
    }
    
    const pkceData = pkceStore.get(session_id);
    if (!pkceData) {
        console.error('No PKCE data found');
        return res.redirect(`https://${PUBLIC_DOMAIN}/error?error=Session expired, please try again`);
    }
    
    if (pkceData.state !== state) {
        console.error('State mismatch!');
        return res.redirect(`https://${PUBLIC_DOMAIN}/error?error=Security error, please try again`);
    }
    
    try {
        console.log('🔄 Exchanging code for tokens with api.1122.ae...');
        
        const tokenResponse = await axios.post(TOKEN_URL, {
            grant_type: 'authorization_code',
            client_id: CLIENT_ID,
            client_secret: CLIENT_SECRET,
            code: code,
            code_verifier: pkceData.codeVerifier,
            redirect_uri: REDIRECT_URI
        });
        
        const { access_token } = tokenResponse.data;
        console.log('✅ Access token received');
        
        const userResponse = await axios.get(USERINFO_URL, {
            headers: { 'Authorization': `Bearer ${access_token}` }
        });
        
        const userData = userResponse.data;
        console.log('✅ User info received:', userData.email);
        
        // Regenerate session ID to prevent fixation
        req.session.regenerate((err) => {
            if (err) {
                console.error('Session regeneration error:', err);
                return res.redirect(`https://${PUBLIC_DOMAIN}/error?error=Session error`);
            }
            
            // Store user data in session
            req.session.access_token = access_token;
            req.session.user_data = userData;
            
            req.session.save((saveErr) => {
                if (saveErr) {
                    console.error('Session save error:', saveErr);
                    return res.redirect(`https://${PUBLIC_DOMAIN}/error?error=Failed to save session`);
                }
                
                console.log('✅ Session saved successfully');
                console.log('Session ID:', req.sessionID);
                console.log('User email:', userData.email);
                
                pkceStore.delete(session_id);
                
                const redirectTo = pkceData.redirectUrl || '/';
                const fullRedirectUrl = `https://${PUBLIC_DOMAIN}${redirectTo}`;
                console.log('✅ OAuth flow completed! Redirecting to:', fullRedirectUrl);
                res.redirect(fullRedirectUrl);
            });
        });
        
    } catch (error) {
        console.error('❌ Token exchange error:', error.response?.data || error.message);
        res.redirect(`https://${PUBLIC_DOMAIN}/error?error=${encodeURIComponent(error.response?.data?.message || 'Authentication failed')}`);
    }
});

// Direct OAuth flow (for development mode)
app.get('/auth/1122/connect', (req, res) => {
    const { codeVerifier, codeChallenge } = generatePKCE();
    const state = generateState();
    const sessionId = crypto.randomBytes(32).toString('hex');
    
    pkceStore.set(sessionId, {
        codeVerifier: codeVerifier,
        state: state,
        createdAt: Date.now()
    });
    
    const scopes = process.env.OAUTH_SCOPES || 'openid email profile read write';
    const authUrl = `${API_AUTHORIZE_URL}?` +
        `client_id=${CLIENT_ID}&` +
        `redirect_uri=${encodeURIComponent(REDIRECT_URI)}&` +
        `response_type=code&` +
        `scope=${encodeURIComponent(scopes)}&` +
        `code_challenge=${codeChallenge}&` +
        `code_challenge_method=S256&` +
        `state=${state}&` +
        `session_id=${sessionId}`;
    
    console.log('Direct OAuth flow initiated');
    res.redirect(authUrl);
});

// Home page
app.get('/', (req, res) => {
    const isAuthenticated = !!req.session?.access_token;
    const userData = req.session?.user_data;
    
    res.render('index', {
        env: ENV,
        isAuthenticated,
        user: userData,
        clientId: CLIENT_ID,
        apiUrl: TOKEN_URL
    });
});

// Debug session endpoint
app.get('/debug/session', (req, res) => {
    res.json({
        sessionId: req.sessionID,
        hasSession: !!req.session,
        authenticated: !!req.session?.access_token,
        user: req.session?.user_data ? {
            email: req.session.user_data.email,
            sub: req.session.user_data.sub
        } : null,
        sessionCookie: req.headers.cookie
    });
});

// API endpoints
app.get('/api/current-user', (req, res) => {
    if (!req.session?.access_token || !req.session?.user_data) {
        return res.status(401).json({ error: 'Not authenticated' });
    }
    res.json(req.session.user_data);
});

app.get('/api/userinfo', async (req, res) => {
    const token = req.session?.access_token;
    if (!token) {
        return res.status(401).json({ error: 'Not authenticated' });
    }
    
    try {
        const response = await axios.get(USERINFO_URL, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        res.json(response.data);
    } catch (error) {
        res.status(401).json({ error: 'Invalid or expired token' });
    }
});

// Health check
app.get('/health', (req, res) => {
    res.json({
        status: 'healthy',
        environment: ENV,
        timestamp: new Date().toISOString()
    });
});

// Debug endpoint
app.get('/debug/pkce', (req, res) => {
    const data = Array.from(pkceStore.entries()).map(([key, value]) => ({
        session_id: key,
        state: value.state,
        age_seconds: Math.floor((Date.now() - value.createdAt) / 1000),
        hasRedirect: !!value.redirectUrl
    }));
    res.json({ total: data.length, sessions: data });
});

// Logout
app.get('/logout', (req, res) => {
    req.session.destroy(() => {
        res.redirect(`https://${PUBLIC_DOMAIN}/`);
    });
});

// Error page
app.get('/error', (req, res) => {
    res.send(`
        <!DOCTYPE html>
        <html>
        <head>
            <title>Error | Virtual Campus</title>
            <style>
                body {
                    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    height: 100vh;
                    margin: 0;
                    background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
                }
                .error-container {
                    text-align: center;
                    background: white;
                    padding: 40px;
                    border-radius: 12px;
                    box-shadow: 0 10px 40px rgba(0,0,0,0.1);
                }
                h1 { color: #dc3545; margin-bottom: 20px; }
                p { color: #666; margin-bottom: 30px; }
                a {
                    background: #667eea;
                    color: white;
                    padding: 12px 24px;
                    text-decoration: none;
                    border-radius: 6px;
                    display: inline-block;
                }
                a:hover { background: #5a67d8; }
            </style>
        </head>
        <body>
            <div class="error-container">
                <h1>❌ Error</h1>
                <p>${req.query.error || 'An unknown error occurred'}</p>
                <a href="https://${PUBLIC_DOMAIN}/">Return to Home</a>
            </div>
        </body>
        </html>
    `);
});

// Start server
app.listen(PORT, () => {
    console.log(`\n🚀 OAuth Gateway running on port ${PORT}`);
    console.log(`🌍 Environment: ${ENV.toUpperCase()}`);
    console.log(`🔐 Intra Login URL: ${AUTHORIZE_URL}`);
    console.log(`🔗 API Authorize URL: ${API_AUTHORIZE_URL}`);
    console.log(`🔗 Token URL: ${TOKEN_URL}`);
    console.log(`👤 UserInfo URL: ${USERINFO_URL}`);
    console.log(`🌐 Public Domain: https://${PUBLIC_DOMAIN}`);
    console.log(`❤️  Health check: http://localhost:${PORT}/health`);
    console.log(`🔍 Session debug: http://localhost:${PORT}/debug/session`);
});
