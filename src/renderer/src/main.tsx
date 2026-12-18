import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { installPreviewApi } from './preview-api';
import './styles.css';

installPreviewApi();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
