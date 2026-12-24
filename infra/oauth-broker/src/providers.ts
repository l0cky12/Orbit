interface Provider {
  authorizeUrl: string;
  tokenUrl: string;
  scopes: readonly string[];
  scopeSeparator: ' ' | ',';
  authorizeParams: Readonly<Record<string, string>>;
}

export const PROVIDERS = {
  google: {
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scopes: [
      'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
      'https://www.googleapis.com/auth/calendar.events.freebusy',
      'https://www.googleapis.com/auth/calendar.events.readonly',
      'https://www.googleapis.com/auth/drive.file',
    ],
    scopeSeparator: ' ',
    // Google sends a refresh token only for offline access, and after the first consent only when consent is forced.
    authorizeParams: { access_type: 'offline', prompt: 'consent' },
  },
  github: {
    authorizeUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    // offline_access asks for tokens that expire and can be refreshed.
    scopes: ['repo', 'read:org', 'read:user', 'offline_access'],
    scopeSeparator: ' ',
    // Without a prompt, GitHub approves a repeated request with no click, so any local program could collect a token silently.
    authorizeParams: { prompt: 'select_account' },
  },
  slack: {
    authorizeUrl: 'https://slack.com/oauth/v2_user/authorize',
    tokenUrl: 'https://slack.com/api/oauth.v2.user.access',
    scopes: ['search:read.public', 'channels:read', 'channels:history', 'users:read', 'chat:write'],
    scopeSeparator: ' ',
    authorizeParams: {},
  },
  linear: {
    authorizeUrl: 'https://linear.app/oauth/authorize',
    tokenUrl: 'https://api.linear.app/oauth/token',
    scopes: ['read', 'write'],
    scopeSeparator: ',',
    authorizeParams: { prompt: 'consent' },
  },
} as const satisfies Record<string, Provider>;

export type ProviderId = keyof typeof PROVIDERS;

export const isProviderId = (value: string): value is ProviderId => Object.hasOwn(PROVIDERS, value);
