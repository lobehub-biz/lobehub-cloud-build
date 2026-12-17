import { JOBS } from './env';

const escape = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/**
 * Text only, no external resource: the log is appended with textContent so a `<` in a build error
 * can never be parsed as markup. Scrolling follows the tail until the reader scrolls up.
 */
export const viewerPage = (options: { job: string; run: string; socketPath: string; archivePath: string }) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${escape(options.job)} · ${escape(options.run)}</title>
<style>
  :root { color-scheme: dark }
  body { margin: 0; background: #101014; color: #d7d7dc; font: 13px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace }
  header { position: sticky; top: 0; display: flex; gap: 16px; align-items: baseline; padding: 10px 16px; background: #17171d; border-bottom: 1px solid #2a2a33 }
  h1 { margin: 0; font: 600 13px/1.4 ui-sans-serif, system-ui, sans-serif; color: #f2f2f5 }
  .meta { color: #8a8a96; font-size: 12px }
  a { color: #8ab4ff; text-decoration: none }
  pre { margin: 0; padding: 16px; white-space: pre-wrap; overflow-wrap: anywhere }
  .stalled { color: #f0b46a }
</style>
</head>
<body>
<header>
  <h1>${escape(options.job)}</h1>
  <span class="meta">${escape(options.run)}</span>
  <span class="meta" id="state">connecting…</span>
  <a href="${escape(options.archivePath)}" download>download archive</a>
</header>
<pre id="out"></pre>
<script>
  const out = document.getElementById('out');
  const state = document.getElementById('state');
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(protocol + '//' + location.host + ${JSON.stringify(options.socketPath)});

  socket.onopen = () => { state.textContent = 'live'; };
  socket.onclose = () => { state.textContent = 'stream closed'; };
  socket.onmessage = (event) => {
    const following = out.scrollHeight - out.clientHeight - out.scrollTop < 48;
    out.textContent += event.data;
    if (following) out.scrollTop = out.scrollHeight;
  };
</script>
</body>
</html>`;

export const isJob = (value: string): value is string => (JOBS as readonly string[]).includes(value);
