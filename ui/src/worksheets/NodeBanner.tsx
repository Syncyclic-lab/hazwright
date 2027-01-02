// The header pinned above the HAZOP sheet: which node and deviation the rows belong
// to. It stays put while the rows scroll, and can be folded down to save height.
import { isValidElement, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import './hazop-nav.scss';

type Props = {
  number: number;
  count: number;
  /** The boxes to type in. They are made by the sheet, like every other cell. */
  name: ReactNode;
  intent: ReactNode;
  fields: { id: string; name: string; box: ReactNode }[];
  deviation: ReactNode;
  /** Causes, safeguards and recommendations under this deviation, in words. */
  tally: string;
  nodeMenu: ReactNode;
  deviationMenu: ReactNode;
  typePicker: ReactNode;
  scopeSwitch: ReactNode;
  /**
   * Beside a P&ID there is no study tree and little room. These two lists then choose the node
   * and deviation, and the boxes to rename them move in with the details.
   */
  pickers?: { node: ReactNode; deviation: ReactNode };
  /** One line that stands in for the folded details. */
  preview: string;
  /** Words recovered after a crash are in a folded box, so it must be shown. */
  mustOpen: boolean;
};

/** Folded or not is this computer's choice, like the row spacing. */
const KEY = 'hazwright.nodeHeader';

/** Folded until the user opens it: the rows need the height more than the details do. */
export const defaultBannerFolded = (saved: string | null): boolean => saved !== 'open';

/**
 * Whether the details stay open because this node has just been added, so that Tab from
 * Node name goes straight to Design intent. An older node with nothing filled in stays folded.
 */
export function nextUnfoldForNew(
  prev: { count: number; nodeKey: string; unfoldNew: boolean },
  next: { count: number; nodeKey: string; preview: string },
): boolean {
  if (next.count > prev.count && !next.preview) return true;
  if (next.nodeKey !== prev.nodeKey) return false;
  return prev.unfoldNew;
}

export function NodeBanner(props: Props) {
  const [chosen, setFolded] = useState(() =>
    defaultBannerFolded(typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null),
  );
  const nodeKey = isValidElement(props.name) && props.name.key !== null ? String(props.name.key) : '';
  const propNameText =
    isValidElement<{ value?: string }>(props.name) && typeof props.name.props.value === 'string'
      ? props.name.props.value
      : null;
  const [domNameText, setDomNameText] = useState('');
  const nameText = propNameText ?? domNameText;

  // The first node of a new study has just been added when this header first appears.
  const [unfoldNew, setUnfoldNew] = useState(() => props.count === 1 && !props.preview);
  const prevRef = useRef({ count: props.count, nodeKey, unfoldNew });
  const nodeMenuRef = useRef<HTMLDivElement>(null);
  const nodeNameRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const nextUnfold = nextUnfoldForNew(prevRef.current, {
      count: props.count,
      nodeKey,
      preview: props.preview,
    });
    prevRef.current = { count: props.count, nodeKey, unfoldNew: nextUnfold };
    setUnfoldNew(nextUnfold);
  }, [props.count, nodeKey, props.preview]);

  // Item 10: take the 'Node ▾' menu button out of the Tab order so typing after Tab never opens it.
  useLayoutEffect(() => {
    const button = nodeMenuRef.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
    if (button) button.tabIndex = -1;
  });

  // Item 14: keep a full-text title tooltip on the node name textarea.
  useLayoutEffect(() => {
    const ta = nodeNameRef.current?.querySelector<HTMLTextAreaElement>('textarea');
    if (!ta) return;
    const text = propNameText ?? ta.value;
    if (ta.title !== text) ta.title = text;
    if (propNameText === null && domNameText !== text) setDomNameText(text);
  }, [propNameText, domNameText, props.name]);

  const { pickers } = props;
  // Beside a P&ID the details start folded every time, and leave the saved choice alone.
  const [shortFolded, setShortFolded] = useState(true);
  const folded = (pickers ? shortFolded : chosen && !unfoldNew) && !props.mustOpen;

  const fold = (next: boolean) => {
    if (pickers) return setShortFolded(next);
    setUnfoldNew(false);
    prevRef.current.unfoldNew = false;
    setFolded(next);
    localStorage.setItem(KEY, next ? 'folded' : 'open');
  };

  const toggle = (
    <button
      type="button"
      className="banner-toggle"
      aria-expanded={!folded}
      aria-label="Node details"
      title={folded ? 'Show node details' : 'Hide node details'}
      onClick={() => fold(!folded)}
    >
      Node details
    </button>
  );
  // Folded boxes are not drawn at all, so that Enter never moves to a box nobody can see.
  const details = !folded && (
    <div className="banner-details">
      {pickers && (
        <label>
          <span>Node name</span>
          {props.name}
        </label>
      )}
      <label className="intent">
        <span>Design intent</span>
        {props.intent}
      </label>
      {props.fields.map((field) => (
        <label key={field.id}>
          <span>{field.name}</span>
          {field.box}
        </label>
      ))}
      {pickers && props.typePicker}
      {pickers && (
        <label>
          <span>Deviation name</span>
          {props.deviation}
        </label>
      )}
    </div>
  );

  if (pickers) {
    return (
      <header className="node-banner is-short">
        <div className="banner-pick">
          {toggle}
          {pickers.node}
          {props.nodeMenu}
        </div>
        {details}
        <div className="banner-pick">
          {pickers.deviation}
          {props.deviationMenu}
        </div>
        {props.scopeSwitch}
      </header>
    );
  }

  return (
    <header className={folded ? 'node-banner folded' : 'node-banner'}>
      <div className="banner-node">
        {toggle}
        <label>
          <span>
            Node {props.number} of {props.count}
          </span>
          <div className="banner-node-name" ref={nodeNameRef} title={nameText || undefined}>
            {props.name}
            {nameText && (
              <span className="banner-node-clamped" aria-hidden="true">
                {nameText}
              </span>
            )}
          </div>
        </label>
      </div>
      {details}
      {/* Placed after node fields in DOM order, so Tab moves directly to Design intent or Deviation. */}
      <div className="banner-node-menu" ref={nodeMenuRef}>
        {props.typePicker}
        {props.nodeMenu}
      </div>
      <div className="banner-deviation">
        <label>
          <span>Deviation</span>
          {props.deviation}
        </label>
        <span className="banner-tally">{props.tally}</span>
        {props.deviationMenu}
      </div>
      {props.scopeSwitch}
      {folded && props.preview && (
        <button type="button" className="banner-preview" title="Show node details" onClick={() => fold(false)}>
          {props.preview}
        </button>
      )}
    </header>
  );
}

/** The header when the whole study is on the sheet: no one node's details belong above it. */
export function StudyBanner({ tally, scopeSwitch, pickers }: Pick<Props, 'tally' | 'scopeSwitch' | 'pickers'>) {
  return (
    <header className={pickers ? 'node-banner is-short whole-study' : 'node-banner whole-study'}>
      <h2>Whole study</h2>
      <span className="banner-tally">{tally}</span>
      {pickers && (
        <div className="banner-pick">
          {pickers.node}
          {pickers.deviation}
        </div>
      )}
      {scopeSwitch}
    </header>
  );
}
