const dayLength = 86_400_000;
const presenceWindow = 90_000;
const utcDay = time => new Date(time).toISOString().slice(0, 10);
const encoder = new TextEncoder();
const privateHeaders = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
};

async function visitorKey(secret, purpose, ip, userAgent) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(JSON.stringify([purpose, ip, userAgent])));
  return Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function authenticated(request, password) {
  if (!password) return false;
  const actual = request.headers.get('Authorization') ?? '';
  const expected = `Basic ${btoa(`owner:${password}`)}`;
  const [submitted, required] = await Promise.all([actual, expected].map(value =>
    crypto.subtle.digest('SHA-256', encoder.encode(value))));
  const submittedBytes = new Uint8Array(submitted);
  return new Uint8Array(required).reduce((difference, byte, index) => difference | (byte ^ submittedBytes[index]), 0) === 0;
}

async function collect(request, env, event, now) {
  const origin = request.headers.get('Origin');
  if (request.method !== 'POST' || origin !== env.GAME_ORIGIN) return new Response(null, { status: 403 });
  const headers = { 'Access-Control-Allow-Origin': origin, 'Cache-Control': 'no-store', 'Vary': 'Origin' };
  if (!env.VISITOR_SECRET || !env.DASHBOARD_PASSWORD) return new Response(null, { status: 503, headers });
  const ip = request.headers.get('CF-Connecting-IP');
  if (!ip || request.headers.get('Sec-GPC') === '1' || request.headers.get('DNT') === '1') {
    return new Response(null, { status: 204, headers });
  }
  const userAgent = request.headers.get('User-Agent') ?? '';
  if (event === 'visit') {
    const day = utcDay(now);
    const visitor = await visitorKey(env.VISITOR_SECRET, day, ip, userAgent);
    await env.DB.prepare('INSERT OR IGNORE INTO daily_visitors (day, visitor) VALUES (?, ?)').bind(day, visitor).run();
  } else {
    const visitor = await visitorKey(env.VISITOR_SECRET, 'active', ip, userAgent);
    await env.DB.prepare(`INSERT INTO presence (visitor, seen_at) VALUES (?, ?)
      ON CONFLICT (visitor) DO UPDATE SET seen_at = MAX(seen_at, excluded.seen_at)`).bind(visitor, now).run();
  }
  return new Response(null, { status: 204, headers });
}

async function dashboard(request, env, now) {
  if (request.method !== 'GET') return new Response(null, { status: 405, headers: privateHeaders });
  if (!await authenticated(request, env.DASHBOARD_PASSWORD)) {
    return new Response('Dashboard credentials required.', {
      status: 401, headers: { ...privateHeaders, 'WWW-Authenticate': 'Basic realm="Game analytics", charset="UTF-8"' },
    });
  }
  const [history, live] = await env.DB.batch([
    env.DB.prepare('SELECT day, visitors FROM daily_totals WHERE day >= ? ORDER BY day DESC').bind(utcDay(now - 29 * dayLength)),
    env.DB.prepare('SELECT COUNT(*) AS players FROM presence WHERE seen_at > ?').bind(now - presenceWindow),
  ]);
  const days = new Map(history.results.map(row => [row.day, Number(row.visitors)]));
  const today = days.get(utcDay(now)) ?? 0;
  const rows = Array.from({ length: 30 }, (_, offset) => {
    const day = utcDay(now - offset * dayLength);
    return `<tr><th scope="row">${day}</th><td>${days.get(day) ?? 0}</td></tr>`;
  }).join('');
  return new Response(`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Grand Theft Access analytics</title>
<style>
body { max-width: 46rem; margin: 3rem auto; padding: 0 1rem; color: #242135; background: #faf7fc; font: 1rem/1.5 system-ui, sans-serif; }
dl { display: flex; flex-wrap: wrap; gap: 1rem; } dl > div { background: white; padding: 1rem; border: 1px solid #d6cbdf; border-radius: .5rem; }
dd { margin: 0; font-size: 2rem; font-weight: 700; } table { width: 100%; max-width: 24rem; border-collapse: collapse; }
th, td { padding: .5rem; border-bottom: 1px solid #d6cbdf; text-align: left; }
</style>
<main><h1>Grand Theft Access</h1>
<dl><div><dt>Unique visitors today (UTC)</dt><dd>${today}</dd></div>
<div><dt>Players active now</dt><dd>${Number(live.results[0].players)}</dd></div></dl>
<p>Daily visitors are estimated by connection and browser. Active players reported a visible game in the last 90 seconds.</p>
<p>Updated <time datetime="${new Date(now).toISOString()}">${new Date(now).toISOString().slice(11, 19)} UTC</time> · <a href="/dashboard">Refresh counts</a></p>
<h2>Daily visitors</h2><table><thead><tr><th scope="col">Date (UTC)</th><th scope="col">Visitors</th></tr></thead><tbody>${rows}</tbody></table>
</main></html>`, { headers: { ...privateHeaders, 'Content-Type': 'text/html; charset=utf-8' } });
}

export async function handleRequest(request, env, now = Date.now()) {
  switch (new URL(request.url).pathname) {
    case '/visit': return collect(request, env, 'visit', now);
    case '/playing': return collect(request, env, 'playing', now);
    case '/dashboard': return dashboard(request, env, now);
    default: return new Response(null, { status: 404, headers: privateHeaders });
  }
}

export function purgeExpired(env, now) {
  return env.DB.batch([
    env.DB.prepare('DELETE FROM daily_visitors WHERE day < ?').bind(utcDay(now)),
    env.DB.prepare('DELETE FROM daily_totals WHERE day < ?').bind(utcDay(now - 29 * dayLength)),
    env.DB.prepare('DELETE FROM presence WHERE seen_at <= ?').bind(now - presenceWindow),
  ]);
}

export default {
  fetch(request, env) { return handleRequest(request, env); },
  scheduled(event, env, context) { context.waitUntil(purgeExpired(env, event.scheduledTime)); },
};
