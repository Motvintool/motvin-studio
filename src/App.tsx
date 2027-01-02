import { useEffect } from 'react';
import { Navigate, Route, Routes, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { AuthModalProvider } from '@/components/shared/AuthModal';
import { AuthProvider } from '@/components/shared/AuthProvider';
import { StudioLogin } from '@/components/studio-home/common';
import { StudioFileRoute, StudioHomeRoute, StudioLinkRoute, StudioSettingsRoute } from '@/components/studio-home/routes';
import { StudioThemeSync } from '@/components/studio-home/StudioThemeSync';

/**
 * Motvin Studio (motvin.com/studio): your files, projects and settings, and the editors that open them. The pages are
 * the ones the site had under /studio; /open is the library's "Edit in Studio" link (the site's /icons/studio).
 */
export function App() {
  return (
    <AuthProvider>
      <AuthModalProvider>
        <StudioThemeSync />
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/settings" element={<Titled title="Settings"><StudioSettingsRoute /></Titled>} />
          <Route path="/login" element={<Login />} />
          <Route path="/icon/:id" element={<File />} />
          <Route path="/open" element={<Open />} />
          {/* (/studio/studio: where a wrong link once led.) */}
          <Route path="/studio" element={<ToHome />} />
          <Route path="*" element={<Home />} />
        </Routes>
      </AuthModalProvider>
    </AuthProvider>
  );
}

/** The tab's title, as the site's metadata set it. */
function Titled({ title, children }: { title?: string; children: React.ReactNode }) {
  const { pathname } = useLocation();
  useEffect(() => {
    document.title = title ? `${title} · Motvin Studio` : 'Motvin Studio';
  }, [title, pathname]);
  return <>{children}</>;
}

function Home() {
  const [params] = useSearchParams();
  const view = params.get('view');
  return (
    <Titled>
      <StudioHomeRoute view={view === 'trash' || view === 'templates' || view === 'favourites' || view === 'drafts' ? view : 'files'} projectId={params.get('project')} />
    </Titled>
  );
}

function ToHome() {
  return <Navigate to={{ pathname: '/', search: useLocation().search }} replace />;
}

function Login() {
  const [params] = useSearchParams();
  return (
    <Titled title="Log in">
      <StudioLogin next={params.get('next')} />
    </Titled>
  );
}

function File() {
  const { id = '' } = useParams();
  return (
    <Titled>
      <StudioFileRoute id={id} />
    </Titled>
  );
}

function Open() {
  const [params] = useSearchParams();
  return (
    <Titled>
      <StudioLinkRoute
        value={params.get('value')}
        keyId={params.get('key')}
        fileLink={params.get('file')}
        name={params.get('name')}
        tool={params.get('tool') === 'logo' ? 'logo' : null}
      />
    </Titled>
  );
}
