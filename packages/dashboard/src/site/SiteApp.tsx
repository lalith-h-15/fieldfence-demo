import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { Demo } from './Demo';
import { Landing } from './Landing';

function NotFound() { return <main id="main" className="landing" tabIndex={-1}><section className="intro-card"><h1>Page not found</h1><p className="lead"><Link to="/">Back to the overview</Link></p></section></main>; }

export function SiteApp({ Router = BrowserRouter }: { Router?: React.ComponentType<{ children: React.ReactNode }> }) {
  return (
    <Router>
      <div className="site">
        <a className="skip" href="#main">Skip to content</a>
        <header className="nav">
          <Link to="/" className="logo" aria-label="FieldFence home"><span className="logo-mark" aria-hidden="true">⛨</span> FieldFence</Link>
          <nav aria-label="Main"><Link to="/demo">Demo</Link><a href="/#how">How it works</a><a href="/console/" className="nav-quiet">Team sign-in</a></nav>
        </header>
        <Routes><Route index element={<Landing />} /><Route path="demo" element={<Demo />} /><Route path="*" element={<NotFound />} /></Routes>
      </div>
    </Router>
  );
}
