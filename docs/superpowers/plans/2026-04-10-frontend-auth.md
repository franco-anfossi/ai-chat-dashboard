# Frontend Auth + Routing + Shell Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the Foundation's empty Vite placeholder into an authenticated React shell with router, protected routes, sidebar, login page, and a typed WebSocket subscription API that parallel feature worktrees can plug into.

**Architecture:** Nested providers (`QueryClientProvider` → `AuthProvider` → `WsProvider` → `RouterProvider`). Auth bootstraps from `localStorage['ai-chat.token']` via `GET /api/auth/me` with explicit loading/unauthed/authed/error states. Router uses `react-router-dom` v7 `createBrowserRouter` with a single `<ProtectedLayout>` parent route gating all feature pages. WebSocket opens after auth hydration, exposes `useWsSubscription<T>(type, handler)` with a typed discriminated-union generic, runs exactly one reconnect on unexpected close, and closes cleanly on logout.

**Tech Stack:** Vite 6, React 19, TypeScript 5.7, Tailwind CSS v4 (CSS-first config, no `tailwind.config.ts`), shadcn/ui (v4-compatible track), `react-router-dom@^7`, `@tanstack/react-query@^5`, `react-hook-form@^7` + `zod@^3` + `@hookform/resolvers@^3`, `sonner@^1`, `lucide-react`.

**Spec:** `docs/superpowers/specs/2026-04-10-frontend-auth-design.md`.

**Conventions:**
- All commands run from repo root unless stated otherwise.
- Package filter: `pnpm --filter @ai-chat/frontend ...`.
- No automated tests in this sub-project (optional per the test spec). Verification is `pnpm --filter @ai-chat/frontend lint` (`tsc --noEmit`) plus manual browser checks in the final task.
- Commits are one-line Conventional Commits, no `Co-Authored-By` trailer.
- Docker compose must be running for manual checks: `docker-compose up` with Postgres on host port 5433 (backend uses 5432 inside the compose network). Seed users: `analyst@acme.test` / `ops@acme.test` / `analyst@globex.test` / `ops@globex.test`, all `password123`.

**Shared types reference (already exist in `shared/src/`):**
- `UserDTO`, `OrgDTO`, `ConversationDTO`, `MessageDTO`, `PromptDTO`, enums — from `@ai-chat/shared`
- `LoginRequest`, `LoginResponse`, `MeResponse`, `ErrorResponse` — from `@ai-chat/shared`
- `ClientMsg`, `ServerMsg` — from `@ai-chat/shared`
- `ServerMsg` variants: `chat.start`, `chat.chunk`, `chat.done`, `chat.error`, `conversation.created`, `conversation.updated`, `pong`
- `ClientMsg` variants: `chat.send`, `ping`

---

## Task 1: Add dependencies

**Files:**
- Modify: `frontend/package.json` (via pnpm add)

- [ ] **Step 1: Install runtime deps**

Run from repo root:
```bash
pnpm --filter @ai-chat/frontend add react-router-dom@^7 @tanstack/react-query@^5 react-hook-form@^7 @hookform/resolvers@^3 zod@^3 sonner@^1 lucide-react@^0.462 class-variance-authority@^0.7 clsx@^2 tailwind-merge@^2
```

- [ ] **Step 2: Install dev deps**

```bash
pnpm --filter @ai-chat/frontend add -D @types/node
```

Rationale: shadcn's path alias requires `node` types on the Vite config side.

- [ ] **Step 3: Verify install**

```bash
pnpm --filter @ai-chat/frontend lint
```
Expected: PASS (no code changed yet; this proves the lockfile is clean).

- [ ] **Step 4: Commit**

```bash
git add frontend/package.json pnpm-lock.yaml
git commit -m "chore(frontend): add react-router, tanstack-query, rhf, zod, sonner deps"
```

---

## Task 2: Configure shadcn for Tailwind v4 and add base components

**Files:**
- Create: `frontend/components.json`
- Create: `frontend/src/lib/utils.ts`
- Modify: `frontend/vite.config.ts` (add `path` alias `@` → `src`)
- Modify: `frontend/tsconfig.json` (verify `@/*` alias present — already configured, confirm)
- Modify: `frontend/src/styles/globals.css` (add shadcn CSS variable theme block)
- Create: `frontend/src/components/ui/button.tsx`
- Create: `frontend/src/components/ui/input.tsx`
- Create: `frontend/src/components/ui/label.tsx`
- Create: `frontend/src/components/ui/card.tsx`
- Create: `frontend/src/components/ui/form.tsx`
- Create: `frontend/src/components/ui/sonner.tsx`
- Create: `frontend/src/components/ui/avatar.tsx`
- Create: `frontend/src/components/ui/dropdown-menu.tsx`
- Create: `frontend/src/components/ui/skeleton.tsx`
- Create: `frontend/src/components/ui/sheet.tsx`

