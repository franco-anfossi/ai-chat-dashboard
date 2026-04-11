# Frontend Auth + Routing + Shell Design — AI Chat Dashboard

**Date:** 2026-04-10
**Sub-project:** 4 of 7 (Frontend auth, routing, shell, WS context)
**Status:** Design approved, awaiting implementation plan
**Builds on:** `2026-04-09-foundation-design.md`

---

## 1. Context

This sub-project turns the Foundation's empty Vite placeholder into the authenticated shell every feature view will render into. The backend already exposes `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout`, and a `/ws` endpoint that authenticates via `?token=<jwt>` on upgrade (see Foundation §6 and §8). Feature worktrees (chat streaming, analytics, CRUD views) are being built in parallel and will plug into the auth context, router, and WebSocket subscription API this sub-project defines.

**Scope boundary:** login page, auth context, protected-route wrapper, router with placeholder routes for every feature view, logout, stateless 24h JWT expiry handling, layout shell with sidebar, WebSocket connection management via context. No feature view internals. No tests (frontend testing is optional per the test spec; the tenancy integration test lives on the backend side).

**Non-goals:**
- Feature view implementations (sub-project 5)
- Refresh tokens, httpOnly cookies, or any auth flow beyond the Foundation-defined stateless JWT
- Automated UI tests
- i18n infrastructure — strings are hardcoded Spanish per the mockup

## 2. Architecture at a glance

Single `<App>` tree with nested providers:

```
<QueryClientProvider>
  <AuthProvider>
    <WsProvider>
      <RouterProvider router={router} />
    </WsProvider>
  </AuthProvider>
</QueryClientProvider>
```

- **QueryClientProvider** is outermost so any provider can use TanStack Query if needed.
- **AuthProvider** is above WsProvider so the socket can react to auth state.
- **WsProvider** is above the router so every protected route can subscribe to messages.
- **RouterProvider** mounts last; the router reads auth status from context to gate routes.

## 3. File additions

All paths under `frontend/src/`:

```
lib/
  api.ts                 # typed fetch client, ApiError, 401 handling
  auth-context.tsx       # AuthProvider, useAuth, token storage helpers
  ws-context.tsx         # WsProvider, useWs, useWsSend, useWsSubscription
  query.ts               # shared QueryClient
router.tsx               # createBrowserRouter tree + RouteErrorBoundary
pages/
  Login.tsx              # full implementation
  Resumen.tsx            # stub
  Conversaciones.tsx     # stub
  ChatDetail.tsx         # stub
  Analytics.tsx          # stub
  Configuracion.tsx      # stub
components/
  AppShell.tsx           # sidebar + main grid layout
  Sidebar.tsx            # brand, nav links, user card
  ui/                    # shadcn primitives (see §4)
```

`App.tsx` is replaced with the provider tree; `main.tsx` stays as-is.

## 4. Dependencies & shadcn setup

**New dependencies:**

- `react-router-dom@^7`
- `@tanstack/react-query@^5`
- `react-hook-form@^7`
- `@hookform/resolvers@^3`
- `zod@^3`
- `sonner@^1`
- shadcn runtime deps pulled in automatically by the CLI: `class-variance-authority`, `clsx`, `tailwind-merge`, `lucide-react`, relevant `@radix-ui/*` packages

**shadcn with Tailwind v4:** the default `shadcn@latest init` still assumes Tailwind v3 and will write a `tailwind.config.ts` the project does not want. This repo uses Tailwind v4's CSS-first config (`@import "tailwindcss"` in `styles/globals.css`, `@theme` blocks for variables, no JS config file). Use the v4-compatible track (`shadcn@canary` at time of writing; verify current stable channel before running) and confirm generated components land with `@theme` CSS-variable tokens rather than a JS config. If the CLI fights v4, copy component source from the shadcn registry directly and adjust imports — faster than debugging the generator.

**Initial component set:** `button`, `input`, `label`, `card`, `form`, `sonner`, `avatar`, `dropdown-menu`, `skeleton`, `sheet`. Feature sub-projects add their own.

## 5. Auth context & bootstrap

**State shape:**

```ts
type AuthStatus = 'loading' | 'unauthed' | 'authed' | 'error';

interface AuthState {
  status: AuthStatus;
  user: UserDTO | null;  // from @ai-chat/shared
  token: string | null;
}
```

