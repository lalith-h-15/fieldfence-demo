import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { SiteApp } from './site/SiteApp';
import './styles.css';
import './site/site.css';

// The public experience lives at "/" and "/demo" (no login, read-only).
// The authenticated admin console is mounted under "/console" and is unchanged.
const isConsole = location.pathname === '/console' || location.pathname.startsWith('/console/');
const ConsoleRouter = ({ children }: { children: React.ReactNode }) => <BrowserRouter basename="/console">{children}</BrowserRouter>;

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isConsole ? <App Router={ConsoleRouter} /> : <SiteApp />}</StrictMode>,
);