**Important context:** the repo uses Tailwind v4 CSS-first config (`@import "tailwindcss"` in `globals.css`, no `tailwind.config.ts`). The default `shadcn@latest init` still writes a v3-style config and will break the build. Use the v4-compatible track and verify generated files use `@theme` CSS variables, not a JS config.

- [ ] **Step 1: Add Vite path alias**

Update `frontend/vite.config.ts`:
```ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5173,
    host: '0.0.0.0',
    proxy: {
      '/api': { target: 'http://backend:8080', changeOrigin: true },
      '/ws': { target: 'ws://backend:8080', ws: true },
    },
  },
});
```

- [ ] **Step 2: Create `components.json` for shadcn**

Create `frontend/components.json`:
```json
{
  "$schema": "https://ui.shadcn.com/schema.json",
  "style": "new-york",
  "rsc": false,
  "tsx": true,
  "tailwind": {
    "config": "",
    "css": "src/styles/globals.css",
    "baseColor": "slate",
    "cssVariables": true,
    "prefix": ""
  },
  "aliases": {
    "components": "@/components",
    "utils": "@/lib/utils",
    "ui": "@/components/ui",
    "lib": "@/lib",
    "hooks": "@/hooks"
  },
  "iconLibrary": "lucide"
}
```

`"config": ""` (empty string) tells shadcn this project has no JS Tailwind config — it's Tailwind v4 CSS-first.

- [ ] **Step 3: Create `lib/utils.ts`**

Create `frontend/src/lib/utils.ts`:
```ts
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
```

- [ ] **Step 4: Add shadcn theme block to globals.css**

Replace `frontend/src/styles/globals.css` with:
```css
@import "tailwindcss";

@theme inline {
  --color-background: hsl(var(--background));
  --color-foreground: hsl(var(--foreground));
  --color-card: hsl(var(--card));
  --color-card-foreground: hsl(var(--card-foreground));
  --color-popover: hsl(var(--popover));
  --color-popover-foreground: hsl(var(--popover-foreground));
  --color-primary: hsl(var(--primary));
  --color-primary-foreground: hsl(var(--primary-foreground));
  --color-secondary: hsl(var(--secondary));
  --color-secondary-foreground: hsl(var(--secondary-foreground));
  --color-muted: hsl(var(--muted));
  --color-muted-foreground: hsl(var(--muted-foreground));
  --color-accent: hsl(var(--accent));
  --color-accent-foreground: hsl(var(--accent-foreground));
  --color-destructive: hsl(var(--destructive));
  --color-destructive-foreground: hsl(var(--destructive-foreground));
  --color-border: hsl(var(--border));
  --color-input: hsl(var(--input));
  --color-ring: hsl(var(--ring));
  --radius-lg: var(--radius);
  --radius-md: calc(var(--radius) - 2px);
  --radius-sm: calc(var(--radius) - 4px);
}

:root {
  --background: 0 0% 100%;
  --foreground: 222.2 84% 4.9%;
  --card: 0 0% 100%;
  --card-foreground: 222.2 84% 4.9%;
  --popover: 0 0% 100%;
  --popover-foreground: 222.2 84% 4.9%;
  --primary: 222.2 47.4% 11.2%;
  --primary-foreground: 210 40% 98%;
  --secondary: 210 40% 96.1%;
  --secondary-foreground: 222.2 47.4% 11.2%;
  --muted: 210 40% 96.1%;
  --muted-foreground: 215.4 16.3% 46.9%;
  --accent: 210 40% 96.1%;
  --accent-foreground: 222.2 47.4% 11.2%;
  --destructive: 0 84.2% 60.2%;
  --destructive-foreground: 210 40% 98%;
  --border: 214.3 31.8% 91.4%;
  --input: 214.3 31.8% 91.4%;
  --ring: 222.2 84% 4.9%;
  --radius: 0.5rem;
}

@layer base {
  * { border-color: hsl(var(--border)); }
  body { background-color: hsl(var(--background)); color: hsl(var(--foreground)); }
}

html, body, #root { height: 100%; }
body { font-family: system-ui, -apple-system, sans-serif; }
```

- [ ] **Step 5: Add shadcn components via the CLI (v4 track)**

