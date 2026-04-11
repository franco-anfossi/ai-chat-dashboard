import { useState } from 'react';
import { endOfDay, format, startOfDay } from 'date-fns';
import { es } from 'date-fns/locale';
import { CalendarIcon, X } from 'lucide-react';
import type { ListConversationsQuery } from '@ai-chat/shared';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';

interface Props {
  value: ListConversationsQuery;
  onChange: (next: ListConversationsQuery) => void;
}

export function ConversationFilters({ value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const fromDate = value.from ? new Date(value.from) : undefined;
  const toDate = value.to ? new Date(value.to) : undefined;

  const update = (patch: Partial<ListConversationsQuery>) => {
    onChange({ ...value, ...patch, page: 1 });
  };
  const hasFilters =
    !!value.from || !!value.to || !!value.status || !!value.channel || !!value.minRating;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm" className="gap-2">
            <CalendarIcon className="h-4 w-4" />
            {fromDate && toDate
              ? `${format(fromDate, 'd MMM', { locale: es })} – ${format(toDate, 'd MMM', { locale: es })}`
              : 'Rango de fechas'}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="start">
          <Calendar
            mode="range"
            selected={fromDate && toDate ? { from: fromDate, to: toDate } : undefined}
            onSelect={(range) => {
              const from = range?.from ? startOfDay(range.from).toISOString() : undefined;
              const to = range?.to ? endOfDay(range.to).toISOString() : undefined;
              update({ from, to });
              if (range?.from && range?.to) setOpen(false);
            }}
            locale={es}
          />
        </PopoverContent>
      </Popover>

      <Select
        value={value.status ?? 'ALL'}
        onValueChange={(v) => update({ status: v === 'ALL' ? undefined : (v as any) })}
      >
        <SelectTrigger className="h-9 w-[140px]">
          <SelectValue placeholder="Estado" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="ALL">Todas</SelectItem>
          <SelectItem value="OPEN">Abiertas</SelectItem>
          <SelectItem value="CLOSED">Cerradas</SelectItem>
        </SelectContent>
      </Select>

      <Select
        value={value.channel ?? 'ALL'}
        onValueChange={(v) => update({ channel: v === 'ALL' ? undefined : (v as any) })}
      >
        <SelectTrigger className="h-9 w-[140px]">
          <SelectValue placeholder="Canal" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="ALL">Todos</SelectItem>
          <SelectItem value="WEB">Web</SelectItem>
          <SelectItem value="WHATSAPP">WhatsApp</SelectItem>
          <SelectItem value="INSTAGRAM">Instagram</SelectItem>
        </SelectContent>
      </Select>

      <Select
        value={value.minRating ? String(value.minRating) : 'ANY'}
        onValueChange={(v) => update({ minRating: v === 'ANY' ? undefined : Number(v) })}
      >
        <SelectTrigger className="h-9 w-[140px]">
          <SelectValue placeholder="Calificación" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="ANY">Cualquiera</SelectItem>
          <SelectItem value="1">≥ 1</SelectItem>
          <SelectItem value="2">≥ 2</SelectItem>
          <SelectItem value="3">≥ 3</SelectItem>
          <SelectItem value="4">≥ 4</SelectItem>
          <SelectItem value="5">= 5</SelectItem>
        </SelectContent>
      </Select>

      {hasFilters && (
        <Button variant="ghost" size="sm" onClick={() => onChange({ page: 1, pageSize: value.pageSize })}>
          <X className="mr-1 h-4 w-4" />
          Limpiar
        </Button>
      )}
    </div>
  );
}
