const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function stripSecureFromCookie(cookie) {
  return cookie.replace(/;\s*Secure(?=\s*;|\s*$)/gi, '');
}

function targetForRequest(request, runtime) {
  const host = (request.headers.get('host') || new URL(request.url).host).split(':')[0].toLowerCase();
  if (host.startsWith('p-') && host.endsWith('.acde.local')) return runtime.builder;
  if (host !== 'acde.local' && host.endsWith('.acde.local')) return runtime.publisherProxy;
  return runtime.builder;
}

export async function proxyRequest(request, runtime) {
  const incomingUrl = new URL(request.url);
  const targetPort = targetForRequest(request, runtime);
  const targetUrl = `http://127.0.0.1:${targetPort}${incomingUrl.pathname}${incomingUrl.search}`;
  const method = request.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';

  const headers = new Headers();
  request.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || lower === 'host' || lower === 'accept-encoding') return;
    headers.append(key, value);
  });
  headers.set('accept-encoding', 'identity');
  const originalHost = request.headers.get('host') || incomingUrl.host;
  const originalHostname = originalHost.split(':')[0];
  const isTestHost = incomingUrl.hostname === '127.0.0.1' && !originalHostname.toLowerCase().startsWith('p-');
  const publicHost = targetPort === runtime.builder && isTestHost ? 'acde.local' : originalHostname;
  const browserHost = isTestHost ? incomingUrl.host : (incomingUrl.port ? `${originalHostname}:${incomingUrl.port}` : originalHostname);
  headers.set('host', publicHost);
  headers.set('x-forwarded-host', publicHost);
  headers.set('x-forwarded-proto', incomingUrl.protocol.replace(':', '') || 'http');
  headers.set('x-forwarded-for', '127.0.0.1');
  if (targetPort === runtime.builder) {
    headers.set('origin', `http://${publicHost}`);
    headers.set('sec-fetch-site', 'same-origin');
    headers.set('x-forwarded-port', publicHost.includes(':') ? publicHost.split(':').pop() : '80');
    if (method === 'GET') {
      headers.set('sec-fetch-mode', 'navigate');
      headers.set('sec-fetch-dest', 'document');
    }
    const referer = headers.get('referer');
    if (referer && isTestHost) headers.set('referer', referer.replace(incomingUrl.origin, 'http://acde.local'));
  }

  let upstream;
  try {
    upstream = await fetch(targetUrl, {
      method,
      headers,
      body: hasBody ? request.body : undefined,
      duplex: 'half',
      redirect: 'manual',
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return Response.json({ error: 'Webstudio service is unavailable', detail }, { status: 502 });
  }

  const responseHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (
      HOP_BY_HOP_HEADERS.has(lower) ||
      lower === 'set-cookie' ||
      lower === 'content-encoding' ||
      lower === 'content-length'
    ) return;
    if (lower === 'location') {
      try {
        const location = new URL(value);
        if (location.hostname === '127.0.0.1') {
          location.protocol = incomingUrl.protocol;
          location.host = browserHost;
        } else if (location.hostname === 'acde.local' && originalHostname.toLowerCase().startsWith('p-')) {
          location.protocol = incomingUrl.protocol;
          location.host = incomingUrl.port ? `acde.local:${incomingUrl.port}` : 'acde.local';
        } else if (location.hostname === 'acde.local' || location.hostname.endsWith('.acde.local')) {
          location.protocol = incomingUrl.protocol;
          location.host = browserHost;
        } else {
          responseHeaders.set('location', value);
          return;
        }
        for (const [key, param] of location.searchParams) {
          const rewritten = param.replace(/http:\/\/(?:127\.0\.0\.1|acde\.local|[^/]+\.acde\.local):\d+/g, `${incomingUrl.protocol}//${browserHost}`);
          if (rewritten !== param) location.searchParams.set(key, rewritten);
        }
        responseHeaders.set('location', location.toString());
        return;
      } catch {}
      responseHeaders.set('location', value);
      return;
    }
    if (lower === 'content-security-policy') {
      const rewritten = value.replace(/http:\/\/(?:127\.0\.0\.1|acde\.local|[^/]+\.acde\.local):\d+/g, `${incomingUrl.protocol}//${browserHost}`);
      responseHeaders.set('content-security-policy', rewritten);
      return;
    }
    responseHeaders.append(key, value);
  });

  const cookies = typeof upstream.headers.getSetCookie === 'function' ? upstream.headers.getSetCookie() : [];
  for (const cookie of cookies) {
    responseHeaders.append('set-cookie', incomingUrl.protocol === 'http:' ? stripSecureFromCookie(cookie) : cookie);
  }

  let responseBody = method === 'HEAD' ? null : upstream.body;
  if (targetPort === runtime.builder && method !== 'HEAD' && (upstream.headers.get('content-type') || '').includes('text/html')) {
    const html = await upstream.text();
    const polyfill = '<script>if(!crypto.randomUUID){crypto.randomUUID=function(){const b=new Uint8Array(16);crypto.getRandomValues(b);b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;const h=Array.from(b,x=>x.toString(16).padStart(2,"0")).join("");return h.slice(0,8)+"-"+h.slice(8,12)+"-"+h.slice(12,16)+"-"+h.slice(16,20)+"-"+h.slice(20)}}</script>';
    responseBody = html.includes('<head>') ? html.replace('<head>', `<head>${polyfill}`) : polyfill + html;
  }

  return new Response(responseBody, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}