Run from `frontend/` directory. Try the stable channel first; fall back to canary if the stable one errors on Tailwind v4:
```bash
cd frontend
pnpm dlx shadcn@latest add button input label card form sonner avatar dropdown-menu skeleton sheet
cd ..
```

If the CLI prompts to create `tailwind.config.ts`, decline. If it errors about missing config, re-run with `shadcn@canary`:
```bash
cd frontend
pnpm dlx shadcn@canary add button input label card form sonner avatar dropdown-menu skeleton sheet
cd ..
```

**Fallback if both channels fight Tailwind v4:** copy the component source files from `https://ui.shadcn.com/r/styles/new-york/<component>.json` directly into `frontend/src/components/ui/<component>.tsx` and adjust imports to use `@/lib/utils` and `@/components/ui/*`. Install any required `@radix-ui/*` peer dep that the component imports.

- [ ] **Step 6: Verify Radix peer deps installed**

The CLI should auto-install these. If any component file fails to import, run:
```bash
pnpm --filter @ai-chat/frontend add @radix-ui/react-slot @radix-ui/react-label @radix-ui/react-avatar @radix-ui/react-dropdown-menu @radix-ui/react-dialog
```

- [ ] **Step 7: Verify lint**

```bash
pnpm --filter @ai-chat/frontend lint
```
Expected: PASS. If any `ui/*.tsx` file has type errors, fix imports to match `@/lib/utils` and `@/components/ui/*` paths.

- [ ] **Step 8: Commit**

```bash
git add frontend/components.json frontend/vite.config.ts frontend/src/lib/utils.ts frontend/src/styles/globals.css frontend/src/components/ui frontend/package.json pnpm-lock.yaml
git commit -m "chore(frontend): init shadcn with tailwind v4 base components"
```

---

## Task 3: Typed API client

**Files:**
- Create: `frontend/src/lib/api.ts`

- [ ] **Step 1: Write `lib/api.ts`**

Create `frontend/src/lib/api.ts`:
```ts
import type { ErrorResponse, LoginRequest, LoginResponse, MeResponse } from '@ai-chat/shared';

const BASE_URL = import.meta.env.VITE_API_URL ?? '';

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly body: ErrorResponse | null) {
    super(body?.message ?? body?.error ?? `HTTP ${status}`);
    this.name = 'ApiError';
  }
}

// localStorage chosen for test simplicity; XSS tradeoff documented in README.
// httpOnly cookies would require a backend session flow outside this sub-project's scope.
let currentToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  currentToken = token;
}

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (currentToken) headers.Authorization = `Bearer ${currentToken}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (res.status === 401) {
    unauthorizedHandler?.();
  }

  if (!res.ok) {
    let parsed: ErrorResponse | null = null;
    try {
      parsed = (await res.json()) as ErrorResponse;
    } catch {
      parsed = null;
    }
    throw new ApiError(res.status, parsed);
  }

  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  login: (body: LoginRequest) => request<LoginResponse>('POST', '/api/auth/login', body),
  me: () => request<MeResponse>('GET', '/api/auth/me'),
  logout: () => request<void>('POST', '/api/auth/logout'),
};
```

- [ ] **Step 2: Verify lint**

```bash
pnpm --filter @ai-chat/frontend lint
```
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add frontend/src/lib/api.ts
git commit -m "feat(frontend): typed api client with 401 handling"
```

---

## Task 4: Auth context, query client, and provider wiring

**Files:**
- Create: `frontend/src/lib/query.ts`
- Create: `frontend/src/lib/auth-context.tsx`
- Modify: `frontend/src/App.tsx`

- [ ] **Step 1: Create the shared QueryClient**

Create `frontend/src/lib/query.ts`:
```ts
import { QueryClient } from '@tanstack/react-query';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});
```

- [ ] **Step 2: Write the auth context**

