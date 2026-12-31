import { describe, expect, it } from 'vitest';

const tsxSources = import.meta.glob<string>('../**/*.tsx', {
  query: '?raw',
  import: 'default',
  eager: true,
});

describe('no HTML5 draggable attributes (Audit-3 Task 8 / H1)', () => {
  it('no file in ui/src/**/*.tsx uses HTML5 draggable (Tauri WebView2 intercepts HTML5 drag on Windows)', () => {
    const entries = Object.entries(tsxSources);
    expect(entries.length).toBeGreaterThan(20);
    const offenders = entries
      .filter(([, source]) => /\bdraggable\b/.test(source))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });
});
