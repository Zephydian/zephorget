import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

await build({ entryPoints: { app: 'src/ui/main.tsx' }, bundle: true, minify: true, format: 'esm', target: 'es2023', jsx: 'automatic', outdir: 'dist/ui', define: { 'process.env.NODE_ENV': '"production"' }, legalComments: 'linked' });
await build({ entryPoints: ['src/ui/app.css'], bundle: true, minify: true, outdir: 'dist/ui', external: ['/fonts/*'] });
for (const file of ['index.html', 'icon.svg']) cpSync(`src/ui/${file}`, `dist/ui/${file}`);
mkdirSync('dist/ui/fonts', { recursive: true });
for (const [font, weights] of [['chakra-petch', [600]], ['ibm-plex-sans', [400, 500]]]) {
  for (const w of weights) cpSync(`node_modules/@fontsource/${font}/files/${font}-latin-${w}-normal.woff2`, `dist/ui/fonts/${font}-latin-${w}-normal.woff2`);
}
// The dashboard carries these inside it, and their licenses ask for the full text to come along.
const PARTS = { React: 'react', 'React DOM': 'react-dom', Scheduler: 'scheduler', 'Chakra Petch': '@fontsource/chakra-petch', 'IBM Plex Sans': '@fontsource/ibm-plex-sans' };
writeFileSync('dist/ui/LICENSES.txt', Object.entries(PARTS).map(([name, folder]) => `${name}\n${'='.repeat(name.length)}\n\n${readFileSync(`node_modules/${folder}/LICENSE`, 'utf8').trim()}\n`).join('\n\n'));
