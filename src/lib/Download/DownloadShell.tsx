'use client';

import React, { useEffect, useState } from 'react';

import { DownloadBubble } from './DownloadBubble';
import { DownloadPanel } from './DownloadPanel';

export function DownloadShell() {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  return (
    <>
      <DownloadBubble />
      {mounted ? <DownloadPanel /> : null}
    </>
  );
}
