import { describe, expect, it } from 'vitest';

// Which module may read which, as drawn in docs/ARCHITECTURE.md. Every module may also use
// `study` (the shared record and its rules) and `shared` (boxes, buttons and menus).
// Before adding a name here, ask whether the thing both modules need belongs in `study`.
const MAY_READ: Record<string, string[]> = {
  study: [],
  shared: [],
  prep: ['pid'],
  pid: [],
  worksheets: ['pid'],
  checklists: [],
  reports: ['worksheets', 'checklists', 'pid'],
  room: ['checklists', 'pid'],
  quality: ['worksheets', 'checklists'],
  connect: ['worksheets'],
};

const sources = import.meta.glob<string>('../**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true });

type Import = { file: string; module: string; target: string; typeOnly: boolean };

function crossings(): Import[] {
  const found: Import[] = [];
  for (const [path, source] of Object.entries(sources)) {
    if (path.includes('.test.')) continue;
    // Vite writes files beside this one as './name', and the rest as '../module/name'.
    const module = path.startsWith('./') ? 'app' : path.split('/')[1]!;
    for (const [whole, from] of source.matchAll(/(?:^import\s[^;]*?|^export\s[^;]*?from\s*|\bimport\()\s*'(\.[^']+)'/gm)) {
      const parts = ['src', module, ...path.split('/').slice(path.startsWith('./') ? 1 : 2, -1)];
      for (const step of from!.split('/')) step === '..' ? parts.pop() : step !== '.' && parts.push(step);
      const target = parts[1]!;
      if (target !== module) found.push({ file: path, module, target, typeOnly: /^(import|export) type\s/.test(whole) });
    }
  }
  return found;
}

describe('the modules stay apart', () => {
  const all = crossings();

  it('finds the imports it is meant to check', () => {
    expect(all.length).toBeGreaterThan(200);
    expect(all.some((i) => i.module === 'reports' && i.target === 'pid')).toBe(true);
  });

  it('each module reads only the modules the sketch lets it read', () => {
    const wrong = all.filter(({ file, module, target, typeOnly }) => {
      if (module === 'app') return false; // the shell puts the modules together
      if (target === 'study') return false;
      if (target === 'shared') return module === 'study';
      // api.ts is the one door to the Rust side, so it names the shapes that pass through it.
      if (file === '../study/api.ts') return !typeOnly;
      return !MAY_READ[module]?.includes(target);
    });
    expect(wrong.map((i) => `${i.file} must not import from ${i.target}`)).toEqual([]);
  });

  it('no module uses another module’s screens', () => {
    const screens = Object.keys(sources).filter((path) => path.endsWith('.tsx')).map((path) => path.split('/').pop()!.slice(0, -4));
    const wrong: string[] = [];
    for (const [path, source] of Object.entries(sources)) {
      const module = path.split('/')[1]!;
      if (path.startsWith('./') || path.includes('.test.')) continue;
      for (const [, target, name] of source.matchAll(/'(?:\.\.\/)+(\w+)\/(?:\w+\/)*([\w-]+)'/g)) {
        if (target !== module && target !== 'shared' && screens.includes(name!)) wrong.push(`${path} uses ${target}/${name}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