Create `frontend/src/lib/auth-context.tsx`:
```tsx
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { UserDTO } from '@ai-chat/shared';
import { ApiError, api, setAuthToken, setUnauthorizedHandler } from './api';

export type AuthStatus = 'loading' | 'unauthed' | 'authed' | 'error';

const TOKEN_KEY = 'ai-chat.token';

interface AuthContextValue {
  status: AuthStatus;
  user: UserDTO | null;
  token: string | null;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  retryBootstrap: () => void;
  handleUnauthorized: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({ children }: AuthProviderProps) {
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [user, setUser] = useState<UserDTO | null>(null);
  const [token, setTokenState] = useState<string | null>(null);

  const applyToken = useCallback((next: string | null) => {
    setTokenState(next);
    setAuthToken(next);
    if (next) {
      localStorage.setItem(TOKEN_KEY, next);
    } else {
      localStorage.removeItem(TOKEN_KEY);
    }
  }, []);

  const clearAuth = useCallback(() => {
    applyToken(null);
    setUser(null);
    setStatus('unauthed');
  }, [applyToken]);

  const handleUnauthorized = useCallback(() => {
    clearAuth();
  }, [clearAuth]);

  const runBootstrap = useCallback(async (existingToken: string) => {
    setStatus('loading');
    setAuthToken(existingToken);
    try {
      const res = await api.me();
      setUser(res.user);
      setTokenState(existingToken);
      setStatus('authed');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        applyToken(null);
        setUser(null);
        setStatus('unauthed');
      } else {
        setStatus('error');
      }
    }
  }, [applyToken]);

  useEffect(() => {
    setUnauthorizedHandler(handleUnauthorized);
    return () => setUnauthorizedHandler(null);
  }, [handleUnauthorized]);

  useEffect(() => {
    const stored = localStorage.getItem(TOKEN_KEY);
    if (!stored) {
      setStatus('unauthed');
      return;
    }
    void runBootstrap(stored);
  }, [runBootstrap]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === TOKEN_KEY && e.newValue === null) {
        clearAuth();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [clearAuth]);

  const login = useCallback(async (email: string, password: string) => {
    const res = await api.login({ email, password });
    applyToken(res.token);
    setUser(res.user);
    setStatus('authed');
  }, [applyToken]);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // Stateless logout; ignore network errors.
    }
    applyToken(null);
    setUser(null);
    setStatus('unauthed');
  }, [applyToken]);

  const retryBootstrap = useCallback(() => {
    const stored = localStorage.getItem(TOKEN_KEY);
    if (stored) void runBootstrap(stored);
    else setStatus('unauthed');
  }, [runBootstrap]);

  const value: AuthContextValue = {
    status,
    user,
    token,
    login,
    logout,
    retryBootstrap,
    handleUnauthorized,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
```

- [ ] **Step 3: Wire providers into `App.tsx`**

Replace `frontend/src/App.tsx`:
```tsx
import { QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, useAuth } from '@/lib/auth-context';
import { queryClient } from '@/lib/query';

function BootstrapDebug() {
  const auth = useAuth();
  return (
    <div className="flex h-full items-center justify-center bg-slate-50 text-slate-700">
      <div className="text-center">
        <h1 className="text-2xl font-semibold">AI Chat Dashboard</h1>
        <p className="mt-2 text-sm text-slate-500">Auth status: {auth.status}</p>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BootstrapDebug />
      </AuthProvider>
    </QueryClientProvider>
  );
}
```

`BootstrapDebug` is a temporary placeholder for this commit only — it gets replaced in Task 9 when the router mounts.

- [ ] **Step 4: Verify lint**

```bash
pnpm --filter @ai-chat/frontend lint
```
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/query.ts frontend/src/lib/auth-context.tsx frontend/src/App.tsx
git commit -m "feat(frontend): auth context with localStorage bootstrap and retry state"
```

---

## Task 5: Placeholder feature pages

**Files:**
- Create: `frontend/src/pages/Resumen.tsx`
- Create: `frontend/src/pages/Conversaciones.tsx`
- Create: `frontend/src/pages/ChatDetail.tsx`
- Create: `frontend/src/pages/Analytics.tsx`
- Create: `frontend/src/pages/Configuracion.tsx`

Each page is a stub rendering a shadcn `Card` so the router has something to mount. Parallel worktrees will replace the body of each file.

- [ ] **Step 1: Create a shared stub component inline in each file**

Create `frontend/src/pages/Resumen.tsx`:
```tsx
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

export default function Resumen() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Resumen</CardTitle>
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground">
        En construcción — sub-proyecto 5.
      </CardContent>
    </Card>
  );
}
```

Create `frontend/src/pages/Conversaciones.tsx`:
```tsx
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

export default function Conversaciones() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Conversaciones</CardTitle>
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground">
        En construcción — sub-proyecto 5.
      </CardContent>
    </Card>
  );
}
```

Create `frontend/src/pages/ChatDetail.tsx`:
```tsx
import { useParams } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

export default function ChatDetail() {
  const { id } = useParams<{ id: string }>();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Chat {id}</CardTitle>
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground">
        En construcción — sub-proyecto 5.
      </CardContent>
    </Card>
  );
}
```

Create `frontend/src/pages/Analytics.tsx`:
```tsx
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

