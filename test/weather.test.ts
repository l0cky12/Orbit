import { afterEach, expect, it, vi } from 'vitest';
import { Secrets } from '../src/secrets.js';
import { weather } from '../src/weather.js';

const context = { sessionId: 'test', callId: 'weather', scope: null, signal: new AbortController().signal };
const location = { name: 'New York', country_code: 'US', admin1: 'New York', latitude: 40.71, longitude: -74, timezone: 'America/New_York' };
const current = { time: '2026-12-29T23:45', temperature_2m: 38, apparent_temperature: 32, weather_code: 3, wind_speed_10m: 5 };
const daily = { time: ['2026-12-30'], temperature_2m_max: [41], temperature_2m_min: [32], precipitation_probability_max: [79], weather_code: [75] };

afterEach(() => vi.useRealTimers());

it('uses the city date even when the host and observation are a day behind', async () => {
  vi.useFakeTimers({ now: new Date('2026-12-30T05:01Z'), toFake: ['Date'] });
  const lookup = vi.fn(async (url: URL) => JSON.stringify(url.hostname === 'geocoding-api.open-meteo.com' ? { results: [location] } : { current, daily }));
  const tool = weather(new Secrets({}), 2000, undefined, lookup);
  expect(tool.access).toBe('safe');
  const result = await tool.run({ city: 'New York', country: 'US', region: 'New York' }, context);
  expect(result.output).toContain('"localDate":"2026-12-30"');
  expect(lookup.mock.calls[1]?.[0].hostname).toBe('api.open-meteo.com');
  expect(lookup.mock.calls[1]?.[0].searchParams.get('timezone')).toBe('America/New_York');
  vi.setSystemTime(new Date('2026-12-31T05:01Z'));
  await expect(tool.run({ city: 'New York' }, context)).rejects.toThrow('different local date');
});

it('rejects saved secrets, other destinations and unknown cities', async () => {
  const lookup = vi.fn(async () => '{}');
  const tool = weather(new Secrets({ KEY: 'PrivatePlace' }), 2000, undefined, lookup);
  expect(() => tool.check({ city: 'PrivatePlace' }, null)).toThrow('secrets');
  expect(() => tool.check({ city: 'Chicago', url: 'http://localhost' }, null)).toThrow();
  await expect(tool.run({ city: 'Nowhere' }, context)).rejects.toThrow('City not found');
  expect(lookup).toHaveBeenCalledTimes(1);
});
