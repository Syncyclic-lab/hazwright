import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/600.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './style.scss';

createRoot(document.getElementById('root')!).render(<App />);
