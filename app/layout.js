import './globals.css';

export const metadata = {
  title: 'Live Interpretation',
  description: 'Host an event and let every listener follow it in their own language.',
  applicationName: 'Live Interpretation',
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover', // lets pages pad around the notch and home bar
  themeColor: '#4f46e5',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
