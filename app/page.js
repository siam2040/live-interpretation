import Link from 'next/link';

export default function LandingPage() {
  return (
    <main className="shell">
      <section className="card text-center">
        <p className="label">Real-time simultaneous interpretation</p>
        <h1 className="mt-3 text-3xl font-bold tracking-tight sm:text-5xl">
          One event. Every language.
        </h1>
        <p className="mx-auto mt-4 max-w-md text-slate-600">
          Hosts open a room and share a QR code. Listeners scan it and follow the event in the
          language they choose.
        </p>

        <div className="mt-8 grid gap-3 sm:grid-cols-2">
          <Link href="/host" className="btn btn-primary">
            Host an Event
          </Link>
          <Link href="/join" className="btn btn-secondary">
            Join as Listener
          </Link>
        </div>
      </section>
    </main>
  );
}
