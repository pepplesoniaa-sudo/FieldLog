import { Suspense } from 'react';
import CaptureClient from './CaptureClient';

export default function CapturePage() {
  return (
    <Suspense
      fallback={
        <div
          style={{
            minHeight: '100vh',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: 'var(--color-surface)',
            color: 'var(--color-primary)',
            fontWeight: 600,
          }}
        >
          Loading capture screen...
        </div>
      }
    >
      <CaptureClient />
    </Suspense>
  );
}
