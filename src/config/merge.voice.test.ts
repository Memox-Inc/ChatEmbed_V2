import { describe, expect, it } from 'vitest';
import { mergeConfig } from './merge';
import { defaultConfig } from './defaults';

describe('voice option survives the config merge', () => {
  it("keeps voice: 'off' from the page config over server config without it", () => {
    const local = mergeConfig(defaultConfig, { voice: 'off' });
    const merged = mergeConfig(local, { title: 'Acme' });
    expect(merged.voice).toBe('off');
  });
});
