import { useState, type KeyboardEvent } from 'react';
import { Send } from 'lucide-react';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';

interface Props {
  disabled: boolean;
  onSend: (content: string) => void;
}

export function ChatComposer({ disabled, onSend }: Props) {
  const [value, setValue] = useState('');

  const submit = () => {
    const trimmed = value.trim();
    if (!trimmed || disabled) return;
    onSend(trimmed);
    setValue('');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <div className="flex items-end gap-2 border-t bg-background p-4">
      <Textarea
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Escribe un mensaje..."
        disabled={disabled}
        rows={2}
        className="min-h-[60px] resize-none"
      />
      <Button onClick={submit} disabled={disabled || !value.trim()}>
        <Send className="mr-1 h-4 w-4" />
        Enviar
      </Button>
    </div>
  );
}
