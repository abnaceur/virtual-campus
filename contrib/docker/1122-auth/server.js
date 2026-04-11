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
const ENV = process.env.NODE_ENV || process.env.ENV || 'development'; // 'development' or 'production'

// OAuth Client Configuration - ALL from environment variables
const CLIENT_ID = process.env.OAUTH_CLIENT_ID || process.env.OPENID_CLIENT_ID;
const CLIENT_SECRET = process.env.OAUTH_CLIENT_SECRET || process.env.OPENID_CLIENT_SECRET;
const REDIRECT_URI = process.env.OAUTH_REDIRECT_URI || 'https://play.1122.ae/oauth/callback';
const API_BASE_URL = process.env.OAUTH_ISSUER || process.env.API_BASE_URL || 'https://api.1122.ae/v1';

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
console.log(`  API Base URL: ${API_BASE_URL}`);
console.log(`  Redirect URI: ${REDIRECT_URI}`);
console.log(`  Session Secure: ${SESSION_SECURE}`);

// Store PKCE verifiers - MUST persist the original code_verifier
const pkceStore = new Map();

// Clean up old entries every minute
setInterval(() => {
    const now = Date.now();
    for (const [key, value] of pkceStore.entries()) {
        if (now - value.createdAt > 600000) { // 10 minutes
            console.log(`Cleaning up old PKCE entry: ${key}`);
            pkceStore.delete(key);
        }
    }
}, 60000);

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(session({
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false, // Changed to false for production
    cookie: { 
        secure: SESSION_SECURE,
        httpOnly: true,
        maxAge: 24 * 60 * 60 * 1000, // 24 hours
        domain: SESSION_DOMAIN,
        sameSite: 'lax'
    }
}));