**Exposed hook:** `useAuth()` returns `{ status, user, token, login, logout, retryBootstrap, handleUnauthorized }`.

**Bootstrap flow** (runs once in `AuthProvider` mount effect):

1. Read `localStorage['ai-chat.token']`.
2. **No token** → `status = 'unauthed'`, render router. `/login` is public; protected routes will redirect anyone who lands on them.
3. **Token present** → `status = 'loading'`, call `GET /api/auth/me` with bearer:
   - **200** → `status = 'authed'`, `user = res.user`, render router.
   - **401** → clear token, `status = 'unauthed'`, render router.
   - **Network error or 5xx** → `status = 'error'`. Render a tiny retry screen ("No pudimos conectar con el servidor — [Reintentar]"). The retry button re-runs step 3 and does **not** clear the token. Rationale: landing on `/login` after a flaky network refresh is infuriating; preserving the token lets recovery be a single click.

**Login action:** `login(email, password)` → `POST /api/auth/login` → stash token in `localStorage` and in the `api.ts` module-level ref → set `user` and `status = 'authed'`. Throws `ApiError` on failure so the form can render field-level errors / toasts.

**Logout action:** `logout()` closes the WebSocket first (`ws.close(1000, 'logout')`), fires `POST /api/auth/logout` without awaiting, clears the token, sets `status = 'unauthed'`, and navigates to `/login`. Closing the socket before clearing auth ensures the server sees a clean disconnect.

**Cross-tab sync:** `AuthProvider` attaches a `storage` event listener. If another tab sets `ai-chat.token` to `null`, this tab calls `handleUnauthorized()` to log out too.

**401 from any authed call:** `lib/api.ts` calls `handleUnauthorized()` before throwing on 401. One stale-token response anywhere in the app triggers a clean, centralized logout.

**Token storage note:** a one-line comment above the localStorage access acknowledges the XSS tradeoff:

```ts
// localStorage chosen for test simplicity; XSS tradeoff documented in README.
// httpOnly cookies would require a backend session flow outside this sub-project's scope.
```

## 6. Router & protected route

**`router.tsx`** uses `createBrowserRouter`. Two top-level routes:

- **`/login`** → `<Login />` — public. Redirects to `/resumen` (or `location.state?.from`) if the visitor is already authed.
- **`/`** → `<ProtectedLayout />` — the auth gate. Renders `<AppShell><Outlet/></AppShell>` for authed visitors, redirects to `/login` otherwise. All feature routes are children:

| Child path | Element | Notes |
|---|---|---|
| *(index)* | `<Navigate to="/resumen" replace />` | landing page when authed |
| `resumen` | `<Resumen />` | stub |
| `conversaciones` | `<Conversaciones />` | stub |
| `conversaciones/:id` | `<ChatDetail />` | stub |
| `analytics` | `<Analytics />` | stub |
| `configuracion` | `<Configuracion />` | stub |
| `*` | inline `<NotFound />` | tiny component, no separate file |

**`<ProtectedLayout>` logic:**

- `status === 'loading'` → full-screen shadcn `Skeleton` centered in a card.
- `status === 'error'` → same retry screen used in bootstrap.
- `status === 'unauthed'` → `<Navigate to="/login" replace state={{ from: location }} />`.
- `status === 'authed'` → render `<AppShell><Outlet /></AppShell>`.

**Post-login redirect:** `<Login>` reads `location.state?.from` and `<Navigate replace>`s there on success; falls back to `/resumen`.

**Route error boundary:** the protected layout route sets `errorElement: <RouteErrorBoundary />`. `RouteErrorBoundary` is ~20 lines: reads `useRouteError()`, renders "Algo salió mal" + reload button. React Router v7's built-in error element is the idiomatic place for this — no separate provider-level `<ErrorBoundary>` is needed. A crash in one feature view shows the boundary inside the shell instead of blanking the whole app.

## 7. AppShell & Sidebar

**`<AppShell>`** is a CSS grid: `grid-cols-[260px_1fr]` on desktop. Left column is the sidebar; right column is a scrollable padded container rendering `<Outlet/>`. On ≤768px the sidebar hides and a thin top bar with a hamburger button opens a shadcn `Sheet` containing the same sidebar content.

**`<Sidebar>` contents (top to bottom):**

