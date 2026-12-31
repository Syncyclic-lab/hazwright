// The phone test build starts here. It shows the same screens as the Windows
// program, taken straight from ui/src, with a row of touch buttons on top.
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/600.css';
import { createRoot } from 'react-dom/client';
import '../ui/src/app/style.scss';
import { Phone } from './Phone';
import './phone.css';

createRoot(document.getElementById('root')!).render(<Phone />);
