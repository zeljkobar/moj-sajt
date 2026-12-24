'use client';
import { LogOut } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';

export function Logout() {
  const [error, setError] = useState(false);
  async function logout() {
    setError(false);
    try {
      const response = await fetch('/api/logout', { method: 'POST' });
      if (response.ok && (await response.json()).success) {
        window.location.replace('/prijava');
        return;
      }
    } catch {}
    setError(true);
  }
  return (
    <>
      <Button
        onClick={logout}
        variant="ghost"
        className="text-muted-foreground"
      >
        <LogOut />
        Odjava
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          Odjava nije uspjela. Pokušajte ponovo.
        </p>
      )}
    </>
  );
}