export default function Analytics() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Analytics</CardTitle>
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground">
        En construcción — sub-proyecto 5.
      </CardContent>
    </Card>
  );
}
```

Create `frontend/src/pages/Configuracion.tsx`:
```tsx
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

export default function Configuracion() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Configuración</CardTitle>
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground">
        En construcción — sub-proyecto 5.
      </CardContent>
    </Card>
  );
}
```

- [ ] **Step 2: Verify lint**

```bash
pnpm --filter @ai-chat/frontend lint
```
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add frontend/src/pages
git commit -m "feat(frontend): placeholder pages for resumen, conversaciones, analytics, configuracion"
```

---

## Task 6: App shell and sidebar

**Files:**
- Create: `frontend/src/components/Sidebar.tsx`
- Create: `frontend/src/components/AppShell.tsx`

- [ ] **Step 1: Write the Sidebar**

Create `frontend/src/components/Sidebar.tsx`:
```tsx
import { NavLink } from 'react-router-dom';
import { BarChart3, LayoutDashboard, LogOut, MessageSquareText, MessagesSquare, Settings } from 'lucide-react';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAuth } from '@/lib/auth-context';
import { cn } from '@/lib/utils';

const NAV = [
  { to: '/resumen', label: 'Resumen', icon: LayoutDashboard },
  { to: '/conversaciones', label: 'Conversaciones', icon: MessagesSquare },
  { to: '/analytics', label: 'Analytics', icon: BarChart3 },
  { to: '/configuracion', label: 'Configuración', icon: Settings },
] as const;

function initials(name: string): string {
  return name
    .split(' ')
    .map((part) => part[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();
}

export function Sidebar() {
  const { user, logout } = useAuth();
  return (
    <aside className="flex h-full flex-col border-r bg-background">
      <div className="flex items-center gap-2 px-6 py-5">
        <MessageSquareText className="size-6 text-primary" />
        <span className="text-lg font-semibold">AI Chat</span>
      </div>

      <nav className="flex-1 space-y-1 px-3">
        {NAV.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            className={({ isActive }) =>
              cn(
                'flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors',
                isActive
                  ? 'bg-accent text-accent-foreground'
                  : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
              )
            }
          >
            <Icon className="size-4" />
            {label}
          </NavLink>
        ))}
      </nav>

      {user && (
        <div className="border-t p-3">
          <DropdownMenu>
            <DropdownMenuTrigger className="flex w-full items-center gap-3 rounded-md p-2 text-left hover:bg-accent/50">
              <Avatar className="size-9">
                <AvatarFallback>{initials(user.name)}</AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{user.name}</div>
                <div className="truncate text-xs text-muted-foreground">{user.orgName}</div>
              </div>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem onSelect={() => void logout()}>
                <LogOut className="mr-2 size-4" />
                Cerrar sesión
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </aside>
  );
}
```

- [ ] **Step 2: Write the AppShell**

Create `frontend/src/components/AppShell.tsx`:
```tsx
import { useState, type ReactNode } from 'react';
import { Menu } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet';
import { Sidebar } from './Sidebar';

export function AppShell({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="h-full md:grid md:grid-cols-[260px_1fr]">
      <div className="hidden md:block">
        <Sidebar />
      </div>

      <div className="flex h-full flex-col">
        <div className="flex items-center gap-2 border-b px-4 py-3 md:hidden">
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Abrir menú">
                <Menu className="size-5" />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-[260px] p-0">
              <Sidebar />
            </SheetContent>
          </Sheet>
          <span className="text-sm font-semibold">AI Chat</span>
        </div>
        <main className="flex-1 overflow-auto bg-muted/20 p-6">{children}</main>
      </div>
    </div>
  );
}
```

- [ ] **Step 3: Verify lint**

```bash
pnpm --filter @ai-chat/frontend lint
```
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/components/Sidebar.tsx frontend/src/components/AppShell.tsx
git commit -m "feat(frontend): app shell and sidebar with logout dropdown"
```

---

## Task 7: Login page

**Files:**
- Create: `frontend/src/pages/Login.tsx`

- [ ] **Step 1: Write the login page**

Create `frontend/src/pages/Login.tsx`:
```tsx
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Eye, EyeOff, Loader2, MessageSquareText } from 'lucide-react';
import { Navigate, useLocation } from 'react-router-dom';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';

const schema = z.object({
  email: z.string().email('Email inválido'),
  password: z.string().min(1, 'Contraseña requerida'),
});
type FormValues = z.infer<typeof schema>;

const SEED_USERS = [
  'analyst@acme.test',
  'ops@acme.test',
  'analyst@globex.test',
  'ops@globex.test',
];