1. Brand lockup — product name + lucide `MessageSquareText` mark (placeholder; sub-project 5 may swap).
2. Nav list — one `NavLink` per protected route. Active state via NavLink's `isActive`. Icons from lucide:
   - Resumen — `LayoutDashboard`
   - Conversaciones — `MessagesSquare`
   - Analytics — `BarChart3`
   - Configuración — `Settings`
3. Spacer (`flex-1`).
4. User card — avatar (shadcn `Avatar` with fallback initials) + user name + org name. Clicking opens a `DropdownMenu` with a single "Cerrar sesión" item that calls `auth.logout()`.

Sidebar consumes `user` from `useAuth()`. Everything else is presentational.

**Placeholder page stubs:** each of `Resumen.tsx`, `Conversaciones.tsx`, `ChatDetail.tsx`, `Analytics.tsx`, `Configuracion.tsx` exports a default component rendering a shadcn `Card` with the page title and "En construcción — sub-proyecto 5". Exactly enough structure for parallel worktrees to open the file and start filling it in without touching the router.

## 8. WebSocket context — the parallel-worktree contract

**`lib/ws-context.tsx` exports:**

```ts
type WsStatus = 'idle' | 'connecting' | 'open' | 'closed' | 'error';

export function WsProvider({ children }: { children: ReactNode }): JSX.Element;
export function useWs(): { status: WsStatus };
export function useWsSend(): (msg: ClientMsg) => void;
export function useWsSubscription<T extends ServerMsg['type']>(
  type: T,
  handler: (msg: Extract<ServerMsg, { type: T }>) => void,
): void;
```

`ClientMsg` and `ServerMsg` are imported from `@ai-chat/shared/ws-protocol`. The generic on `useWsSubscription` narrows the handler's `msg` argument to the exact discriminated-union variant — feature views get full type safety with zero casts.

**Provider internals:**

- `useRef<WebSocket | null>` — the live socket.
- `useRef<Map<ServerMsg['type'], Set<Handler>>>` — subscribers, keyed by message type.
- `useWsSubscription` adds the handler on mount and removes it in the effect cleanup. No stale handlers after unmount.
- On inbound message: `JSON.parse`, read `type`, invoke every handler in that bucket. Parse failures log once and drop.
- `useWsSend` queues messages while `status === 'connecting'`, flushes the queue on open, drops with a `console.warn` if `closed`/`error` (feature views will show their own UI state).

**Lifecycle rules:**

