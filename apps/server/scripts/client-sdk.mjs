// Connects with the official MCP TypeScript client SDK v2 (what real clients build on): its own discovery,
// registration, PKCE and protocol negotiation. The browser step (consent) is automated with fetch (dev identity).
import { Client, StreamableHTTPClientTransport, UnauthorizedError } from '@modelcontextprotocol/client';

const BASE = process.env.BASE ?? 'http://localhost:8787';
const REDIRECT = 'http://127.0.0.1:33419/callback';
const store = {};
let callbackParams = null;

const provider = {
  get redirectUrl() { return REDIRECT; },
  get clientMetadata() {
    return { client_name: 'sdk-v2 check', redirect_uris: [REDIRECT], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' };
  },
  clientInformation: () => store.client,
  saveClientInformation: (c) => { store.client = c; },
  tokens: () => store.tokens,
  saveTokens: (t) => { store.tokens = t; },
  saveCodeVerifier: (v) => { store.verifier = v; },
  codeVerifier: () => store.verifier,
  async redirectToAuthorization(url) {
    console.log('authorize URL params:', [...url.searchParams.keys()].join(','), '| scope =', url.searchParams.get('scope'));
    const page = await fetch(url, { redirect: 'manual' });
    const html = await page.text();
    const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1];
    const cookie = (page.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
    const res = await fetch(url.origin + url.pathname, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
      body: new URLSearchParams({ handle, decision: 'approve' }),
    });
    callbackParams = new URL(res.headers.get('Location')).searchParams;
  },
};

const connect = async () => {
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { authProvider: provider });
  const client = new Client({ name: 'sdk-v2 check', version: '0' });
  await client.connect(transport);
  return { client, transport };
};

let session;
try {
  session = await connect();
} catch (e) {
  if (!(e instanceof UnauthorizedError) && !callbackParams) throw e;
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { authProvider: provider });
  await transport.finishAuth(callbackParams); // code + iss (RFC 9207)
  session = await connect();
}
const { client } = session;
console.log('client registered as:', store.client?.client_id ?? '(none)');
console.log('negotiated protocol:', client.getNegotiatedProtocolVersion?.() ?? session.transport.protocolVersion ?? '(unknown)');
const tools = await client.listTools();
console.log('tools:', tools.tools.map((t) => t.name).join(','));
const who = await client.callTool({ name: 'whoami', arguments: {} });
console.log('whoami:', who.content?.[0]?.text);
await client.close?.();
const pass = (who.content?.[0]?.text ?? '').includes('"via":"oauth"');
console.log(pass ? '\nSDK v2 CLIENT OK' : '\nSDK v2 CLIENT FAILED');
process.exit(pass ? 0 : 1);
