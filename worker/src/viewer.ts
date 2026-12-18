/** Escapes a string for use inside an HTML text node; the run page is world-readable. */
const escape = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/**
 * Static shell. The log is never in the HTML: the page pulls the archive first (so a finished
 * run still reads), then subscribes from that byte offset for whatever arrives next.
 */
export function viewer(key: string, search: string): Response {
  const path = `/logs/${key.replace(/^logs\//, '')}`;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${escape(key.split('/')[1] ?? 'log')} · ${escape(key)}</title>
<style>
  :root { color-scheme: dark }
  body { margin: 0; background: #101014; color: #d7d7dc; font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace }
  header { position: sticky; top: 0; display: flex; gap: 12px; align-items: baseline; padding: 10px 14px;
           background: #16161b; border-bottom: 1px solid #26262e }
  h1 { margin: 0; font-size: 13px; font-weight: 600 }
  .meta { color: #71717a; font-size: 12px }
  a { margin-left: auto; color: #9aa4ff; font-size: 12px; text-decoration: none }
  pre { margin: 0; padding: 14px; white-space: pre-wrap; word-break: break-all }
</style>
</head>
<body>
<header>
  <h1>${escape(key.split('/')[1] ?? 'log')}</h1>
  <span class="meta">${escape(key.split('/').pop() ?? '')}</span>
  <span class="meta" id="state">loading…</span>
  <a href="/a${path}${escape(search)}" download>download archive</a>
</header>
<pre id="out"></pre>
<script type="module">
  const out = document.getElementById('out');
  const state = document.getElementById('state');
  const key = ${JSON.stringify(path)};
  const query = ${JSON.stringify(search)};

  const stick = () => {
    if (out.scrollHeight - out.clientHeight - out.scrollTop < 48) out.scrollTop = out.scrollHeight;
  };

  try {
    const response = await fetch('/a' + key + query);
    if (response.ok) {
      const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
      out.textContent = await new Response(stream).text();
    }
  } catch {}

  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const from = new TextEncoder().encode(out.textContent ?? '').length;
  const socket = new WebSocket(protocol + '//' + location.host + '/watch' + key + query + '&from=' + from);
  socket.onopen = () => { state.textContent = 'live'; };
  socket.onclose = () => { state.textContent = 'closed'; };
  socket.onmessage = (event) => { out.textContent += event.data; stick(); };
  stick();
</script>
</body>
</html>`;

  return new Response(html, {
    headers: { 'cache-control': 'private, max-age=60', 'content-type': 'text/html; charset=utf-8' },
  });
}
