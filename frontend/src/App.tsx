import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from 'react-router-dom';
import { AuthProvider } from '@/lib/auth-context';
import { queryClient } from '@/lib/query';
import { router, RouterToaster } from '@/router';

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <RouterProvider router={router} />
        <RouterToaster />
      </AuthProvider>
    </QueryClientProvider>
  );
}
