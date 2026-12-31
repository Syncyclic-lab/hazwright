import { useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import {
  ATTACHMENT_CATEGORIES,
  ATTACHMENT_CATEGORY_LABELS,
  addAttachment,
  formatAttachmentsForReport,
  newReportAttachment,
  parseAttachmentFile,
  removeAttachment,
  reorderAttachment,
  toggleAttachmentInReport,
  updateAttachment,
  type AttachmentCategory,
  type AttachmentFormat,
  type AttachmentsData,
  type ReportAttachment,
} from './revalidation';
import { Button, Dialog, Message } from '../shared/ui';
import './report.scss';

type AppendixDraft = {
  id?: string;
  title: string;
  category: AttachmentCategory;
  format: AttachmentFormat;
  filename: string;
  description: string;
  content: string;
  includeInReport: boolean;
};

export type ReportAppendicesNotice = { kind: 'info' | 'error'; text: string };

export type ReportAppendicesManagerProps = {
  data: AttachmentsData;
  onSave: (next: AttachmentsData) => void;
  variant?: 'full' | 'compact';
  embedded?: boolean;
  headerNote?: ReactNode;
  onNotice?: (notice: ReportAppendicesNotice) => void;
};

const QUICK_STARTERS: [AttachmentCategory, string][] = [
  ['chemical-inventory', '+ Chemical Inventory'],
  ['pid-list', '+ P&ID List'],
  ['incident-history', '+ Incident History'],
  ['process-description', '+ Process Description'],
];

const PLACEHOLDER_BY_FORMAT: Record<AttachmentFormat, string> = {
  csv: 'Chemical,CAS #,Max Inventory (lb),Hazard Class\nAmmonia,7664-41-7,15000,Toxic',
  tsv: 'Drawing #\tTitle\tRevision\nDWG-100-PID-01\tFeed Surge Drum V-101\tRev 3',
  markdown: '## Process Overview\nDescribe normal operating envelope, feed composition, and safety design basis…',
  text: 'Enter plain-text appendix content…',
  table: 'Column 1,Column 2\nItem A,Value A',
  metadata: 'Document number, revision, owner, and filing reference…',
};

export function ReportAppendicesManager({
  data,
  onSave,
  variant = 'full',
  embedded = false,
  headerNote,
  onNotice,
}: ReportAppendicesManagerProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<AppendixDraft | null>(null);
  const [localNotice, setLocalNotice] = useState<ReportAppendicesNotice | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const formatted = useMemo(() => formatAttachmentsForReport(data), [data]);
  const includedCount = useMemo(
    () => data.attachments.filter((a) => a.includeInReport).length,
    [data.attachments],
  );

  const notify = (notice: ReportAppendicesNotice) => {
    if (onNotice) onNotice(notice);
    else setLocalNotice(notice);
  };

  const openNewDraft = (category: AttachmentCategory = 'custom') => {
    setDraft({
      title: category === 'custom' ? '' : ATTACHMENT_CATEGORY_LABELS[category],
      category,
      format: category === 'process-description' ? 'markdown' : 'csv',
      filename: '',
      description: '',
      content: '',
      includeInReport: true,
    });
  };

  const openEditDraft = (item: ReportAttachment) => {
    setDraft({
      id: item.id,
      title: item.title,
      category: item.category,
      format: item.format,
      filename: item.filename,
      description: item.description,
      content: item.content,
      includeInReport: item.includeInReport,
    });
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    void (async () => {
      try {
        const attachment = parseAttachmentFile(await file.text(), file.name, {
          sizeBytes: file.size,
          mimeType: file.type,
        });
        onSave(addAttachment(data, attachment));
        setExpandedId(attachment.id);
        notify({ kind: 'info', text: `Attached "${attachment.title}" (${attachment.format.toUpperCase()}).` });
      } catch (err) {
        notify({
          kind: 'error',
          text: err instanceof Error ? err.message : `Failed to read ${file.name}.`,
        });
      }
    })();
  };

  const copyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(formatted.markdown);
      notify({ kind: 'info', text: 'Copied Report Appendices Markdown to clipboard.' });
    } catch {
      notify({ kind: 'error', text: 'Could not copy Report Appendices Markdown to clipboard.' });
    }
  };

  const saveDraft = () => {
    if (!draft || !draft.title.trim()) return;
    const { id, ...fields } = draft;
    if (id) {
      onSave(updateAttachment(data, id, fields));
      notify({ kind: 'info', text: `Updated appendix "${draft.title}".` });
    } else {
      const created = newReportAttachment(fields);
      onSave(addAttachment(data, created));
      setExpandedId(created.id);
      notify({ kind: 'info', text: `Added appendix "${created.title}".` });
    }
    setDraft(null);
  };

  const compact = variant === 'compact';

  const toolbar = (
    <div className="appx-toolbar">
      <Button onClick={() => fileRef.current?.click()}>
        {compact ? 'Upload CSV / TSV / TXT / MD' : 'Upload CSV / TSV / TXT / MD'}
      </Button>
      <Button kind="primary" onClick={() => openNewDraft('custom')}>
        {compact ? '+ Add Appendix' : '+ Add Custom Appendix'}
      </Button>
      {includedCount > 0 && (
        <Button kind={compact ? 'subtle' : 'secondary'} onClick={() => void copyMarkdown()}>
          {compact ? 'Copy (.md)' : 'Copy Appendices (.md)'}
        </Button>
      )}
      <input
        ref={fileRef}
        type="file"
        accept=".csv,.tsv,.txt,.md,.markdown,text/csv,text/tab-separated-values,text/plain,text/markdown"
        className="appx-hidden-input"
        onChange={handleFileChange}
      />
    </div>
  );

  return (
    <div className={`appx-manager${compact ? ' is-compact' : ' is-full'}${embedded ? ' is-embedded' : ''}`}>
      {!embedded && (
        <div className="appx-head">
          <div className="appx-head-copy">
            <h2>Extra Report Files &amp; Appendices</h2>
            <p>
              Attach Chemical Inventory Lists, P&amp;ID Lists, Incident Histories, Process Descriptions, or custom
              CSV/TSV/Markdown appendices to include in generated PHA reports.
            </p>
          </div>
          {toolbar}
        </div>
      )}

      {headerNote && <div className="appx-note">{headerNote}</div>}
      {!onNotice && localNotice && (
        <Message kind={localNotice.kind} text={localNotice.text} onClose={() => setLocalNotice(null)} />
      )}

      {embedded && toolbar}

      {data.attachments.length === 0 ? (
        <div className="appx-empty">
          <h3>No report appendices attached yet</h3>
          <p>
            Upload CSV/TSV/TXT/MD files or start from a common PHA appendix template so it prints automatically in PDF,
            Word, and HTML reports.
          </p>
          <div className="appx-starters">
            {QUICK_STARTERS.map(([cat, label]) => (
              <Button key={cat} kind="subtle" onClick={() => openNewDraft(cat)}>
                {label}
              </Button>
            ))}
          </div>
        </div>
      ) : (
        <div className="appx-list">
          {data.attachments.map((item, idx) => {
            const open = expandedId === item.id;
            const sec = formatted.sections.find((s) => s.id === item.id);
            return (
              <article key={item.id} className={`appx-card${item.includeInReport ? '' : ' is-excluded'}`}>
                <div className="appx-card-top">
                  <div className="appx-card-title">
                    {sec && <span className="appx-badge is-accent">{sec.appendixLabel}</span>}
                    <h3>{item.title}</h3>
                  </div>
                  <div className="appx-card-meta">
                    <span className="appx-badge">{ATTACHMENT_CATEGORY_LABELS[item.category]}</span>
                    <span className="appx-badge">{item.format.toUpperCase()}</span>
                    {item.filename && <span className="appx-filename">{item.filename}</span>}
                  </div>
                </div>

                {item.description && <p className="appx-desc">{item.description}</p>}

                <div className="appx-card-actions">
                  <label className="appx-include-toggle">
                    <input
                      type="checkbox"
                      checked={item.includeInReport}
                      onChange={(e) => onSave(toggleAttachmentInReport(data, item.id, e.target.checked))}
                    />
                    Include in report
                  </label>
                  <div className="appx-card-buttons">
                    <Button
                      kind="subtle"
                      disabled={idx === 0}
                      aria-label={`Move ${item.title} up`}
                      onClick={() => onSave(reorderAttachment(data, item.id, idx - 1))}
                    >
                      ↑
                    </Button>
                    <Button
                      kind="subtle"
                      disabled={idx === data.attachments.length - 1}
                      aria-label={`Move ${item.title} down`}
                      onClick={() => onSave(reorderAttachment(data, item.id, idx + 1))}
                    >
                      ↓
                    </Button>
                    <Button kind="subtle" onClick={() => setExpandedId(open ? null : item.id)}>
                      {open ? 'Hide Preview' : 'Preview'}
                    </Button>
                    <Button kind="subtle" onClick={() => openEditDraft(item)}>
                      Edit
                    </Button>
                    <Button
                      kind="danger"
                      onClick={() => {
                        onSave(removeAttachment(data, item.id));
                        if (expandedId === item.id) setExpandedId(null);
                        notify({ kind: 'info', text: `Removed appendix "${item.title}".` });
                      }}
                    >
                      Delete
                    </Button>
                  </div>
                </div>

                {open &&
                  (sec?.table ? (
                    <div className="appx-table-wrap">
                      <table className="appx-table">
                        <thead>
                          <tr>
                            {sec.table.headers.map((h, hi) => (
                              <th key={hi}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {sec.table.rows.slice(0, 50).map((row, ri) => (
                            <tr key={ri}>
                              {row.map((v, ci) => (
                                <td key={ci}>{v}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <pre className="appx-pre">{item.content || '(No content)'}</pre>
                  ))}
              </article>
            );
          })}
        </div>
      )}

      {draft && (
        <Dialog
          title={draft.id ? 'Edit Report Appendix' : 'Add Report Appendix'}
          primaryText={draft.id ? 'Save Changes' : 'Add Appendix'}
          secondaryText="Cancel"
          primaryDisabled={!draft.title.trim()}
          onPrimary={saveDraft}
          onSecondary={() => setDraft(null)}
          onClose={() => setDraft(null)}
        >
          <div className="appx-dialog-form">
            <div className="appx-field">
              <label htmlFor="att-title">Appendix Title</label>
              <input
                id="att-title"
                data-autofocus
                value={draft.title}
                placeholder="e.g. Chemical Inventory List"
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              />
            </div>
            <div className="appx-dialog-row">
              <div className="appx-field">
                <label htmlFor="att-cat">Category</label>
                <select
                  id="att-cat"
                  value={draft.category}
                  onChange={(e) => setDraft({ ...draft, category: e.target.value as AttachmentCategory })}
                >
                  {ATTACHMENT_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {ATTACHMENT_CATEGORY_LABELS[c]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="appx-field">
                <label htmlFor="att-fmt">Format</label>
                <select
                  id="att-fmt"
                  value={draft.format}
                  onChange={(e) => setDraft({ ...draft, format: e.target.value as AttachmentFormat })}
                >
                  <option value="csv">CSV Table</option>
                  <option value="tsv">TSV Table</option>
                  <option value="markdown">Markdown</option>
                  <option value="text">Plain Text</option>
                  <option value="metadata">Document Metadata</option>
                </select>
              </div>
            </div>
            <div className="appx-field">
              <label htmlFor="att-desc">Description (optional)</label>
              <input
                id="att-desc"
                value={draft.description}
                placeholder="Brief context shown above this appendix in the PHA report"
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              />
            </div>
            <div className="appx-field">
              <label htmlFor="att-content">Content</label>
              <textarea
                id="att-content"
                rows={7}
                value={draft.content}
                placeholder={PLACEHOLDER_BY_FORMAT[draft.format]}
                onChange={(e) => setDraft({ ...draft, content: e.target.value })}
              />
            </div>
            <label className="appx-include-toggle">
              <input
                type="checkbox"
                checked={draft.includeInReport}
                onChange={(e) => setDraft({ ...draft, includeInReport: e.target.checked })}
              />
              Include in generated PHA reports
            </label>
          </div>
        </Dialog>
      )}
    </div>
  );
}
