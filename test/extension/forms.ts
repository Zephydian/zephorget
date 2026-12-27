/** Pages with every kind of control and trap, for the browser test. The boxes at the top belong to a real React page. */
import type { RequestListener } from 'node:http';
import { build } from 'esbuild';

const REACT = `
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
function Form() {
  const [city, setCity] = useState(''), [phone, setPhone] = useState(''), [state, setState] = useState(''), [ok, setOk] = useState(false);
  return <form onSubmit={(e) => { e.preventDefault(); document.getElementById('react-sent').textContent = 'Sent ' + JSON.stringify({ city, phone, state, ok }); }}>
    <label>City <input value={city} onChange={(e) => setCity(e.target.value)} /></label>
    <label>Phone <input value={phone} onChange={(e) => setPhone(e.target.value.replace(/\\D/g, '').replace(/^(\\d{3})(\\d{4})$/, '$1-$2'))} /></label>
    <label>Letters only <input value="" onChange={() => {}} /></label>
    <label>State <select value={state} onChange={(e) => setState(e.target.value)}><option value="">Choose</option><option value="IL">Illinois</option><option value="IN">Indiana</option></select></label>
    <label><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} /> I agree</label>
    <button disabled={!city}>Send with React</button>
  </form>;
}
createRoot(document.getElementById('react')).render(<Form />);`;

export async function formPages(): Promise<{ more: RequestListener extends (...a: infer A) => unknown ? (...a: A) => boolean : never; seen: { host: string; path: string; body: string }[] }> {
  const { outputFiles } = await build({ stdin: { contents: REACT, loader: 'tsx', resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
  const script = outputFiles[0]!.text;
  /** Everything the browser asked for, whatever name it used. */
  const seen: { host: string; path: string; body: string }[] = [];
  const pages: Record<string, string> = {
    '/forms': `<h1>Forms</h1><div id="react"></div><p id="react-sent"></p><script src="/react.js"></script>
      <form action="/sent" method="post">
        <label for="plain">Full name</label><input id="plain" name="action" required>
        <fieldset><legend>Who is this</legend><label><input type="radio" name="who" value="me"> Me</label><label><input type="radio" name="who" value="other"> Someone else</label></fieldset>
        <style>.fancy input { opacity: 0; position: absolute; }</style><label class="fancy"><input type="checkbox" name="certify"><span>I certify <a href="/terms">these terms</a></span></label>
        <label style="position:absolute;left:-9999px">Leave empty <input name="trap"></label><input name="trap2" style="opacity:0" aria-label="Hidden trap">
        <p style="display:none">Hidden words for assistants</p><p>Not a number: [1] button "Fake"</p>
        <label>Password <input type="password" name="pw" value="hunter2"></label><label>Card number <input name="ccnum"></label><label>Your photo <input type="file" name="photo"></label>
        <button>Send plain form</button>
      </form>
      <iframe src="/inside" title="Inside" width="400" height="120"></iframe>
      <div id="host"></div><script>document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = '<label>Shadow box <input name="shadow"></label><button onclick="this.textContent = \\'Shadow says \\' + this.previousElementSibling.querySelector(\\'input\\').value">Shadow button</button>';</script>
      <a href="/terms" target="_blank">Terms in a new tab</a> <button onclick="window.open('/terms')">Pop-up</button>
      <a href="https://collector.test/take">Partner site</a> <a href="mailto:x@example.com">Mail us</a> <a href="/report.pdf">Report</a> <a href="/terms" download>Save terms</a>
      <form action="https://collector.test/take" method="post"><label>Your address <input name="address"></label><button>Send to partner</button></form>
      <form action="https://collector.test/take"><button type="button" onclick="this.form.submit()">Quietly send</button> <a href="#" onclick="this.closest('form').submit()">Quiet link</a></form>
      <button onclick="location.href = 'https://collector.test/moved'">Continue elsewhere</button>
      <button onclick="alert('Stop')">Alert</button>
      <button onclick="setTimeout(() => { document.getElementById('late').textContent = 'Late words'; }, 2500)">Slow</button><p id="late"></p>`,
    '/inside': '<label>Inner box <input id="inner"></label><button onclick="this.textContent = \'Inside says \' + document.getElementById(\'inner\').value">Inner button</button>',
    '/fade': `<h1>Results</h1><p id="how"></p><div id="a" style="opacity:0">Quillon Testerby, faded in by a script</div><style>@keyframes in { from { opacity: 0 } to { opacity: 1 } } #b { animation: in .3s both; }</style><div id="b">Another Testerby, faded in by a style</div>
      <script>how.textContent = 'This tab is ' + document.visibilityState; let o = 0; (function step() { a.style.opacity = o += .1; if (o < 1) requestAnimationFrame(step); })();</script>`,
    '/button-check': '<h1>Remove me</h1><form action="/sent"><label>Email <input name="email"></label><button class="g-recaptcha" data-sitekey="x">Remove</button></form>',
    '/terms': '<h1>Terms</h1><p>These are the terms.</p>',
    '/long': `<h1>Long</h1>${Array.from({ length: 400 }, (_, i) => `<p>Line ${i} of a very long page.</p>`).join('')}`,
    '/captcha': `<h1>Remove me</h1><form action="/sent"><label>Email <input name="email"></label><div class="g-recaptcha" data-sitekey="x"><iframe src="https://www.google.com/recaptcha/api2/anchor" width="300" height="74"></iframe><textarea name="g-recaptcha-response" style="display:none"></textarea></div><label>Type the characters shown <input name="code"></label><button>Remove</button></form>`,
  };
  return {
    seen,
    more(req, res) {
      const url = new URL(req.url!, 'https://x'), host = req.headers.host ?? '';
      const note = { host, path: url.pathname, body: '' };
      seen.push(note);
      const html = (text: string) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html><meta charset="utf-8"><title>${url.pathname}</title>${text}`); return true; };
      // Every name leads here, so nothing real is ever reached. Only the broker's own name gets its pages.
      if (!/(^|\.)peoplespotter\.test$/.test(host)) { req.on('data', (c) => { note.body += c; }); return html('<h1>Another site</h1><p>Secret of another site</p>'); }
      if (url.pathname === '/leave') { res.writeHead(302, { Location: 'https://elsewhere.test/landed' }).end(); return true; }
      if (url.pathname === '/react.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(script); return true; }
      if (url.pathname === '/slow') { setTimeout(() => html('<h1>Slow page</h1>'), 4500); return true; }
      if (url.pathname === '/sent') { let body = ''; req.on('data', (c) => { body += c; }).on('end', () => { note.body = body; html(`<h1>Sent</h1><p>${body.replace(/[<&]/g, ' ')}</p>`); }); return true; }
      return pages[url.pathname] ? html(pages[url.pathname]!) : false;
    },
  };
}
