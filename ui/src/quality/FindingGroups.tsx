import { useState } from 'react';
import { CATEGORY_LABELS, GROUP_OPEN_LIMIT, SEVERITY_LABELS, type Finding, type FindingGroup, type JumpTarget } from './quality';
import { DEVIATION_STATUS_LABELS, DEVIATION_STATUS_OPTIONS, deviationStatusOf, type DeviationStatus } from '../study/deviation-status';
import type { Entries } from '../study/model';

export const StatusSel = (p: { id?: string; label: string; v: DeviationStatus; set: (s: DeviationStatus) => void }) => (
  <select id={p.id} aria-label={p.label} value={p.v} onChange={(e) => p.set(e.target.value as DeviationStatus)}>
    {DEVIATION_STATUS_OPTIONS.map((o) => (
      <option key={o || 'open'} value={o}>
        {DEVIATION_STATUS_LABELS[o]}
      </option>
    ))}
  </select>
);

type Shown = {
  entries: Entries;
  onJump: (target: JumpTarget) => void;
  onSetDeviationStatus: (deviationId: string, status: DeviationStatus) => void;
};

function FindingCard({ f, entries, onJump, onSetDeviationStatus }: Shown & { f: Finding }) {
  const dId = f.rule === 'empty-deviation' ? f.target.deviationId : undefined;
  const dev = dId ? entries.get(dId) : undefined;
  return (
    <li className={`quality-finding sev-${f.severity}`}>
      <button type="button" className="quality-finding-main" onClick={() => onJump(f.target)}>
        <div className="quality-finding-top">
          <span className={`quality-badge sev-${f.severity}`}>{SEVERITY_LABELS[f.severity]}</span>
          <span className="quality-badge cat">{CATEGORY_LABELS[f.category]}</span>
          <span className="quality-finding-location">{f.location}</span>
          <span className="quality-finding-jump">{f.target.view === 'registers' ? 'Open in Recommendations' : f.target.view === 'lopa' ? 'Open LOPA →' : 'Open HAZOP →'}</span>
        </div>
        <span className="quality-finding-title">{f.title}</span>
        <span className="quality-finding-detail">{f.detail}</span>
      </button>
      {dId && (
        <div className="quality-finding-actions">
          <label htmlFor={`status-${f.id}`}>Status</label>
          <StatusSel
            id={`status-${f.id}`}
            label={`Status for ${f.location}`}
            v={dev ? deviationStatusOf(dev) : ''}
            set={(s) => onSetDeviationStatus(dId, s)}
          />
        </div>
      )}
    </li>
  );
}

/** The findings under their check, then their node. A long group starts closed, so the list stays readable. */
export function FindingGroups({ groups, ...shown }: Shown & { groups: FindingGroup[] }) {
  // Only what the person opened or closed; the rest follows the size of the group.
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const isOpen = (key: string, count: number) => chosen[key] ?? count <= GROUP_OPEN_LIMIT;
  const toggle = (key: string, open: boolean) => setChosen((p) => ({ ...p, [key]: !open }));
  return (
    <ul className="quality-groups">
      {groups.map((g) => {
        const open = isOpen(g.key, g.count);
        return (
          <li key={g.key} className={`quality-group sev-${g.severity}`}>
            <button type="button" className="quality-group-head" aria-expanded={open} onClick={() => toggle(g.key, open)}>
              <span className="quality-group-mark" aria-hidden="true">{open ? '▾' : '▸'}</span>
              <span className={`quality-badge sev-${g.severity}`}>{SEVERITY_LABELS[g.severity]}</span>
              <span className="quality-group-title">{g.label}</span>
              <span className="quality-group-count">{g.count}</span>
            </button>
            {open &&
              g.nodes.map((n) => {
                const key = `${g.key}/${n.key}`;
                const nodeOpen = isOpen(key, g.count);
                return (
                  <section key={n.key} className="quality-group-node" aria-label={n.name}>
                    <button type="button" className="quality-group-head" aria-expanded={nodeOpen} onClick={() => toggle(key, nodeOpen)}>
                      <span className="quality-group-mark" aria-hidden="true">{nodeOpen ? '▾' : '▸'}</span>
                      <span>{n.name}</span>
                      <span className="quality-group-count">{n.findings.length}</span>
                    </button>
                    {nodeOpen && (
                      <ul className="quality-findings">
                        {n.findings.map((f) => (
                          <FindingCard key={f.id} f={f} {...shown} />
                        ))}
                      </ul>
                    )}
                  </section>
                );
              })}
          </li>
        );
      })}
    </ul>
  );
}
