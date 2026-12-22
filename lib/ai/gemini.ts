import { GoogleGenAI } from '@google/genai';

export interface GeminiChatResult {
  reply: string;
  model: string;
}

export interface GeminiProvider {
  generateChatReply(prompt: string): Promise<GeminiChatResult>;
}

export class MissingGeminiApiKeyError extends Error {
  constructor() {
    super('GEMINI_API_KEY is not configured.');
    this.name = 'MissingGeminiApiKeyError';
  }
}

export function getDefaultGeminiChatModel(): string {
  return process.env.GEMINI_CHAT_MODEL?.trim() || 'gemini-3.8-flash';
}

/**
 * Live Google Gemini provider using GEMINI_API_KEY and GEMINI_CHAT_MODEL from environment variables.
 */
export function createGeminiProvider(options?: {
  apiKey?: string;
  modelName?: string;
}): GeminiProvider {
  const apiKey = (options?.apiKey ?? process.env.GEMINI_API_KEY)?.trim();
  if (!apiKey) {
    throw new MissingGeminiApiKeyError();
  }

  const modelName = options?.modelName?.trim() || getDefaultGeminiChatModel();
  const ai = new GoogleGenAI({ apiKey });

  return {
    async generateChatReply(prompt: string): Promise<GeminiChatResult> {
      const response = await ai.models.generateContent({
        model: modelName,
        contents: prompt,
      });

      return {
        reply: response.text || 'No response returned from Gemini.',
        model: modelName,
      };
    },
  };
}

/**
 * Fake provider for automated unit tests (never sends network requests to Google).
 */
export function createFakeGeminiProvider(
  fixedReply = 'FieldLog test assistant reply.',
  modelName = 'fake-gemini-model'
): GeminiProvider {
  return {
    async generateChatReply(): Promise<GeminiChatResult> {
      return {
        reply: fixedReply,
        model: modelName,
      };
    },
  };
}

export async function generateGeminiReply(
  prompt: string,
  provider?: GeminiProvider
): Promise<GeminiChatResult> {
  const activeProvider = provider ?? createGeminiProvider();
  return activeProvider.generateChatReply(prompt);
}
