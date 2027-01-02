import { useMemo, useState } from 'react';
import { BufferedInput } from '../shared/BufferedInput';
import type { Entry, Index } from '../study/model';
import {
  deletedNodeIds,
  drawingCoverage,
  drawingFromForm,
  drawingLabel,
  drawingsByNode,
  type Drawing,
  type DrawingEdit,
} from './pid-drawings';
import { Button } from '../shared/ui';

export type PidDrawingsTabProps = {
  id?: string;
  labelledBy?: string;
  drawings: Drawing[];
  /** Nodes with a drawing by any way of saying so, and the words in their P&ID boxes. */
  covered: ReadonlySet<string>;
  boxText: (node: Entry) => string;
  index: Pick<Index, 'nodes'>;
  onEdit: (edit: DrawingEdit) => void;
  onSelectNode?: (nodeId: string) => void;
};

type FormState = { number: string; title: string; revision: string; date: string };
const EMPTY_FORM: FormState = { number: '', title: '', revision: '', date: '' };

const COLS: readonly (readonly [keyof FormState, string, string, string, string, string?])[] = [
  ['number', 'Number', 'md', 'e.g. PID-101', 'Drawing number'],
  ['title', 'Title', 'grow', 'e.g. Feed Surge Drum', 'Title'],
  ['revision', 'Rev', 'sm', 'Rev C', 'Revision'],
  ['date', 'Date', 'sm', '', 'Date', 'date'],
];

const nodeName = (n: Entry, fallback = '(unnamed node)') => n.text.trim() || fallback;

