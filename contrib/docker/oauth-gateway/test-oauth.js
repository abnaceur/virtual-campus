console.error("This legacy interactive OAuth script is retired because it exposed credentials and used a non-compliant token request. Run `npm test` for the authorization-code + PKCE flow harness.");
process.exitCode = 1;
