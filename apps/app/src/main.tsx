import '@fontsource-variable/plus-jakarta-sans';
import '@fontsource-variable/geist-mono';
import './styles/app.css';
import './styles/screens.css';
import './styles/frame.css';
import './styles/stock.css';
import './styles/tableQr.css';
// TODO: #1207 check the Android webview version at start and stop below Chrome 105 (CSS :has()).
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { installPrinting } from './print/service';

installPrinting();

const root = document.getElementById('root');
if (root === null) throw new Error('No #root element');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
