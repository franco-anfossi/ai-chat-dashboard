import { useCallback, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { Plus, Star } from 'lucide-react';
import type { ListConversationsQuery, Channel, ConvStatus } from '@ai-chat/shared';
import { api } from '@/lib/api';
import { qk } from '@/lib/queries';
import { relativeDate, absoluteDate, formatDuration } from '@/lib/format';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { ConversationFilters } from '@/components/ConversationFilters';
import { toast } from 'sonner';

const PAGE_SIZE = 20;

function parseQuery(sp: URLSearchParams): ListConversationsQuery {
  const num = (k: string) => {
    const v = sp.get(k);
    return v ? Number(v) : undefined;
  };
  return {
    page: num('page') ?? 1,
    pageSize: PAGE_SIZE,
    from: sp.get('from') ?? undefined,
    to: sp.get('to') ?? undefined,
    status: (sp.get('status') as ConvStatus) ?? undefined,
    channel: (sp.get('channel') as Channel) ?? undefined,
    minRating: num('minRating'),
  };
}

function buildSearch(q: ListConversationsQuery): URLSearchParams {
  const sp = new URLSearchParams();
  if (q.page && q.page > 1) sp.set('page', String(q.page));
  if (q.from) sp.set('from', q.from);
  if (q.to) sp.set('to', q.to);
  if (q.status) sp.set('status', q.status);
  if (q.channel) sp.set('channel', q.channel);
  if (q.minRating) sp.set('minRating', String(q.minRating));
  return sp;
}

const channelLabel: Record<Channel, string> = {
  WEB: 'Web',
  WHATSAPP: 'WhatsApp',
  INSTAGRAM: 'Instagram',
};

export default function Conversaciones() {
  const [sp, setSp] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const query = useMemo(() => parseQuery(sp), [sp]);

  const setQuery = useCallback(
    (next: ListConversationsQuery) => {
      setSp(buildSearch(next));
    },
    [setSp],
  );

  const listQ = useQuery({
    queryKey: qk.conversations.list(query),
    queryFn: () => api.conversations.list(query),
    placeholderData: keepPreviousData,
  });

  const createM = useMutation({
    mutationFn: () => api.conversations.create({}),
    onSuccess: (conv) => {
      queryClient.invalidateQueries({ queryKey: qk.conversations.all });
      navigate(`/conversaciones/${conv.id}`);
    },
    onError: () => toast.error('No se pudo crear la conversación'),
  });

  const totalPages = listQ.data ? Math.max(1, Math.ceil(listQ.data.total / PAGE_SIZE)) : 1;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Conversaciones</h1>
        <Button size="sm" onClick={() => createM.mutate()} disabled={createM.isPending}>
          <Plus className="mr-1 h-4 w-4" />
          Nuevo chat
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Filtros</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <ConversationFilters value={query} onChange={setQuery} />

          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Fecha</TableHead>
                  <TableHead>Usuario</TableHead>
                  <TableHead>Canal</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead className="text-right">Mensajes</TableHead>
                  <TableHead>Calificación</TableHead>
                  <TableHead>Duración</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {listQ.isLoading ? (
                  Array.from({ length: 5 }).map((_, i) => (
                    <TableRow key={i}>
                      {Array.from({ length: 7 }).map((__, j) => (
                        <TableCell key={j}>
                          <Skeleton className="h-4 w-20" />
                        </TableCell>
                      ))}
                    </TableRow>
                  ))
                ) : listQ.error ? (
                  <TableRow>
                    <TableCell colSpan={7} className="text-center text-sm text-destructive">
                      Error al cargar conversaciones.{' '}
                      <Button variant="link" size="sm" onClick={() => listQ.refetch()}>
                        Reintentar
                      </Button>
                    </TableCell>
                  </TableRow>
                ) : listQ.data && listQ.data.data.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={7} className="text-center text-sm text-muted-foreground">
                      No hay conversaciones que coincidan con los filtros.
                    </TableCell>
                  </TableRow>
                ) : (
                  listQ.data?.data.map((c) => (
                    <TableRow
                      key={c.id}
                      className="cursor-pointer"
                      onClick={() => navigate(`/conversaciones/${c.id}`)}
                    >
                      <TableCell>
                        <TooltipProvider>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span>{relativeDate(c.startedAt)}</span>
                            </TooltipTrigger>
                            <TooltipContent>{absoluteDate(c.startedAt)}</TooltipContent>
                          </Tooltip>
                        </TooltipProvider>
                      </TableCell>
                      <TableCell>{c.user.name}</TableCell>
                      <TableCell>
                        <Badge variant="outline">{channelLabel[c.channel]}</Badge>
                      </TableCell>
                      <TableCell>
                        <Badge variant={c.status === 'OPEN' ? 'default' : 'secondary'}>
                          {c.status === 'OPEN' ? 'Abierta' : 'Cerrada'}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{c.messageCount}</TableCell>
                      <TableCell>
                        {c.rating ? (
                          <span className="inline-flex items-center gap-0.5">
                            {Array.from({ length: 5 }).map((_, i) => (
                              <Star
                                key={i}
                                className={`h-3.5 w-3.5 ${i < (c.rating ?? 0) ? 'fill-yellow-400 text-yellow-400' : 'text-muted-foreground/30'}`}
                              />
                            ))}
                          </span>
                        ) : (
                          '—'
                        )}
                      </TableCell>
                      <TableCell>{formatDuration(c.durationSeconds)}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>

          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>
              Página {query.page ?? 1} de {totalPages}
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={(query.page ?? 1) <= 1}
                onClick={() => setQuery({ ...query, page: (query.page ?? 1) - 1 })}
              >
                Anterior
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={(query.page ?? 1) >= totalPages}
                onClick={() => setQuery({ ...query, page: (query.page ?? 1) + 1 })}
              >
                Siguiente
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
