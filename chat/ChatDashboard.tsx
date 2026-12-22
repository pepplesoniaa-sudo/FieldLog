'use client';

import { useState, useRef, useEffect, type FormEvent } from 'react';

export interface ChatMessage {
  id: string;
  sender: 'user' | 'system';
  text: string;
  timestamp: string;
}

export default function ChatDashboard() {
  const [isOpen, setIsOpen] = useState(true);
  const [isTyping, setIsTyping] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'msg-welcome',
      sender: 'system',
      text: 'Welcome to FieldLog Chat! Ask anything about daily site reporting or how FieldLog works.',
      timestamp: '',
    },
  ]);
  const [inputValue, setInputValue] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Set initial welcome timestamp only after client mount to avoid SSR/client hydration mismatch
  useEffect(() => {
    const nowLabel = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    setMessages((prev) =>
      prev.map((m) => (m.id === 'msg-welcome' && !m.timestamp ? { ...m, timestamp: nowLabel } : m))
    );
  }, []);

  // Auto-scroll to the latest message whenever messages array updates
  useEffect(() => {
    if (isOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isTyping, isOpen]);

  const handleSendMessage = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = inputValue.trim();
    if (!trimmed || isTyping) return;

    const newMessage: ChatMessage = {
      id: `msg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      sender: 'user',
      text: trimmed,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    setMessages((prev) => [...prev, newMessage]);
    setInputValue('');
    setIsTyping(true);

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: trimmed }),
      });

      const data = await res.json();

      if (res.ok && data.reply) {
        setMessages((prev) => [
          ...prev,
          {
            id: `msg-reply-${Date.now()}`,
            sender: 'system',
            text: data.reply,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          },
        ]);
      } else {
        setMessages((prev) => [
          ...prev,
          {
            id: `msg-err-${Date.now()}`,
            sender: 'system',
            text: data.error || 'Failed to receive reply from Gemini.',
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          },
        ]);
      }
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `msg-net-err-${Date.now()}`,
          sender: 'system',
          text: 'Network error communicating with the chat server.',
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        },
      ]);
    } finally {
      setIsTyping(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        bottom: '24px',
        right: '24px',
        zIndex: 1000,
        fontFamily: 'var(--font-family-base, sans-serif)',
      }}
      aria-label="FieldLog Chat Dashboard"
    >
      {/* 1. COLLAPSED FLOATING LAUNCHER BUTTON */}
      {!isOpen && (
        <button
          onClick={() => setIsOpen(true)}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.625rem',
            backgroundColor: 'var(--color-primary, #1B5EAD)',
            color: '#FFFFFF',
            border: 'none',
            borderRadius: '9999px',
            padding: '0.875rem 1.25rem',
            boxShadow: 'var(--shadow-hard, 0 10px 25px rgba(0, 0, 0, 0.2))',
            cursor: 'pointer',
            fontSize: '0.9375rem',
            fontWeight: 600,
            transition: 'transform 0.15s ease, background-color 0.2s ease',
          }}
          onMouseEnter={(e) => (e.currentTarget.style.transform = 'scale(1.04)')}
          onMouseLeave={(e) => (e.currentTarget.style.transform = 'scale(1)')}
          aria-label="Open chat"
        >
          {/* Chat Bubble Icon */}
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
          <span>Chat</span>
          {messages.length > 1 && (
            <span
              style={{
                backgroundColor: 'rgba(255, 255, 255, 0.25)',
                color: '#FFFFFF',
                borderRadius: '9999px',
                padding: '0.125rem 0.5rem',
                fontSize: '0.75rem',
              }}
            >
              {messages.length}
            </span>
          )}
        </button>
      )}

      {/* 2. EXPANDED CHAT DASHBOARD CARD */}
      {isOpen && (
        <div
          style={{
            width: '360px',
            maxWidth: 'calc(100vw - 32px)',
            height: '490px',
            maxHeight: 'calc(100vh - 60px)',
            backgroundColor: '#FFFFFF',
            borderRadius: '16px',
            boxShadow: 'var(--shadow-hard, 0 12px 28px -4px rgba(27, 94, 173, 0.22))',
            border: '1px solid var(--color-outline-variant, #C2C7CF)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          {/* Card Header */}
          <div
            style={{
              backgroundColor: 'var(--color-primary, #1B5EAD)',
              color: '#FFFFFF',
              padding: '0.875rem 1rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              boxShadow: '0 2px 4px rgba(0,0,0,0.06)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.625rem' }}>
              <div
                style={{
                  width: '32px',
                  height: '32px',
                  borderRadius: '8px',
                  backgroundColor: 'rgba(255, 255, 255, 0.2)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
              </div>
              <div>
                <div style={{ fontWeight: 700, fontSize: '0.9375rem', lineHeight: '1.2' }}>
                  FieldLog Chat
                </div>
                <div style={{ fontSize: '0.6875rem', opacity: 0.85, display: 'flex', alignItems: 'center', gap: '0.375rem' }}>
                  <span
                    style={{
                      width: '6px',
                      height: '6px',
                      borderRadius: '50%',
                      backgroundColor: '#34D399',
                      display: 'inline-block',
                    }}
                  />
                  <span>Online • Ready to help</span>
                </div>
              </div>
            </div>

            {/* Minimize / Close Button */}
            <button
              onClick={() => setIsOpen(false)}
              style={{
                background: 'transparent',
                border: 'none',
                color: '#FFFFFF',
                cursor: 'pointer',
                padding: '0.375rem',
                borderRadius: '6px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                opacity: 0.85,
              }}
              aria-label="Minimize chat dashboard"
              title="Minimize chat"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </button>
          </div>

          {/* Message List */}
          <div
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: '1rem',
              backgroundColor: 'var(--color-surface, #F9F9FC)',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.75rem',
            }}
          >
            {messages.map((msg) => {
              const isUser = msg.sender === 'user';
              return (
                <div
                  key={msg.id}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: isUser ? 'flex-end' : 'flex-start',
                    maxWidth: '85%',
                    alignSelf: isUser ? 'flex-end' : 'flex-start',
                  }}
                >
                  <div
                    style={{
                      padding: '0.625rem 0.875rem',
                      borderRadius: isUser ? '14px 14px 2px 14px' : '14px 14px 14px 2px',
                      backgroundColor: isUser
                        ? 'var(--color-primary, #1B5EAD)'
                        : 'var(--color-surface-container-high, #E8E8EB)',
                      color: isUser ? '#FFFFFF' : 'var(--color-on-surface, #1A1C1E)',
                      fontSize: '0.875rem',
                      lineHeight: '1.4',
                      wordBreak: 'break-word',
                      boxShadow: '0 1px 2px rgba(0,0,0,0.05)',
                    }}
                  >
                    {msg.text}
                  </div>
                  <span
                    style={{
                      fontSize: '0.6875rem',
                      color: 'var(--color-on-surface-variant, #42474E)',
                      marginTop: '0.25rem',
                      padding: '0 0.25rem',
                    }}
                  >
                    {msg.timestamp}
                  </span>
                </div>
              );
            })}
            {isTyping && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  padding: '0.625rem 0.875rem',
                  borderRadius: '14px 14px 14px 2px',
                  backgroundColor: 'var(--color-surface-container-high, #E8E8EB)',
                  color: 'var(--color-on-surface-variant, #42474E)',
                  fontSize: '0.8125rem',
                  maxWidth: '85%',
                  alignSelf: 'flex-start',
                }}
              >
                <span style={{ fontStyle: 'italic' }}>Replying...</span>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* Input & Send Button Footer (Bottom-Right Corner) */}
          <form
            onSubmit={handleSendMessage}
            style={{
              padding: '0.75rem 1rem',
              backgroundColor: '#FFFFFF',
              borderTop: '1px solid var(--color-outline-variant, #C2C7CF)',
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
            }}
          >
            <input
              type="text"
              value={inputValue}
              disabled={isTyping}
              onChange={(e) => setInputValue(e.target.value)}
              placeholder={isTyping ? 'Waiting for reply...' : 'Type a message...'}
              style={{
                flex: 1,
                padding: '0.625rem 0.875rem',
                borderRadius: '8px',
                border: '1px solid var(--color-outline-variant, #C2C7CF)',
                outline: 'none',
                fontSize: '0.875rem',
                color: 'var(--color-on-surface, #1A1C1E)',
                backgroundColor: isTyping ? 'var(--color-surface-container, #EEEDF1)' : 'var(--color-surface, #F9F9FC)',
              }}
              aria-label="Chat message input"
            />
            <button
              type="submit"
              disabled={!inputValue.trim() || isTyping}
              style={{
                backgroundColor: inputValue.trim() && !isTyping
                  ? 'var(--color-primary, #1B5EAD)'
                  : 'var(--palette-neutral-80, #C6C6CA)',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: '8px',
                padding: '0.625rem 1rem',
                fontSize: '0.875rem',
                fontWeight: 600,
                cursor: inputValue.trim() && !isTyping ? 'pointer' : 'not-allowed',
                display: 'flex',
                alignItems: 'center',
                gap: '0.375rem',
                transition: 'background-color 0.15s ease',
              }}
              aria-label="Send message"
            >
              <span>{isTyping ? 'Sending...' : 'Send'}</span>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <line x1="22" y1="2" x2="11" y2="13" />
                <polygon points="22 2 15 22 11 13 2 9 22 2" />
              </svg>
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

