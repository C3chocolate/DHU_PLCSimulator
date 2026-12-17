import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

function liveProjDirPlugin(): Plugin {
  const projDir = path.resolve(process.cwd(), 'proj');

  return {
    name: 'live-proj-dir-api',
    configureServer(server) {
      server.middlewares.use('/api/proj/list', (_req, res) => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        try {
          if (!fs.existsSync(projDir)) {
            res.end(JSON.stringify({ ok: true, projects: [] }));
            return;
          }
          const files = fs
            .readdirSync(projDir)
            .filter((f) => f.toLowerCase().endsWith('.json'));

          const projects = [];
          for (const fileName of files) {
            const full = path.join(projDir, fileName);
            try {
              const stat = fs.statSync(full);
              if (!stat.isFile()) continue;
              const raw = fs.readFileSync(full, 'utf8');
              const parsed = JSON.parse(raw);
              if (parsed && Array.isArray(parsed.blocks) && Array.isArray(parsed.tags)) {
                const netCount = parsed.blocks.reduce(
                  (sum: number, b: { networks?: unknown[] }) =>
                    sum + (Array.isArray(b.networks) ? b.networks.length : 0),
                  0
                );
                projects.push({
                  id: `proj:${fileName}`,
                  label: parsed.name || fileName.replace(/\.json$/i, ''),
                  desc: `proj/${fileName} · ${parsed.tags.length} 变量 · ${netCount} 程序段`,
                  source: 'proj',
                  fileName,
                  project: parsed,
                });
              }
            } catch {
              // Skip unreadable or malformed JSON files
            }
          }
          projects.sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
          res.end(JSON.stringify({ ok: true, projects }));
        } catch (err) {
          res.statusCode = 500;
          res.end(JSON.stringify({ ok: false, error: String(err), projects: [] }));
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), liveProjDirPlugin(), viteSingleFile()],
  base: './',
});