export default function Login() {
  const { login, status } = useAuth();
  const location = useLocation();
  const [showPassword, setShowPassword] = useState(false);

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { email: '', password: '' },
  });

  useEffect(() => {
    document.title = 'Iniciar sesión — AI Chat Dashboard';
  }, []);

  if (status === 'authed') {
    const from = (location.state as { from?: { pathname: string } } | null)?.from?.pathname;
    return <Navigate to={from ?? '/resumen'} replace />;
  }

  async function onSubmit(values: FormValues) {
    try {
      await login(values.email, values.password);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        toast.error('Email o contraseña incorrectos');
      } else {
        toast.error('No pudimos iniciar sesión. Inténtalo de nuevo.');
      }
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-muted/30 p-4">
      <Card className="w-full max-w-sm">
        <CardHeader className="items-center space-y-2 text-center">
          <div className="flex items-center gap-2">
            <MessageSquareText className="size-6 text-primary" />
            <span className="text-lg font-semibold">AI Chat Dashboard</span>
          </div>
          <CardTitle className="text-xl font-semibold">Iniciar sesión</CardTitle>
        </CardHeader>
        <CardContent>
          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
              <FormField
                control={form.control}
                name="email"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Email</FormLabel>
                    <FormControl>
                      <Input type="email" autoComplete="email" placeholder="tu@empresa.test" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="password"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Contraseña</FormLabel>
                    <FormControl>
                      <div className="relative">
                        <Input
                          type={showPassword ? 'text' : 'password'}
                          autoComplete="current-password"
                          {...field}
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((v) => !v)}
                          className="absolute inset-y-0 right-2 flex items-center text-muted-foreground hover:text-foreground"
                          aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                        >
                          {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                        </button>
                      </div>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <Button type="submit" className="w-full" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting && <Loader2 className="mr-2 size-4 animate-spin" />}
                Iniciar sesión
              </Button>
            </form>
          </Form>

          <details className="mt-6 rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
            <summary className="cursor-pointer font-medium">Usuarios de prueba</summary>
            <ul className="mt-2 space-y-1">
              {SEED_USERS.map((email) => (
                <li key={email}>
                  <code>{email}</code>
                </li>
              ))}
              <li>
                Contraseña: <code>password123</code>
              </li>
            </ul>
          </details>
        </CardContent>
      </Card>
    </div>
  );
}
```

- [ ] **Step 2: Verify lint**

```bash
pnpm --filter @ai-chat/frontend lint
```
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add frontend/src/pages/Login.tsx
git commit -m "feat(frontend): login page with seed-user disclosure"
```

---

## Task 8: Router with protected layout, error boundary, and provider wire-up

**Files:**
- Create: `frontend/src/router.tsx`
- Modify: `frontend/src/App.tsx`

- [ ] **Step 1: Write `router.tsx`**

Create `frontend/src/router.tsx`:
```tsx
import { createBrowserRouter, Navigate, Outlet, useLocation, useRouteError } from 'react-router-dom';
import { Toaster } from '@/components/ui/sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { AppShell } from '@/components/AppShell';
import { useAuth } from '@/lib/auth-context';
import Login from '@/pages/Login';
import Resumen from '@/pages/Resumen';
import Conversaciones from '@/pages/Conversaciones';
import ChatDetail from '@/pages/ChatDetail';
import Analytics from '@/pages/Analytics';
import Configuracion from '@/pages/Configuracion';

function CenteredMessage({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="w-full max-w-sm">{children}</div>
    </div>
  );
}

function BootstrapLoading() {
  return (
    <CenteredMessage>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Cargando sesión…</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-2/3" />
        </CardContent>
      </Card>
    </CenteredMessage>
  );
}

function BootstrapErrorScreen() {
  const { retryBootstrap } = useAuth();
  return (
    <CenteredMessage>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">No pudimos conectar con el servidor</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Revisa tu conexión y vuelve a intentarlo. Tu sesión sigue activa.
          </p>
          <Button onClick={retryBootstrap} className="w-full">
            Reintentar
          </Button>
        </CardContent>
      </Card>
    </CenteredMessage>
  );
}

function ProtectedLayout() {
  const { status } = useAuth();
  const location = useLocation();

  if (status === 'loading') return <BootstrapLoading />;
  if (status === 'error') return <BootstrapErrorScreen />;
  if (status === 'unauthed') {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }
  return (
    <AppShell>
      <Outlet />
    </AppShell>
  );
}

function RouteErrorBoundary() {
  const error = useRouteError();
  console.error('Route error:', error);
  return (
    <CenteredMessage>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Algo salió mal</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Ocurrió un error inesperado al renderizar esta vista.
          </p>
          <Button onClick={() => window.location.reload()} className="w-full">
            Recargar
          </Button>
        </CardContent>
      </Card>
    </CenteredMessage>
  );
}

function NotFound() {
  return (
    <CenteredMessage>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Página no encontrada</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">La ruta solicitada no existe.</p>
        </CardContent>
      </Card>
    </CenteredMessage>
  );
}

export const router = createBrowserRouter([
  {
    path: '/login',
    element: <Login />,
  },
  {
    path: '/',
    element: <ProtectedLayout />,
    errorElement: <RouteErrorBoundary />,
    children: [
      { index: true, element: <Navigate to="/resumen" replace /> },
      { path: 'resumen', element: <Resumen /> },
      { path: 'conversaciones', element: <Conversaciones /> },
      { path: 'conversaciones/:id', element: <ChatDetail /> },
      { path: 'analytics', element: <Analytics /> },
      { path: 'configuracion', element: <Configuracion /> },
      { path: '*', element: <NotFound /> },
    ],
  },
]);

export function RouterToaster() {
  return <Toaster position="top-right" richColors />;
}
```

