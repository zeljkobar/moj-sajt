import 'server-only';
import { cookies } from 'next/headers';

export async function backend<T>(path: string): Promise<T> {
  const jar = await cookies();
  const session = jar.get('summa.dev.sid');
  const response = await fetch('http://127.0.0.1:3101/api/' + path, {
    headers: session
      ? { Cookie: session.name + '=' + encodeURIComponent(session.value) }
      : {},
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('API trenutno nije dostupan.');
  return response.json();
}

export async function currentUser() {
  const jar = await cookies();
  if (!jar.has('summa.dev.sid')) return null;
  const result = await backend<{
    authenticated: boolean;
    user?: { ime?: string; username: string };
  }>('check-auth');
  return result.authenticated ? result.user : null;
}
