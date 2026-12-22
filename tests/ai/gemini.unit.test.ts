import { describe, expect, it } from 'vitest';
import {
  createFakeGeminiProvider,
  createGeminiProvider,
  generateGeminiReply,
  MissingGeminiApiKeyError,
} from '@/lib/ai/gemini';

describe('Gemini client helper (lib/ai/gemini.ts)', () => {
  it('throws MissingGeminiApiKeyError when GEMINI_API_KEY is empty', () => {
    expect(() => createGeminiProvider({ apiKey: '' })).toThrow(MissingGeminiApiKeyError);
  });

  it('generates chat replies cleanly through the fake provider without calling Google', async () => {
    const fake = createFakeGeminiProvider('Reports are saved offline first.', 'gemini-test');
    const result = await generateGeminiReply('How do offline reports work?', fake);

    expect(result).toEqual({
      reply: 'Reports are saved offline first.',
      model: 'gemini-test',
    });
  });
});
