/** Try the extension by hand, in a window of its own with a made-up site and person: node test/extension/try.ts */
import { startWorld } from './world.ts';

const w = await startWorld({ headless: false, trick: true, zip: true, captcha: process.argv.includes('--captcha') });
const door = () => ({ PATH: process.env.PATH, LIVE_DIR: w.data, LIVE_RECIPE: JSON.stringify(w.site.recipe), ZEPHORGET_BROWSER: `${w.data}/browser-${w.dashboard.port}.json` });
console.log(`A browser opened with a made-up person and site. Nothing in it reaches the internet.
1. In Zephorget, open Settings and press "Get a code" next to "Browser extension".
2. Open ${w.extension('connect.html')} (or click the extension's icon, then Connect), agree, and paste the code.
3. Connect any MCP client to this server, and use its browser_* tools on "peoplespotter":
${JSON.stringify({ command: process.execPath, args: ['--disable-warning=ExperimentalWarning', `${process.cwd()}/test/live/mcp.ts`], env: door() }, null, 2)}
Close the browser window to stop.`);
w.context.on('close', () => void w.close().finally(() => process.exit()));
