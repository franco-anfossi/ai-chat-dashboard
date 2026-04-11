import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { ClientMsg, ServerMsg } from '@ai-chat/shared';
import { useAuth } from './auth-context';

export type WsStatus = 'idle' | 'connecting' | 'open' | 'closed' | 'error';

type ServerMsgType = ServerMsg['type'];
type HandlerFor<T extends ServerMsgType> = (msg: Extract<ServerMsg, { type: T }>) => void;
type AnyHandler = (msg: ServerMsg) => void;

interface WsContextValue {
  status: WsStatus;
  send: (msg: ClientMsg) => boolean;
  subscribe: <T extends ServerMsgType>(type: T, handler: HandlerFor<T>) => () => void;
  manualReconnect: () => void;
}

const WsContext = createContext<WsContextValue | null>(null);

const WS_BASE = import.meta.env.VITE_WS_URL ?? 'ws://localhost:8080/ws';
const PING_INTERVAL_MS = 30_000;
const CLOSE_CODE_AUTH_FAIL = 1008;

interface WsProviderProps {
  children: ReactNode;
}

export function WsProvider({ children }: WsProviderProps) {
  const { status: authStatus, token, handleUnauthorized } = useAuth();
  const [status, setStatus] = useState<WsStatus>('idle');

  const socketRef = useRef<WebSocket | null>(null);
  const subscribersRef = useRef<Map<ServerMsgType, Set<AnyHandler>>>(new Map());
  const sendQueueRef = useRef<ClientMsg[]>([]);
  const reconnectAttemptedRef = useRef(false);
  const manualReconnectRef = useRef<() => void>(() => {});

  const dispatch = useCallback((msg: ServerMsg) => {
    const bucket = subscribersRef.current.get(msg.type);
    if (!bucket) return;
    for (const handler of bucket) {
      try {
        handler(msg);
      } catch (err) {
        console.error(`[ws] handler for ${msg.type} threw`, err);
      }
    }
  }, []);

  const closeSocket = useCallback((code = 1000, reason = 'client-close') => {
    const sock = socketRef.current;
    socketRef.current = null;
    if (sock && sock.readyState === sock.OPEN) {
      sock.close(code, reason);
    } else if (sock) {
      sock.close();
    }
  }, []);

  const openSocket = useCallback((authToken: string) => {
    closeSocket();
    setStatus('connecting');
    const url = `${WS_BASE}?token=${encodeURIComponent(authToken)}`;
    const sock = new WebSocket(url);
    socketRef.current = sock;

    sock.onopen = () => {
      setStatus('open');
      reconnectAttemptedRef.current = false;
      const queue = sendQueueRef.current;
      sendQueueRef.current = [];
      for (const msg of queue) {
        try {
          sock.send(JSON.stringify(msg));
        } catch (err) {
          console.error('[ws] failed to flush queued message', err);
        }
      }
    };

    sock.onmessage = (event) => {
      let parsed: ServerMsg | null = null;
      try {
        parsed = JSON.parse(event.data as string) as ServerMsg;
      } catch (err) {
        console.error('[ws] failed to parse message', err);
        return;
      }
      dispatch(parsed);
    };

    sock.onerror = (event) => {
      console.error('[ws] socket error', event);
    };

    sock.onclose = (event) => {
      if (socketRef.current !== sock) {
        return;
      }
      socketRef.current = null;

      if (event.code === CLOSE_CODE_AUTH_FAIL) {
        setStatus('closed');
        handleUnauthorized();
        return;
      }

      if (!reconnectAttemptedRef.current) {
        reconnectAttemptedRef.current = true;
        setStatus('closed');
        openSocket(authToken);
        return;
      }

      setStatus('error');
    };
  }, [closeSocket, dispatch, handleUnauthorized]);

  manualReconnectRef.current = () => {
    if (authStatus !== 'authed' || !token) return;
    reconnectAttemptedRef.current = false;
    openSocket(token);
  };

  useEffect(() => {
    if (authStatus === 'authed' && token) {
      reconnectAttemptedRef.current = false;
      openSocket(token);
      return () => {
        closeSocket(1000, 'provider-cleanup');
      };
    }
    closeSocket(1000, 'unauthed');
    setStatus('idle');
    return undefined;
  }, [authStatus, token, openSocket, closeSocket]);

  useEffect(() => {
    if (status !== 'open') return undefined;
    const id = window.setInterval(() => {
      const sock = socketRef.current;
      if (sock && sock.readyState === sock.OPEN) {
        try {
          sock.send(JSON.stringify({ type: 'ping' } satisfies ClientMsg));
        } catch (err) {
          console.error('[ws] ping failed', err);
        }
      }
    }, PING_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [status]);

  const send = useCallback<WsContextValue['send']>((msg) => {
    const sock = socketRef.current;
    if (sock && sock.readyState === sock.OPEN) {
      try {
        sock.send(JSON.stringify(msg));
        return true;
      } catch (err) {
        console.error('[ws] send failed', err);
        return false;
      }
    }
    if (status === 'connecting') {
      sendQueueRef.current.push(msg);
      return true;
    }
    console.warn('[ws] dropping message; socket not open', msg);
    return false;
  }, [status]);

  const subscribe = useCallback<WsContextValue['subscribe']>((type, handler) => {
    let bucket = subscribersRef.current.get(type);
    if (!bucket) {
      bucket = new Set();
      subscribersRef.current.set(type, bucket);
    }
    const wrapped: AnyHandler = (msg) => handler(msg as Extract<ServerMsg, { type: typeof type }>);
    bucket.add(wrapped);
    return () => {
      bucket?.delete(wrapped);
    };
  }, []);

  const manualReconnect = useCallback(() => {
    manualReconnectRef.current();
  }, []);

  const value = useMemo<WsContextValue>(
    () => ({ status, send, subscribe, manualReconnect }),
    [status, send, subscribe, manualReconnect],
  );

  return <WsContext.Provider value={value}>{children}</WsContext.Provider>;
}

function useWsContext(): WsContextValue {
  const ctx = useContext(WsContext);
  if (!ctx) throw new Error('WS hooks must be used inside <WsProvider>');
  return ctx;
}

export function useWs(): { status: WsStatus; manualReconnect: () => void } {
  const { status, manualReconnect } = useWsContext();
  return { status, manualReconnect };
}

export function useWsSend(): (msg: ClientMsg) => boolean {
  return useWsContext().send;
}

export function useWsSubscription<T extends ServerMsgType>(
  type: T,
  handler: HandlerFor<T>,
): void {
  const { subscribe } = useWsContext();
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    const unsub = subscribe(type, (msg) => handlerRef.current(msg));
    return unsub;
  }, [subscribe, type]);
}