- [ ] **Step 2: Replace `App.tsx` with the full provider tree (minus WS, added in Task 9)**

Replace `frontend/src/App.tsx`:
```tsx
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from 'react-router-dom';
import { AuthProvider } from '@/lib/auth-context';
import { queryClient } from '@/lib/query';
import { router, RouterToaster } from '@/router';

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <RouterProvider router={router} />
        <RouterToaster />
      </AuthProvider>
    </QueryClientProvider>
  );
}
```

- [ ] **Step 3: Verify lint**

```bash
pnpm --filter @ai-chat/frontend lint
```
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/router.tsx frontend/src/App.tsx
git commit -m "feat(frontend): router with protected layout and route error boundary"
```

---

## Task 9: WebSocket context with typed subscription API

**Files:**
- Create: `frontend/src/lib/ws-context.tsx`
- Modify: `frontend/src/App.tsx`

- [ ] **Step 1: Write the WS context**

Create `frontend/src/lib/ws-context.tsx`:
```tsx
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
  send: (msg: ClientMsg) => void;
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
        // Superseded by a newer socket; ignore.
        return;
      }
      socketRef.current = null;

      if (event.code === CLOSE_CODE_AUTH_FAIL) {
        setStatus('closed');
        handleUnauthorized();
        return;
      }

      if (!reconnectAttemptedRef.current && authStatus === 'authed') {
        reconnectAttemptedRef.current = true;
        setStatus('closed');
        openSocket(authToken);
        return;
      }

      setStatus('error');
    };
  }, [authStatus, closeSocket, dispatch, handleUnauthorized]);

  manualReconnectRef.current = () => {
    if (authStatus !== 'authed' || !token) return;
    reconnectAttemptedRef.current = false;
    openSocket(token);
  };

  // Open / close lifecycle driven by auth status.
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

  // Ping loop while socket is open.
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
      sock.send(JSON.stringify(msg));
      return;
    }
    if (status === 'connecting') {
      sendQueueRef.current.push(msg);
      return;
    }
    console.warn('[ws] dropping message; socket not open', msg);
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

export function useWsSend(): (msg: ClientMsg) => void {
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
```

- [ ] **Step 2: Wire `WsProvider` into `App.tsx`**

Replace `frontend/src/App.tsx`:
```tsx
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from 'react-router-dom';
import { AuthProvider } from '@/lib/auth-context';
import { WsProvider } from '@/lib/ws-context';
import { queryClient } from '@/lib/query';
import { router, RouterToaster } from '@/router';

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <WsProvider>
          <RouterProvider router={router} />
          <RouterToaster />
        </WsProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}
```

Note on lifecycle ordering: the WS effect watches `authStatus` and `token`. When `logout()` clears auth state, the effect fires its cleanup function (`closeSocket(1000, 'unauthed')`) synchronously during the next React render, so the socket closes with a clean code before the provider state reflects the unauthed transition. No separate "before logout" hook is needed.

- [ ] **Step 3: Verify lint**

```bash
pnpm --filter @ai-chat/frontend lint
```
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/lib/ws-context.tsx frontend/src/App.tsx
git commit -m "feat(frontend): websocket context with typed subscription api"
```

---

## Task 10: README update

**Files:**
- Modify: `README.md` (add a Frontend Auth section)

