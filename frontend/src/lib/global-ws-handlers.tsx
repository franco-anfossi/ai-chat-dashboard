import { useQueryClient } from '@tanstack/react-query';
import { useWsSubscription } from './ws-context';
import { qk } from './queries';

export function GlobalWsHandlers() {
  const queryClient = useQueryClient();

  useWsSubscription('conversation.created', () => {
    queryClient.invalidateQueries({ queryKey: qk.conversations.all });
  });

  useWsSubscription('conversation.updated', (msg) => {
    queryClient.invalidateQueries({ queryKey: qk.conversations.all });
    queryClient.setQueryData(qk.conversations.detail(msg.conversation.id), (prev: any) =>
      prev ? { ...prev, conversation: msg.conversation } : prev,
    );
  });

  return null;
}
