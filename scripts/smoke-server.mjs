// Wipes the smoke projects folder, then runs the normal dev launcher (used by playwright.smoke.config.ts).
import fs from 'node:fs';

if (process.env.TDD_PROJECTS_DIR?.includes('smoke-projects')) {
  fs.rmSync(process.env.TDD_PROJECTS_DIR, { recursive: true, force: true });
}
await import('./dev.mjs');
