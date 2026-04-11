import { createBrowserRouter, Navigate, Outlet, useLocation, useRouteError } from 'react-router-dom';
import { Toaster } from '@/components/ui/sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { AppShell } from '@/components/AppShell';
import { GlobalWsHandlers } from '@/lib/global-ws-handlers';
import { useAuth } from '@/lib/auth-context';
import Login from '@/pages/Login';
import Resumen from '@/pages/Resumen';
import Conversaciones from '@/pages/Conversaciones';
import ChatDetail from '@/pages/ChatDetail';
import Analytics from '@/pages/Analytics';
import Configuracion from '@/pages/Configuracion';

function CenteredMessage({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="w-full max-w-sm">{children}</div>
    </div>
  );
}

function BootstrapLoading() {
  return (
    <CenteredMessage>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Cargando sesión…</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-2/3" />
        </CardContent>
      </Card>
    </CenteredMessage>
  );
}

function BootstrapErrorScreen() {
  const { retryBootstrap } = useAuth();
  return (
    <CenteredMessage>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">No pudimos conectar con el servidor</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Revisa tu conexión y vuelve a intentarlo. Tu sesión sigue activa.
          </p>
          <Button onClick={retryBootstrap} className="w-full">
            Reintentar
          </Button>
        </CardContent>
      </Card>
    </CenteredMessage>
  );
}

function ProtectedLayout() {
  const { status } = useAuth();
  const location = useLocation();

  if (status === 'loading') return <BootstrapLoading />;
  if (status === 'error') return <BootstrapErrorScreen />;
  if (status === 'unauthed') {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }
  return (
    <AppShell>
      <GlobalWsHandlers />
      <Outlet />
    </AppShell>
  );
}

function RouteErrorBoundary() {
  const error = useRouteError();
  console.error('Route error:', error);
  return (
    <CenteredMessage>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Algo salió mal</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Ocurrió un error inesperado al renderizar esta vista.
          </p>
          <Button onClick={() => window.location.reload()} className="w-full">
            Recargar
          </Button>
        </CardContent>
      </Card>
    </CenteredMessage>
  );
}

function NotFound() {
  return (
    <CenteredMessage>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Página no encontrada</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">La ruta solicitada no existe.</p>
        </CardContent>
      </Card>
    </CenteredMessage>
  );
}

export const router = createBrowserRouter([
  {
    path: '/login',
    element: <Login />,
  },
  {
    path: '/',
    element: <ProtectedLayout />,
    errorElement: <RouteErrorBoundary />,
    children: [
      { index: true, element: <Navigate to="/resumen" replace /> },
      { path: 'resumen', element: <Resumen /> },
      { path: 'conversaciones', element: <Conversaciones /> },
      { path: 'conversaciones/:id', element: <ChatDetail /> },
      { path: 'analytics', element: <Analytics /> },
      { path: 'configuracion', element: <Configuracion /> },
      { path: '*', element: <NotFound /> },
    ],
  },
]);

export function RouterToaster() {
  return <Toaster position="top-right" richColors />;
}
