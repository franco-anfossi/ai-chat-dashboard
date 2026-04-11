import { Star } from 'lucide-react';
import { cn } from '@/lib/utils';

interface Props {
  value: number | null;
  onChange?: (rating: 1 | 2 | 3 | 4 | 5) => void;
  disabled?: boolean;
}

export function StarRating({ value, onChange, disabled }: Props) {
  const readOnly = !onChange || disabled;
  return (
    <div className="flex items-center gap-0.5">
      {([1, 2, 3, 4, 5] as const).map((n) => (
        <button
          key={n}
          type="button"
          disabled={readOnly}
          onClick={() => onChange?.(n)}
          className={cn(
            'rounded p-0.5 transition',
            readOnly ? 'cursor-default' : 'cursor-pointer hover:scale-110',
          )}
          aria-label={`${n} estrella${n > 1 ? 's' : ''}`}
        >
          <Star
            className={cn(
              'h-5 w-5',
              value != null && n <= value
                ? 'fill-yellow-400 text-yellow-400'
                : 'text-muted-foreground/30',
            )}
          />
        </button>
      ))}
    </div>
  );
}
