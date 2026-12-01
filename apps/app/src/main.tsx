import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { createServices, startServices } from './app/services';
import { startTheme } from './ui/theme';
// Order matters: the tokens, then the base, then what is built on them.
import './ui/tokens.css';
import './ui/base.css';
import './ui/components.css';
import './shell/shell.css';

const root = document.getElementById('root');
if (!root) throw new Error('index.html has no #root element');

startTheme();
const services = createServices();
startServices(services);

createRoot(root).render(
  <StrictMode>
    <App services={services} />
  </StrictMode>,
);
