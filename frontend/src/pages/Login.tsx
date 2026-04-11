import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Eye, EyeOff, Loader2, MessageSquareText } from 'lucide-react';
import { Navigate, useLocation } from 'react-router-dom';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';

const schema = z.object({
  email: z.string().email('Email inválido'),
  password: z.string().min(1, 'Contraseña requerida'),
});
type FormValues = z.infer<typeof schema>;

const SEED_USERS = [
  'analyst@acme.test',
  'ops@acme.test',
  'analyst@globex.test',
  'ops@globex.test',
];

export default function Login() {
  const { login, status } = useAuth();
  const location = useLocation();
  const [showPassword, setShowPassword] = useState(false);

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { email: '', password: '' },
  });

  useEffect(() => {
    document.title = 'Iniciar sesión — AI Chat Dashboard';
  }, []);

  if (status === 'authed') {
    const from = (location.state as { from?: { pathname: string } } | null)?.from?.pathname;
    return <Navigate to={from ?? '/resumen'} replace />;
  }

  async function onSubmit(values: FormValues) {
    try {
      await login(values.email, values.password);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        toast.error('Email o contraseña incorrectos');
      } else {
        toast.error('No pudimos iniciar sesión. Inténtalo de nuevo.');
      }
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-muted/30 p-4">
      <Card className="w-full max-w-sm">
        <CardHeader className="items-center space-y-2 text-center">
          <div className="flex items-center gap-2">
            <MessageSquareText className="size-6 text-primary" />
            <span className="text-lg font-semibold">AI Chat Dashboard</span>
          </div>
          <CardTitle className="text-xl font-semibold">Iniciar sesión</CardTitle>
        </CardHeader>
        <CardContent>
          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
              <FormField
                control={form.control}
                name="email"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Email</FormLabel>
                    <FormControl>
                      <Input type="email" autoComplete="email" placeholder="tu@empresa.test" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="password"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Contraseña</FormLabel>
                    <FormControl>
                      <div className="relative">
                        <Input
                          type={showPassword ? 'text' : 'password'}
                          autoComplete="current-password"
                          {...field}
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((v) => !v)}
                          className="absolute inset-y-0 right-2 flex items-center text-muted-foreground hover:text-foreground"
                          aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                        >
                          {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                        </button>
                      </div>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <Button type="submit" className="w-full" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting && <Loader2 className="mr-2 size-4 animate-spin" />}
                Iniciar sesión
              </Button>
            </form>
          </Form>

          <details className="mt-6 rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
            <summary className="cursor-pointer font-medium">Usuarios de prueba</summary>
            <ul className="mt-2 space-y-1">
              {SEED_USERS.map((email) => (
                <li key={email}>
                  <code>{email}</code>
                </li>
              ))}
              <li>
                Contraseña: <code>password123</code>
              </li>
            </ul>
          </details>
        </CardContent>
      </Card>
    </div>
  );
}
