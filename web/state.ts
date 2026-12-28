// The few things the phone build has to show that the Windows program does not:
// the Room view on the same screen, a question, and whether work is being kept.

export type Question = { text: string; value?: string; answer: (value: string | null) => void };
export type State = { roomOpen: boolean; question: Question | null; kept: boolean };

let state: State = { roomOpen: false, question: null, kept: true };
const listeners = new Set<() => void>();

export const getState = () => state;

export function setState(change: Partial<State>) {
  state = { ...state, ...change };
  listeners.forEach((listener) => listener());
}

export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Shows a question on the page. A page inside Claude may not use the browser's own pop-ups. */
export function ask(text: string, value?: string): Promise<string | null> {
  return new Promise((resolve) => {
    setState({
      question: {
        text,
        value,
        answer: (answer) => {
          setState({ question: null });
          resolve(answer);
        },
      },
    });
  });
}
