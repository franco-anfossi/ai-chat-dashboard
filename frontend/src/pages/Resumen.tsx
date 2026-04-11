import { useQuery } from '@tanstack/react-query';
import { Calendar, CalendarDays, CalendarRange, Star, Timer } from 'lucide-react';
import { api } from '@/lib/api';
import { qk } from '@/lib/queries';
import { formatPercent, formatSeconds } from '@/lib/format';
import { KpiCard } from '@/components/KpiCard';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';

export default function Resumen() {
  const q = useQuery({ queryKey: qk.analytics.summary, queryFn: api.analytics.summary });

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
    </div>
  );
}
