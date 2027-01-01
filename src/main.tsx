import './devFast';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { warmGpu } from './lib/studio/gl/backend';
import './styles/studio-global.css';
import './styles/theme.css';
import './styles/studio-theme.css';
import './styles/icon-studio.css';
import './styles/studio-home.css';
import './styles/auth-modal.css';

// The graphics card is asked for first thing, so it's ready when the editor opens.
void warmGpu();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter basename="/studio">
      <App />
    </BrowserRouter>
  </StrictMode>,
);
