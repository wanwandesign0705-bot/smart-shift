// セキュリティのヘッダー（作業10）
// ビルドのときに dist/_headers を作る。Cloudflare Pages はこのファイルを読んで、ページを返すときにヘッダーを付ける。
// 手元の確認用サーバー（vite preview）も同じファイルを読んで同じヘッダーを付けるので、テストはすべて守りが効いた状態で動く。
//
// 主な守り：
//   Content-Security-Policy … ページが読み込んでよい場所を絞る。万一、画面に悪いスクリプトが紛れ込んでも、
//     外部のスクリプトを読み込んだり、Supabase 以外へデータを送ったりできない。
//     ※ 画面のボタンは onclick="..." で書いているため、script-src に 'unsafe-inline' が必要（v2.3 からの書き方）。
//       そのぶん、画面に出す文字はすべて esc() で文字にしてから出している。
//   X-Frame-Options / frame-ancestors … 他のサイトの中に、このアプリを埋め込ませない（クリックのだまし取りを防ぐ）
//   Strict-Transport-Security … いつも暗号化（https）で開かせる
//   X-Robots-Tag … 運営者画面と決済のあとのページを、検索エンジンに載せない
import fs from 'node:fs';
import path from 'node:path';

export function buildHeaders(supabaseUrl) {
  const sb = /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(supabaseUrl || '') ? ' ' + supabaseUrl : '';
  const csp = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    'font-src https://fonts.gstatic.com',
    "img-src 'self' data: blob:",
    "connect-src 'self'" + sb,
    'frame-src https://challenges.cloudflare.com',
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    'upgrade-insecure-requests',
  ].join('; ');
  return `# このファイルはビルドのときに scripts/security-headers.js が作ります（手で直さない）
/*
  Content-Security-Policy: ${csp}
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()
  Strict-Transport-Security: max-age=31536000
  Cross-Origin-Opener-Policy: same-origin
/ops
  X-Robots-Tag: noindex, nofollow
/billing/*
  X-Robots-Tag: noindex
`;
}

// _headers を読んで { パターン: { 名前: 値 } } にする（Cloudflare Pages と同じ書き方の、使う分だけ）
export function parseHeaders(text) {
  const rules = []; let cur = null;
  for (const line of text.split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) { cur = { pattern: line.trim(), headers: {} }; rules.push(cur); continue; }
    const i = line.indexOf(':');
    if (cur && i > 0) cur.headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return rules;
}
const matches = (pattern, p) => pattern.endsWith('/*') ? p.startsWith(pattern.slice(0, -1)) || p === pattern.slice(0, -2) : p === pattern;

export function securityHeaders() {
  let outDir = 'dist', env = {};
  return {
    name: 'smart-shift-security-headers',
    configResolved(c) { outDir = c.build.outDir; env = c.env; },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: '_headers', source: buildHeaders(env.VITE_SUPABASE_URL) });
    },
    configurePreviewServer(server) {
      const file = path.resolve(server.config.root, outDir, '_headers');
      if (!fs.existsSync(file)) return;
      const rules = parseHeaders(fs.readFileSync(file, 'utf8'));
      server.middlewares.use((req, res, next) => {
        const p = (req.url || '/').split('?')[0];
        for (const r of rules) if (matches(r.pattern, p)) for (const [k, v] of Object.entries(r.headers)) {
          if (k === 'Strict-Transport-Security') continue;     // 手元の http では付けない
          res.setHeader(k, v.replace(/; upgrade-insecure-requests$/, ''));
        }
        next();
      });
    },
  };
}
