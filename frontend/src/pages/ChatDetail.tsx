import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { MessageDTO } from '@ai-chat/shared';
import { api } from '@/lib/api';
import { qk } from '@/lib/queries';
import { useWsSend, useWsSubscription } from '@/lib/ws-context';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { StarRating } from '@/components/StarRating';
import { ChatComposer } from '@/components/ChatComposer';
import { relativeDate } from '@/lib/format';
import { cn } from '@/lib/utils';

export default function ChatDetail() {
  const { id = '' } = useParams();
  const queryClient = useQueryClient();
  const sendWs = useWsSend();

  const detailQ = useQuery({
    queryKey: qk.conversations.detail(id),
    queryFn: () => api.conversations.get(id),
    enabled: !!id,
  });
  const promptsQ = useQuery({ queryKey: qk.prompts, queryFn: api.prompts.list });

  const [persisted, setPersisted] = useState<MessageDTO[]>([]);
  const [streamingContent, setStreamingContent] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (detailQ.data) setPersisted(detailQ.data.messages);
  }, [detailQ.data]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [persisted.length, streamingContent]);

  useWsSubscription('chat.chunk', (msg) => {
    if (msg.conversationId !== id) return;
    setStreamingContent((prev) => (prev ?? '') + msg.delta);
  });

  const streamingRef = useRef<string | null>(null);
  useEffect(() => {
    streamingRef.current = streamingContent;
  }, [streamingContent]);

  useWsSubscription('chat.done', (msg) => {
    if (msg.conversationId !== id) return;
    const finalContent = streamingRef.current;
    if (finalContent == null) return;
    setPersisted((curr) => {
      if (curr.some((m) => m.id === msg.messageId)) return curr;
      return [
        ...curr,
        {
          id: msg.messageId,
          conversationId: id,
          role: 'ASSISTANT',
          content: finalContent,
          promptSnapshot: null,
          createdAt: new Date().toISOString(),
          tokenCount: msg.usage?.tokens ?? null,
          latencyMs: msg.usage?.latencyMs ?? null,
        },
      ];
    });
    setStreamingContent(null);
  });

  useWsSubscription('chat.error', (msg) => {
    if (msg.conversationId !== id) return;
    setStreamingContent(null);
    toast.error(`Error en el chat: ${msg.error}`);
    queryClient.invalidateQueries({ queryKey: qk.conversations.detail(id) });
  });

  const rateM = useMutation({
    mutationFn: (rating: 1 | 2 | 3 | 4 | 5) => api.conversations.rate(id, { rating }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: qk.conversations.detail(id) });
      queryClient.invalidateQueries({ queryKey: qk.conversations.all });
      toast.success('Conversación calificada');
    },
    onError: () => toast.error('No se pudo calificar'),
  });

  const conversation = detailQ.data?.conversation;
  const activePrompt = useMemo(() => {
    if (!conversation) return null;
    return promptsQ.data?.prompts.find((p) => p.id === conversation.promptId);
  }, [conversation, promptsQ.data]);

  const handleSend = (content: string) => {
    if (!id || !conversation) return;
    const optimistic: MessageDTO = {
      id: `local-${crypto.randomUUID()}`,
      conversationId: id,
      role: 'USER',
      content,
      promptSnapshot: null,
      createdAt: new Date().toISOString(),
      tokenCount: null,
      latencyMs: null,
    };
    setPersisted((curr) => [...curr, optimistic]);
    setStreamingContent('');
    const ok = sendWs({ type: 'chat.send', conversationId: id, content });
    if (!ok) {
      setPersisted((curr) => curr.filter((m) => m.id !== optimistic.id));
      setStreamingContent(null);
      toast.error('No se pudo enviar el mensaje: conexión no disponible');
    }
  };

  if (detailQ.isLoading) {
    return (
      <Card>
        <CardContent className="space-y-3 p-6">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-3/4" />
          ))}
        </CardContent>
      </Card>
    );
  }

  if (detailQ.error || !conversation) {
    return (
      <Card>
        <CardContent className="p-6 text-sm text-destructive">
          No se pudo cargar la conversación.
        </CardContent>
      </Card>
    );
  }

  const closed = conversation.status === 'CLOSED';
  const composerDisabled = closed || streamingContent !== null;

  return (
    <div className="flex h-[calc(100vh-8rem)] flex-col gap-4">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4 space-y-0">
          <div className="space-y-1">
            <h1 className="text-lg font-semibold">
              {activePrompt?.name ?? 'Prompt eliminado'}
            </h1>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Badge variant="outline">{conversation.channel}</Badge>
              <Badge variant={closed ? 'secondary' : 'default'}>
                {closed ? 'Cerrada' : 'Abierta'}
              </Badge>
              <span>Inició {relativeDate(conversation.startedAt)}</span>
            </div>
          </div>
          <StarRating
            value={conversation.rating}
            disabled={closed || streamingContent !== null}
            onChange={closed ? undefined : (rating) => rateM.mutate(rating)}
          />
        </CardHeader>
      </Card>

      <Card className="flex flex-1 flex-col overflow-hidden">
        <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto p-4">
          {persisted.map((m) => (
            <MessageBubble key={m.id} message={m} />
          ))}
          {streamingContent !== null && (
            <MessageBubble
              message={{
                id: 'streaming',
                conversationId: id,
                role: 'ASSISTANT',
                content: streamingContent + '▋',
                promptSnapshot: null,
                createdAt: new Date().toISOString(),
                tokenCount: null,
                latencyMs: null,
              }}
            />
          )}
        </div>
        {!closed && <ChatComposer disabled={composerDisabled} onSend={handleSend} />}
      </Card>
    </div>
  );
}

function MessageBubble({ message }: { message: MessageDTO }) {
  const isUser = message.role === 'USER';
  return (
    <div className={cn('flex', isUser ? 'justify-end' : 'justify-start')}>
      <div
        className={cn(
          'max-w-[75%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap',
          isUser ? 'bg-primary text-primary-foreground' : 'bg-muted',
        )}
      >
        {message.content}
      </div>
    </div>
  );
}
