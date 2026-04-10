import type { UserDTO } from '@ai-chat/shared';

// Importing a shared type verifies cross-package TS wiring works at build time.
// The actual authenticated shell lands in sub-project 4.
const _typeCheck: UserDTO | null = null;
void _typeCheck;

export default function App() {
  return (
    <div className="flex h-full items-center justify-center bg-slate-50 text-slate-700">
      <div className="text-center">
        <h1 className="text-2xl font-semibold">AI Chat Dashboard</h1>
        <p className="mt-2 text-sm text-slate-500">Foundation build — full shell lands in sub-project 4.</p>
      </div>
    </div>
  );
}
