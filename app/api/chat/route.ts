import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { generateGeminiReply, MissingGeminiApiKeyError } from '@/lib/ai/gemini';

const chatRequestSchema = z.object({
  message: z
    .string()
    .trim()
    .min(1, 'Message cannot be empty')
    .max(2000, 'Message cannot exceed 2,000 characters'),
});

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.json();
    const parseResult = chatRequestSchema.safeParse(rawBody);

    if (!parseResult.success) {
      return NextResponse.json(
        { error: parseResult.error.issues[0]?.message || 'Invalid request body' },
        { status: 400 }
      );
    }

    const result = await generateGeminiReply(parseResult.data.message);

    return NextResponse.json({
      reply: result.reply,
      model: result.model,
      isConfigured: true,
    });
  } catch (error: unknown) {
    if (error instanceof MissingGeminiApiKeyError) {
      return NextResponse.json(
        {
          reply:
            'Gemini API key is not configured. Please add your GEMINI_API_KEY in your .env file to enable live AI responses.',
          isConfigured: false,
        },
        { status: 200 }
      );
    }

    return NextResponse.json(
      { error: 'Unable to reach the chat assistant right now. Please try again.' },
      { status: 500 }
    );
  }
}
