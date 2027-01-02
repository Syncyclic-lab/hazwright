// The Prep screen: everything to get ready before the workshop.
import { PrepWorkTab, type PrepWorkProps } from './PrepWorkTab';
import './setup.scss';

export function PrepScreen(props: PrepWorkProps) {
  return (
    <div className="body no-side-list">
      <main className="setup-page">
        <header className="setup-head">
          <div>
            <h1>Prep</h1>
            <p>Get ready before the workshop: scope, nodes, P&amp;IDs, safety information, past actions and the team. Changes are saved as you make them.</p>
          </div>
        </header>
        <PrepWorkTab {...props} />
      </main>
    </div>
  );
}
