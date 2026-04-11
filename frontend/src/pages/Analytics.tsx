import { useQuery } from '@tanstack/react-query';
import { format } from 'date-fns';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip as RTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { Channel } from '@ai-chat/shared';
import { api } from '@/lib/api';
import { qk } from '@/lib/queries';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

const CHART_COLORS = [
  'hsl(var(--chart-1))',
  'hsl(var(--chart-2))',
  'hsl(var(--chart-3))',
  'hsl(var(--chart-4))',
  'hsl(var(--chart-5))',
];

const channelLabel: Record<Channel, string> = {
  WEB: 'Web',
  WHATSAPP: 'WhatsApp',
  INSTAGRAM: 'Instagram',
};

function ChartCard({
  title,
  description,
  isLoading,
  error,
  children,
}: {
  title: string;
  description?: string;
  isLoading: boolean;
  error: boolean;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        {description && <p className="text-xs text-muted-foreground">{description}</p>}
      </CardHeader>
      <CardContent className="h-[260px]">
        {isLoading ? (
          <Skeleton className="h-full w-full" />
        ) : error ? (
          <div className="flex h-full items-center justify-center text-sm text-destructive">
            Error al cargar
          </div>
        ) : (
          children
        )}
      </CardContent>
    </Card>
  );
}

export default function Analytics() {
  const volumeQ = useQuery({ queryKey: qk.analytics.volume(30), queryFn: () => api.analytics.volume(30) });
  const channelsQ = useQuery({ queryKey: qk.analytics.channels, queryFn: api.analytics.channels });
  const ratingsQ = useQuery({ queryKey: qk.analytics.ratings, queryFn: api.analytics.ratings });
  const csatQ = useQuery({ queryKey: qk.analytics.csatByPrompt, queryFn: api.analytics.csatByPrompt });
  const resQ = useQuery({ queryKey: qk.analytics.resolutionRate, queryFn: api.analytics.resolutionRate });
  const worstQ = useQuery({ queryKey: qk.analytics.worstPrompts, queryFn: api.analytics.worstPrompts });

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Analytics</h1>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard
          title="Volumen por día"
          description="Últimos 30 días"
          isLoading={volumeQ.isLoading}
          error={!!volumeQ.error}
        >
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={volumeQ.data ?? []}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.3} />
              <XAxis
                dataKey="date"
                tickFormatter={(v) => format(new Date(v), 'd/M')}
                tick={{ fontSize: 11 }}
              />
              <YAxis tick={{ fontSize: 11 }} />
              <RTooltip labelFormatter={(v) => format(new Date(v), 'd MMM')} />
              <Area
                type="monotone"
                dataKey="count"
                stroke={CHART_COLORS[0]}
                fill={CHART_COLORS[0]}
                fillOpacity={0.3}
              />
            </AreaChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          title="Distribución por canal"
          isLoading={channelsQ.isLoading}
          error={!!channelsQ.error}
        >
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={(channelsQ.data ?? []).map((d) => ({
                  name: channelLabel[d.channel],
                  value: d.count,
                }))}
                dataKey="value"
                nameKey="name"
                outerRadius={80}
                label
              >
                {(channelsQ.data ?? []).map((_, i) => (
                  <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                ))}
              </Pie>
              <RTooltip />
            </PieChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          title="Distribución de calificaciones"
          isLoading={ratingsQ.isLoading}
          error={!!ratingsQ.error}
        >
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={ratingsQ.data ?? []}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.3} />
              <XAxis dataKey="rating" tick={{ fontSize: 11 }} />
              <YAxis tick={{ fontSize: 11 }} />
              <RTooltip />
              <Bar dataKey="count" fill={CHART_COLORS[1]} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          title="CSAT por prompt"
          isLoading={csatQ.isLoading}
          error={!!csatQ.error}
        >
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={csatQ.data ?? []} layout="vertical">
              <CartesianGrid strokeDasharray="3 3" horizontal={false} opacity={0.3} />
              <XAxis type="number" domain={[0, 5]} tick={{ fontSize: 11 }} />
              <YAxis
                type="category"
                dataKey="promptName"
                width={120}
                tick={{ fontSize: 11 }}
              />
              <RTooltip />
              <Bar dataKey="avgRating" fill={CHART_COLORS[2]} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Tasa de resolución</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {resQ.isLoading ? (
              <Skeleton className="h-16 w-full" />
            ) : resQ.error ? (
              <p className="text-sm text-destructive">Error al cargar</p>
            ) : resQ.data ? (
              <>
                <p className="text-4xl font-semibold tabular-nums">
                  {Math.round(resQ.data.resolutionRate * 100)}%
                </p>
                <Progress value={resQ.data.resolutionRate * 100} />
                <p className="text-xs text-muted-foreground">
                  {resQ.data.closed} cerradas de {resQ.data.total} totales
                </p>
              </>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Prompts peor calificados</CardTitle>
          </CardHeader>
          <CardContent>
            {worstQ.isLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : worstQ.error ? (
              <p className="text-sm text-destructive">Error al cargar</p>
            ) : (worstQ.data ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">Sin datos todavía.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Prompt</TableHead>
                    <TableHead className="text-right">Calif. promedio</TableHead>
                    <TableHead className="text-right">Usos</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(worstQ.data ?? []).map((p, i) => (
                    <TableRow key={i}>
                      <TableCell className="max-w-[240px] truncate text-xs">
                        {p.promptSnapshot}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {p.avgRating.toFixed(2)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{p.uses}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