- [ ] **Step 1: Append the frontend auth section**

Add a new section to `README.md` (place it after the existing architecture/setup content — if no such section yet exists, append at the end). Exact content:

```markdown
## Frontend Auth & WebSocket Contract

The frontend shell lives in `frontend/src/` and exposes three pieces parallel feature views plug into:

### Auth context — `@/lib/auth-context`

```ts
const { status, user, token, login, logout } = useAuth();
```

- `status`: `'loading' | 'unauthed' | 'authed' | 'error'`
- `login(email, password)` throws `ApiError` on failure
- `logout()` closes the WebSocket, clears the token, and navigates to `/login`
- 401 from any `lib/api.ts` call triggers a centralized logout

Token is stored in `localStorage['ai-chat.token']`. This accepts an XSS tradeoff in exchange for test simplicity; httpOnly cookies would require a backend session flow outside this sub-project's scope.

### WebSocket context — `@/lib/ws-context`

```ts
const sendMsg = useWsSend();
useWsSubscription('chat.chunk', (msg) => { /* msg typed as the chat.chunk variant */ });
const { status } = useWs();
```

- One authenticated socket per session, opened after auth hydration succeeds
- `useWsSubscription<T>(type, handler)` is generic over `ServerMsg['type']` — handlers receive the narrowed variant
- Close code 1008 → forced logout
- Any other unexpected close → exactly one immediate reconnect, then a banner
- Logout closes the socket cleanly before clearing auth state

### Routes

Protected routes live under `/` with `<ProtectedLayout>` as the gate:

| Path | Component |
|---|---|
| `/login` | public login page |
| `/resumen` | KPIs (stub → sub-project 5) |
| `/conversaciones` | list (stub) |
| `/conversaciones/:id` | chat detail (stub) |
| `/analytics` | charts (stub) |
| `/configuracion` | settings (stub) |

### Seed users (all password `password123`)

- `analyst@acme.test`, `ops@acme.test` — Acme Corp
- `analyst@globex.test`, `ops@globex.test` — Globex Inc
```

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "docs: readme section on frontend auth flow and ws contract"
```

---

## Task 11: Manual verification

No code changes in this task — just running the app and walking through the verification checklist from the spec. Do not commit anything.

- [ ] **Step 1: Confirm Docker stack is running**

```bash
docker-compose ps
```
Expected: `postgres`, `backend`, `frontend` (at minimum) all `healthy` / `Up`. If not, run `docker-compose up -d` and wait for `backend` to become healthy.

If this is a fresh Postgres volume, apply migrations and seed:
```bash
docker-compose exec backend pnpm db:migrate
docker-compose exec backend pnpm db:seed
```

- [ ] **Step 2: Final lint pass**

```bash
pnpm --filter @ai-chat/frontend lint
```
Expected: PASS.

- [ ] **Step 3: Walk the checklist in a browser at `http://localhost:5173`**

Check each item. Any failure → open an issue, fix in a new task, re-run from this step:

1. Unauthed hit on `/` → redirects to `/login`.
2. Invalid creds → red toast "Email o contraseña incorrectos", form stays put.
3. Valid creds (`analyst@acme.test` / `password123`) → lands on `/resumen` stub, sidebar visible, user card shows the name and "Acme Corp".
4. Click each nav link in the sidebar → URL and active highlight update correctly.
5. Hard refresh on `/analytics` → briefly shows the skeleton loading card, then stays on `/analytics` after `/me` rehydrates.
6. Test 401-forced logout: in the browser console, paste a token-invalidating probe that uses the app's own client path:
   ```js
   localStorage.setItem('ai-chat.token', 'bogus');
   await fetch('/api/auth/me', { headers: { Authorization: 'Bearer bogus' } });
   ```
   Then click any nav link — any subsequent request will hit the 401 path inside `lib/api.ts` and kick to `/login`. (This verifies `setUnauthorizedHandler` wiring end-to-end.)
7. Open two tabs on `/resumen`. In tab A click "Cerrar sesión". Tab B should log out too via the `storage` event, returning to `/login`.
8. Log back in. Open DevTools → Network → WS. Confirm exactly one WebSocket connection to `/ws?token=...` is open. Click "Cerrar sesión" — the WS connection closes with code `1000`.
9. Open the browser console and walk through login → navigate all routes → logout. No React warnings, no unhandled promise rejections.

- [ ] **Step 4: If every item passes, the sub-project is done**

Do not merge to `develop` without explicit confirmation from the user. Branch stays as `feature/frontend-auth` awaiting `superpowers:finishing-a-development-branch`.
