// Builds index.html from site.tpl.html and the shared dashboard styles.
// Usage: node site-src/build.mjs [relay-url]   (the relay url is the Cloudflare workers.dev address)
import fs from 'fs'; import path from 'path'; import url from 'url';
const D = path.dirname(url.fileURLToPath(import.meta.url)), R = path.resolve(D, '..');
const relay = process.argv[2] || (fs.existsSync(path.join(D, 'relay.txt')) ? fs.readFileSync(path.join(D, 'relay.txt'), 'utf8').trim() : '');
let s = fs.readFileSync(path.join(D, 'site.tpl.html'), 'utf8');
for (const [k, f] of [['/*BASE*/', 'base.css'], ['/*LN*/', 'ln.css'], ['/*EXTRA*/', 'extra.css']]) s = s.replace(k, fs.readFileSync(path.join(D, f), 'utf8'));
s = s.replace('__RELAY__', relay.replace(/[<>"&]/g, ''));
fs.writeFileSync(path.join(R, process.argv[3] || 'index.html'), s);
console.log('built', process.argv[3] || 'index.html', s.length, 'bytes, relay:', relay || '(not set)');
