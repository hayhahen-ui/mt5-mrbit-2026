import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const stagingMode = 'forex90-staging';

function offlinePreview(): Plugin {
  return {
    name: 'forex90-offline-preview',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        // Meta policies protect only resources appearing AFTER the tag.
        const head = '<head>';
        const body = '<div id="root">';
        if (!html.includes(head) || !html.includes(body) ||
            /<(?:link|script|img|iframe|style|base)\b/i.test(html.split(head)[0])) {
          throw new Error('Offline preview: unexpected document structure.');
        }
        const policy = [
          "default-src 'none'", "connect-src 'none'", "form-action 'none'",
          "base-uri 'none'", "frame-src 'none'", "object-src 'none'",
          "worker-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data:", "font-src 'self'",
        ].join('; ');
        return html
          .replace(/<link\b[^>]*https:\/\/fonts\.(?:googleapis|gstatic)\.com[^>]*>/gi, '')
          .replace(head, head + '\n    <meta http-equiv="Content-Security-Policy" content="' + policy + '">')
          .replace(body, '<div role="status" style="position:fixed;bottom:0;left:50%;transform:translateX(-50%);z-index:2147483647;background:#fbbf24;color:#111827;padding:4px 12px;font:bold 12px sans-serif;pointer-events:none;text-align:center">STAGING · NGOẠI TUYẾN · KHÔNG NHẬP KHÓA · KHÔNG DÙNG GIAO DỊCH</div>\n    ' + body);
      },
    },
  };
}

export default defineConfig(({ mode, command }) => {
  // This branch is offline-only even when the host supplies no branch metadata.
  if (command !== 'build' || mode !== stagingMode) {
    throw new Error('Offline-only branch: run npm run build -- --mode forex90-staging.');
  }
  // Reject every VITE_* value, including custom names and .env.* files.
  // Never log variable names or values in a provider build log.
  if (Object.values(loadEnv(mode, process.cwd(), 'VITE_')).some(Boolean)) {
    throw new Error('Offline preview requires an empty VITE_* environment.');
  }
  return {
    plugins: [react(), offlinePreview()],
    server: { port: 3000, open: true },
  };
});