export function PidDrawingsTab({ id, labelledBy, drawings, covered, boxText, index, onEdit, onSelectNode }: PidDrawingsTabProps) {
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const nodes = index.nodes;
  const byNode = useMemo(() => drawingsByNode(drawings), [drawings]);
  const coverage = useMemo(() => drawingCoverage(index, drawings, covered), [index, drawings, covered]);
  const missingCount = coverage.missing.length;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const drawing = drawingFromForm(form);
    if (!drawing) return;
    onEdit({ change: 'addDrawing', drawing });
    setForm(EMPTY_FORM);
  };

  return (
    <div id={id} role="tabpanel" aria-labelledby={labelledBy} className="pid-drawings">
      <div className="pid-drawings-inner">
        <header className="pid-drawings-head">
          <div>
            <h2>Drawing register</h2>
            <p>Track controlled drawings, revisions, and study node coverage.</p>
          </div>
          <div className="pid-drawings-stats" aria-label="Drawing register summary">
            <div className="pid-drawings-stat">
              <strong>{coverage.drawings}</strong>
              <span>Drawings</span>
            </div>
            <div className="pid-drawings-stat is-success">
              <strong>{coverage.covered}</strong>
              <span>Nodes covered</span>
            </div>
            <div className={`pid-drawings-stat${missingCount > 0 && nodes.length > 0 ? ' is-warn' : ''}`}>
              <strong>{missingCount}</strong>
              <span>Nodes without P&amp;ID</span>
            </div>
          </div>
        </header>

        <section className="pid-drawings-card" aria-label="Add drawing">
          <div className="pid-drawings-card-head">
            <h3>Add drawing or document</h3>
            <small>Uploaded PDFs are listed by themselves. Add others here.</small>
          </div>
          <form className="pid-drawings-form" onSubmit={submit}>
            {COLS.map(([key, , size, placeholder, label, type = 'text']) => (
              <div key={key} className={`pid-drawings-field ${size}`}>
                <label htmlFor={`pid-drw-${key}`}>{label}</label>
                <input
                  id={`pid-drw-${key}`}
                  type={type}
                  placeholder={placeholder || undefined}
                  value={form[key]}
                  onChange={(e) => setForm((prev) => ({ ...prev, [key]: e.target.value }))}
                />
              </div>
            ))}
            <Button type="submit" kind="primary" disabled={!form.number.trim()}>
              Add drawing
            </Button>
          </form>
        </section>

        {!drawings.length ? (
          <div className="pid-drawings-empty">No drawings registered yet.</div>
        ) : (
          <section className="pid-drawings-card" aria-label="Drawing register">
            <div className="pid-drawings-card-head">
              <h3>Drawing register</h3>
            </div>
            <div className="pid-drawings-table-scroll">
              <table className="pid-drawings-table">
                <thead>
                  <tr>
                    {COLS.map(([key, heading]) => (
                      <th key={key} scope="col">{heading}</th>
                    ))}
                    <th scope="col">Assigned nodes</th>
                    <th scope="col" className="narrow">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {drawings.map((d) => {
                    const stale = deletedNodeIds(index, d);
                    return (
                      <tr key={d.id}>
                        {COLS.map(([key, , , , label, type = 'text']) => (
                          <td key={key}>
                            <BufferedInput
                              type={type}
                              aria-label={`${label} ${d.number}`}
                              resetKey={`${d.id}-${key}`}
                              value={d[key]}
                              // The number goes to the pages and the nodes' boxes, so it waits until it is whole.
                              debounceMs={key === 'number' ? 0 : undefined}
                              onCommit={(val) => onEdit({ change: 'updateDrawing', id: d.id, patch: { [key]: val } })}
                            />
                          </td>
                        ))}
                        <td>
                          {!nodes.length ? (
                            <span className="pid-drawings-muted">No study nodes yet</span>
                          ) : (
                            <div className="pid-drawings-node-checks">
                              {nodes.map((n) => {
                                const linked = d.nodeIds.includes(n.id);
                                return (
                                  <label key={n.id} className={`pid-drawings-node-check${linked ? ' is-linked' : ''}`}>
                                    <input
                                      type="checkbox"
                                      checked={linked}
                                      onChange={(e) =>
                                        onEdit({ change: 'setDrawingNode', drawingId: d.id, nodeId: n.id, linked: e.target.checked })
                                      }
                                    />
                                    <span>{nodeName(n, '(unnamed)')}</span>
                                  </label>
                                );
                              })}
                            </div>
                          )}
                          {stale.length > 0 && (
                            <div className="pid-drawings-stale">
                              <span>{stale.length} deleted {stale.length === 1 ? 'node' : 'nodes'}</span>
                              <Button
                                kind="subtle"
                                onClick={() => onEdit({ change: 'pruneNodes', liveNodeIds: nodes.map((n) => n.id), drawingId: d.id })}
                              >
                                Clean up
                              </Button>
                            </div>
                          )}
                        </td>
                        <td className="narrow">
                          <Button
                            kind="danger"
                            aria-label={`Remove ${d.number || 'item'}`}
                            onClick={() => onEdit({ change: 'removeDrawing', id: d.id })}
                          >
                            Remove
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {nodes.length > 0 && (
          <section className="pid-drawings-card" aria-label="Coverage by node">
            <div className="pid-drawings-card-head">
              <h3>Coverage by node</h3>
              <small>Amber nodes have no P&amp;ID yet.</small>
            </div>
            <div className="pid-drawings-coverage-grid">
              {nodes.map((n) => {
                const assigned = byNode.get(n.id) ?? [];
                const name = nodeName(n);
                const words = assigned.length ? assigned.map(drawingLabel).join(', ') : boxText(n).trim();
                return (
                  <div key={n.id} className={`pid-drawings-coverage-item${!covered.has(n.id) ? ' is-missing' : ''}`}>
                    {onSelectNode ? (
                      <button type="button" className="pid-drawings-node-link" onClick={() => onSelectNode(n.id)}>
                        {name}
                      </button>
                    ) : (
                      <strong>{name}</strong>
                    )}
                    <span>{words || (covered.has(n.id) ? 'Marked on a drawing' : 'No drawings assigned')}</span>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
