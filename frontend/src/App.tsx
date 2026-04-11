import { QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, useAuth } from '@/lib/auth-context';
import { queryClient } from '@/lib/query';

function BootstrapDebug() {
  const auth = useAuth();
  return (
    <div className="flex h-full items-center justify-center bg-slate-50 text-slate-700">
      <div className="text-center">
        <h1 className="text-2xl font-semibold">AI Chat Dashboard</h1>
        <p className="mt-2 text-sm text-slate-500">Auth status: {auth.status}</p>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BootstrapDebug />
      </AuthProvider>
    </QueryClientProvider>
  );
}
