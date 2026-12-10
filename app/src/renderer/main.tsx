import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { Log } from './views/Log';
import { Onboarding } from './views/Onboarding';
import { DevHud } from './views/DevHud';
import { Overlay } from './views/Overlay';
import { Projects } from './views/Projects';
import { Status } from './views/Status';

function useHashRoute() {
  const get = () => window.location.hash.replace(/^#\/?/, '');
  const [route, setRoute] = useState(get);
  useEffect(() => {
    const h = () => setRoute(get());
    window.addEventListener('hashchange', h);
    return () => window.removeEventListener('hashchange', h);
  }, []);
  return route;
}

function App() {
  const route = useHashRoute();
  // First run: send the dashboard to onboarding until it's finished/skipped.
  useEffect(() => {
    if (route === 'overlay' || route === 'dev' || route === 'onboarding')
      return;
    void window.grayzone.getConfig().then((c) => {
      if (!c.onboarded) window.location.hash = '#/onboarding';
    });
  }, []);
  if (route === 'overlay') return <Overlay />;
  if (route === 'dev') return <DevHud />;
  if (route === 'onboarding') return <Onboarding />;
  const tab = (path: string, label: string) => (
    <a href={`#/${path}`} className={route === path ? 'active' : ''}>
      {label}
    </a>
  );
  return (
    <div className="app">
      <nav>
        {tab('', 'Projects')}
        {tab('status', 'Status')}
        {tab('log', 'Log')}
      </nav>
      {route === '' ? (
        <Projects />
      ) : (
        <main>{route === 'log' ? <Log /> : <Status />}</main>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
