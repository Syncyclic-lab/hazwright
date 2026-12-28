import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/600.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Room } from './Room';
import './style.scss';

// Both windows load the same page. The address says which one this is.
createRoot(document.getElementById('root')!).render(location.hash === '#room' ? <Room /> : <App />);
