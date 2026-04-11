import { useQuery } from '@tanstack/react-query';
import { format } from 'date-fns';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip as RTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Calendar, CalendarDays, CalendarRange, Star, Timer } from 'lucide-react';
import { api } from '@/lib/api';
import { qk } from '@/lib/queries';
import { formatPercent, formatSeconds } from '@/lib/format';
import { KpiCard } from '@/components/KpiCard';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

export default function Resumen() {
  const q = useQuery({ queryKey: qk.analytics.summary, queryFn: api.analytics.summary });
  const volumeQ = useQuery({
    queryKey: qk.analytics.volume(30),
    queryFn: () => api.analytics.volume(30),
  });

  if (q.error) {
    return (
      <Card>
        <CardContent className="flex flex-col items-start gap-2 p-6">
          <p className="text-sm text-destructive">No se pudo cargar el resumen.</p>
          <Button variant="outline" size="sm" onClick={() => q.refetch()}>
            Reintentar
          </Button>
        </CardContent>
      </Card>
    );
  }

  const loading = q.isLoading;
  const data = q.data;

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Resumen</h1>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <KpiCard label="Hoy" value={data?.totals.today ?? 0} icon={Calendar} loading={loading} />
        <KpiCard label="Esta semana" value={data?.totals.week ?? 0} icon={CalendarDays} loading={loading} />
        <KpiCard label="Este mes" value={data?.totals.month ?? 0} icon={CalendarRange} loading={loading} />
        <KpiCard
          label="Satisfacción"
          value={data ? formatPercent(data.satisfactionRate) : '—'}
          icon={Star}
          loading={loading}
        />
        <KpiCard
          label="Tiempo prom. respuesta"
          value={data ? formatSeconds(data.avgResponseTimeSeconds) : '—'}
          icon={Timer}
          loading={loading}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Volumen de conversaciones</CardTitle>
          <p className="text-xs text-muted-foreground">Últimos 30 días</p>
        </CardHeader>
        <CardContent className="h-[280px]">
          {volumeQ.isLoading ? (
            <Skeleton className="h-full w-full" />
          ) : volumeQ.error ? (
            <div className="flex h-full items-center justify-center text-sm text-destructive">
              Error al cargar
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={volumeQ.data ?? []}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.3} />
                <XAxis
                  dataKey="date"
                  tickFormatter={(v) => format(new Date(v), 'd/M')}
                  tick={{ fontSize: 11 }}
                />
                <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                <RTooltip labelFormatter={(v) => format(new Date(v), 'd MMM yyyy')} />
                <Area
                  type="monotone"
                  dataKey="count"
                  stroke="hsl(var(--chart-1))"
                  fill="hsl(var(--chart-1))"
                  fillOpacity={0.3}
                />
              </AreaChart>
            </ResponsiveContainer>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
