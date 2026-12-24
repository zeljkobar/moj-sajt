'use client';
import { Button } from '@/components/ui/button';
export default function ErrorPage() {
  return (
    <main className="mx-auto flex min-h-svh max-w-lg flex-col items-start justify-center gap-5 p-8">
      <h1 className="text-3xl">Pregled trenutno nije dostupan</h1>
      <p>Provjerite da li je lokalni server pokrenut i pokušajte ponovo.</p>
      <Button onClick={() => window.location.reload()}>Pokušaj ponovo</Button>
    </main>
  );
}