1. **Open trigger** — a `useEffect` watches `auth.status`. Transition to `'authed'` → construct `${VITE_WS_URL}?token=${encodeURIComponent(token)}` and open. Any other auth status → no-op. The socket opens only after auth hydration succeeds, never during.
2. **Server close code 1008** (backend's "auth failed" signal per Foundation §8) → call `auth.handleUnauthorized()`. No reconnect.
3. **Any other unexpected close** → status `'closed'`, attempt **exactly one** immediate reconnect. If that also closes abnormally → status `'error'` and render a small banner inside `<AppShell>`: "Conexión en tiempo real perdida — [Reintentar]". The button triggers one more manual attempt. **No exponential backoff loop** — this is a local dashboard for a test; a loop would mask real bugs.
4. **Logout** — `auth.logout()` closes the socket with code `1000, 'logout'` before clearing token and state. Server sees a clean disconnect.
5. **Ping/pong** — 30s `setInterval` sends `{type:'ping'}` while the socket is open. No heartbeat timeout enforcement; the single-retry-on-close policy is enough.

**Token in URL:** URL-encoded via `encodeURIComponent` even though standard JWTs are URL-safe — defense in depth against non-standard tokens.

## 9. `lib/api.ts` — typed fetch client

Small, no generated client, no fetch library.

```ts
export class ApiError extends Error {
  constructor(public status: number, public body: ErrorResponse | null) {
    super(body?.message ?? body?.error ?? `HTTP ${status}`);
  }
}

let currentToken: string | null = null;
export function setAuthToken(token: string | null): void;
export function setUnauthorizedHandler(fn: () => void): void;

async function request<T>(method: string, path: string, body?: unknown): Promise<T>;
```

**`request` behavior:**

- URL: `${import.meta.env.VITE_API_URL}${path}`.
- Headers: `Authorization: Bearer ${currentToken}` if token present; `Content-Type: application/json` when body present.
- Parses JSON response (or returns `undefined as T` for 204).
- Non-2xx → builds `ApiError` from parsed `ErrorResponse` (from `@ai-chat/shared`).
- **On 401** → invokes the registered unauthorized handler before throwing, so stale-token responses anywhere in the app trigger a centralized logout.

**Token indirection rationale:** `api.ts` holds its own module-level `currentToken` ref that `AuthProvider` updates via `setAuthToken`. Avoids a circular import between `api.ts` and `auth-context.tsx` and keeps the client usable from non-React code if we ever need it.

**Exported surface:**

```ts
export const api = {
  login: (body: LoginRequest) => request<LoginResponse>('POST', '/api/auth/login', body),
  me:    ()                   => request<MeResponse>('GET',  '/api/auth/me'),
  logout:()                   => request<void>('POST', '/api/auth/logout'),
};
```

All request/response types are imported from `@ai-chat/shared/api-types`. Later sub-projects extend `api` with `api.conversations.list()`, `api.analytics.summary()`, etc. — one module, grows by feature, every shape lives in `@ai-chat/shared`.

## 10. Login page

**`pages/Login.tsx`** layout: centered shadcn `Card` with brand lockup above the form.

**Form:** `react-hook-form` + `zod` resolver.

```ts
const schema = z.object({
  email: z.string().email('Email inválido'),
  password: z.string().min(1, 'Contraseña requerida'),
});
```

Password validation is intentionally minimal — the backend is authoritative on credential correctness.

**Fields:**
- `email` — `Input type="email"`
- `password` — `Input type="password"` with a lucide `Eye`/`EyeOff` toggle button

**Submit:**
- Button shows a spinner via `form.formState.isSubmitting`, disabled when the form is invalid.
- Calls `auth.login(email, password)`. On `ApiError`:
  - `status === 401` → `sonner` toast "Email o contraseña incorrectos"
  - otherwise → toast "No pudimos iniciar sesión. Inténtalo de nuevo."

**Already-authed redirect:** a `useEffect` checks `auth.status === 'authed'` and `<Navigate replace>`s to `location.state?.from ?? '/resumen'`.

**Seed-user disclosure:** a small `<details>` element below the form titled "Usuarios de prueba" lists the four seed users from Foundation §6 with the shared `password123`. Trivial convenience for reviewers, trivial to remove later.

## 11. Verification checklist

No automated tests in this sub-project (testing is optional per the test spec; the backend carries the tenancy integration test). Manual verification before calling the sub-project done:

1. `pnpm --filter @ai-chat/frontend lint` passes (`tsc --noEmit`).
2. `pnpm --filter @ai-chat/frontend build` passes.
3. `docker-compose up` → navigate to `localhost:5173`:
   - Unauthed `/` → redirects to `/login`.
   - Invalid creds → toast, stays on page.
   - Valid seed creds (`analyst@acme.test` / `password123`) → lands on `/resumen` stub. Sidebar visible. User card shows the user name and "Acme Corp".
   - Hard refresh on `/analytics` → stays on `/analytics` after `/me` rehydrates.
   - DevTools → delete `ai-chat.token` from localStorage, trigger any API call → kicked to `/login`.
   - Click "Cerrar sesión" → returns to `/login`, WS connection closed in the Network tab.
   - Network tab shows exactly one `/ws?token=...` connection opened after login, closed on logout.
   - Open two tabs, log out in one → the other tab logs out via the storage event.
4. Browser console during a full session — no React warnings, no unhandled promise rejections.

## 12. Commit plan

Small Conventional commits, one logical unit per commit, no `Co-Authored-By` trailer:

1. `chore(frontend): add react-router, tanstack-query, rhf, zod, sonner deps`
2. `chore(frontend): init shadcn with tailwind v4 base components`
3. `feat(frontend): typed api client with 401 handling`
4. `feat(frontend): auth context with localStorage bootstrap and retry state`
5. `feat(frontend): router with protected layout and route error boundary`
6. `feat(frontend): app shell and sidebar with logout dropdown`
7. `feat(frontend): login page with seed-user disclosure`
8. `feat(frontend): websocket context with typed subscription api`
9. `feat(frontend): placeholder pages for resumen, conversaciones, analytics, configuracion`
10. `docs: readme section on frontend auth flow and ws contract`

Every commit compiles standalone. Commits 8 and 9 can swap order if WS wiring needs a placeholder page to exist first.

## 13. Next step

Invoke the `writing-plans` skill to convert this design into a step-by-step implementation plan with explicit checkpoints.
