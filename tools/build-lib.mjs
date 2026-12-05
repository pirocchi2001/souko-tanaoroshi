// 外部ライブラリを lib/ に同梱する（CDNを使わない＝CDN経由の改ざん対策・会社PCでCDNが遮断されても動く）
//   cd tools && npm ci && node build-lib.mjs
// 版は package.json / package-lock.json で固定。更新したら sw.js の VERSION も上げる
import { build } from 'esbuild';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const out = (f) => new URL('../lib/' + f, import.meta.url);

await build({
  entryPoints: [new URL('./firebase-entry.js', import.meta.url).pathname],
  bundle: true, format: 'esm', minify: true, target: 'es2020', legalComments: 'eof',
  outfile: out('firebase.js').pathname,
});
copyFileSync(new URL('./node_modules/jspdf/dist/jspdf.umd.min.js', import.meta.url), out('jspdf.umd.min.js'));
copyFileSync(new URL('./node_modules/@e965/xlsx/dist/xlsx.full.min.js', import.meta.url), out('xlsx.full.min.js'));

// 同梱物のハッシュ一覧（差し替え・改ざんの確認用）
const files = ['firebase.js', 'jspdf.umd.min.js', 'xlsx.full.min.js'];
const lines = files.map((f) => createHash('sha256').update(readFileSync(out(f))).digest('hex') + '  ' + f);
writeFileSync(out('SHA256SUMS'), lines.join('\n') + '\n');
console.log(lines.join('\n'));
