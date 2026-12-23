import '@fontsource-variable/plus-jakarta-sans';
import '@fontsource-variable/geist-mono';
import './styles/app.css';
import './styles/screens.css';
import './styles/frame.css';
import './styles/stock.css';
import './styles/tableQr.css';
import './print/browserPrint.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { EngineTooOld } from './EngineTooOld';
import { engineIsTooOld } from './engineCheck';
import { installPrinting } from './print/service';

const root = document.getElementById('root');
if (root === null) throw new Error('No #root element');
// #1207: an engine too old for the layouts gets a clear screen, and nothing else starts.
if (engineIsTooOld()) {
  createRoot(root).render(<EngineTooOld />);
} else {
  installPrinting();
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
