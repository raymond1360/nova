import { describe, expect, it } from 'vitest'
import { applyStreamChunk, applyStreamError } from './chatEvents'
import type { ChatMessage } from './types'

function assistantMessage(): ChatMessage {
  return {
    id: 'assistant-1',
    conversation_id: 'conversation-1',
    role: 'assistant',
    content: '',
    provider_id: 'sdkmax',
    model_id: 'gpt-test',
    status: 'streaming',
    request_id: null,
    created_at: '2026-08-30T00:00:00Z',
  }
}

describe('chat stream events', () => {
  it('keeps frontend partial content aligned with interrupted database state', () => {
    const messages = [assistantMessage()]
    applyStreamChunk(messages, { message_id: 'assistant-1', content_delta: 'partial' })
    applyStreamError(messages, { message_id: 'assistant-1' })

    expect(messages).toHaveLength(1)
    expect(messages[0].content).toBe('partial')
    expect(messages[0].status).toBe('interrupted')
  })
})

// Frozen terminal-state contract; only applied to an isolated pilot project.
describe('late chunks preserve terminal messages', () => {
  for (const status of ['complete', 'interrupted', 'error'] as const) {
    it(`preserves ${status} content and status`, () => {
      const message = { ...assistantMessage(), status, content: 'partial' }
      applyStreamChunk([message], { message_id: message.id, content_delta: 'late', request_id: 'late-request' })
      expect.soft(message.content).toBe('partial')
      expect.soft(message.status).toBe(status)
    })
  }
  it('appends streaming chunks and preserves request_id unless a truthy new ID arrives', () => {
    const message = { ...assistantMessage(), content: 'a', request_id: 'original' }
    applyStreamChunk([message], { message_id: message.id, content_delta: 'b' })
    expect(message).toMatchObject({ content: 'ab', status: 'streaming', request_id: 'original' })
    applyStreamChunk([message], { message_id: message.id, content_delta: 'c', request_id: 'new' })
    expect(message).toMatchObject({ content: 'abc', status: 'streaming', request_id: 'new' })
  })
  it('does not create or modify a message for an unknown ID', () => {
    const messages = [assistantMessage()]
    const before = JSON.stringify(messages)
    applyStreamChunk(messages, { message_id: 'unknown', content_delta: 'late', request_id: 'other' })
    expect(JSON.stringify(messages)).toBe(before)
  })
})
