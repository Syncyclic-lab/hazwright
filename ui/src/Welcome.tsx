import { Button } from './ui';

export function Welcome({ onNew, onOpen, error }: { onNew: () => void; onOpen: () => void; error: string }) {
  return (
    <main className="welcome">
      <h1>Hazwright</h1>
      <p>Record a HAZOP on this computer. Every change is saved as you make it.</p>
      <div className="buttons">
        <Button kind="primary" onClick={onNew}>
          New study
        </Button>
        <Button kind="secondary" onClick={onOpen}>
          Open a study
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