// Set view engine
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// Serve static files (for production background image)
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
app.get('/auth/verify', (req, res) => {
    const isAuthenticated = !!req.session.access_token;
    const userData = req.session.user_data;
    
    console.log('Auth verification check:', { 
        isAuthenticated, 
        userId: userData?.sub,
        sessionId: req.sessionID 
    });
    
    if (!isAuthenticated) {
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

// Login endpoint for guard
app.get('/auth/login', (req, res) => {
    const redirectUrl = req.query.redirect || '/';
    
    // Store the original redirect URL
    req.session.redirect_after_auth = redirectUrl;
    
    // Initiate OAuth flow
    const { codeVerifier, codeChallenge } = generatePKCE();
    const state = generateState();
    const sessionId = crypto.randomBytes(32).toString('hex');
    
    pkceStore.set(sessionId, {
        codeVerifier: codeVerifier,
        state: state,
        createdAt: Date.now(),
        redirectUrl: redirectUrl
    });
    
    const scopes = process.env.OAUTH_SCOPES || 'openid email profile';
    const authUrl = `${API_BASE_URL}/oauth/authorize?` +
        `client_id=${CLIENT_ID}&` +
        `redirect_uri=${encodeURIComponent(REDIRECT_URI)}&` +
        `response_type=code&` +
        `scope=${encodeURIComponent(scopes)}&` +
        `code_challenge=${codeChallenge}&` +
        `code_challenge_method=S256&` +
        `state=${state}&` +
        `session_id=${sessionId}`;
    
    console.log('Initiating OAuth flow for guard:', { sessionId, redirectUrl });
    res.redirect(authUrl);
});

// Home page
app.get('/', (req, res) => {
    const isAuthenticated = !!req.session.access_token;
    const userData = req.session.user_data;

    res.render('index', {
        env: ENV,
        isAuthenticated,
        user: userData,
        clientId: CLIENT_ID,
        apiUrl: API_BASE_URL
    });
});

// Initiate OAuth flow - Connect to 1122 button
app.get('/auth/1122/connect', (req, res) => {
    const { codeVerifier, codeChallenge } = generatePKCE();
    const state = generateState();
    const sessionId = crypto.randomBytes(32).toString('hex');

    // CRITICAL: Store the ORIGINAL code verifier
    pkceStore.set(sessionId, {
        codeVerifier: codeVerifier,
        state: state,
        createdAt: Date.now()
    });

    console.log('\n🔐 Initiating OAuth Flow');
    console.log('=========================================');
    console.log('Session ID:', sessionId);
    console.log('Code Challenge (sending):', codeChallenge);
    console.log('State:', state);
    console.log('=========================================');

    // Build authorization URL
    const scopes = process.env.OAUTH_SCOPES || 'read write email';
    const authUrl = `${API_BASE_URL}/oauth/authorize?` +
        `client_id=${CLIENT_ID}&` +
        `redirect_uri=${encodeURIComponent(REDIRECT_URI)}&` +
        `response_type=code&` +
        `scope=${encodeURIComponent(scopes)}&` +
        `code_challenge=${codeChallenge}&` +
        `code_challenge_method=S256&` +
        `state=${state}&` +
        `session_id=${sessionId}`;

    console.log('Auth URL:', authUrl);
    res.redirect(authUrl);
});

// OAuth Callback endpoint
app.get('/oauth/callback', async (req, res) => {
    const { code, state, session_id, error, error_description } = req.query;

    console.log('\n📞 OAuth Callback Received');
    console.log('=========================================');
    console.log('Code:', code ? 'Present' : 'Missing');
    console.log('State:', state);
    console.log('Session ID:', session_id);
    console.log('=========================================');

    if (error) {
        console.error('OAuth error:', error, error_description);
        return res.render('error', {
            env: ENV,
            error: error_description || error,
            title: 'OAuth Authorization Error'
        });
    }

    if (!code || !session_id) {
        return res.render('error', {
            env: ENV,
            error: 'Missing required parameters',
            title: 'OAuth Error'
        });
    }

    // Retrieve the ORIGINAL code verifier from storage
    const pkceData = pkceStore.get(session_id);

    if (!pkceData) {
        console.error('No PKCE data found. Available IDs:', Array.from(pkceStore.keys()));
        return res.render('error', {
            env: ENV,
            error: 'Invalid or expired session. Please try again.',
            title: 'PKCE Error'
        });
    }

    // Validate state
    if (pkceData.state !== state) {
        console.error('State mismatch! Expected:', pkceData.state, 'Got:', state);
        return res.render('error', {
            env: ENV,
            error: 'Invalid state parameter',
            title: 'Security Error'
        });
    }

    try {
        console.log('\n🔄 Exchanging code for tokens...');

        const tokenResponse = await axios.post(`${API_BASE_URL}/oauth/token`, {
            grant_type: 'authorization_code',
            client_id: CLIENT_ID,
            client_secret: CLIENT_SECRET,
            code: code,
            code_verifier: pkceData.codeVerifier,
            redirect_uri: REDIRECT_URI
        });

        const { access_token, refresh_token } = tokenResponse.data;
        console.log('✅ Access token received');

        // Get user info
        const userResponse = await axios.get(`${API_BASE_URL}/oauth/userinfo`, {
            headers: { 'Authorization': `Bearer ${access_token}` }
        });

        const userData = userResponse.data;
        console.log('✅ User info received:', userData.email);

        // Store in session
        req.session.access_token = access_token;
        req.session.refresh_token = refresh_token;
        req.session.user_data = userData;

        // Clean up
        pkceStore.delete(session_id);

        // Check if this was from the guard or direct
        const redirectTo = pkceData.redirectUrl || req.session.redirect_after_auth || '/';
        
        console.log('✅ OAuth flow completed! Redirecting to:', redirectTo);
        res.redirect(redirectTo);

    } catch (error) {
        console.error('❌ Token exchange error:', error.response?.data || error.message);
        res.render('error', {
            env: ENV,
            error: error.response?.data?.message || 'Failed to exchange code',
            title: 'Token Exchange Error'
        });
    }
});

// Get current user info API endpoint
app.get('/api/current-user', (req, res) => {
    if (!req.session.access_token || !req.session.user_data) {
        return res.status(401).json({ error: 'Not authenticated' });
    }
    res.json(req.session.user_data);
});

// Get user info API endpoint (legacy)
app.get('/api/userinfo', async (req, res) => {
    const token = req.session.access_token;
    if (!token) {
        return res.status(401).json({ error: 'Not authenticated' });
    }

    try {
        const response = await axios.get(`${API_BASE_URL}/oauth/userinfo`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        res.json(response.data);
    } catch (error) {
        res.status(401).json({ error: 'Invalid or expired token' });
    }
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
    const redirectTo = req.query.redirect || '/';
    req.session.destroy(() => {
        res.redirect(redirectTo);
    });
});

// Health check
app.get('/health', (req, res) => {
    res.json({ 
        status: 'healthy', 
        environment: ENV,
        timestamp: new Date().toISOString()
    });
});

// Error page route
app.get('/error', (req, res) => {
    res.render('error', {
        env: ENV,
        error: req.query.error || 'An unknown error occurred',
        title: req.query.title || 'Error'
    });
});

// Start server
app.listen(PORT, () => {
    console.log(`\n🚀 OAuth Test App running on port ${PORT}`);
    console.log(`🌍 Environment: ${ENV.toUpperCase()}`);
    console.log(`🔗 Auth endpoint: http://localhost:${PORT}/auth/verify`);
    console.log(`📊 Debug endpoint: http://localhost:${PORT}/debug/pkce`);
    console.log(`❤️  Health check: http://localhost:${PORT}/health`);
    
    if (ENV === 'production') {
        console.log(`🎨 Production mode active - using glassmorphism styling`);
        console.log(`🖼️  Background image: /public/bg.png`);
    } else {
        console.log(`🛠️  Development mode active - using gradient background`);
    }
});