/* पंगत हब · Cloudflare Worker (IP Softworks)
   - ॲपच्या फाईल्स (static assets) देते
   - /api/* : ऑनलाईन लायसन्स सर्व्हर (Durable Object मध्ये माहिती)
   Secrets (Cloudflare Dashboard → Settings → Variables and Secrets):
     PRIVATE_JWK = खाजगी सही की (JSON), ADMIN_KEY = लायसन्स जनरेटरसाठी गुप्त की */
import { DurableObject } from 'cloudflare:workers';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,X-Admin-Key',
};
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS } });
const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const todayIST = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '');
const validId = i => /^IPS-[A-Z0-9]{4,10}$/.test(i || '');
function safeEq(a, b) {
  a = String(a || ''); b = String(b || '');
  if (!a || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export class LicenceStore extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.env = env; this.keyP = null; }
  async sign(payload) {
    this.keyP = this.keyP || crypto.subtle.importKey('jwk', JSON.parse(this.env.PRIVATE_JWK), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const data = new TextEncoder().encode(JSON.stringify(payload));
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, await this.keyP, data);
    return { p: b64u(data), s: b64u(sig) };
  }
  async fetch(req) {
    const st = this.ctx.storage;
    const path = new URL(req.url).pathname.replace(/^\/api/, '').replace(/\/$/, '');
    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
    const i = String(body.i || '').toUpperCase();

    // ---- ॲपकडून तपासणी ----
    if (path === '/check' && req.method === 'POST') {
      const d = String(body.d || '').slice(0, 40);
      if (!validId(i) || !d) return json({ error: 'bad request' }, 400);
      if (!this.env.PRIVATE_JWK) return json({ error: 'server not configured' }, 503);
      const rec = await st.get('lic:' + i);
      let s = 'unknown';
      if (rec) {
        if (rec.blocked) s = 'blocked';
        else if (rec.d && rec.d !== d) s = 'other_device';
        else {
          s = 'active';
          if (!rec.d) rec.d = d;                       // पहिल्या फोनला लायसन्स बांधा
          rec.seen = todayIST(); rec.v = String(body.v || '').slice(0, 10);
          await st.put('lic:' + i, rec);
        }
      }
      return json(await this.sign({ i, d, e: rec ? rec.e : '', n: rec ? rec.n : '', l: rec ? rec.l : 0, s, t: todayIST() }));
    }

    // ---- IP Softworks admin (लायसन्स जनरेटरमधून) ----
    if (path.startsWith('/admin/')) {
      if (!this.env.ADMIN_KEY || !safeEq(req.headers.get('X-Admin-Key'), this.env.ADMIN_KEY)) return json({ error: 'चुकीची Admin Key' }, 401);
      if (path === '/admin/list') {
        const all = await st.list({ prefix: 'lic:' });
        return json({ items: [...all].map(([k, v]) => ({ i: k.slice(4), ...v })) });
      }
      if (!validId(i)) return json({ error: 'लायसन्स ID चुकीचा' }, 400);
      const rec = (await st.get('lic:' + i)) || {};
      if (path === '/admin/issue') {
        if (!/^\d{8}$/.test(String(body.e || ''))) return json({ error: 'मुदत चुकीची' }, 400);
        Object.assign(rec, { e: String(body.e), n: String(body.n || '').slice(0, 120), l: body.l ? 1 : 0, blocked: false, issued: todayIST() });
      } else if (path === '/admin/block') rec.blocked = !!body.blocked;
      else if (path === '/admin/reset-device') delete rec.d;
      else return json({ error: 'not found' }, 404);
      await st.put('lic:' + i, rec);
      return json({ ok: true, rec });
    }
    return json({ ok: true, app: 'pangat-hub-licence' });
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
      return env.LICDB.get(env.LICDB.idFromName('licences')).fetch(req);
    }
    return env.ASSETS.fetch(req);
  },
};
