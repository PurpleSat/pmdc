/* eslint-disable no-console */

import { NextRequest, NextResponse } from 'next/server';

import { getConfig } from '@/lib/config';
import { isInviteCodeRequired } from '@/lib/invite';
import { getPublicTurnstileConfig } from '@/lib/turnstile';

export async function GET(request: NextRequest) {
  console.log('server-config called: ', request.url);

  const config = await getConfig();
  const result = {
    SiteName: config.SiteConfig.SiteName,
    StorageType: process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage',
    AllowRegister: Boolean(config.UserConfig?.AllowRegister),
    RequireInviteCode: isInviteCodeRequired(config),
    Turnstile: getPublicTurnstileConfig(config),
    ServerTime: Date.now(),
    ServerTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  };
  return NextResponse.json(result, {
    headers: { 'Cache-Control': 'no-store' },
  });
}
