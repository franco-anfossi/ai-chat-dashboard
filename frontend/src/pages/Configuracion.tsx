import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { qk } from '@/lib/queries';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { PromptCard } from '@/components/PromptCard';

const FormSchema = z.object({
  name: z.string().trim().min(1, 'Requerido').max(80),
  systemPrompt: z.string().min(1, 'Requerido').max(4000),
});
type FormValues = z.infer<typeof FormSchema>;

export default function Configuracion() {
  const queryClient = useQueryClient();
  const promptsQ = useQuery({ queryKey: qk.prompts, queryFn: api.prompts.list });
  const aiQ = useQuery({ queryKey: qk.configAi, queryFn: api.config.ai });

  const [dialogOpen, setDialogOpen] = useState(false);
  const form = useForm<FormValues>({
    resolver: zodResolver(FormSchema),
    defaultValues: { name: '', systemPrompt: '' },
  });

  const createM = useMutation({
    mutationFn: (body: FormValues) => api.prompts.create(body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: qk.prompts });
      toast.success('Prompt creado');
      setDialogOpen(false);
      form.reset();
    },
    onError: () => toast.error('No se pudo crear el prompt'),
  });

  const copy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    toast.success('Copiado al portapapeles');
  };

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Configuración</h1>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <CardTitle className="text-base">Prompts disponibles</CardTitle>
          <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
            <DialogTrigger asChild>
              <Button size="sm">
                <Plus className="mr-1 h-4 w-4" />
                Nuevo prompt
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Nuevo prompt</DialogTitle>
              </DialogHeader>
              <form
                onSubmit={form.handleSubmit((v) => createM.mutate(v))}
                className="space-y-4"
              >
                <div className="space-y-2">
                  <Label htmlFor="prompt-name">Nombre</Label>
                  <Input id="prompt-name" {...form.register('name')} />
                  {form.formState.errors.name && (
                    <p className="text-xs text-destructive">{form.formState.errors.name.message}</p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="prompt-system">Prompt del sistema</Label>
                  <Textarea
                    id="prompt-system"
                    rows={8}
                    {...form.register('systemPrompt')}
                  />
                  {form.formState.errors.systemPrompt && (
                    <p className="text-xs text-destructive">
                      {form.formState.errors.systemPrompt.message}
                    </p>
                  )}
                </div>
                <DialogFooter>
                  <Button type="button" variant="ghost" onClick={() => setDialogOpen(false)}>
                    Cancelar
                  </Button>
                  <Button type="submit" disabled={createM.isPending}>
                    Crear
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        </CardHeader>
        <CardContent>
          {promptsQ.isLoading ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-40 w-full" />
              ))}
            </div>
          ) : promptsQ.error ? (
            <p className="text-sm text-destructive">No se pudieron cargar los prompts.</p>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {promptsQ.data?.prompts.map((p) => <PromptCard key={p.id} prompt={p} />)}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Configuración IA</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {aiQ.isLoading ? (
            <Skeleton className="h-20 w-full" />
          ) : aiQ.error ? (
            <p className="text-sm text-destructive">No se pudo cargar la configuración.</p>
          ) : aiQ.data ? (
            <dl className="space-y-3 text-sm">
              <div className="flex items-start justify-between gap-4">
                <dt className="text-muted-foreground">Endpoint</dt>
                <dd className="flex items-center gap-2 font-mono text-xs">
                  <span>{aiQ.data.endpoint}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 w-6 p-0"
                    onClick={() => copy(aiQ.data!.endpoint)}
                  >
                    <Copy className="h-3 w-3" />
                  </Button>
                </dd>
              </div>
              <div className="flex items-start justify-between gap-4">
                <dt className="text-muted-foreground">Modelo</dt>
                <dd className="font-mono text-xs">{aiQ.data.modelLabel}</dd>
              </div>
              <div className="flex items-start justify-between gap-4">
                <dt className="text-muted-foreground">API key</dt>
                <dd className="font-mono text-xs">{aiQ.data.apiKeyMasked}</dd>
              </div>
            </dl>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
