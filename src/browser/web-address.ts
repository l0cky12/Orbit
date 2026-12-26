import { z } from 'zod';

export const WebAddress = z
  .url({ protocol: /^https?$/, abort: true })
  .refine((text) => {
    const { username, password } = new URL(text);
    return username === '' && password === '';
  }, 'must not contain a user name or a password');
