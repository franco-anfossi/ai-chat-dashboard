import { useState } from 'react';
import type { PromptDTO } from '@ai-chat/shared';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export function PromptCard({ prompt }: { prompt: PromptDTO }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Card className="flex flex-col">
        <CardHeader className="space-y-2">
          <div className="flex items-start justify-between gap-2">
            <CardTitle className="text-base">{prompt.name}</CardTitle>
            <div className="flex flex-wrap gap-1">
              {prompt.isDefault && <Badge>Por defecto</Badge>}
              {prompt.isBuiltIn && <Badge variant="secondary">Incorporado</Badge>}
            </div>
          </div>
        </CardHeader>
        <CardContent className="flex flex-1 flex-col justify-between gap-3">
          <p className="line-clamp-3 text-xs text-muted-foreground">{prompt.systemPrompt}</p>
          <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
            Ver completo
          </Button>
        </CardContent>
      </Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{prompt.name}</DialogTitle>
          </DialogHeader>
          <pre className="max-h-[60vh] overflow-y-auto whitespace-pre-wrap rounded bg-muted p-3 text-xs">
            {prompt.systemPrompt}
          </pre>
        </DialogContent>
      </Dialog>
    </>
  );
}
