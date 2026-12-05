'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

// Same alphabet the server uses for Room IDs (no 0/O/1/I/L).
const ROOM_ID_PATTERN = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;

export default function JoinEntryPage() {
  const router = useRouter();
  const [value, setValue] = useState('');
  const [error, setError] = useState('');

  function submit(event) {
    event.preventDefault();
    if (!ROOM_ID_PATTERN.test(value)) {
      setError('Enter the 6-character Room ID shown on the host screen.');
      return;
    }
    router.push(`/join/${value}`);
  }

  return (
    <main className="shell">
      <section className="card mx-auto max-w-md text-center">
        <h1 className="text-2xl font-bold tracking-tight">Join as Listener</h1>
        <p className="mt-2 text-slate-600">
          Scan the host&apos;s QR code with your camera, or type the Room ID here.
        </p>

        <form onSubmit={submit} className="mt-6" noValidate>
          <label htmlFor="roomId" className="label">
            Room ID
          </label>
          <input
            id="roomId"
            value={value}
            onChange={(e) => {
              setValue(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6));
              setError('');
            }}
            inputMode="text"
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="ABC234"
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'roomId-error' : undefined}
            className="mt-2 w-full rounded-xl border border-slate-300 px-4 py-3 text-center font-mono text-2xl tracking-[0.3em] uppercase placeholder:text-slate-300 focus:border-indigo-500 focus:ring-4 focus:ring-indigo-100 focus:outline-none"
          />
          {error && (
            <p id="roomId-error" className="mt-2 text-sm text-red-600" role="alert">
              {error}
            </p>
          )}
          <button type="submit" className="btn btn-primary mt-4 w-full">
            Join
          </button>
        </form>

        <Link href="/" className="mt-6 inline-block text-sm text-slate-500 hover:text-slate-800">
          Back to home
        </Link>
      </section>
    </main>
  );
}
