# FieldLog Chat Dashboard

## Overview
This folder contains the floating chat dashboard for the FieldLog homepage, connected to Google's official Gemini API.

## Technical Architecture & Constraints
- **Gemini Route**: Communicates exclusively via [`app/api/chat/route.ts`](file:///c:/Users/HP/Desktop/FieldLog/app/api/chat/route.ts), reading `process.env.GEMINI_API_KEY` and `process.env.GEMINI_CHAT_MODEL`.
- **Installed Package**: Only Google's official GenAI SDK (`@google/genai`).
- **Zero Database**: No Prisma models, PostgreSQL tables, or local storage/IndexedDB writes.
- **Zero Embeddings**: No vector embeddings or semantic search additions.

## File Manifest
- [`ChatDashboard.tsx`](file:///c:/Users/HP/Desktop/FieldLog/chat/ChatDashboard.tsx): The floating chat component anchored to the bottom-right corner of the homepage, featuring a message list, typing indicators, text input box, and collapsible launcher.
