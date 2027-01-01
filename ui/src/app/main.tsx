import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/600.css';
import { createRoot } from 'react-dom/client';
import { api } from '../study/api';
import { App } from './App';
import { Room } from '../room/Room';
import './style.scss';

// The worksheet window takes Windows 11's backdrop. The projector window stays solid.
if (location.hash !== '#room') {
  api.backdrop().then(
    (on) => on && (document.documentElement.dataset.mica = ''),
    () => {}, // without it the window simply keeps its solid colour
  );
}

// Both windows load the same page. The address says which one this is.
createRoot(document.getElementById('root')!).render(location.hash === '#room' ? <Room /> : <App />);
